import { buildProjectionControl, restorePromptEpoch, hasNewProjectionLoss, type ProjectionControl, type ProjectionLoss } from './prompt-epoch';
import { promptScopeHash } from './prompt-checkpoint';
import type { NativeRuntimeTurnRecord } from './session-store';
import type { RuntimeResultEvidence } from './tools/runner';
import { isToolExecutionUnconfirmed, unconfirmedToolCancellationResult } from '../../tool-execution-contract';
import { createHiddenMetadataFilter, stripHiddenMetadata } from '../../../util/hidden-metadata';
import { assembleRuntimePrompt, type AssembledRuntimeContext } from './prompt-assembler';
import { DEFAULT_RUNTIME_KERNEL_CONFIG } from './config';
import { assembleRuntimeContextForPrompt } from './context/importer';
import { loadRuntimeMemorySummary } from './memory/injector';
import type { RuntimeModelAdapter, RuntimeModelToolCall, RuntimeModelUsage } from './model-adapter';
import type { RuntimeToolRunner } from './tools/runner';
import type { RuntimeToolResult } from './tools/file-tools';
import type { RuntimeKernelEvent, RuntimeKernelRequest } from './types';
import { isRuntimeAborted } from './cancellation';
import { getRuntimeOpenAIToolCatalog } from './tools/catalog';
import { PROMPT_PREFIX_DIGEST_VERSION, promptPrefixDigest } from '../../../util/prompt-prefix';
import { createTranscriptGate } from './transcript-gate';
import { parseTextToolCalls } from './text-tool-calls';
import { KSTAR_FORECAST_TOOL, parseKstarForecastEnvelope, type KstarForecastEnvelope } from './kstar-forecast';
import { appendRuntimeRoundMetric, appendRuntimeToolMetric } from './metrics-store';
import { cleanupConflict } from './execution-isolation';
import { preparePriorTranscript, freezePriorTranscript } from './prompt-projection-store';
import {
  admitToolBatch, createFailureWindow, decideRetry, observeFailureWindow,
  type FailureWindowDecision, type RetryCategory,
} from '../../../util/execution-policy';
import { createLogger } from '../../../logger';
import { toolExceptionContent } from '../../../util/tool-failure-identity';
import {
  isPossibleStatusPlaceholderPrefix,
  isStatusPlaceholderText,
  type ExecutionTiming,
} from '../../../util/execution-timing';
import {
  createPredictionEnvelopeFilter,
  type ForecastParseResult,
  type PredictionEnvelopeFilter,
} from '../../kstar/prediction-envelope';

const log = createLogger('cogseed-runtime:execution-loop');

export interface RuntimeExecutionLoopDeps {
  modelAdapter: RuntimeModelAdapter;
  toolRunner: RuntimeToolRunner;
  maxToolRounds: number;
  /** Optional cap on actually executed tool calls (not rounds). */
  maxToolCalls?: number;
  /** Independent read-only calls in one assistant step run in this pool. */
  maxParallelToolCalls?: number;
  /** Outer deadline for one tool call; 0 disables it. */
  toolTimeoutMs?: number;
  /** Max gap between model stream events; 0 disables it. */
  streamIdleTimeoutMs?: number;
  /** Retries for a model round that produced no text and no tool call. */
  maxModelRetries?: number;
  /** In-turn tool-history budget. Past `maxChars`, the oldest results are excerpted. */
  toolHistoryBudget?: { maxChars: number; headChars: number; tailChars: number; keepRecent: number };
  maxPromptContextChars?: number;
  maxMemoryInjectionChars?: number;
  contextAssembler?: (request: RuntimeKernelRequest) => Promise<AssembledRuntimeContext> | AssembledRuntimeContext;
  memoryProvider?: (request: RuntimeKernelRequest) => Promise<string | undefined> | string | undefined;
  memoryExtractor?: (input: { request: RuntimeKernelRequest; finalText: string }) => Promise<void> | void;
  /** 行动前预测快照；host 决定落盘位置。预测永不阻塞执行。 */
  forecastSink?: (input: { request: RuntimeKernelRequest; envelope: KstarForecastEnvelope; frozenAt: string }) => Promise<void> | void;
  /** Local per-process timing. Only ids/counts/durations are recorded. */
  timing?: ExecutionTiming;
  /**
   * Pre-action durability barrier. Called before every mutating tool call; it
   * must resolve only after a durable intent record exists. When it rejects,
   * the tool does not run. On the joint-v1 route a missing barrier fails
   * closed for mutating tools — the event stream alone is not proof that the
   * host persisted anything before the action started (KACC-02).
   */
  intentBarrier?: (input: {
    request: RuntimeKernelRequest;
    call: RuntimeModelToolCall;
    sequence: number;
  }) => Promise<void> | void;
  /** Require pre-action durability independently of historical prediction. */
  requireIntentBarrier?: boolean;
  /** Historical direct-injection harness only. Production native factories
   * use kstar_forecast and action snapshots, never this textual protocol. */
  prediction?: {
    enabled: boolean;
    executionRef?: string;
    onForecast?: (result: ForecastParseResult, meta: { round: number; executionRef?: string }) => Promise<void> | void;
  };
}

export interface RuntimeExecutionLoopOptions {
  signal?: AbortSignal | null;
  priorRecords?: import('./session-store').NativeRuntimeTurnRecord[];
  /** Deprecated: partial raw history cannot prove a frozen prefix. Ignored. */
  priorRecordOffset?: number;
  onRecord?: (role: 'user' | 'assistant' | 'tool' | 'system', content: string, tool?: NativeRuntimeTurnRecord['tool'], draft?: { projectionControl?: ProjectionControl }) => Promise<NativeRuntimeTurnRecord | void> | NativeRuntimeTurnRecord | void;
}

function eventBase(request: RuntimeKernelRequest): Pick<RuntimeKernelEvent, 'requestId' | 'runtimeSessionId'> {
  return { requestId: request.requestId, runtimeSessionId: request.runtimeSessionId };
}

const MODEL_STREAM_IDLE = Symbol('model-stream-idle');

/** A model that stops emitting events must not own the turn. Races one
 * `iterator.next()` against the configured idle gap; a late rejection after
 * the timeout is observed here so it cannot become an unhandled rejection. */
async function nextModelEvent<T>(
  iterator: AsyncIterator<T>,
  timeoutMs: number,
  signal?: AbortSignal | null,
): Promise<IteratorResult<T> | typeof MODEL_STREAM_IDLE> {
  const pending = iterator.next();
  pending.catch(() => {});
  let timer: NodeJS.Timeout | null = null;
  const idle = new Promise<typeof MODEL_STREAM_IDLE>((resolve) => {
    if (timeoutMs <= 0) return;
    timer = setTimeout(() => resolve(MODEL_STREAM_IDLE), timeoutMs);
    timer.unref?.();
  });
  let onAbort: (() => void) | undefined;
  const cancelled = new Promise<IteratorResult<T>>(resolve => {
    onAbort = () => resolve({ done: true, value: undefined });
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([pending, idle, cancelled]);
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/**
 * Earlier-turn records are replayed into every follow-up prompt. The full text
 * is already on disk (or re-fetchable), so only a bounded head is carried
 * forward. The most recent records keep more detail because they are the
 * model's working set; older ones are reduced to a pointer. Rendering stays
 * deterministic per record, so the transcript prefix is append-only and a
 * provider prefix cache can still reuse it.
 */
const PRIOR_RECENT_RECORDS = 6;
const PRIOR_RECENT_TOOL_CHARS = 1_600;
const PRIOR_OLD_TOOL_CHARS = 300;
const PRIOR_RECENT_ASSISTANT_CHARS = 4_000;
const PRIOR_OLD_ASSISTANT_CHARS = 1_200;
const PRIOR_RECENT_USER_CHARS = 2_000;
const PRIOR_OLD_USER_CHARS = 800;
const PRIOR_TRANSCRIPT_MAX_CHARS = 120_000;
const PRIOR_CATALOG_TOOLS = new Set(['list_connector_tools', 'list_skills', 'search_files']);

function truncatePrior(text: string, limit: number, label: string): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n[… ${label} truncated: ${text.length - limit} more chars; the full record remains in the session store …]`;
}

function compactPriorRecord(
  row: { role: string; content: string; tool?: { name: string } },
  recent: boolean,
): string | null {
  if (row.role === 'system') return null; // the current system prompt already applies
  if (row.role !== 'tool' || !row.tool) {
    if (row.role === 'assistant') return truncatePrior(row.content, recent ? PRIOR_RECENT_ASSISTANT_CHARS : PRIOR_OLD_ASSISTANT_CHARS, 'earlier assistant reply');
    if (row.role === 'user') return truncatePrior(row.content, recent ? PRIOR_RECENT_USER_CHARS : PRIOR_OLD_USER_CHARS, 'earlier user message');
    return row.content;
  }
  const limit = PRIOR_CATALOG_TOOLS.has(row.tool.name)
    ? 300
    : recent ? PRIOR_RECENT_TOOL_CHARS : PRIOR_OLD_TOOL_CHARS;
  if (row.content.length <= limit) return row.content;
  return `${row.content.slice(0, limit)}\n[earlier result truncated: ${row.content.length - limit} more chars. Files written earlier are on disk; read a range or call the tool again only if you need the detail.]`;
}

/** One-line correction status derived from durable tool evidence, not prose. */
function describeCorrectionState(records: readonly { role: string; content: string; tool?: { result?: RuntimeToolResult } }[]): string {
  let line = 'not started';
  for (const row of records) {
    const evidence = row.tool?.result?.correction;
    if (!evidence) continue;
    if (evidence.state === 'applied') {
      const corrected = /corrected_path:\s*(\S+)/.exec(row.tool?.result?.content || '')?.[1];
      line = corrected ? `applied (corrected_path: ${corrected})` : 'applied';
    } else if (evidence.state === 'needs_confirmation' && !line.startsWith('applied')) {
      line = 'pending user confirmation';
    } else if (evidence.state === 'scanned' && line === 'not started') {
      line = 'scanned, not applied';
    } else if (evidence.state === 'blocked' && line === 'not started') {
      line = 'blocked; re-scan before writing';
    }
  }
  return line;
}

/** Large payload fields are summarized, never replayed verbatim: a write_file
 * body would otherwise double the prompt for no new information. */
const LARGE_ARG_KEYS: ReadonlySet<string> = new Set([
  'content', 'text', 'body', 'old_string', 'new_string', 'patch',
]);

function summarizeToolInput(input: Record<string, unknown> | undefined, maxChars: number): string {
  const summary: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input ?? {})) {
    if (typeof value === 'string' && LARGE_ARG_KEYS.has(key)) { summary[key] = `<${value.length} chars>`; continue; }
    if (typeof value === 'string' && value.length > 120) { summary[key] = `${value.slice(0, 120)}…(${value.length})`; continue; }
    if (Array.isArray(value)) { summary[key] = `<${value.length} items>`; continue; }
    summary[key] = value;
  }
  const raw = JSON.stringify(summary);
  return raw.length > maxChars ? `${raw.slice(0, maxChars)}…` : raw;
}

/**
 * Keep the assistant's own call next to its result. Without it the model sees
 * outputs whose arguments it cannot inspect, so it re-derives or re-runs the
 * same call. Arguments are bounded: a `write_file` payload can be larger than
 * the result it produces.
 */
function renderToolCall(call: RuntimeModelToolCall): string {
  return `<runtime-tool-call id="${call.id}" name="${call.name}">${summarizeToolInput(call.arguments, 800)}</runtime-tool-call>`;
}

function renderToolResult(call: RuntimeModelToolCall, result: RuntimeToolResult): string {
  return [
    renderToolCall(call),
    `<runtime-tool-result id="${call.id}" name="${call.name}" status="${result.isError ? 'error' : 'ok'}">`,
    result.content,
    `</runtime-tool-result>`,
  ].join('\n');
}

interface ToolHistoryEntry {
  text: string;
  /** Set once, then reused: a stable pruned string keeps the prompt prefix stable. */
  pruned?: string;
  rawIndex?: number;
}

/**
 * Bound the in-turn tool history that every remaining round re-sends. The
 * oldest results lose their middle (head + tail + a fixed marker), the most
 * recent `keepRecent` stay intact because they are the model's working set.
 *
 * This mirrors the replay-safe pruner pattern used by mature runtimes:
 * prune once, keep the pruned bytes byte-stable, and never prune a call pair
 * whose result arrived in this same step. Unlike a newest-wins rewrite, a
 * second pass over the same entry is a no-op, so provider prefix caching is
 * invalidated at most once per prune event, not once per round.
 */
function pruneToolHistory(
  entries: readonly ToolHistoryEntry[],
  budget: { maxChars: number; headChars: number; tailChars: number; keepRecent: number },
): string[] {
  const rendered = entries.map((entry) => entry.pruned ?? entry.text);
  if (budget.maxChars <= 0) return rendered;
  let total = rendered.reduce((sum, text) => sum + text.length, 0);
  const protectedFrom = Math.max(0, entries.length - Math.max(0, budget.keepRecent));
  for (let index = 0; index < protectedFrom && total > budget.maxChars; index += 1) {
    const entry = entries[index];
    if (entry.pruned) continue;
    const kept = budget.headChars + budget.tailChars;
    if (entry.text.length <= kept + 64) continue;
    const omitted = entry.text.length - kept;
    const marker = `\n\n[... tool result middle pruned: ${omitted} chars ...]\n\n`;
    entry.pruned = `${entry.text.slice(0, budget.headChars)}${marker}${entry.text.slice(entry.text.length - budget.tailChars)}`;
    total -= entry.text.length - entry.pruned.length;
    rendered[index] = entry.pruned;
  }
  return rendered;
}

/**
 * Tools that only read state. Everything else — file writes, shell, skill
 * scripts, connector calls, delegation, approval round-trips — is a barrier:
 * it may mutate the workspace or the outside world, so it never shares a
 * batch with a call whose result could depend on it.
 */
const PARALLEL_SAFE_TOOLS: ReadonlySet<string> = new Set([
  'stat_file',
  'read_file',
  'search_files',
  'grep_files',
  'list_connector_tools',
  'search_mate_kb',
  'read_mate_kb',
  'ontology_graph_read',
  'office_read',
  'browser_snapshot',
  'cogseed_tasks',
]);

export function isParallelSafeRuntimeTool(name: string): boolean {
  return PARALLEL_SAFE_TOOLS.has(name);
}

/** Read-only effects and parallel scheduling are deliberately separate. Result
 * reads share a serial token ledger but never acquire mutation intent/unknown. */
export function isReadOnlyRuntimeTool(name: string): boolean {
  return isParallelSafeRuntimeTool(name) || name === 'tool_result_search' || name === 'tool_result_read_chunk';
}

/** Run a bounded pool, preserving input order in the returned array. */
async function runBounded<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      results[index] = await run(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

export async function* runRuntimeExecutionLoop(
  request: RuntimeKernelRequest,
  deps: RuntimeExecutionLoopDeps,
  options: RuntimeExecutionLoopOptions = {},
): AsyncGenerator<RuntimeKernelEvent, void, unknown> {
  const rawRows = [...(options.priorRecords ?? [])];
  const evidenceRows: NativeRuntimeTurnRecord[] = [];
  let epochState = restorePromptEpoch(rawRows);
  const scopeHash = promptScopeHash(request);
  const record: NonNullable<RuntimeExecutionLoopOptions['onRecord']> = async (role, content, tool, draft) => {
    const stamped = await options.onRecord?.(role, content, tool, draft);
    if (stamped) {
      rawRows.push(stamped);
      if (stamped.tool) evidenceRows.push(stamped);
    }
    return stamped;
  };
  const advanceEpoch = async (reason: string, losses: readonly ProjectionLoss[]) => {
    if (!options.onRecord && !deps.toolRunner.beginModelStep) return; // historical mock compatibility
    if (!options.onRecord) throw new Error('E_RESULT_EPOCH_PERSIST_REQUIRED');
    const control = buildProjectionControl(rawRows, epochState, { reason, scopeHash, losses });
    const stamped = await record('system', '', undefined, { projectionControl: control });
    if (!stamped && deps.toolRunner.beginModelStep) throw new Error('E_RESULT_EPOCH_PERSIST_REQUIRED');
    epochState = { epoch: control.epoch, losses: control.losses, scopeHash, invalid: false };
  };
  const pruneHistory = async (entries: readonly ToolHistoryEntry[], budget: { maxChars: number; headChars: number; tailChars: number; keepRecent: number }) => {
    const before = entries.map(entry => entry.pruned);
    const rendered = pruneToolHistory(entries, budget);
    const changed = entries.filter((entry, index) => entry.pruned !== before[index]);
    if (changed.length) await advanceEpoch('prune', changed.flatMap(entry => entry.rawIndex !== undefined
      ? [{ rawIndex: entry.rawIndex, retainedChars: budget.headChars + budget.tailChars }] : []));
    return rendered;
  };
  const signal = options.signal ?? null;
  if (isRuntimeAborted(signal)) {
    yield { type: 'cancelled', ...eventBase(request), metadata: { code: 'aborted' } };
    return;
  }

  const contextStartedAt = performance.now();
  const timing = deps.timing;
  timing?.mark('received');
  const assembledContext = deps.contextAssembler
    ? await deps.contextAssembler(request)
    : await assembleRuntimeContextForPrompt(request, {
      maxPromptContextChars: deps.maxPromptContextChars ?? DEFAULT_RUNTIME_KERNEL_CONFIG.maxPromptContextChars,
    });
  const contextMs = Math.round(performance.now() - contextStartedAt);
  const memoryStartedAt = performance.now();
  timing?.mark('context_assembled');
  const memorySummary = deps.memoryProvider
    ? await deps.memoryProvider(request)
    : await loadRuntimeMemorySummary(request.userId, {
      agentId: request.agentId,
      maxChars: deps.maxMemoryInjectionChars ?? DEFAULT_RUNTIME_KERNEL_CONFIG.maxMemoryInjectionChars,
    });
  const memoryMs = Math.round(performance.now() - memoryStartedAt);
  timing?.mark('memory_loaded');
  const prompt = assembleRuntimePrompt({
    request,
    context: assembledContext,
    memorySummary,
    ...(deps.prediction?.enabled ? { forecastProtocol: true } : {}),
  });
  timing?.mark('prompt_assembled');
  await record('system', prompt.system);
  await record('user', request.task);

  // All consumers use the same current-authority projection, including tool
  // restoration and summaries. Derived frozen bytes never bypass raw proof.
  const preparedPrior = await preparePriorTranscript(request, options.priorRecords ?? []);
  yield { type: 'started', ...eventBase(request), metadata: { contextMs, memoryMs, knowledgeMs: 0, ...(preparedPrior.resetReason ? {
    code: 'checkpoint_reset', reason: preparedPrior.resetReason, reasons: preparedPrior.resetReasons,
    omittedRecords: preparedPrior.omittedCount,
  } : {}) } };
  const priorRecords = preparedPrior.records;
  evidenceRows.unshift(...priorRecords);
  const contextRecords = priorRecords;
  const writtenPaths = [...new Set(priorRecords.filter(row => row.tool?.name === 'write_file' && !row.tool.result.isError)
    .map(row => row.tool?.input.path).filter((value): value is string => typeof value === 'string'))];
  const correctionInputs = new Set<string>();
  const { renderedRecords } = await freezePriorTranscript(preparedPrior, (row, index, records) => {
    const recent = index >= records.length - PRIOR_RECENT_RECORDS;
    const exactInput = row.tool?.name.startsWith('transcript_glossary_') ? JSON.stringify(row.tool.input) : '';
    const includeInput = exactInput && !correctionInputs.has(exactInput);
    if (exactInput) correctionInputs.add(exactInput);
    const content = compactPriorRecord(row, recent);
    if (content === null) return null;
    const needsCallLine = recent && Boolean(row.tool) && !content.trimStart().startsWith('<runtime-tool-call');
    const callLine = needsCallLine && row.tool
      ? `[assistant] tool_call ${row.tool.name} ${summarizeToolInput(row.tool.input, 240)}` : '';
    return [callLine, `[${row.role}] ${content}${includeInput ? '\nExact correction input: ' + exactInput : ''}`]
      .filter(Boolean).join('\n');
  });
  // Hard cap only after per-record compaction: dropping the oldest records is
  // the last resort because it changes the cached prefix.
  let omitted = 0;
  let transcriptChars = renderedRecords.reduce((sum, text) => sum + text.length, 0);
  while (transcriptChars > PRIOR_TRANSCRIPT_MAX_CHARS && renderedRecords.length > PRIOR_RECENT_RECORDS) {
    const removed = renderedRecords.shift();
    transcriptChars -= removed?.length ?? 0;
    omitted += 1;
  }
  const priorLosses: ProjectionLoss[] = [];
  for (let index = 0; index < priorRecords.length; index++) {
    const row = priorRecords[index];
    if (!row.tool?.result.retrieval) continue;
    const rendered = index < omitted ? '' : (renderedRecords[index - omitted] ?? '');
    if (rendered.includes(row.content)) continue;
    const label = `[${row.role}] `;
    const start = rendered.indexOf(label);
    const body = start < 0 ? '' : rendered.slice(start + label.length);
    let retainedChars = 0;
    while (retainedChars < row.content.length && body[retainedChars] === row.content[retainedChars]) retainedChars++;
    priorLosses.push({ rawIndex: preparedPrior.rawIndices[index], retainedChars });
  }
  const reset = epochState.invalid ? 'source_changed'
    : epochState.scopeHash && epochState.scopeHash !== scopeHash ? 'scope_changed'
    : !epochState.scopeHash && preparedPrior.resetReasons.includes('scope_changed') ? 'scope_changed'
    : preparedPrior.resetReasons.find(reason => reason === 'source_changed' || reason === 'renderer_changed');
  if (reset || hasNewProjectionLoss(epochState, priorLosses)) await advanceEpoch(reset ?? 'legacy_projection_loss', priorLosses);
  const transcriptText = renderedRecords.join('\n');
  const deliveredPaths = [...new Set([...writtenPaths, ...[...transcriptText.matchAll(/written path="([^"]+)"/g)].map(match => match[1])])];
  const transcript = renderedRecords.length ? [
    '## Previous execution in this same Agent session',
    'Resume from the exact results below. Completed correction and existing deliverables remain valid for the same source. Do not fetch the source, scan again, reread unchanged skills or create another minutes version just to acknowledge confirmation. Ask only unresolved questions. User changes to the source require a fresh scan.',
    ...(omitted ? [`[… ${omitted} earlier records omitted; their files remain on disk and the session state below carries the durable outcome …]`] : []),
    ...renderedRecords,
  ].join('\n\n') : '';
  const lastAssistant = [...priorRecords].reverse().find((row) => row.role === 'assistant' && row.content.trim())
    ?? (() => {
      const match = [...transcriptText.matchAll(/\[assistant\] ([^\n]+)/g)].pop();
      return match ? { content: match[1] } as { content: string } : undefined;
    })();
  // Everything in this block can change between turns, so it sits AFTER the
  // append-only transcript and before the new request: the cached prefix stays
  // stable while the model still sees the current durable state up front.
  const sessionState = priorRecords.length ? [
    '## Session state',
    `- Written deliverables: ${deliveredPaths.length ? JSON.stringify(deliveredPaths.slice(0, 20)) : 'none'}`,
    `- Transcript correction: ${describeCorrectionState(contextRecords)}`,
    deliveredPaths.length
      ? '- Deliverable policy: reuse these exact paths; no file discovery is needed.'
      : '- Deliverable policy: no deliverable yet; write the requested files directly with write_file (it creates parent directories), and do not probe for files that do not exist yet.',
    ...(lastAssistant ? [`- Last assistant reply: ${truncatePrior(lastAssistant.content, 600, 'last reply')}`] : []),
  ].join('\n') : '';
  const checkpointNote = preparedPrior.omittedCount > 0
    ? '## History scope reset\nSome earlier tool results and derived replies cannot be replayed under current permissions. The original history is retained. Do not infer earlier completion or approval from omitted content. Revalidate only currently authorized inputs, or ask for the missing context.' : '';
  const userMessage = priorRecords.length || checkpointNote ? [
    transcript,
    sessionState,
    checkpointNote,
    '## Current request',
    prompt.user,
  ].filter(Boolean).join('\n\n') : prompt.user;
  let message = userMessage;
  // Providers are stateless. Keep every result from this invocation, rather
  // than alternating between the transcript and subsequent file lookups.
  // This is bounded by maxToolRounds and the tool runner's result caps; it
  // never imports another actor's conversation or replays earlier sessions.
  const toolHistory: ToolHistoryEntry[] = [];
  const historyBudget = deps.toolHistoryBudget ?? {
    maxChars: DEFAULT_RUNTIME_KERNEL_CONFIG.maxToolHistoryChars,
    headChars: DEFAULT_RUNTIME_KERNEL_CONFIG.toolHistoryHeadChars,
    tailChars: DEFAULT_RUNTIME_KERNEL_CONFIG.toolHistoryTailChars,
    keepRecent: DEFAULT_RUNTIME_KERNEL_CONFIG.toolHistoryKeepRecent,
  };
  const transcriptGate = createTranscriptGate(request);
  for (const row of priorRecords) {
    if (row.tool) transcriptGate.restore(row.tool.name, row.tool.input, row.tool.result);
  }
  // A reasoning model can spend a whole round thinking and return no content
  // and no tool call. Completing on that leaves the user with no reply at all.
  let emptyRetried = false;
  let firstDispatchMarked = false;
  let firstUsefulOutputMarked = false;
  let firstVisibleTextMarked = false;
  let firstProgressOutputMarked = false;
  let firstActionMarked = false;
  // Wall-clock instant the last tool finished, used to measure the gap until
  // the next model dispatch (tool idle time).
  let lastToolFinishedAt: number | null = null;
  const failureWindow = createFailureWindow();
  let failureTrip: FailureWindowDecision & { tripped: true } | null = null;
  const noteToolResult = (call: RuntimeModelToolCall, result: RuntimeToolResult): void => {
    const decision = observeFailureWindow(failureWindow, {
      tool: call.name, input: call.arguments, workingDir: request.workingDir,
      isError: result.isError === true, content: result.content,
    });
    if (decision.tripped) failureTrip = decision;
  };
  const budgets = [deps.maxToolCalls, request.maxToolCalls].filter((value): value is number => value !== undefined);
  const toolCallBudget = budgets.length ? Math.min(...budgets) : undefined;
  let executedToolCalls = 0;
  let intentSequence = 0;
  let wrappingUp = false;
  // Independent reads in one assistant step run in a bounded pool; a call
  // that can mutate state is a barrier. Results, history and emitted events
  // stay in model order, so replay and the tool-receipt gates are unchanged.
  // Before this, a step with four independent reads paid four round-trips
  // serially — the dominant tool-side cost in measured meeting-agent turns.
  const maxParallel = deps.maxParallelToolCalls ?? DEFAULT_RUNTIME_KERNEL_CONFIG.maxParallelToolCalls;
  const toolTimeoutMs = deps.toolTimeoutMs ?? DEFAULT_RUNTIME_KERNEL_CONFIG.toolTimeoutMs;
  const timeoutResult = (call: RuntimeModelToolCall): RuntimeToolResult => ({
    content: `[E_RUNTIME_TOOL_TIMEOUT] ${call.name} exceeded the ${Math.round(toolTimeoutMs / 1000)}s per-call deadline. The result is unavailable; do not automatically repeat an action with unconfirmed side effects.`,
    isError: true,
    ...(!isReadOnlyRuntimeTool(call.name) ? { execution: { outcome: 'unknown' as const, reasonCode: 'runtime_tool_timeout' as const } } : {}),
  });
  // Actual in-flight tool count, shared by the sequential and pooled paths.
  // The pool's configured size is an upper bound, not an observation.
  let inFlightTools = 0;
  // Monotonic per-run intent sequence; the barrier writes it durably before
  // the action starts.
  const runToolCall = async (
    call: RuntimeModelToolCall,
    round: number,
  ): Promise<RuntimeToolResult> => {
    if (timing && !firstActionMarked) {
      timing.mark('first_action');
      firstActionMarked = true;
    }
    inFlightTools += 1;
    const concurrentAtStart = inFlightTools;
    const startedAt = Date.now();
    const record = async (result: RuntimeToolResult): Promise<RuntimeToolResult> => {
      timing?.recordToolCall({
        durationMs: Date.now() - startedAt,
        isError: result.isError === true,
        concurrent: concurrentAtStart,
      });
      await appendRuntimeToolMetric(request.userId, {
        kind: 'tool',
        request_id: request.requestId,
        runtime_session_id: request.runtimeSessionId,
        ...(request.traceId ? { trace_id: request.traceId } : {}),
        round,
        name: call.name,
        tool_ms: Date.now() - startedAt,
        is_error: result.isError === true,
        created_at: new Date().toISOString(),
      });
      return result;
    };
    const controller = new AbortController();
    const forwardAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', forwardAbort, { once: true });
    }
    let timedOut = false;
    let handedOff = false;
    const cancellationResult = (): RuntimeToolResult => handedOff && !isReadOnlyRuntimeTool(call.name)
      ? unconfirmedToolCancellationResult()
      : { content: '[E_RUNTIME_TOOL_CANCELLED] The task was cancelled; this call is incomplete.', isError: true };
    let onToolAbort: (() => void) | undefined;
    let timer: NodeJS.Timeout | null = null;
    try {
      if (controller.signal.aborted) return await record(cancellationResult());
      executedToolCalls += 1;
      // Handoff is not a provider dispatch ACK. Until the runner supplies an
      // authoritative result, cancellation of a mutating attempt is unknown.
      handedOff = true;
      const running = deps.toolRunner.run(call.name, call.arguments, { signal: controller.signal });
      // A tool that ignores the abort signal must not own the turn: race the
      // real call against the deadline so the loop always moves on. The
      // abandoned call keeps its own lifecycle and its late failure is
      // observed here rather than surfacing as an unhandled rejection.
      running.catch(() => {});
      const deadline = new Promise<never>((_, reject) => {
        if (toolTimeoutMs <= 0) return;
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
          reject(new Error('tool deadline exceeded'));
        }, toolTimeoutMs);
      });
      const cancelled = new Promise<RuntimeToolResult>(resolve => {
        onToolAbort = () => resolve(cancellationResult());
        if (controller.signal.aborted) onToolAbort();
        else controller.signal.addEventListener('abort', onToolAbort, { once: true });
      });
      const result = await Promise.race([running, deadline, cancelled]);
      return await record(timedOut ? timeoutResult(call) : result);
    } catch (error) {
      if (timedOut) return await record(timeoutResult(call));
      if (controller.signal.aborted) return await record(cancellationResult());
      return await record({
        content: toolExceptionContent(error, call.name),
        isError: true,
      });
    } finally {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', forwardAbort);
      if (onToolAbort) controller.signal.removeEventListener('abort', onToolAbort);
      inFlightTools -= 1;
      lastToolFinishedAt = Date.now();
    }
  };
  const intentRefusal = (call: RuntimeModelToolCall, reason: string): RuntimeToolResult => ({
    content: `[E_KSTAR_INTENT_BARRIER] ${call.name} was not executed: ${reason}`,
    isError: true,
  });
  // Set when an abort was accepted while waiting for the durable intent. The
  // tool must not start afterwards (recheck R-02), and the loop must end as
  // cancelled instead of issuing more calls.
  let cancelledDuringBarrier = false;
  const awaitBarrierWithDeadline = async (pending: Promise<unknown>): Promise<void> => {
    let timer: NodeJS.Timeout | null = null;
    let onAbort: (() => void) | undefined;
    const cancelled = new Promise<never>((_, reject) => {
      onAbort = () => reject(new Error('intent barrier cancelled'));
      if (signal?.aborted) onAbort();
      else signal?.addEventListener('abort', onAbort, { once: true });
    });
    const deadline = new Promise<never>((_, reject) => {
      if (toolTimeoutMs <= 0) return;
      timer = setTimeout(() => reject(new Error('intent barrier deadline exceeded')), toolTimeoutMs);
      timer.unref?.();
    });
    try {
      await Promise.race([pending, deadline, cancelled]);
    } finally {
      if (timer) clearTimeout(timer);
      if (onAbort) signal?.removeEventListener('abort', onAbort);
    }
  };
  const runWithIntentBarrier = async (
    call: RuntimeModelToolCall,
    round: number,
  ): Promise<RuntimeToolResult> => {
    if (isRuntimeAborted(signal)) {
      cancelledDuringBarrier = true;
      return intentRefusal(call, 'the run was cancelled before this action started');
    }
    if (isReadOnlyRuntimeTool(call.name)) return await runToolCall(call, round);
    // WP1/D02: a workspace with an orphan whose cleanup is unproven must fail
    // fast for conflicting mutations, not race the orphan.
    let conflict;
    try {
      conflict = await cleanupConflict(request.userId,
        request.workingDir || request.writableRoots[0] || request.readOnlyRoots[0]);
    } catch {
      return { content: '[E_RUNTIME_ISOLATION_UNAVAILABLE] Cleanup state could not be verified; this action was not executed.', isError: true };
    }
    if (conflict) {
      return {
        content: `[E_EXECUTION_CLEANUP_PENDING] ${call.name} was not executed: a previous ${conflict.executionId} in this workspace still has ${conflict.cleanup} cleanup (${conflict.reason}). Confirm it is stopped before writing again.`,
        isError: true,
      };
    }
    if (isRuntimeAborted(signal)) {
      cancelledDuringBarrier = true;
      return intentRefusal(call, 'the run was cancelled before this action started');
    }
    if (!deps.intentBarrier) {
      if (deps.requireIntentBarrier || deps.prediction?.enabled) {
        return intentRefusal(call, 'no durable intent barrier is available for a mutating action on this route');
      }
    } else {
      intentSequence += 1;
      try {
        // The per-call deadline covers the barrier wait as well: a hung
        // durability write must not own the turn.
        const pendingBarrier = Promise.resolve(
          deps.intentBarrier({ request, call, sequence: intentSequence }),
        );
        pendingBarrier.catch(() => {});
        await awaitBarrierWithDeadline(pendingBarrier);
      } catch (error) {
        if (isRuntimeAborted(signal)) {
          cancelledDuringBarrier = true;
          return intentRefusal(call, 'the run was cancelled while recording intent');
        }
        return intentRefusal(call, error instanceof Error ? error.message : String(error));
      }
    }
    // An accepted cancel wins over an intent that just became durable: do not
    // start the side effect, even if the tool would ignore the abort signal.
    if (isRuntimeAborted(signal)) {
      cancelledDuringBarrier = true;
      return intentRefusal(call, 'the run was cancelled before this action started');
    }
    return await runToolCall(call, round);
  };


  // A confirmation continuation has exact host-owned source and candidates.
  // Apply that snapshot before asking the model to plan again. The host tool
  // still requires the scoped human token; prose cannot grant approval.
  const pending = new Map<string, NonNullable<import('./session-store').NativeRuntimeTurnRecord['tool']>>();
  for (const row of priorRecords) {
    const tool = row.tool;
    if (!tool?.result.correction) continue;
    const key = JSON.stringify([tool.result.correction.docId, tool.result.correction.sourceHash]);
    if (tool.result.correction.state === 'needs_confirmation') pending.set(key, tool);
    if (tool.result.correction.state === 'applied') pending.delete(key);
  }
  // Set when the host still holds undecided items after replaying the user's
  // decision. The Agent then reads the human reply and asks about what is
  // left, instead of the host repeating the same blocked notice verbatim.
  let awaitingConfirmation: string | undefined;
  for (const tool of pending.values()) {
    const call = { id: `resume-correction-${toolHistory.length}`, name: 'transcript_glossary_apply', arguments: tool.input };
    yield { type: 'tool_call', ...eventBase(request), metadata: { id: call.id, name: call.name, arguments: call.arguments } };
    const pre = transcriptGate.before(call.name, call.arguments);
    const result = pre ?? (toolCallBudget !== undefined && executedToolCalls >= toolCallBudget
      ? { content: '[E_TOOL_CALL_BUDGET] This continuation was not executed: the run budget is exhausted.', isError: true }
      : await runWithIntentBarrier(call, 0));
    if (toolCallBudget !== undefined && executedToolCalls >= toolCallBudget) wrappingUp = true;
    if (isRuntimeAborted(signal)) {
      yield { type: 'cancelled', ...eventBase(request), metadata: { code: 'aborted' } };
      return;
    }
    noteToolResult(call, result);
    transcriptGate.after(call.name, call.arguments, result);
    const rendered = renderToolResult(call, result);
    const stamped = await record('tool', rendered, { name: call.name, input: call.arguments, result });
    toolHistory.push({ text: rendered, ...(stamped ? { rawIndex: rawRows.length - 1 } : {}) });
    yield { type: 'tool_result', ...eventBase(request), text: result.content, metadata: { id: call.id, name: call.name, isError: !!result.isError, ...(result.execution ? { execution: result.execution } : {}) } };
    if (result.isError && /^\[(?:E_RUNTIME_ISOLATION_UNAVAILABLE|E_EXECUTION_CLEANUP_PENDING|E_RUNTIME_CLEANUP_PENDING)\]/.test(result.content)) {
      yield { type: 'error', ...eventBase(request), error: result.content, metadata: { code: 'execution_cleanup_pending' } };
      return;
    }
    if (isToolExecutionUnconfirmed(result.execution)) {
      yield { type: 'error', ...eventBase(request),
        error: 'The correction action outcome is unconfirmed; inspect its receipt before repeating it.',
        metadata: { code: 'tool_execution_unconfirmed', incomplete: true, tool: call.name } };
      return;
    }
    if (result.correction?.state === 'needs_confirmation') {
      awaitingConfirmation = result.correction.confirmationItems?.length
        ? result.correction.confirmationItems.map(item => `- 「${item.wrong}」 → 「${item.correct}」 (${item.count})\n  ${item.context}`).join('\n')
        : result.content;
      continue;
    }
    if (result.correction?.state === 'blocked') {
      yield { type: 'error', ...eventBase(request), error: result.correction.confirmationItems?.length
        ? result.correction.confirmationItems.map(item => `- 「${item.wrong}」 → 「${item.correct}」 (${item.count})\n  ${item.context}`).join('\n')
        : result.content,
        metadata: { code: 'transcript_correction_incomplete' } };
      return;
    }
  }
  const awaitingNote = awaitingConfirmation ? [
    'Some correction items are still undecided: the user\'s latest message did not settle them in a form the host can apply.',
    'Read that message. Where the user stated the right form of a term as a lasting rule, you may record it with transcript_glossary_upsert.',
    'You cannot approve card items yourself, and must not call transcript_glossary_apply again in this turn or write minutes.',
    'End your turn with a short reply in the user\'s language: acknowledge what they said, then ask only about the undecided items.',
    'If their intent is clear, quote back the exact reply that encodes it, naming each item, for example 「ok 不改，其他都改」, and ask them to send exactly that or tick the card. A bare 「确认」 no longer approves anything here.',
  ].join(' ') : '';
  if (toolHistory.length) message = [userMessage, '## Resumed correction results', ...await pruneHistory(toolHistory, historyBudget),
    awaitingNote || 'Continue from these results. If a result names corrected_path, the corrected transcript is already saved there: read that file when needed and never rewrite it. Otherwise persist the exact corrected text returned above; do not reconstruct replacements with shell substitutions. Do not scan or apply the same corrected source again. Missing optional meeting metadata can remain unknown; do not search unrelated files to fill it.'].join('\n\n');
  if (wrappingUp) message += '\n\n## Tool budget exhausted\nDo not call tools. Summarise completed and remaining work in under 1200 tokens. Completion remains unverified.';
  for (let round = 0; round <= deps.maxToolRounds + 1; round += 1) {
    if (isRuntimeAborted(signal)) {
      yield { type: 'cancelled', ...eventBase(request), metadata: { code: 'aborted' } };
      return;
    }
    const modelErrorMetadata = (code: string | undefined) => wrappingUp
      ? { code: 'tool_call_limit', incomplete: true, reason: code ?? 'wrapup_error' }
      : { code };
    let finalText = '';
    let visibleText = '';
    let commitUsefulOutput: (() => void) | undefined;
    let commitAnswerOutput: (() => void) | undefined;
    let commitProgressOutput: (() => void) | undefined;
    const textFilter = createHiddenMetadataFilter();
    // The prediction block is only meaningful in the first model round: a
    // prediction written after actions have run is not a prediction.
    const predictionFilter: PredictionEnvelopeFilter | null = deps.prediction?.enabled
      ? createPredictionEnvelopeFilter({ enabled: true })
      : null;
    const toolCalls: RuntimeModelToolCall[] = [];
    const forecastCalls: RuntimeModelToolCall[] = [];
    // joint-v1: a tool call may be emitted mid-stream, but the action it starts
    // must not be announced before the round's prediction is frozen and
    // recorded. Buffer those events until the forecast flush.
    const deferredToolCallEvents: RuntimeKernelEvent[] = [];

    if (round > 0 && lastToolFinishedAt !== null) {
      timing?.recordToolGap(Date.now() - lastToolFinishedAt);
      lastToolFinishedAt = null;
    }
    const streamIdleTimeoutMs = deps.streamIdleTimeoutMs ?? DEFAULT_RUNTIME_KERNEL_CONFIG.streamIdleTimeoutMs;
    const maxModelRetries = deps.maxModelRetries ?? DEFAULT_RUNTIME_KERNEL_CONFIG.maxModelRetries;
    let modelAttempt = 0;
    let streamFinished = false;
    while (!streamFinished) {
      // FK-18: `first_dispatch` is the start of the model invocation itself.
      // Marking it on the first delta conflated provider thinking with app
      // preparation, and a tool-only round never marked it at all.
      if (!firstDispatchMarked) {
        timing?.mark('first_dispatch');
        firstDispatchMarked = true;
      }
      // Each attempt owns an AbortController: a retry must abort the abandoned
      // request instead of leaving it streaming into the next attempt.
      const roundStartedAt = Date.now();
      const roundUsage: RuntimeModelUsage = {};
      const attemptController = new AbortController();
      const attemptSignal = signal
        ? AbortSignal.any([signal, attemptController.signal])
        : attemptController.signal;
      const requestTools = wrappingUp ? [] : getRuntimeOpenAIToolCatalog(deps.toolRunner.catalog);
      // Capture this attempt's actual definitions before stream() can yield or
      // the live catalog can drift. This does not change request/cache fields.
      const prefixDigest = promptPrefixDigest({ systemRules: prompt.system, toolCatalog: requestTools });
      const iterator = deps.modelAdapter.stream({
        userId: request.userId,
        requestId: request.requestId,
        runtimeSessionId: request.runtimeSessionId,
        message,
        systemPrompt: prompt.system,
        modelProfile: request.modelProfile,
        workingDir: request.workingDir,
        readOnlyRoots: request.readOnlyRoots,
        tools: requestTools,
        ...(wrappingUp ? { maxOutputTokens: 1200 } : {}),
      }, { signal: attemptSignal })[Symbol.asyncIterator]();
      let interrupted = false;
      let attemptCompleted = false;
      let retryCategory: RetryCategory = 'network';
      const retryable = (): boolean => !wrappingUp && finalText === '' && toolCalls.length === 0 && forecastCalls.length === 0 && modelAttempt < maxModelRetries;
      try {
        for (;;) {
          const next = await nextModelEvent(iterator, streamIdleTimeoutMs, signal);
          if (next === MODEL_STREAM_IDLE) {
            if (isRuntimeAborted(signal)) {
              yield { type: 'cancelled', ...eventBase(request), metadata: { code: 'aborted' } };
              void iterator.return?.().catch(() => {});
              return;
            }
            if (!retryable()) {
              yield {
                type: 'error',
                ...eventBase(request),
                error: `model stream produced no event for ${streamIdleTimeoutMs}ms`,
                metadata: modelErrorMetadata('model_stream_idle'),
              };
              void iterator.return?.().catch(() => {});
              return;
            }
            interrupted = true;
            attemptController.abort();
            void iterator.return?.().catch(() => {});
            break;
          }
          if (isRuntimeAborted(signal)) {
            attemptController.abort();
            yield { type: 'cancelled', ...eventBase(request), metadata: { code: 'aborted' } };
            return;
          }
          if (next.done) { attemptCompleted = true; break; }
          const modelEvent = next.value;
          if (modelEvent.type === 'done') { attemptCompleted = true; break; }
          if (isRuntimeAborted(signal)) {
            yield { type: 'cancelled', ...eventBase(request), metadata: { code: 'aborted' } };
            void iterator.return?.().catch(() => {});
            return;
          }
          if (modelEvent.type === 'delta') {
            // The machine block is stripped before it can reach the visible
            // reply, the durable transcript or the turn's final text.
            const chunkText = predictionFilter ? predictionFilter.push(modelEvent.text) : modelEvent.text;
            finalText += chunkText;
            // An unverified "minutes are ready" must not leak through streaming.
            const visible = textFilter.push(chunkText);
            if (!wrappingUp && !transcriptGate.closed() && visible) {
              visibleText += visible;
              if (timing && visible.trim()) {
                if (!firstVisibleTextMarked) {
                  timing.mark('first_visible_text');
                  firstVisibleTextMarked = true;
                }
                if (!firstProgressOutputMarked && !commitProgressOutput) {
                  commitProgressOutput = timing.captureMark('first_progress_output');
                }
                // A streamed preamble can be followed by tools much later.
                // Capture now, classify after the entire round is known. No
                // model/classifier call or display delay is introduced.
                if (!firstUsefulOutputMarked && !commitUsefulOutput
                  && !isPossibleStatusPlaceholderPrefix(visibleText.slice(0, 64))) {
                  commitUsefulOutput = timing.captureMark('first_useful_output');
                  commitAnswerOutput = timing.captureMark('first_answer_output');
                }
              }
              yield { type: 'model_delta', ...eventBase(request), text: visible };
            }
          } else if (modelEvent.type === 'tool_call') {
            // Forecasts are metadata, never executable tools or visible tool events.
            if (modelEvent.call.name === KSTAR_FORECAST_TOOL) {
              forecastCalls.push(modelEvent.call);
            } else {
              toolCalls.push(modelEvent.call);
              const toolCallEvent: RuntimeKernelEvent = {
                type: 'tool_call',
                ...eventBase(request),
                metadata: { id: modelEvent.call.id, name: modelEvent.call.name, arguments: modelEvent.call.arguments },
              };
              if (predictionFilter) deferredToolCallEvents.push(toolCallEvent);
              else if (!wrappingUp) yield toolCallEvent;
            }
          } else if (modelEvent.type === 'usage') {
            const usage = modelEvent.usage;
            if (usage.inputTokens !== undefined) roundUsage.inputTokens = usage.inputTokens;
            if (usage.outputTokens !== undefined) roundUsage.outputTokens = usage.outputTokens;
            if (usage.totalTokens !== undefined) roundUsage.totalTokens = usage.totalTokens;
            if (usage.cacheReadTokens !== undefined) roundUsage.cacheReadTokens = usage.cacheReadTokens;
            if (usage.cacheWriteTokens !== undefined) roundUsage.cacheWriteTokens = usage.cacheWriteTokens;
          } else if (modelEvent.type === 'error') {
            if (modelEvent.code === 'cancelled' || isRuntimeAborted(signal)) {
              yield { type: 'cancelled', ...eventBase(request), metadata: { code: 'aborted' } };
              return;
            }
            retryCategory = modelEvent.code === 'provider_auth' ? 'auth'
              : modelEvent.code === 'provider_rate_limit' ? 'rate_limit'
              : modelEvent.code === 'provider_server_error' ? 'server'
              : modelEvent.code === 'provider_network' ? 'network'
              : modelEvent.code === 'cancelled' ? 'cancelled'
              : 'other';
            if (retryable()) {
              interrupted = true;
              attemptController.abort();
              void iterator.return?.().catch(() => {});
              break;
            }
            yield { type: 'error', ...eventBase(request), error: modelEvent.message, metadata: modelErrorMetadata(modelEvent.code) };
            void iterator.return?.().catch(() => {});
            return;
          }
        }
      } catch (error) {
        if (isRuntimeAborted(signal)) {
          yield { type: 'cancelled', ...eventBase(request), metadata: { code: 'aborted' } };
          return;
        }
        if (!retryable()) {
          yield {
            type: 'error',
            ...eventBase(request),
            error: error instanceof Error ? error.message : String(error),
            metadata: modelErrorMetadata('model_stream_error'),
          };
          return;
        }
        interrupted = true;
        attemptController.abort();
      } finally {
        if (!attemptCompleted) attemptController.abort();
        void iterator.return?.().catch(() => {});
        timing?.recordModelRound({
          durationMs: Date.now() - roundStartedAt,
          retry: modelAttempt > 0,
          usage: roundUsage,
        });
        await appendRuntimeRoundMetric(request.userId, {
          kind: 'round',
          usage_schema_version: 2,
          request_id: request.requestId,
          runtime_session_id: request.runtimeSessionId,
          ...(request.traceId ? { trace_id: request.traceId } : {}),
          round,
          prompt_chars: prompt.system.length + message.length,
          tool_calls: toolCalls.length,
          model_ms: Date.now() - roundStartedAt,
          prompt_prefix_digest: prefixDigest,
          prompt_prefix_digest_version: PROMPT_PREFIX_DIGEST_VERSION,
          model_attempts: 1,
          attempt: modelAttempt,
          phase: wrappingUp ? 'wrapup' : 'execution',
          ...(roundUsage.inputTokens !== undefined ? { input_tokens: roundUsage.inputTokens } : {}),
          ...(roundUsage.outputTokens !== undefined ? { output_tokens: roundUsage.outputTokens } : {}),
          ...(roundUsage.totalTokens !== undefined ? { total_tokens: roundUsage.totalTokens } : {}),
          ...(roundUsage.cacheReadTokens !== undefined ? { cache_read_tokens: roundUsage.cacheReadTokens } : {}),
          ...(roundUsage.cacheWriteTokens !== undefined ? { cache_write_tokens: roundUsage.cacheWriteTokens } : {}),
          ...(request.agentId ? { agent_id: request.agentId } : {}),
          created_at: new Date().toISOString(),
        });
      }
      if (!interrupted) {
        streamFinished = true;
        break;
      }
      modelAttempt += 1;
      if (modelAttempt > maxModelRetries) {
        yield {
          type: 'error',
          ...eventBase(request),
          error: `model stream did not recover after ${maxModelRetries} retries`,
          metadata: modelErrorMetadata('model_stream_idle'),
        };
        return;
      }
      // Shared retry policy: classification, bounded backoff and provider
      // Retry-After live in util/execution-policy, not in this loop.
      const category: RetryCategory = retryCategory;
      const decision = decideRetry({
        category,
        attempt: modelAttempt - 1,
        visibleOutput: finalText.trim().length > 0,
        effectStarted: toolCalls.length > 0,
      });
      if (decision.action === 'stop') {
        yield { type: 'error', ...eventBase(request), error: decision.code, metadata: { code: decision.code } };
        return;
      }
      await pause(decision.delayMs);
    }
    if (predictionFilter) {
      const flushed = predictionFilter.finish();
      // Safe prose the filter held back belongs to the visible reply.
      if (flushed.visible) finalText += flushed.visible;
      const result: ForecastParseResult = flushed.status === 'accepted' && round > 0
        ? { status: 'invalid', code: 'late_forecast' }
        : {
          status: flushed.status,
          ...(flushed.forecast ? { forecast: flushed.forecast } : {}),
          ...(flushed.code ? { code: flushed.code } : {}),
        };
      // Absence/invalidity is reported, never repaired by another model round.
      if (result.status === 'accepted' || result.status === 'invalid') {
        yield {
          type: 'forecast',
          ...eventBase(request),
          metadata: {
            status: result.status,
            ...(result.code ? { code: result.code } : {}),
            ...(result.forecast ? { forecast: result.forecast } : {}),
            round,
            ...(deps.prediction?.executionRef ? { executionRef: deps.prediction.executionRef } : {}),
          },
        };
      }
      try {
        await deps.prediction?.onForecast?.(result, {
          round,
          ...(deps.prediction?.executionRef ? { executionRef: deps.prediction.executionRef } : {}),
        });
      } catch (error) {
        log.warn('forecast delivery failed', { round, error: (error as Error)?.message });
      }
      // Only now may the round's actions be announced.
      for (const event of deferredToolCallEvents) yield event;
    }

    finalText = stripHiddenMetadata(finalText);
    if (isRuntimeAborted(signal)) {
      yield { type: 'cancelled', ...eventBase(request), metadata: { code: 'aborted' } };
      return;
    }
    if (wrappingUp) {
      const reply = !toolCalls.length && !forecastCalls.length ? finalText.trim() : '';
      if (reply) await record('assistant', reply);
      if (isRuntimeAborted(signal)) {
        yield { type: 'cancelled', ...eventBase(request), metadata: { code: 'aborted' } };
        return;
      }
      yield { type: 'error', ...eventBase(request),
        error: 'Tool-call budget exhausted; task completion has not been established.',
        metadata: { code: 'tool_call_limit', incomplete: true,
          ...(reply ? { reply } : {}),
          ...(toolCalls.length || forecastCalls.length ? { reason: 'wrapup_tool_call_disallowed' } : {}) } };
      return;
    }
    if (!toolCalls.length) {
      const recovered = parseTextToolCalls(finalText, new Set(deps.toolRunner.catalog.map((entry) => entry.name)), `text-call-${round}`);
      if (recovered) {
        for (const call of recovered) {
          if (call.name === KSTAR_FORECAST_TOOL) { forecastCalls.push(call); continue; }
          toolCalls.push(call);
          yield { type: 'tool_call', ...eventBase(request), metadata: { id: call.id, name: call.name, arguments: call.arguments } };
        }
        finalText = '';
      }
    }
    if (toolCalls.length || forecastCalls.length) {
      const evidence: RuntimeResultEvidence[] = [];
      const restoredReads: NonNullable<RuntimeToolResult['retrieval']>[] = [];
      for (const row of evidenceRows) {
        const result = row.tool?.result;
        if (!result) continue;
        const receipt = result.persistedOutput;
        if (receipt) evidence.push({ ref: receipt.ref, ...(receipt.sourceVersion ? { sourceVersion: receipt.sourceVersion } : {}),
          sourceStatus: receipt.sourceStatus ?? 'unknown', sourceIsError: result.isError === true,
          sourceUnconfirmed: isToolExecutionUnconfirmed(result.execution) });
        if (result.retrieval) {
          evidence.push(result.retrieval);
          restoredReads.push(result.retrieval);
        }
      }
      deps.toolRunner.beginModelStep?.({ epoch: epochState.epoch, evidence, restoredReads });
    }
    let forecastHandled = false;
    for (const call of forecastCalls) {
      forecastHandled = true;
      const parsed = parseKstarForecastEnvelope(call.arguments);
      let result: RuntimeToolResult;
      if (parsed.ok) {
        try {
          await deps.forecastSink?.({ request, envelope: parsed.envelope, frozenAt: new Date().toISOString() });
          result = { content: `Forecast recorded for ${parsed.envelope.actions.length} action(s). Continue with the planned work.` };
        } catch {
          // 预测是学习信号，不是执行门：落盘失败只回灌一句，不阻断任务。
          result = { content: 'Forecast was not recorded; continue with the planned work.' };
        }
      } else {
        result = { content: `[E_KSTAR_FORECAST_INVALID] ${'reason' in parsed ? parsed.reason : 'invalid forecast'}. Fix the envelope and call the tool again, or continue without a forecast.`, isError: true };
      }
      const rendered = renderToolResult(call, result);
      toolHistory.push({ text: rendered });
      const stamped = await record('tool', rendered, { name: call.name, input: call.arguments, result });
      if (stamped && toolHistory.at(-1)?.text === rendered) toolHistory[toolHistory.length - 1].rawIndex = rawRows.length - 1;
      yield {
        type: 'kstar_forecast',
        ...eventBase(request),
        metadata: { id: call.id, actionCount: parsed.ok ? parsed.envelope.actions.length : 0, ok: parsed.ok },
      };
    }
    if (!toolCalls.length && forecastHandled) {
      // Prose in a forecast round is progress. A forecast never closes work,
      // including on the last permitted round.
      if (commitProgressOutput && !firstProgressOutputMarked) {
        commitProgressOutput();
        firstProgressOutputMarked = true;
      }
      if (isRuntimeAborted(signal)) {
        yield { type: 'cancelled', ...eventBase(request), metadata: { code: 'aborted' } };
        return;
      }
      if (round >= deps.maxToolRounds) {
        const error = 'runtime exceeded max tool rounds';
        await record('assistant', error);
        yield { type: 'error', ...eventBase(request), error,
          metadata: { code: 'max_tool_rounds', maxToolRounds: deps.maxToolRounds } };
        return;
      }
      message = [
        message,
        '## KSTAR forecast',
        ...await pruneHistory(toolHistory, historyBudget),
        'Continue with the planned actions or give the final answer.',
      ].join('\n\n');
      continue;
    }
    if (!toolCalls.length && !finalText.trim()) {
      if (!wrappingUp && !emptyRetried && round < deps.maxToolRounds) {
        emptyRetried = true;
        message = `${message}\n\nYour previous response was empty. Reply now with the next tool call, or with the final answer for the user. Keep reasoning short and write long documents with write_file.`;
        continue;
      }
      yield { type: 'error', ...eventBase(request), error: 'The model returned an empty response twice.', metadata: { code: 'empty_model_response' } };
      return;
    }
    if (toolCalls.length && commitProgressOutput && !firstProgressOutputMarked) {
      commitProgressOutput();
      firstProgressOutputMarked = true;
    }
    if (!toolCalls.length) {
      if (transcriptGate.closed() && awaitingConfirmation) {
        if (finalText.trim()) await record('assistant', finalText);
        yield { type: 'error', ...eventBase(request), error: awaitingConfirmation,
          metadata: { code: 'transcript_confirmation_required',
            ...(finalText.trim() ? { reply: finalText.trim().slice(0, 4000) } : {}) } };
        return;
      }
      if (transcriptGate.closed()) {
        yield { type: 'error', ...eventBase(request), error: 'Transcript correction is incomplete. Resolve correction errors or pending confirmation before generating minutes.', metadata: { code: 'transcript_correction_incomplete' } };
        return;
      }
      await record('assistant', finalText);
      // Only a non-placeholder terminal reply qualifies as answer text.
      // This metric is structural, not a factual correctness claim: business
      // acceptance remains the host gate's job. Tool-round prose is progress.
      if (timing && !firstUsefulOutputMarked && !isStatusPlaceholderText(finalText)) {
        if (!firstVisibleTextMarked) timing.mark('first_visible_text');
        (commitUsefulOutput ?? timing.captureMark('first_useful_output'))();
        (commitAnswerOutput ?? timing.captureMark('first_answer_output'))();
        firstUsefulOutputMarked = true;
      } else if (commitProgressOutput && !firstProgressOutputMarked) {
        commitProgressOutput();
        firstProgressOutputMarked = true;
      }
      if (isRuntimeAborted(signal)) {
        yield { type: 'cancelled', ...eventBase(request), metadata: { code: 'aborted' } };
        return;
      }
      timing?.mark('completed');
      // 判断 8 / R10：收尾钩子只持久化处理引用（observation refs），模型加工走
      // 已有后台管线；失败不改变已返回的结果，也不阻挡 result 事件。
      void Promise.resolve().then(() => deps.memoryExtractor?.({ request, finalText })).catch(() => undefined);
      yield { type: 'result', ...eventBase(request), text: finalText };
      return;
    }

    if (round >= deps.maxToolRounds) {
      const error = 'runtime exceeded max tool rounds';
      await record('assistant', error);
      yield { type: 'error', ...eventBase(request), error, metadata: { code: 'max_tool_rounds', maxToolRounds: deps.maxToolRounds } };
      return;
    }

    // Emit the terminal cancellation event and stop this round when an abort was
    // accepted during the barrier.
    const flushBarrierCancellation = async (): Promise<RuntimeKernelEvent[]> => {
      if (!cancelledDuringBarrier && !isRuntimeAborted(signal)) return [];
      cancelledDuringBarrier = false;
      return [{ type: 'cancelled', ...eventBase(request), metadata: { code: 'aborted' } }];
    };
    const roundToolStatus = new Map<string, string>();
    const finalizeToolCall = async (
      call: RuntimeModelToolCall,
      result: RuntimeToolResult,
    ): Promise<{ events: RuntimeKernelEvent[]; stop: boolean }> => {
      roundToolStatus.set(call.id, result.isError ? 'error' : 'ok');
      noteToolResult(call, result);
      transcriptGate.after(call.name, call.arguments, result);
      const rendered = renderToolResult(call, result);
      toolHistory.push({ text: rendered });
      const stamped = await record('tool', rendered, { name: call.name, input: call.arguments, result });
      if (stamped && toolHistory.at(-1)?.text === rendered) toolHistory[toolHistory.length - 1].rawIndex = rawRows.length - 1;
      const events: RuntimeKernelEvent[] = [
        { type: 'tool_result', ...eventBase(request), text: result.content, metadata: { id: call.id, name: call.name, isError: !!result.isError, ...(result.execution ? { execution: result.execution } : {}) } },
      ];
      if (isToolExecutionUnconfirmed(result.execution)) {
        events.push({ type: 'error', ...eventBase(request),
          error: 'The action outcome is unconfirmed. Check external state before repeating it; do not replay automatically.',
          metadata: { code: 'tool_execution_unconfirmed', incomplete: true, tool: call.name } });
        return { events, stop: true };
      }
      if (result.isError && /^\[(?:E_RUNTIME_ISOLATION_UNAVAILABLE|E_EXECUTION_CLEANUP_PENDING|E_RUNTIME_CLEANUP_PENDING)\]/.test(result.content)) {
        events.push({ type: 'error', ...eventBase(request), error: result.content, metadata: { code: 'execution_cleanup_pending' } });
        return { events, stop: true };
      }
      if (call.name.startsWith('transcript_glossary_') && result.isError
        && result.content.startsWith('[E_RUNTIME_HOST_TOOL_SCOPE]')) {
        // A broken host binding cannot be repaired by changing transcript
        // arguments. Stop here instead of spending turns retrying private data.
        events.push({ type: 'error', ...eventBase(request), error: result.content,
          metadata: { code: 'transcript_scope_mismatch' } });
        return { events, stop: true };
      }
      if (result.correction?.state === 'blocked' || result.correction?.state === 'needs_confirmation') {
        events.push({
          type: 'error', ...eventBase(request),
          error: result.correction.confirmationItems?.length
            ? result.correction.confirmationItems.map(item => `- 「${item.wrong}」 → 「${item.correct}」 (${item.count})\n  ${item.context}`).join('\n')
            : 'Transcript correction requires resolution before minutes can be generated.',
          metadata: { code: result.correction.state === 'needs_confirmation' ? 'transcript_confirmation_required' : 'transcript_correction_incomplete' },
        });
        return { events, stop: true };
      }
      // 工具报错是可恢复输入，不是整轮致命错误：错误文本已经随 tool_result 回灌给
      // 模型（后续轮次的 toolHistory），让它自己换工具/改参数/如实说明。此前这里
      // 直接 yield error 并 return，导致任何一次工具失败都把整轮判死——真机上
      // cogseed_workflow（无 workflow 时必然报错）、路径写错、策略拒绝都因此变成
      // 「智能体未能完成本次回复，请重试」，而重试只会再撞同一面墙。
      // 终止仍由模型自身失败与 maxToolRounds 兜底（见上方与下方分支）。
      return { events, stop: false };
    };

    let cursor = 0;
    let budgetNote = '';
    const budgetSkipped = (call: RuntimeModelToolCall): RuntimeToolResult => ({
      content: `[E_TOOL_CALL_BUDGET] ${call.name} was not executed: the run's tool-call budget (${toolCallBudget}) is exhausted.`,
      isError: true,
    });
    // Only the human can settle the open card; a rescan would just reissue it.
    const preflightFor = (call: RuntimeModelToolCall): RuntimeToolResult | undefined => (
      (awaitingConfirmation && (call.name === 'transcript_glossary_scan' || call.name === 'transcript_glossary_apply')
        ? { content: '[E_TRANSCRIPT_CONFIRMATION_PENDING] The user has not decided the open items yet. Do not scan or apply now; end your turn and ask about the undecided items.', isError: true }
        : undefined)
      ?? transcriptGate.before(call.name, call.arguments)
    );
    while (cursor < toolCalls.length) {
      const call = toolCalls[cursor];
      const pre = preflightFor(call);
      if (!pre && isParallelSafeRuntimeTool(call.name)) {
        const group: RuntimeModelToolCall[] = [call];
        let next = cursor + 1;
        while (next < toolCalls.length && isParallelSafeRuntimeTool(toolCalls[next].name)) {
          group.push(toolCalls[next]);
          next += 1;
        }
        // Pre-gated proposals are excluded before allocation. Only proposals
        // that passed the local checks can be admitted; the rest get a
        // same-ID skipped receipt in place.
        const pres = group.map(item => preflightFor(item));
        const executableIndexes = group.map((_item, index) => index).filter(index => !pres[index]);
        const admission = admitToolBatch(toolCallBudget, executedToolCalls, executableIndexes.length);
        const admitted = new Set(executableIndexes.slice(0, admission.admitted));
        if (admission.skipped > 0) {
          budgetNote = 'The tool-call budget is exhausted. Do not request more tools; summarise what is complete and what remains, or ask the user.';
        }
        const admittedIndexes = group.map((_item, index) => index).filter(index => admitted.has(index));
        const results = await runBounded(admittedIndexes, maxParallel, async (index) =>
          pres[index] ?? await runWithIntentBarrier(group[index], round));
        const byIndex = new Map<number, RuntimeToolResult>();
        admittedIndexes.forEach((groupIndex, position) => byIndex.set(groupIndex, results[position]));
        let groupTerminal: RuntimeKernelEvent | undefined;
        for (let index = 0; index < group.length; index += 1) {
          const item = group[index];
          const result = pres[index]
            ?? byIndex.get(index)
            ?? (admitted.has(index) ? { content: '[E_RUNTIME_TOOL_ERROR] tool result missing', isError: true } : budgetSkipped(item));
          const outcome = await finalizeToolCall(item, result);
          for (const event of outcome.events) {
            if (event.type === 'error') groupTerminal ??= event;
            else yield event;
          }
        }
        for (const event of await flushBarrierCancellation()) { yield event; return; }
        if (groupTerminal) { yield groupTerminal; return; }
        if (failureTrip) {
          yield { type: 'error', ...eventBase(request),
            error: `tool failure guard stopped the turn after repeated ${failureTrip.code} failures`,
            metadata: { code: 'tool_failure_guard' } };
          return;
        }
        cursor = next;
        continue;
      }
      if (!pre && toolCallBudget !== undefined && executedToolCalls >= toolCallBudget) {
        budgetNote = 'The tool-call budget is exhausted. Do not request more tools; summarise what is complete and what remains, or ask the user.';
        const outcome = await finalizeToolCall(call, budgetSkipped(call));
        for (const event of outcome.events) yield event;
        if (outcome.stop) return;
        cursor += 1;
        continue;
      }
      const result = pre ?? await runWithIntentBarrier(call, round);
      const outcome = await finalizeToolCall(call, result);
      for (const event of outcome.events) if (event.type !== 'error' || !isRuntimeAborted(signal)) yield event;
      for (const event of await flushBarrierCancellation()) { yield event; return; }
      if (outcome.stop) return;
      if (failureTrip) {
        yield {
          type: 'error', ...eventBase(request),
          error: `tool failure guard stopped the turn after repeated ${failureTrip.code} failures`,
          metadata: { code: 'tool_failure_guard' },
        };
        return;
      }
      for (const event of await flushBarrierCancellation()) { yield event; return; }
      cursor += 1;
    }

    // 判断 6：每轮工具执行后与行动前冻结的预期做一次逐步比对（异步落账，
    // 学习信号失败不影响回合；无预测快照时 deltaA 记 unknown，不伪造 0）。
    if (toolCalls.length) {
      void (async () => {
        try {
          const { appendStepComparison } = await import('../../kstar/step-comparison');
          await appendStepComparison(request.userId, {
            runId: request.runtimeSessionId,
            requestId: request.requestId,
            ...(request.traceId ? { traceId: request.traceId } : {}),
            round,
            actualTools: toolCalls.map((call) => ({ name: call.name, status: roundToolStatus.get(call.id) || 'unknown' })),
          });
        } catch {
          // 学习信号不得破坏回合。
        }
      })();
    }

    message = [
      userMessage,
      '## Runtime tool results',
      ...await pruneHistory(toolHistory, historyBudget),
      awaitingNote || 'Continue from all results above. Reuse successful reads instead of fetching identical inputs again. Do not repeat an action whose approval was denied. Produce the final answer or request the next needed tool.',
    ].filter(Boolean).join('\n\n');
    if (budgetNote || (toolCallBudget !== undefined && executedToolCalls >= toolCallBudget)) {
      wrappingUp = true;
      message += '\n\n## Tool budget exhausted\nDo not call tools. Summarise completed work, exact remaining work and blocked items in under 1200 tokens. Completion remains unverified.';
    }
  }
}
