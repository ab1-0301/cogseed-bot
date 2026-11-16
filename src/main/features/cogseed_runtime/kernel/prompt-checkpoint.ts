/**
 * Stable prompt projection checkpoint (execution-layer plan D06, WP5).
 * Pure builder: no I/O, no provider call. Frozen blocks are rendered once and
 * then only appended to; the digest proves which source records they cover.
 */
import { createHash } from 'node:crypto';
import { canonicalizePath } from '../../../util/path-sandbox';
import type { RuntimeKernelRequest } from './types';

export const PROMPT_RENDERER_VERSION = 1;

export interface PromptSourceRecord {
  record: number;
  role: 'user' | 'assistant' | 'tool';
  text: string;
  toolCallId?: string;
}

export interface PromptCheckpoint {
  version: 1;
  rendererVersion: number;
  scopeHash: string;
  throughRecord: number;
  sourceDigest: string;
  summary: string;
  frozenBlocks: Array<{ record: number; digest: string; text: string }>;
}

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export function renderPromptBlock(record: PromptSourceRecord): string {
  const label = record.role === 'tool'
    ? `tool${record.toolCallId ? ` ${record.toolCallId}` : ''}`
    : record.role;
  return `### ${record.record} ${label}\n${record.text}`;
}

export function sourceDigest(records: readonly PromptSourceRecord[]): string {
  return digest(records.map(record => `${record.record}\u0000${record.role}\u0000${record.toolCallId ?? ''}\u0000${record.text}`).join('\n'));
}

/** Deterministic, evidence-only summary; never inferred from model prose. */
export function checkpointSummary(records: readonly PromptSourceRecord[]): string {
  const lastUser = [...records].reverse().find(record => record.role === 'user');
  return `Goal: ${lastUser ? lastUser.text.replace(/\\s+/g, ' ').slice(0, 240) : '(none)'}`;
}

export function buildPromptCheckpoint(input: {
  scopeHash: string;
  records: readonly PromptSourceRecord[];
  rendererVersion?: number;
}): PromptCheckpoint {
  if (!input.scopeHash) throw new Error('checkpoint requires a scope hash');
  const records = [...input.records].sort((left, right) => left.record - right.record);
  const throughRecord = records.length ? records[records.length - 1].record : 0;
  return {
    version: 1,
    rendererVersion: input.rendererVersion ?? PROMPT_RENDERER_VERSION,
    scopeHash: input.scopeHash,
    throughRecord,
    sourceDigest: sourceDigest(records),
    summary: checkpointSummary(records),
    frozenBlocks: records.map(record => ({
      record: record.record,
      digest: digest(renderPromptBlock(record)),
      text: renderPromptBlock(record),
    })),
  };
}

export function renderCheckpoint(checkpoint: PromptCheckpoint): string {
  return [`## Checkpoint through ${checkpoint.throughRecord}`, checkpoint.summary, ...checkpoint.frozenBlocks.map(block => block.text)].join('\n\n');
}

/** Projection is reusable only on the exact same scope, source and renderer. */
export function checkpointMatches(
  checkpoint: PromptCheckpoint | null | undefined,
  current: { scopeHash: string; sourceDigest: string; rendererVersion?: number },
): boolean {
  if (!checkpoint) return false;
  return checkpoint.version === 1
    && checkpoint.scopeHash === current.scopeHash
    && checkpoint.sourceDigest === current.sourceDigest
    && checkpoint.rendererVersion === (current.rendererVersion ?? PROMPT_RENDERER_VERSION);
}

/** Stable object ordering keeps proof independent of JSON property order. */
export function stablePromptJson(value: unknown): string {
  return JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
}

export function promptTextDigest(text: string): string { return digest(text); }

/** All authority inputs, never task/request ids or other volatile prompt text. */
export function promptScopeHash(request: RuntimeKernelRequest): string {
  const roots = (values: readonly string[] | null | undefined) =>
    [...new Set((values ?? []).map(value => canonicalizePath(value)))].sort();
  const contextFiles = (request.context ?? []).flatMap(item => item.type === 'file' ? [item.path] : []);
  return digest(stablePromptJson({
    userId: request.userId, runtimeSessionId: request.runtimeSessionId, agentId: request.agentId,
    readOnlyRoots: roots(request.readOnlyRoots), writableRoots: roots(request.writableRoots),
    workspaceRoot: request.workspaceRoot ? canonicalizePath(request.workspaceRoot) : undefined,
    workingDir: request.workingDir ? canonicalizePath(request.workingDir) : undefined,
    toolPolicy: request.toolPolicy, capabilities: [...new Set(request.capabilities ?? [])].sort(),
    allowedSkillIds: [...new Set(request.allowedSkillIds ?? [])].sort(),
    skillVersionPins: [...(request.skillVersionPins ?? [])].sort((a, b) => stablePromptJson(a).localeCompare(stablePromptJson(b))),
    attachments: roots((request.attachments ?? []).map(item => item.path)),
    contextFiles: roots(contextFiles),
  }));
}

/** Full raw turn prefix, including system/current/duplicate/filtered records. */
export function rawPromptSourceDigest(records: readonly unknown[]): string {
  const hash = createHash('sha256');
  for (const record of records) hash.update(stablePromptJson(record)).update('\n');
  return hash.digest('hex');
}
