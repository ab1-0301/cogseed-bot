import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as paths from '../../../../../src/main/paths';
import { runRuntimeExecutionLoop } from '../../../../../src/main/features/cogseed_runtime/kernel/execution-loop';
import { createRuntimeToolRunner } from '../../../../../src/main/features/cogseed_runtime/kernel/tools/runner';
import { createRuntimeHostToolClient } from '../../../../../src/main/features/cogseed_runtime/kernel/tools/host-tools';
import { DEFAULT_RUNTIME_TOOL_POLICY } from '../../../../../src/main/features/cogseed_runtime/kernel/config';
import { restorePromptEpoch } from '../../../../../src/main/features/cogseed_runtime/kernel/prompt-epoch';
import { promptScopeHash } from '../../../../../src/main/features/cogseed_runtime/kernel/prompt-checkpoint';
import { getRuntimeToolCatalog } from '../../../../../src/main/features/cogseed_runtime/kernel/tools/catalog';
import type { NativeRuntimeTurnRecord } from '../../../../../src/main/features/cogseed_runtime/kernel/session-store';
import type { RuntimeKernelRequest, RuntimeKernelEvent } from '../../../../../src/main/features/cogseed_runtime/kernel/types';
import type { RuntimeResultStep } from '../../../../../src/main/features/cogseed_runtime/kernel/tools/runner';
vi.mock('../../../../../src/main/features/cogseed_runtime/kernel/metrics-store', () => ({ appendRuntimeRoundMetric: async () => {}, appendRuntimeToolMetric: async () => {} }));
vi.mock('../../../../../src/main/features/kstar/step-comparison', () => ({ appendStepComparison: async () => {} }));
const request: RuntimeKernelRequest = { userId: 'fixture', requestId: 'req-lifecycle', runtimeSessionId: 'mruntime-lifecycle', task: 'read fixture', context: [], attachments: [], readOnlyRoots: [], writableRoots: [], toolPolicy: DEFAULT_RUNTIME_TOOL_POLICY, capabilities: [], executionKind: 'cogseed-native', allowedSkillIds: [], skillVersionPins: [] };
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'a3-loop-')); vi.spyOn(paths, 'cogseedRuntimeRoot').mockReturnValue(root); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });
async function collect(stream: AsyncIterable<RuntimeKernelEvent>) { const events: RuntimeKernelEvent[] = []; for await (const event of stream) events.push(event); return events; }
const catalog = getRuntimeToolCatalog().filter(t => t.kind === 'result');
describe('result read loop lifecycle', () => {
 it('keeps reads serial, bypasses mutating intent and classifies a deadline as known read failure', async () => {
  let round = 0, active = 0, peak = 0; const starts: number[] = [];
  const beginModelStep = vi.fn();
  const events = await collect(runRuntimeExecutionLoop(request, {
   contextAssembler: () => ({ textSections: [], fileRefs: [], diagnostics: { inputContextCount: 0, inputAttachmentCount: 0, truncated: false } }), memoryProvider: () => '', requireIntentBarrier: true,
   toolTimeoutMs: 20, maxToolRounds: 2, toolRunner: { catalog, beginModelStep, async run(_name, input) {
    starts.push(Number(input.cursor)); active++; peak = Math.max(peak, active);
    if (input.cursor === 99) return new Promise(() => {});
    await new Promise(resolve => setTimeout(resolve, 2)); active--; return { content: 'bounded read' };
   } },
   modelAdapter: { async *stream() { if (round++ === 0) { for (const cursor of [0, 1, 99]) yield { type: 'tool_call', call: { id: String(cursor), name: 'tool_result_read_chunk', arguments: { ref: 'fixture', cursor } } }; } else yield { type: 'delta', text: 'done' }; yield { type: 'done' }; } },
  }));
  expect(starts).toEqual([0, 1, 99]); expect(peak).toBe(1); expect(beginModelStep).toHaveBeenCalledTimes(1);
  const timeout = events.find(e => e.text?.includes('E_RUNTIME_TOOL_TIMEOUT'));
  expect(timeout).toBeDefined(); expect(timeout?.metadata?.execution).toBeUndefined();
  expect(events.at(-1)?.type).toBe('result');
 });
 it('applies the existing deadline to a missing internal host reply without leaking source text', async () => {
  const frames: any[] = []; const host = createRuntimeHostToolClient(frame => frames.push(frame));
  const ref = 'call_connector_tool.' + 'a'.repeat(64);
  const runner = createRuntimeToolRunner({ userId: request.userId, requestId: request.requestId, runtimeSessionId: request.runtimeSessionId, allowedRoots: [], toolPolicy: request.toolPolicy, hostToolClient: host });
  let round = 0;
  const events = await collect(runRuntimeExecutionLoop(request, {
   contextAssembler: () => ({ textSections: [], fileRefs: [], diagnostics: { inputContextCount: 0, inputAttachmentCount: 0, truncated: false } }), memoryProvider: () => '',
   toolTimeoutMs: 15, maxToolRounds: 2, requireIntentBarrier: true, toolRunner: runner,
   modelAdapter: { async *stream(input) { expect(input.tools.some(t => t.name === 'runtime_result_source_authorize')).toBe(false); if (round++ === 0) yield { type: 'tool_call', call: { id: 'bridge', name: 'tool_result_read_chunk', arguments: { ref, cursor: 0 } } }; else yield { type: 'delta', text: 'done' }; yield { type: 'done' }; } },
  }, { priorRecords: [{ type: 'turn', request_id: 'req-earlier', role: 'tool', content: 'opaque receipt', created_at: 'fixed', prompt_scope_hash: promptScopeHash(request), tool: { name: 'call_connector_tool', input: { connector_id: 'fixture', tool_name: 'lookup', arguments: {} }, result: { content: 'opaque receipt', persistedOutput: { ref, path: '/untrusted', size: 10, sourceVersion: 'b'.repeat(64), sourceStatus: 'unknown' } } } }] }));
  expect(frames[0]).toMatchObject({ name: 'runtime_result_source_authorize', request_id: request.requestId, runtime_session_id: request.runtimeSessionId, input: { ref } });
  const result = events.find(e => e.type === 'tool_result');
  expect(result?.text).toContain('E_RUNTIME_TOOL_TIMEOUT'); expect(result?.metadata?.execution).toBeUndefined();
  expect(events.at(-1)?.type).toBe('result');
 });
 it('persists a proven control before the next model call only when pruning changes visible text', async () => {
  const rows: NativeRuntimeTurnRecord[] = []; const epochs: number[] = []; let modelRound = 0;
  const steps: RuntimeResultStep[] = [];
  const events = await collect(runRuntimeExecutionLoop(request, {
   contextAssembler: () => ({ textSections: [], fileRefs: [], diagnostics: { inputContextCount: 0, inputAttachmentCount: 0, truncated: false } }), memoryProvider: () => '', maxToolRounds: 4,
   toolHistoryBudget: { maxChars: 500, headChars: 60, tailChars: 60, keepRecent: 1 },
   toolRunner: { catalog, beginModelStep: s => steps.push(s), run: async () => ({ content: 'fixture '.repeat(400) }) },
   modelAdapter: { async *stream() { epochs.push(restorePromptEpoch(rows).epoch); if (modelRound++ < 3) yield { type: 'tool_call', call: { id: String(modelRound), name: 'tool_result_read_chunk', arguments: { ref: 'fixture', cursor: modelRound } } }; else yield { type: 'delta', text: 'done' }; yield { type: 'done' }; } },
  }, { onRecord: async (role, content, tool, draft) => { const row: NativeRuntimeTurnRecord = { type: 'turn', request_id: request.requestId, role, content, created_at: 'fixed', prompt_scope_hash: promptScopeHash(request), ...(tool ? { tool } : {}), ...(draft?.projectionControl ? { projection_control: draft.projectionControl } : {}) }; rows.push(row); return row; } }));
  expect(events.at(-1)?.type).toBe('result'); expect(epochs).toEqual([0, 0, 1, 2]);
  expect(rows.filter(r => r.projection_control).every(r => r.role === 'system' && r.content === '')).toBe(true);
  expect(steps.map(s => s.epoch)).toEqual([0, 0, 1]);
  expect(restorePromptEpoch(rows)).toMatchObject({ epoch: 2, invalid: false });
 });
 it('stops before another model request when the projection control cannot be appended', async () => {
  let rounds = 0;
  await expect(collect(runRuntimeExecutionLoop(request, {
   contextAssembler: () => ({ textSections: [], fileRefs: [], diagnostics: { inputContextCount: 0, inputAttachmentCount: 0, truncated: false } }), memoryProvider: () => '', maxToolRounds: 3,
   toolHistoryBudget: { maxChars: 100, headChars: 5, tailChars: 5, keepRecent: 0 },
   toolRunner: { catalog, async run() { return { content: 'fixture'.repeat(400) }; } },
   modelAdapter: { async *stream() { rounds++; yield { type: 'tool_call', call: { id: 'one', name: 'tool_result_read_chunk', arguments: { ref: 'fixture', cursor: 0 } } }; yield { type: 'done' }; } },
  }, { onRecord: async (_role, _content, _tool, draft) => { if (draft?.projectionControl) throw new Error('fixture append failed'); } }))).rejects.toThrow('fixture append failed');
  expect(rounds).toBe(1);
 });
});
