/** Host-only, local source reauthorization. Raw execution records are the
 * authority index, never Worker/model supplied origin fields or cached prose.
 * Deliberately do not cache permission decisions: toggles apply on every read.
 * B2 can reuse authorizeRuntimeResultRecord for batch history filtering.
 */
import { isGovernedCognitionResult } from '../../util/tool-result-ref';
import type { ResultReadAuthority } from '../../util/tool-result-reader';
import { isToolExecutionUnconfirmed } from '../tool-execution-contract';
import { readNativeRuntimeSession, type NativeRuntimeTurnRecord } from '../cogseed_runtime/kernel/session-store';
import type { RuntimeKernelRequest } from '../cogseed_runtime/kernel/types';
import { promptScopeHash } from '../cogseed_runtime/kernel/prompt-checkpoint';
import { normalizeRuntimePath } from '../cogseed_runtime/kernel/tools/permissions';
import { assertRuntimePathAllowed } from '../cogseed_runtime/kernel/tools/protected-paths';
import { combineResultAuthorities } from '../cogseed_runtime/kernel/tools/result-tools';
import { assertCogSeedUserId, assertCogSeedRequestId } from './paths';
import { assertCapabilityScope, canAccessConnector, canAccessConnectorTool, type CogSeedCapabilityScope } from './capability-scope';

function isControlledOrigin(name: string): boolean {
  return isGovernedCognitionResult(name) || ['ontology_task_query', 'search_ability_assets', 'ontology_graph_read'].includes(name);
}

function validIdentity(userId: string, request: RuntimeKernelRequest): boolean {
  try {
    assertCogSeedUserId(userId); assertCogSeedRequestId(request.requestId);
    return request.userId === userId && /^mruntime-[A-Za-z0-9._-]+$/.test(request.runtimeSessionId);
  } catch { return false; }
}

/** No filesystem source read until the owning raw session proves an origin. */
export async function authorizeRuntimeResultSource(userId: string, request: RuntimeKernelRequest, ref: string, scope?: CogSeedCapabilityScope): Promise<ResultReadAuthority | null> {
  if (!validIdentity(userId, request) || typeof ref !== 'string' || !/^[A-Za-z0-9_-]{1,48}\.(?:[a-f0-9]{16}|[a-f0-9]{64})$/.test(ref)) return null;
  try {
    const session = await readNativeRuntimeSession(userId, request.runtimeSessionId);
    const rows = session.records.filter((r): r is NativeRuntimeTurnRecord => r.type === 'turn');
    return await authorizeRef(userId, request, ref, rows, new Set(), scope);
  } catch { return null; }
}

async function authorizeRef(userId: string, request: RuntimeKernelRequest, ref: string, rows: readonly NativeRuntimeTurnRecord[], seen: Set<string>, scope?: CogSeedCapabilityScope): Promise<ResultReadAuthority | null> {
  if (seen.has(ref) || seen.size >= 32 || isControlledOrigin(ref.split('.')[0])) return null;
  const nextSeen = new Set(seen).add(ref);
  const origins = rows.filter(row => row.role === 'tool' && row.tool?.result.persistedOutput?.ref === ref);
  if (!origins.length) return null;
  const authorities: ResultReadAuthority[] = [];
  for (const row of origins) {
    const authority = await authorizeRecord(userId, request, row, rows, nextSeen, scope);
    if (!authority) return null; // Every origin must still be permitted.
    authorities.push(authority);
  }
  return combineResultAuthorities(authorities);
}

/** Per-record service for current source checks; no history integration here. */
export async function authorizeRuntimeResultRecord(userId: string, request: RuntimeKernelRequest, row: NativeRuntimeTurnRecord,
  rows: readonly NativeRuntimeTurnRecord[], scope?: CogSeedCapabilityScope): Promise<ResultReadAuthority | null> {
  return authorizeRecord(userId, request, row, rows, new Set(), scope);
}

async function authorizeRecord(userId: string, request: RuntimeKernelRequest, row: NativeRuntimeTurnRecord,
  rows: readonly NativeRuntimeTurnRecord[], seen: Set<string>, scope?: CogSeedCapabilityScope): Promise<ResultReadAuthority | null> {
  if (!validIdentity(userId, request) || row.role !== 'tool' || !row.tool) return null;
  const { name, input, result } = row.tool;
  if (isControlledOrigin(name)) return null;
  const receipt = result.persistedOutput;
  const own: ResultReadAuthority = {
    ...(receipt?.sourceVersion !== undefined ? { sourceVersion: receipt.sourceVersion } : {}),
    sourceStatus: receipt?.sourceStatus ?? 'unknown', sourceIsError: result.isError === true,
    sourceUnconfirmed: isToolExecutionUnconfirmed(result.execution),
  };
  if (own.sourceVersion !== undefined && !/^[a-f0-9]{64}$/.test(own.sourceVersion)) return null;
  try {
    if (name === 'tool_result_read_chunk' || name === 'tool_result_search') {
      const retrieval = result.retrieval;
      if (!retrieval || typeof input.ref !== 'string' || input.ref.trim() !== retrieval.ref) return null;
      const parent = await authorizeRef(userId, request, retrieval.ref, rows, seen, scope);
      if (!parent) return null;
      // Child bytes have their own version; state/permission follows ancestry.
      return combineResultAuthorities([own, { ...parent, sourceVersion: undefined },
        { sourceStatus: retrieval.sourceStatus, sourceIsError: retrieval.sourceIsError, sourceUnconfirmed: retrieval.sourceUnconfirmed }]);
    }
    if (['read_file', 'stat_file', 'office_read'].includes(name)) {
      if (request.toolPolicy.fileRead === 'none' || typeof input.path !== 'string') return null;
      const target = normalizeRuntimePath(input.path, [...request.readOnlyRoots, ...request.writableRoots]);
      assertRuntimePathAllowed(userId, target, 'read');
      return own;
    }
    if (name === 'call_connector_tool') {
      if (request.toolPolicy.connectors !== 'enabled' || typeof input.connector_id !== 'string'
        || typeof input.tool_name !== 'string' || !input.arguments || typeof input.arguments !== 'object' || Array.isArray(input.arguments)) return null;
      const id = input.connector_id.trim(), tool = input.tool_name.trim();
      if (!id || !tool) return null;
      const { resolveVisibleConnectors } = await import('../connectors/tools-adapter');
      const { listInstances } = await import('../connectors/manager');
      const { findCatalogEntry } = await import('../connectors/catalog');
      const visible = await resolveVisibleConnectors(userId, request.agentId);
      // A disabled desktop id must never fall through to the parallel store.
      if (listInstances(userId).some(i => i.id === id) || findCatalogEntry(id)) {
        return visible.some(v => v.instance.id === id && v.tools.some(t => t.name === tool)) ? own : null;
      }
      if (request.agentId) return null;
      // Same optional owning-host scope as connector-manager connection/callTool.
      // Production native callers currently omit it; never source it from tool input.
      assertCapabilityScope(userId, scope);
      if (!canAccessConnector(scope, id) || !canAccessConnectorTool(scope, id, tool)) return null;
      const { readCogSeedConnectorSourceMetadata } = await import('./connector-store');
      const metadata = await readCogSeedConnectorSourceMetadata(userId, id);
      return metadata.status === 'connected' && metadata.toolsCache.some(t => t.name === tool)
        && (metadata.enabledSubtools === null || metadata.enabledSubtools.includes(tool)) ? own : null;
    }
    // Shell/skills/search can contain several sources. Only exact original
    // scope + current policy is provable; never infer roots from output text.
    if (row.prompt_scope_hash !== promptScopeHash(request)) return null;
    if (name === 'bash') return request.toolPolicy.shell !== 'none' && request.readOnlyRoots.length + request.writableRoots.length > 0 ? own : null;
    if (name === 'run_skill') {
      if (request.toolPolicy.skillRun === 'none' || typeof input.skill_id !== 'string' || !request.allowedSkillIds.includes(input.skill_id)) return null;
      // The scope hash includes the entire allowlist and all version pins.
      return request.skillVersionPins.some(pin => pin.skillId === input.skill_id && pin.version && pin.manifestHash) ? own : null;
    }
    if (name === 'search_files' || name === 'grep_files') return request.toolPolicy.fileRead !== 'none' && request.readOnlyRoots.length + request.writableRoots.length > 0 ? own : null;
    return null;
  } catch { return null; }
}
