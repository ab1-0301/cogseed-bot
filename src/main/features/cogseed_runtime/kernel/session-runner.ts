import { nowIso } from '../../../storage';
import { DEFAULT_RUNTIME_KERNEL_CONFIG } from './config';
import {
  createNativeRuntimeSession, appendNativeSessionRecord, readNativeRuntimeSession,
} from './session-store';
import { promptScopeHash } from './prompt-checkpoint';
import { runRuntimeExecutionLoop, type RuntimeExecutionLoopDeps } from './execution-loop';
import type { RuntimeKernelEvent, RuntimeKernelRequest, RuntimeKernelRunOptions } from './types';

export interface RuntimeSessionRunnerDeps extends RuntimeExecutionLoopDeps {}

export interface RuntimeSessionRunner {
  run(request: RuntimeKernelRequest, options?: RuntimeKernelRunOptions): AsyncIterable<RuntimeKernelEvent>;
}

export function createRuntimeSessionRunner(deps: RuntimeSessionRunnerDeps): RuntimeSessionRunner {
  return {
    async *run(request: RuntimeKernelRequest, options: RuntimeKernelRunOptions = {}): AsyncGenerator<RuntimeKernelEvent, void, unknown> {
      if (options.signal?.aborted) {
        yield { type: 'cancelled', requestId: request.requestId, runtimeSessionId: request.runtimeSessionId, metadata: { code: 'aborted' } };
        return;
      }
      await createNativeRuntimeSession(request.userId, request.runtimeSessionId, nowIso());
      // Full raw replay is the safe baseline. Rendered blocks cannot supply a
      // raw offset: system/current/duplicate/hidden records all count as turns.
      const history = await readNativeRuntimeSession(request.userId, request.runtimeSessionId);
      const retained = history.records.filter((row): row is import('./session-store').NativeRuntimeTurnRecord => row.type === 'turn');
      const scopeHash = promptScopeHash(request);
      yield* runRuntimeExecutionLoop(request, {
        ...deps,
        maxToolRounds: deps.maxToolRounds ?? DEFAULT_RUNTIME_KERNEL_CONFIG.maxToolRounds,
      }, {
        signal: options.signal ?? null,
        priorRecords: retained,
        onRecord: async (role, content, tool, draft) => {
          const record: import('./session-store').NativeRuntimeTurnRecord = {
            type: 'turn',
            request_id: request.requestId,
            role,
            content,
            ...(tool ? { tool } : {}),
            ...(draft?.projectionControl ? { projection_control: draft.projectionControl } : {}),
            created_at: nowIso(),
            prompt_scope_hash: scopeHash,
          };
          await appendNativeSessionRecord(request.userId, request.runtimeSessionId, record);
          return record;
        },
      });
    },
  };
}
