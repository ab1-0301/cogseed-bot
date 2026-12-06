import { LlmGateway } from '../llm/gateway';
import { ExecutionKernel } from '../runtime/kernel';
import type { HostFrame, KernelStart, Operation, WorkerFrame } from '../runtime/kernel-protocol';
import { AppError, toErrorEnvelope } from '../infra/errors';
import { createFetch } from '../infra/http';
import { createLogger } from '../infra/logger';
import type { ToolResult } from '../tools/registry';
import type { TurnMessage } from '../runtime/events';

const http = createFetch({ logger: createLogger('model-http'), ollama: true });
globalThis.fetch = http;

function start(data: KernelStart, port: Electron.MessagePortMain) {
  const controller = new AbortController();
  const steering: TurnMessage[] = data.initialSteers ?? [];
  const waiters = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let seq = 0;
  const send = (msg: WorkerFrame) => port.postMessage(msg);
  function request<T>(op: Operation): Promise<T> {
    if (op.kind !== 'step') controller.signal.throwIfAborted();
    const id = ++seq;
    return new Promise<T>((resolve, reject) => {
      waiters.set(id, { resolve: v => resolve(v as T), reject });
      send({ type: 'request', id, op });
    });
  }
  const terminate = () => {
    controller.abort();
    for (const p of waiters.values()) p.reject(controller.signal.reason);
    waiters.clear();
  };
  port.on('close', terminate);
  port.on('message', ({ data: msg }: { data: HostFrame }) => {
    if ('type' in msg) {
      if (msg.type === 'steer') steering.push({ id: msg.id, content: msg.content });
      else controller.abort();
      return;
    }
    const p = waiters.get(msg.id);
    waiters.delete(msg.id);
    if (msg.ok) p?.resolve(msg.value); else p?.reject(new AppError(msg.code, msg.message, msg.retryable, msg.details));
  });
  port.start();
  const gateway = new LlmGateway({
    select: () => data.model, keys: () => request<{ id: string }[]>({ kind: 'keys' }), token: key => request<string>({ kind: 'token', id: key.id }),
    success: id => request<void>({ kind: 'success', id }), cooldown: (id, retryAfterMs = 0) => request<number>({ kind: 'cooldown', id, retryAfterMs })
  }, http);
  const kernel = new ExecutionKernel(gateway, {
    models: () => data.tools.map(t => t.tool), readOnly: name => data.tools.some(t => t.tool.name === name && t.readOnly),
    execute: (name, input, _ctx, events) => request<ToolResult>({ kind: 'tool', toolCallId: events.id, name, input })
  });
  const ctx = { ...data.ctx, signal: controller.signal, ask: () => Promise.reject(new AppError('E_KERNEL_PROTOCOL', 'Approval requests belong to host tool execution')) };
  void kernel.run({ ...data, ctx, drainSteer: () => steering.splice(0),
    ...(data.observeModel && { beforeModelCall: call => request<void>({ kind: 'beforeModel', call }) }),
    onCompact: (anchorMessageId, summary, tokenEstimate) => request<void>({ kind: 'compact', anchorMessageId, summary, tokenEstimate })
  }, event => send({ type: 'event', event }), message => request<void>({ kind: 'step', message }))
    .then(text => send({ type: 'complete', text }), err => {
      const e = toErrorEnvelope(err).error;
      send({ type: 'error', ...e });
    })
    .finally(() => {
      terminate();
      port.close();
    });
}
process.parentPort!.on('message', ({ data, ports }) => {
  if (data.type === 'shutdown') { void http.dispose().then(() => process.exit(0)); return; }
  start(data, ports[0]!);
});
