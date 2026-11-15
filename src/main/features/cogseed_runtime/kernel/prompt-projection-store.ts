/** Atomic, user-local derived projection store (D06/WP5). Never the fact source. */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { cogseedRuntimeRoot } from '../../../paths';
import { fileEditLock } from '../../../util/locks';
import {
  PROMPT_RENDERER_VERSION, promptScopeHash, promptTextDigest, rawPromptSourceDigest,
  stablePromptJson, type PromptCheckpoint,
} from './prompt-checkpoint';
import { isPathAllowed } from '../../../util/path-sandbox';
import type { NativeRuntimeTurnRecord } from './session-store';
import type { RuntimeKernelRequest } from './types';

function projectionPath(userId: string, runtimeSessionId: string, runtimeRoot: string): string {
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(runtimeSessionId)) throw new Error('invalid runtime session id');
  return path.join(runtimeRoot, 'prompt-projections', `${runtimeSessionId}.json`);
}

export interface PromptProjectionOptions { runtimeRoot?: string }

function rootFor(userId: string, options: PromptProjectionOptions): string {
  return options.runtimeRoot ?? cogseedRuntimeRoot(userId);
}

export async function readPromptProjection(userId: string, runtimeSessionId: string, options: PromptProjectionOptions = {}): Promise<PromptCheckpoint | null> {
  try {
    const raw = JSON.parse(await fs.readFile(projectionPath(userId, runtimeSessionId, rootFor(userId, options)), 'utf8')) as PromptCheckpoint;
    return raw && raw.version === 1 && Array.isArray(raw.frozenBlocks) ? raw : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return null; // a half-written/corrupt derivation is discarded, not trusted
  }
}

export async function writePromptProjection(userId: string, runtimeSessionId: string, checkpoint: PromptCheckpoint, options: PromptProjectionOptions = {}): Promise<void> {
  const target = projectionPath(userId, runtimeSessionId, rootFor(userId, options));
  const lock = fileEditLock(`${target}.lock`);
  await lock.runExclusive(async () => {
    await fs.mkdir(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(checkpoint)}\n`, 'utf8');
    await fs.rename(tmp, target);
  });
}

export async function clearPromptProjection(userId: string, runtimeSessionId: string, options: PromptProjectionOptions = {}): Promise<void> {
  await fs.rm(projectionPath(userId, runtimeSessionId, rootFor(userId, options)), { force: true });
}

/**
 * Derived cache proof has two independent coordinates: rawCursor counts every
 * native turn; index counts rendered blocks after filtering/deduplication.
 * Never advance a raw reader by blocks.length. Missing proof is a cache miss.
 */
export interface FrozenPriorBlock {
  index: number;
  rawIndex: number;
  digest: string;
  textDigest: string;
  text: string;
}
export interface FrozenPriorCache {
  rendererVersion: number;
  scopeHash: string;
  rawCursor: number;
  sourceDigest: string;
  blocks: FrozenPriorBlock[];
}

export type PriorTranscriptResetReason =
  | 'scope_changed'
  | 'legacy_scope_unproven'
  | 'cache_corrupt'
  | 'cache_unproven'
  | 'cache_unavailable'
  | 'renderer_changed'
  | 'source_changed'
  | 'projection_changed';

const RESET_REASON_PRIORITY: readonly PriorTranscriptResetReason[] = [
  'scope_changed', 'legacy_scope_unproven', 'cache_corrupt', 'cache_unproven',
  'cache_unavailable', 'renderer_changed', 'source_changed', 'projection_changed',
];

function priorCachePath(userId: string, runtimeSessionId: string, runtimeRoot: string): string {
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(runtimeSessionId)) throw new Error('invalid runtime session id');
  return path.join(runtimeRoot, 'prompt-projections', `${runtimeSessionId}.prior.json`);
}

function hasCacheProof(raw: unknown): raw is FrozenPriorCache {
  if (!raw || typeof raw !== 'object') return false;
  const cache = raw as FrozenPriorCache;
  const isDigest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  return Number.isSafeInteger(cache.rendererVersion) && cache.rendererVersion > 0
    && isDigest(cache.scopeHash) && isDigest(cache.sourceDigest)
    && Number.isSafeInteger(cache.rawCursor) && cache.rawCursor >= 0
    && Array.isArray(cache.blocks) && cache.blocks.every((block, index) =>
      block && block.index === index && Number.isSafeInteger(block.rawIndex)
      && block.rawIndex >= 0 && block.rawIndex < cache.rawCursor
      && (index === 0 || block.rawIndex > cache.blocks[index - 1].rawIndex)
      && isDigest(block.digest) && typeof block.text === 'string'
      && isDigest(block.textDigest) && block.textDigest === promptTextDigest(block.text));
}

/** Fixed reason codes only: never include parser errors, paths or cached text. */
async function readPriorTranscriptCacheState(
  userId: string,
  runtimeSessionId: string,
  options: PromptProjectionOptions = {},
): Promise<{ cache: FrozenPriorCache | null; resetReason: PriorTranscriptResetReason | null }> {
  let text: string;
  try {
    text = await fs.readFile(priorCachePath(userId, runtimeSessionId, rootFor(userId, options)), 'utf8');
  } catch (error) {
    return { cache: null, resetReason: (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'cache_unavailable' };
  }
  let raw: unknown;
  try { raw = JSON.parse(text); }
  catch { return { cache: null, resetReason: 'cache_corrupt' }; }
  if (!hasCacheProof(raw)) {
    const value = raw as Partial<FrozenPriorCache> | null;
    const unproven = value && typeof value === 'object' && Array.isArray(value.blocks)
      && (value.scopeHash === undefined || value.sourceDigest === undefined || value.rawCursor === undefined
        || value.blocks.some(block => block && (block.rawIndex === undefined || block.textDigest === undefined)));
    return { cache: null, resetReason: unproven ? 'cache_unproven' : 'cache_corrupt' };
  }
  return raw.rendererVersion === PROMPT_RENDERER_VERSION
    ? { cache: raw, resetReason: null } : { cache: null, resetReason: 'renderer_changed' };
}

/** Structural/text proof only. Source and scope are checked by prepare below. */
export async function readPriorTranscriptCache(
  userId: string,
  runtimeSessionId: string,
  options: PromptProjectionOptions = {},
): Promise<FrozenPriorCache | null> {
  return (await readPriorTranscriptCacheState(userId, runtimeSessionId, options)).cache;
}

/** Do not synthesize missing proof when persisting caller data. */
export async function writePriorTranscriptCache(
  userId: string,
  runtimeSessionId: string,
  cache: FrozenPriorCache,
  options: PromptProjectionOptions = {},
): Promise<void> {
  const target = priorCachePath(userId, runtimeSessionId, rootFor(userId, options));
  const lock = fileEditLock(`${target}.lock`);
  await lock.runExclusive(async () => {
    await fs.mkdir(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(cache)}\n`, 'utf8');
    await fs.rename(tmp, target);
  });
}

/** Fail closed for legacy generated prose: its private sources are unknown. */
function visiblePriorRecord(request: RuntimeKernelRequest, row: NativeRuntimeTurnRecord, scopeHash: string): boolean {
  if (row.role === 'system' || row.request_id === request.requestId) return false;
  if (row.role === 'user') return true;
  if (row.prompt_scope_hash) return row.prompt_scope_hash === scopeHash;
  if (row.role !== 'tool' || !row.tool) return false;
  // Legacy raw file results can be re-authorized from their exact source path.
  // Other tools (shell/connectors/skills/search) may contain unrelated sources.
  const { name, input } = row.tool;
  if (name !== 'read_file' && name !== 'stat_file') return false;
  if (request.toolPolicy.fileRead === 'none' || typeof input?.path !== 'string') return false;
  return request.toolPolicy.fileRead === 'all'
    || isPathAllowed(input.path, [...(request.readOnlyRoots ?? []), ...(request.writableRoots ?? [])]);
}

export interface PreparedPriorTranscript {
  userId: string;
  runtimeSessionId: string;
  scopeHash: string;
  rawCursor: number;
  sourceDigest: string;
  /** Use for ALL loop history consumers, including summaries and tool restore. */
  records: NativeRuntimeTurnRecord[];
  rawIndices: number[];
  cache: FrozenPriorCache | null;
  /** Permission reasons take precedence; all simultaneous causes remain below. */
  resetReason: PriorTranscriptResetReason | null;
  resetReasons: PriorTranscriptResetReason[];
  /** Only authority omissions; excludes system/current-request/deduped rows. */
  omittedCount: number;
  omittedByReason: { scope_changed: number; legacy_scope_unproven: number };
}

/**
 * Correctness path deliberately reads a complete authoritative raw snapshot.
 * A derived cache never replaces raw history, including on corrupt/missing
 * cache, source rewrite, scope change or renderer upgrade.
 */
export async function preparePriorTranscript(
  request: RuntimeKernelRequest,
  rawRecords: readonly NativeRuntimeTurnRecord[],
): Promise<PreparedPriorTranscript> {
  const scopeHash = promptScopeHash(request);
  const records: NativeRuntimeTurnRecord[] = [];
  const rawIndices: number[] = [];
  const receipts = new Set<string>();
  const reasons = new Set<PriorTranscriptResetReason>();
  const omittedByReason = { scope_changed: 0, legacy_scope_unproven: 0 };
  for (let rawIndex = 0; rawIndex < rawRecords.length; rawIndex += 1) {
    const row = rawRecords[rawIndex];
    if (!visiblePriorRecord(request, row, scopeHash)) {
      if (row.role !== 'system' && row.request_id !== request.requestId) {
        const reason = row.prompt_scope_hash ? 'scope_changed' : 'legacy_scope_unproven';
        omittedByReason[reason] += 1;
        reasons.add(reason);
      }
      continue;
    }
    const evidence = row.tool?.result?.correction;
    if (evidence) {
      const key = stablePromptJson([row.tool!.name, evidence.docId, evidence.sourceHash, evidence.state]);
      if (receipts.has(key)) continue;
      receipts.add(key);
    }
    records.push(row); rawIndices.push(rawIndex);
  }
  const cacheState = await readPriorTranscriptCacheState(request.userId, request.runtimeSessionId);
  if (cacheState.resetReason) reasons.add(cacheState.resetReason);
  let cache = cacheState.cache;
  if (cache && cache.scopeHash !== scopeHash) { reasons.add('scope_changed'); cache = null; }
  if (cache && (cache.rawCursor > rawRecords.length
    || cache.sourceDigest !== rawPromptSourceDigest(rawRecords.slice(0, cache.rawCursor)))) {
    reasons.add('source_changed'); cache = null;
  }
  if (cache) {
    const prefixIndices = rawIndices.filter(index => index < cache!.rawCursor);
    if (prefixIndices.length !== cache.blocks.length || cache.blocks.some((block, index) =>
      block.rawIndex !== prefixIndices[index]
      || block.digest !== promptTextDigest(stablePromptJson(rawRecords[block.rawIndex])))) {
      reasons.add('projection_changed'); cache = null;
    }
  }
  const resetReasons = RESET_REASON_PRIORITY.filter(reason => reasons.has(reason));
  return { userId: request.userId, runtimeSessionId: request.runtimeSessionId, scopeHash,
    records, rawIndices, cache, rawCursor: rawRecords.length, sourceDigest: rawPromptSourceDigest(rawRecords),
    resetReason: resetReasons[0] ?? null, resetReasons, omittedByReason,
    omittedCount: omittedByReason.scope_changed + omittedByReason.legacy_scope_unproven };
}

/** Render missing blocks only; matching same-scope blocks stay byte-for-byte. */
export async function freezePriorTranscript(
  prepared: PreparedPriorTranscript,
  render: (row: NativeRuntimeTurnRecord, index: number, records: readonly NativeRuntimeTurnRecord[]) => string | null,
): Promise<{ renderedRecords: string[] }> {
  const byRawIndex = new Map(prepared.cache?.blocks.map(block => [block.rawIndex, block]) ?? []);
  const blocks: FrozenPriorBlock[] = [];
  for (let index = 0; index < prepared.records.length; index += 1) {
    const row = prepared.records[index];
    const rawIndex = prepared.rawIndices[index];
    const digest = promptTextDigest(stablePromptJson(row));
    const frozen = byRawIndex.get(rawIndex);
    // Invoke the renderer even on hits: callbacks may maintain per-source state
    // (e.g. exact correction input deduplication) needed by later missing blocks.
    const rendered = render(row, index, prepared.records);
    const text = frozen?.digest === digest ? frozen.text : rendered;
    if (text === null) continue;
    blocks.push({ index: blocks.length, rawIndex, digest, text, textDigest: promptTextDigest(text) });
  }
  const next: FrozenPriorCache = { rendererVersion: PROMPT_RENDERER_VERSION,
    scopeHash: prepared.scopeHash, rawCursor: prepared.rawCursor, sourceDigest: prepared.sourceDigest, blocks };
  if (stablePromptJson(next) !== stablePromptJson(prepared.cache)) {
    await writePriorTranscriptCache(prepared.userId, prepared.runtimeSessionId, next).catch(() => undefined);
  }
  return { renderedRecords: blocks.map(block => block.text) };
}
