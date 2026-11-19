import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authorizeRuntimeResultSource } from '../../../../src/main/features/cogseed_backend/result-source-authorization';
import * as sessions from '../../../../src/main/features/cogseed_runtime/kernel/session-store';
import { promptScopeHash } from '../../../../src/main/features/cogseed_runtime/kernel/prompt-checkpoint';
import type { RuntimeKernelRequest } from '../../../../src/main/features/cogseed_runtime/kernel/types';
import type { NativeRuntimeTurnRecord } from '../../../../src/main/features/cogseed_runtime/kernel/session-store';
const state = vi.hoisted(() => ({ visible: true, desktop: true, native: true }));
vi.mock('../../../../src/main/features/connectors/tools-adapter', () => ({ resolveVisibleConnectors: async () => state.visible ? [{ instance: { id: 'fixture-connector' }, tools: [{ name: 'lookup' }] }] : [] }));
vi.mock('../../../../src/main/features/connectors/manager', () => ({ listInstances: () => state.desktop ? [{ id: 'fixture-connector' }] : [] }));
vi.mock('../../../../src/main/features/connectors/catalog', () => ({ findCatalogEntry: () => undefined }));
vi.mock('../../../../src/main/features/cogseed_backend/connector-store', () => ({ readCogSeedConnectorSourceMetadata: async () => ({ status: state.native ? 'connected' : 'disconnected', enabledSubtools: ['lookup'], toolsCache: [{ name: 'lookup' }] }) }));
const ref = 'call_connector_tool.' + 'a'.repeat(64);
const request: RuntimeKernelRequest = { userId: 'fixture', requestId: 'req-fixture', runtimeSessionId: 'mruntime-fixture', task: '', context: [], attachments: [], readOnlyRoots: ['/tmp/allowed'], writableRoots: [], toolPolicy: { fileRead: 'explicit_roots', fileWrite: 'none', shell: 'none', skillRun: 'none', network: 'none', connectors: 'enabled' }, capabilities: [], executionKind: 'cogseed-native', allowedSkillIds: [], skillVersionPins: [] };
function origin(name = 'call_connector_tool', input: Record<string, unknown> = { connector_id: 'fixture-connector', tool_name: 'lookup', arguments: {} }): NativeRuntimeTurnRecord {
 return { type: 'turn', role: 'tool', request_id: 'req-earlier', content: 'not authority', created_at: 'now', prompt_scope_hash: promptScopeHash(request), tool: { name, input, result: { content: '', persistedOutput: { ref, path: '/ignored', size: 1, sourceVersion: 'b'.repeat(64), sourceStatus: 'complete' } } } };
}
let rows: NativeRuntimeTurnRecord[];
beforeEach(() => { vi.restoreAllMocks(); state.visible = state.desktop = state.native = true; rows = [origin()]; vi.spyOn(sessions, 'readNativeRuntimeSession').mockImplementation(async () => ({ header: {} as never, records: rows })); });
describe('host authoritative result source', () => {
 it('uses bound identity and original structured receipts, never prose or provider path', async () => {
  expect(await authorizeRuntimeResultSource('other', request, ref)).toBeNull();
  expect(await authorizeRuntimeResultSource('fixture', request, ref)).toMatchObject({ sourceStatus: 'complete' });
  rows = [{ ...origin(), tool: undefined, content: ref }];
  expect(await authorizeRuntimeResultSource('fixture', request, ref)).toBeNull();
 });
 it('rechecks desktop visibility every read at the same scope and prevents native fallback', async () => {
  expect(await authorizeRuntimeResultSource('fixture', request, ref)).not.toBeNull();
  state.visible = false;
  expect(await authorizeRuntimeResultSource('fixture', request, ref)).toBeNull();
  state.desktop = false;
  expect(await authorizeRuntimeResultSource('fixture', { ...request, agentId: 'worker' }, ref)).toBeNull();
  expect(await authorizeRuntimeResultSource('fixture', request, ref)).not.toBeNull();
  state.native = false;
  expect(await authorizeRuntimeResultSource('fixture', request, ref)).toBeNull();
 });
 it('enforces the owning native capability scope without accepting it from model fields', async () => {
  state.visible = state.desktop = false;
  const scope = { userId: 'fixture', allowedConnectorIds: ['fixture-connector'], allowedConnectorTools: { 'fixture-connector': ['lookup'] } };
  expect(await authorizeRuntimeResultSource('fixture', request, ref, scope)).not.toBeNull();
  for (const denied of [{ ...scope, userId: 'other' }, { ...scope, allowedConnectorIds: [] }, { ...scope, allowedConnectorTools: { 'fixture-connector': [] } }]) {
   expect(await authorizeRuntimeResultSource('fixture', request, ref, denied)).toBeNull();
  }
 });
 it('conservatively combines all same-ref flags and permissions', async () => {
  const unknown = origin(); unknown.tool!.result.persistedOutput!.sourceStatus = 'unknown'; unknown.tool!.result.isError = true;
  const incomplete = origin(); incomplete.tool!.result.persistedOutput!.sourceStatus = 'incomplete'; incomplete.tool!.result.execution = { outcome: 'unknown', reasonCode: 'runtime_tool_timeout' };
  rows.push(unknown, incomplete);
  expect(await authorizeRuntimeResultSource('fixture', request, ref)).toMatchObject({ sourceStatus: 'incomplete', sourceIsError: true, sourceUnconfirmed: true });
  rows.push(origin('unrecognized_host_tool'));
  expect(await authorizeRuntimeResultSource('fixture', request, ref)).toBeNull();
 });
 it('checks exact current file roots and refuses unproven shell/skill scopes', async () => {
  rows = [origin('read_file', { path: '/tmp/allowed/source.txt' })];
  expect(await authorizeRuntimeResultSource('fixture', request, ref)).not.toBeNull();
  expect(await authorizeRuntimeResultSource('fixture', { ...request, readOnlyRoots: [] }, ref)).toBeNull();
  for (const name of ['bash', 'run_skill']) { rows = [origin(name)]; expect(await authorizeRuntimeResultSource('fixture', request, ref)).toBeNull(); }
 });
 it('recursively traces retrieval descendants and denies governed cognition and cycles', async () => {
  const childRef = 'tool_result_read_chunk.' + 'c'.repeat(64);
  const child = origin('tool_result_read_chunk', { ref, cursor: 0 }); child.tool!.result.persistedOutput!.ref = childRef;
  child.tool!.result.retrieval = { ref, sourceVersion: 'b'.repeat(64), epoch: 0, readKey: 'opaque', kind: 'chunk', sourceStatus: 'complete', sourceIsError: false, sourceUnconfirmed: false };
  rows.push(child);
  expect(await authorizeRuntimeResultSource('fixture', request, childRef)).not.toBeNull();
  for (const name of ['cognition_ontology_query', 'ontology_task_query', 'search_ability_assets', 'ontology_graph_read']) { rows[0] = origin(name); expect(await authorizeRuntimeResultSource('fixture', request, childRef)).toBeNull(); }
  child.tool!.result.retrieval!.ref = childRef; rows = [child];
  expect(await authorizeRuntimeResultSource('fixture', request, childRef)).toBeNull();
 });
});
