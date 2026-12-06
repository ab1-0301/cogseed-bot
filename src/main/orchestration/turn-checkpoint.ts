import type { WorkspaceCheckpoints } from '../domains/checkpoints';
import { createLogger } from '../infra/logger';
import type { RuntimeHooks } from '../runtime/hooks';
import type { RunStore } from '../runtime/run-store';

const mutations = new Set(['write_file', 'edit_file', 'delete_file', 'bash', 'run_skill']);

export function checkpointHooks(checkpoints: WorkspaceCheckpoints): RuntimeHooks {
  const initial = new Map<string, Promise<unknown>>();
  const log = createLogger('turn-checkpoint');
  const capture = (workspace: string, cid: string, runId: string, label: string, signal?: AbortSignal) =>
    checkpoints.capture(workspace, { cid, runId, label }, signal).catch(err => {
      if (!signal?.aborted) log.warn('Workspace checkpoint failed', { runId, label, err });
    });
  return {
    async beforeToolCall({ name }, { workspace, runId, cid, signal }) {
      if (!mutations.has(name)) return;
      if (!initial.has(runId)) initial.set(runId, capture(workspace, cid, runId, 'pre-turn', signal));
      await initial.get(runId);
    },
    async onTurnEnd({ workspace, run }) {
      const before = initial.get(run.id);
      initial.delete(run.id);
      if (before && await before) await capture(workspace, run.cid, run.id, 'post-turn');
    }
  };
}

export function toolAuditHooks(publish: RunStore['publish']): RuntimeHooks {
  const log = createLogger('tool-execution');
  return {
    async afterToolCall({ name, result, durationMs }, { runId }) {
      log.debug('Tool completed', { runId, name, durationMs: Math.round(durationMs), isError: result.isError });
      if (result.isError || !['write_file', 'edit_file', 'delete_file'].includes(name)) return;
      const { path, status } = JSON.parse(result.text) as { path: string; status: Parameters<RunStore['publish']>[2] };
      publish(runId, path, status);
    }
  };
}
