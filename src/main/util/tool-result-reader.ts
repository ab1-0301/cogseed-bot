/**
 * Session-scoped, bounded Result Store retrieval shared by SDK and Runtime.
 * No SDK/model/feature dependency. Cursors and coverage use UTF-16 offsets;
 * sourceVersion is the SHA-256 hex digest of the actual stored bytes (without
 * the tool-name salt used in refs). EOF describes stored bytes only.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { esticogseedToolResultTokens, isGovernedCognitionResult } from './tool-result-cap';

export const TOOL_RESULT_CHUNK_DEFAULT_TOKENS = 1_000;
export const TOOL_RESULT_CHUNK_MAX_TOKENS = 2_000;
export const TOOL_RESULT_SEARCH_MAX_TOKENS = 2_000;
export const TOOL_RESULT_ROUND_MAX_TOKENS = 4_000;
const TOOL_RESULT_FILE_SCAN_BYTES = 64 * 1024;

export type ResultSourceStatus = 'complete' | 'incomplete' | 'unknown';
export interface ResultReadAuthority {
  sourceVersion?: string;
  sourceStatus: ResultSourceStatus;
  sourceIsError: boolean;
  sourceUnconfirmed: boolean;
}
export interface ResultReadLedger {
  epoch: number;
  remainingTokens: number;
  readKeys: Set<string>;
}
export interface ResultReadResponse {
  content: string;
  isError?: boolean;
  retrieval?: {
    ref: string;
    sourceVersion: string;
    epoch: number;
    readKey: string;
    kind: 'search' | 'chunk';
    sourceStatus: ResultSourceStatus;
    sourceIsError: boolean;
    sourceUnconfirmed: boolean;
    covered?: { start: number; end: number };
    nextCursor?: number | 'done';
  };
}
export interface ToolResultReaderOptions {
  toolResultsDir: string;
  ledger: ResultReadLedger;
  authorize: (ref: string) => ResultReadAuthority | null;
}
export interface ToolResultReader {
  search(input: { ref: string; query: string }, signal?: AbortSignal | null): Promise<ResultReadResponse>;
  readChunk(input: { ref: string; cursor: number; maxTokens?: number }, signal?: AbortSignal | null): Promise<ResultReadResponse>;
}

// Keyed by the caller's ledger, not a reader instance: separate SDK execute
// wrappers and Promise.all direct calls share the same atomic read/commit.
// Queueing is cancellable; no speculative 2K/4K reservation can deny a small
// response that fits the actual remaining allowance. Never replace readKeys.
const ledgerTails = new WeakMap<ResultReadLedger, Promise<void>>();

export function createToolResultReader(options: ToolResultReaderOptions): ToolResultReader {
  const { ledger } = options;
  if (!ledger || !(ledger.readKeys instanceof Set) || !Number.isFinite(ledger.remainingTokens)) {
    throw new TypeError('A tool-result reader requires a read ledger.');
  }
  const retrieve = async (
    ref: string, kind: 'chunk' | 'search', suffix: string, requested: number,
    signal: AbortSignal | null | undefined,
    read: (file: string, budget: number, onVersion: (version: string) => void) => Promise<{ content: string; sourceVersion: string; covered?: { start: number; end: number }; nextCursor?: number | 'done' }>,
  ): Promise<ResultReadResponse> => {
    try {
      checkAbort(signal);
      // Check admission before touching the filesystem, including ancestry.
      if (!options.authorize(ref)) return scopeError();
      return await withLedger(ledger, signal, async () => {
        checkAbort(signal);
        const authorized = options.authorize(ref);
        if (!authorized) return scopeError();
        const authority = { ...authorized };
        const resolved = resolveToolResultRef(options.toolResultsDir, ref);
        if (resolved.ok === false) return error(resolved.code, resolved.message);
        const epoch = ledger.epoch;
        const budget = Math.max(0, Math.min(requested, ledger.remainingTokens));
        let key: string;
        const output = await read(resolved.path, budget, (sourceVersion) => {
          if (authority.sourceVersion !== undefined && authority.sourceVersion !== sourceVersion) throw versionFailure();
          // Even legacy refs without source metadata must identify the bytes
          // actually scanned before checking a durable/recovered read key.
          key = `${epoch}:${kind}:${ref}:${sourceVersion}:${suffix}`;
          if (ledger.readKeys.has(key)) throw new ReadFailure('E_RESULT_CHUNK_ALREADY_READ',
            'This result range/query was already read in the current compaction epoch. Reuse the prior observation or request a different narrow range/query.');
          if (!budget) throw budgetFailure();
        });
        checkAbort(signal);
        // Authority can be revoked or the epoch reset while asynchronous IO
        // yields. Neither change may deliver an observation under stale scope.
        const current = options.authorize(ref);
        if (!current) return scopeError();
        if (ledger.epoch !== epoch || current.sourceVersion !== authority.sourceVersion ||
            current.sourceStatus !== authority.sourceStatus || current.sourceIsError !== authority.sourceIsError ||
            current.sourceUnconfirmed !== authority.sourceUnconfirmed) {
          return error('E_RESULT_SOURCE_RECHECK_REQUIRED', 'Result read authority changed during retrieval. Retry the read with current authority.');
        }
        const used = esticogseedToolResultTokens(output.content);
        if (used > budget || used > ledger.remainingTokens) throw budgetFailure();
        ledger.readKeys.add(key);
        ledger.remainingTokens -= used;
        return { content: output.content, retrieval: {
          ref, sourceVersion: output.sourceVersion, epoch, readKey: key, kind,
          sourceStatus: authority.sourceStatus, sourceIsError: authority.sourceIsError,
          sourceUnconfirmed: authority.sourceUnconfirmed,
          ...(output.covered ? { covered: output.covered, nextCursor: output.nextCursor } : {}),
        } };
      });
    } catch (cause) {
      if (signal?.aborted || (cause instanceof ReadFailure && cause.code === 'E_RESULT_READ_ABORTED')) {
        return error('E_RESULT_READ_ABORTED', 'Tool-result read was cancelled.');
      }
      if (cause instanceof ReadFailure) return error(cause.code, cause.message);
      // A source can disappear after ref resolution. Do not expose a partial
      // body, charge tokens or leak paths/OS errors on failed filesystem IO.
      return error('E_RESULT_REF_MISSING', 'Tool result no longer exists.');
    }
  };
  return {
    async search(input, signal) {
      const ref = String(input.ref || '').trim();
      const query = String(input.query || '').trim();
      if (!ref || !query) return error('E_BAD_INPUT', '`ref` and `query` are required.');
      if (esticogseedToolResultTokens(query) > 256) return error('E_BAD_INPUT', '`query` must be a narrow search expression under 256 estimated tokens.');
      return retrieve(ref, 'search', normalizeQuery(query), TOOL_RESULT_SEARCH_MAX_TOKENS, signal,
        (file, budget, onVersion) => searchResultFile(file, ref, query, budget, onVersion, signal));
    },
    async readChunk(input, signal) {
      const ref = String(input.ref || '').trim();
      const cursor = Number(input.cursor);
      if (!ref || !Number.isInteger(cursor) || cursor < 0) return error('E_BAD_INPUT', '`ref` and a non-negative integer `cursor` are required.');
      const requested = input.maxTokens === undefined ? TOOL_RESULT_CHUNK_DEFAULT_TOKENS : Number(input.maxTokens);
      if (!Number.isInteger(requested) || requested < 0) return error('E_BAD_INPUT', '`maxTokens` must be a non-negative integer.');
      return retrieve(ref, 'chunk', String(cursor), Math.max(256, Math.min(requested, TOOL_RESULT_CHUNK_MAX_TOKENS)), signal,
        (file, budget, onVersion) => readChunkFile(file, ref, cursor, budget, onVersion, signal));
    },
  };
}

async function readChunkFile(file: string, ref: string, cursor: number, budget: number, onVersion: (version: string) => void, signal?: AbortSignal | null) {
  let candidate = '';
  let full = false;
  const scanned = await scanUtf8File(file, (text, start) => {
    const localStart = cursor - start;
    if (localStart > 0 && localStart < text.length && isPairBoundary(text, localStart)) {
      throw new ReadFailure('E_RESULT_CURSOR_RANGE', `cursor ${cursor} splits a UTF-16 surrogate pair.`);
    }
    if (full || start + text.length <= cursor) return;
    const combined = candidate + text.slice(Math.max(0, localStart));
    candidate = prefixWithinTokenBudget(combined, budget);
    full = candidate.length < combined.length;
  }, signal);
  onVersion(scanned.sourceVersion);
  const totalChars = scanned.totalChars;
  if (cursor > totalChars) throw new ReadFailure('E_RESULT_CURSOR_RANGE', `cursor ${cursor} exceeds total_chars ${totalChars}.`);
  const render = (text: string) => {
    const end = cursor + text.length;
    const next = end < totalChars ? String(end) : 'done';
    return `<tool-result-chunk ref="${escapeAttr(ref)}" total_chars="${totalChars}" covered="${cursor}-${end}" next_cursor="${next}">\n${text}\n</tool-result-chunk>`;
  };
  if (esticogseedToolResultTokens(render('')) > budget) throw budgetFailure();
  const selected = fitPrefix(candidate, (text) => esticogseedToolResultTokens(render(text)) <= budget);
  // Retain the SDK's useful-minimum behavior for a truncated large result,
  // while allowing a complete small result to use a smaller remaining budget.
  if (cursor + selected.length < totalChars && esticogseedToolResultTokens(selected) < 64) throw budgetFailure();
  const end = cursor + selected.length;
  return { content: render(selected), sourceVersion: scanned.sourceVersion,
    covered: { start: cursor, end }, nextCursor: end < totalChars ? end : 'done' as const };
}

export function resolveToolResultRef(
  toolResultsDir: string,
  ref: string,
): { ok: true; path: string } | { ok: false; code: string; message: string } {
  return resolveResultRef(toolResultsDir, ref, new Set());
}
function resolveResultRef(toolResultsDir: string, ref: string, seen: Set<string>): { ok: true; path: string } | { ok: false; code: string; message: string } {
  const sourceRequired = () => ({ ok: false as const, code: 'E_RESULT_SOURCE_RECHECK_REQUIRED',
    message: 'This historical cognition result requires a fresh domain read. Use cognition_ontology_query with a topic query or recordId; skills are read from their SKILL.md. Current source permissions and version must be checked again; a historical ref does not grant write authority.' });
  if (isGovernedCognitionResult(ref.split('.')[0])) return sourceRequired();
  if (seen.has(ref) || seen.size >= 32) return sourceRequired();
  seen.add(ref);
  // Accept legacy 64-bit refs plus the current full SHA-256 refs. New writes
  // always use 64 hex chars; compatibility here keeps existing conversations
  // and persisted markers readable after upgrade.
  if (!/^[a-zA-Z0-9_-]{1,48}\.(?:[a-f0-9]{16}|[a-f0-9]{64})$/.test(ref)) {
    return { ok: false, code: 'E_RESULT_REF_INVALID', message: 'Invalid tool-result ref.' };
  }
  const root = path.resolve(toolResultsDir);
  const candidate = path.resolve(root, `${ref}.txt`);
  if (!isInside(root, candidate)) {
    return { ok: false, code: 'E_RESULT_REF_SCOPE', message: 'Tool-result ref resolves outside the active session.' };
  }
  try {
    const realRoot = fs.realpathSync(root);
    const real = fs.realpathSync(candidate);
    if (!isInside(realRoot, real)) {
      return { ok: false, code: 'E_RESULT_REF_SCOPE', message: 'Tool-result ref resolves outside the active session.' };
    }
    if (!fs.statSync(real).isFile()) {
      return { ok: false, code: 'E_RESULT_REF_NOT_FILE', message: 'Tool-result ref is not a regular file.' };
    }
    // Older shared-budget spills may contain a chunk/search of a governed
    // result. Follow only this requested ref's explicit wrapper ancestry,
    // never scan or rewrite historical Result Stores.
    if (/^tool_result_(?:read_chunk|search)\./.test(ref)) {
      const fd = fs.openSync(real, 'r'), header = Buffer.alloc(2_048);
      let size: number; try { size = fs.readSync(fd, header, 0, header.length, 0); } finally { fs.closeSync(fd); }
      const parent = /^<tool-result-(?:chunk|search)\s+ref="([A-Za-z0-9_.-]+)"/.exec(header.subarray(0, size).toString('utf8'))?.[1];
      if (parent) {
        const lineage = resolveResultRef(toolResultsDir, parent, seen);
        if (lineage.ok === false) return sourceRequired();
      }
    }
    return { ok: true, path: real };
  } catch {
    return { ok: false, code: 'E_RESULT_REF_MISSING', message: 'Tool result no longer exists.' };
  }
}

async function searchResultFile(file: string, ref: string, query: string, budget: number, onVersion: (version: string) => void, signal?: AbortSignal | null) {
  const terms = Array.from(new Set(
    normalizeQuery(query).match(/[\p{L}\p{N}_-]{2,}/gu) || [normalizeQuery(query)],
  )).filter(Boolean).slice(0, 12);
  const ranges: Array<{ start: number; end: number; score: number }> = [];
  const foundByTerm = new Map(terms.map((term) => [term, 0]));
  const overlapChars = Math.max(0, ...terms.map((term) => term.length - 1));
  let carry = '';
  const scanned = await scanUtf8File(file, (text, chunkStart) => {
    const window = carry + text;
    const windowStart = chunkStart - carry.length;
    const lower = window.toLocaleLowerCase();
    for (const term of terms) {
      let found = foundByTerm.get(term) ?? 0;
      if (found >= 20) continue;
      let from = 0;
      while (from < lower.length && found < 20) {
        const index = lower.indexOf(term, from);
        if (index < 0) break;
        const globalIndex = windowStart + index;
        if (globalIndex + term.length > chunkStart) {
          ranges.push({ start: Math.max(0, globalIndex - 500), end: globalIndex + term.length + 1_000, score: term.length });
          found++;
        }
        from = index + Math.max(1, term.length);
      }
      foundByTerm.set(term, found);
    }
    carry = overlapChars ? window.slice(-overlapChars) : '';
  }, signal);
  onVersion(scanned.sourceVersion);
  for (const range of ranges) range.end = Math.min(scanned.totalChars, range.end);
  ranges.sort((a, b) => b.score - a.score || a.start - b.start);
  const selected: Array<{ start: number; end: number }> = [];
  for (const range of ranges) {
    if (selected.some((s) => range.start < s.end && range.end > s.start)) continue;
    selected.push({ start: range.start, end: range.end });
    if (selected.length >= 3) break;
  }
  const header = `<tool-result-search ref="${escapeAttr(ref)}" query="${escapeAttr(query)}" total_chars="${scanned.totalChars}" matches="${selected.length}">`;
  const closing = '</tool-result-search>';
  if (!selected.length) {
    const content = `${header}\nNo matching text found. Refine the query; do not scan the whole result.\n${closing}`;
    if (esticogseedToolResultTokens(content) > budget) throw budgetFailure();
    return { content, sourceVersion: scanned.sourceVersion };
  }
  const excerpts = await readUtf8CharacterRanges(file, selected, scanned.sourceVersion, signal);
  const pieces = [header];
  for (let i = 0; i < selected.length; i++) {
    const range = selected[i];
    const render = (text: string) => `<match covered="${range.start}-${range.start + text.length}">\n${text}\n</match>`;
    const excerpt = fitPrefix(excerpts[i], (text) =>
      esticogseedToolResultTokens([...pieces, render(text), closing].join('\n')) <= budget);
    if (!excerpt) break;
    pieces.push(render(excerpt));
  }
  // A response advertising matches but delivering none is not a useful read.
  if (pieces.length === 1) throw budgetFailure();
  pieces.push(closing);
  return { content: pieces.join('\n'), sourceVersion: scanned.sourceVersion };
}

/** Incremental UTF-8 decode and hash, one 64KB buffer; callbacks see UTF-16
 * offsets. File IO yields between reads so abort can stop an active scan. */
async function scanUtf8File(
  file: string, onText: (text: string, start: number) => void, signal?: AbortSignal | null,
): Promise<{ totalChars: number; sourceVersion: string }> {
  checkAbort(signal);
  const fd = await fs.promises.open(file, 'r');
  const decoder = new StringDecoder('utf8');
  const bytes = Buffer.allocUnsafe(TOOL_RESULT_FILE_SCAN_BYTES);
  const hash = createHash('sha256');
  let chars = 0;
  const emit = (text: string) => {
    if (!text) return;
    const start = chars;
    chars += text.length;
    onText(text, start);
  };
  try {
    while (true) {
      checkAbort(signal);
      const { bytesRead } = await fd.read(bytes, 0, bytes.length, null);
      checkAbort(signal);
      if (!bytesRead) break;
      const chunk = bytes.subarray(0, bytesRead);
      hash.update(chunk);
      emit(decoder.write(chunk));
    }
    emit(decoder.end());
  } finally {
    await fd.close();
  }
  checkAbort(signal);
  return { totalChars: chars, sourceVersion: hash.digest('hex') };
}

async function readUtf8CharacterRanges(
  file: string, ranges: Array<{ start: number; end: number }>, version: string, signal?: AbortSignal | null,
): Promise<string[]> {
  const pieces = ranges.map(() => [] as string[]);
  const scanned = await scanUtf8File(file, (text, start) => {
    const end = start + text.length;
    for (let i = 0; i < ranges.length; i++) {
      const range = ranges[i];
      if (range.start >= end || range.end <= start) continue;
      // Trim inward if a search context edge bisects an emoji. Returned match
      // coverage must still exactly describe the UTF-16 substring delivered.
      if (range.start > start && isPairBoundary(text, range.start - start)) range.start++;
      if (range.end < end && isPairBoundary(text, range.end - start)) range.end--;
      pieces[i].push(text.slice(Math.max(0, range.start - start), Math.min(text.length, range.end - start)));
    }
  }, signal);
  if (scanned.sourceVersion !== version) throw versionFailure();
  return pieces.map((parts) => parts.join(''));
}

async function withLedger<T>(ledger: ResultReadLedger, signal: AbortSignal | null | undefined, run: () => Promise<T>): Promise<T> {
  const previous = ledgerTails.get(ledger) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const tail = previous.then(() => gate);
  ledgerTails.set(ledger, tail);
  try {
    await abortableWait(previous, signal);
    checkAbort(signal);
    return await run();
  } finally {
    release();
    // A cancelled waiter may finish before its predecessor. Keep that tail
    // until the predecessor finishes, or a new caller could bypass the lock.
    void tail.then(() => {
      if (ledgerTails.get(ledger) === tail) ledgerTails.delete(ledger);
    });
  }
}

async function abortableWait(pending: Promise<void>, signal?: AbortSignal | null): Promise<void> {
  if (!signal) return pending;
  checkAbort(signal);
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(new ReadFailure('E_RESULT_READ_ABORTED', 'Tool-result read was cancelled.'));
    signal.addEventListener('abort', abort, { once: true });
  });
  try { await Promise.race([pending, cancelled]); }
  finally { signal.removeEventListener('abort', abort); }
}

class ReadFailure extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
function checkAbort(signal?: AbortSignal | null): void {
  if (signal?.aborted) throw new ReadFailure('E_RESULT_READ_ABORTED', 'Tool-result read was cancelled.');
}
function versionFailure(): ReadFailure {
  return new ReadFailure('E_RESULT_SOURCE_VERSION', 'Tool-result source version changed. Recheck the source before reading.');
}
function budgetFailure(): ReadFailure {
  return new ReadFailure('E_RESULT_READ_BUDGET',
    'The 4K-token persisted-result read budget for this model step is exhausted. Do not issue more chunk reads in this step; use the excerpts already loaded, or continue in the next step with one read.');
}
function scopeError(): ResultReadResponse {
  return error('E_RESULT_REF_SCOPE', 'Tool-result ref resolves outside the active session.');
}
function error(code: string, message: string): ResultReadResponse {
  return { content: `<tool-error code="${code}">${message}</tool-error>`, isError: true };
}
function isPairBoundary(text: string, offset: number): boolean {
  const before = text.charCodeAt(offset - 1), after = text.charCodeAt(offset);
  return before >= 0xD800 && before <= 0xDBFF && after >= 0xDC00 && after <= 0xDFFF;
}
function fitPrefix(text: string, fits: (prefix: string) => boolean): string {
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(text.slice(0, mid))) lo = mid;
    else hi = mid - 1;
  }
  if (isPairBoundary(text, lo)) lo--;
  return text.slice(0, lo);
}
function prefixWithinTokenBudget(text: string, maxTokens: number): string {
  return fitPrefix(text, (prefix) => esticogseedToolResultTokens(prefix) <= maxTokens);
}
function normalizeQuery(value: string): string {
  return value.toLocaleLowerCase().replace(/\s+/g, ' ').trim();
}
function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}
function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
