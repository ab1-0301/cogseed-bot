import { MessageChannelMain, utilityProcess, type MessagePortMain, type UtilityProcess } from 'electron';
import type { AuthStore } from '../llm/auth-store';
import type { ToolRegistry } from '../tools/registry';
import type { Emit } from './events';
import type { HistoryMessage } from './context';
import type { TurnInput } from './kernel';
import type { HostFrame, KernelStart, Operation, WorkerFrame } from './kernel-protocol';
import { AppError, toErrorEnvelope } from '../infra/errors';
import { required } from '../infra/records';

export class KernelHost {
  private worker: UtilityProcess | undefined;
  private readonly ports = new Map<string, MessagePortMain>();
  constructor(private readonly entry: string, private readonly auth: AuthStore, private readonly registry: ToolRegistry) { }
  private open() {
    if (this.worker) return this.worker;
    const child = utilityProcess.fork(this.entry, [], { serviceName: 'Execution kernel', stdio: 'ignore' });
    this.worker = child;
    child.once('exit', () => { if (this.worker === child) this.worker = undefined; });
    return child;
  }
  steer(runId: string, id: string, content: string): boolean {
    const port = this.ports.get(runId);
    if (!port) return false;
    port.postMessage({ type: 'steer', id, content } satisfies HostFrame);
    return true;
  }
  async run(input: TurnInput, emit: Emit, record: (msg: HistoryMessage) => void) {
    const model = this.auth.select(input.config);
    const registry = await this.registry.snapshot(input.ctx.signal);
    const child = this.open(), { port1, port2 } = new MessageChannelMain();
    const { signal, ask, onOutput, ...scope } = input.ctx;
    const local = new AbortController(), ctx = { ...scope, ask, ...(onOutput && { onOutput }), signal: AbortSignal.any([signal, local.signal]) };
    let keys: ReturnType<AuthStore['keys']> = [];
    async function perform(op: Operation, auth: AuthStore, tools: ToolRegistry) {
      if (op.kind !== 'step') ctx.signal.throwIfAborted();
      switch (op.kind) {
        case 'keys': keys = auth.keys(model.provider); return keys.map(({ id }) => ({ id }));
        case 'token': return auth.token(required(keys.find(k => k.id === op.id), 'Turn credential'));
        case 'success': case 'cooldown': {
          const id = required(keys.find(k => k.id === op.id), 'Turn credential').id;
          return op.kind === 'success' ? auth.success(id) : auth.cooldown(id, op.retryAfterMs);
        }
        case 'tool': return tools.execute(op.name, op.input, ctx, { id: op.toolCallId, emit });
        case 'step': record(op.message); return;
        case 'beforeModel': return input.beforeModelCall?.(op.call);
        case 'compact': return input.onCompact?.(op.anchorMessageId, op.summary, op.tokenEstimate);
      }
    }
    const data: KernelStart = {
      prompt: input.prompt, messages: input.messages, config: input.config, ctx: scope, model, observeModel: !!input.beforeModelCall,
      tools: registry.models(ctx.commander).map(tool => ({ tool, readOnly: registry.readOnly(tool.name) }))
    };
    let rejectRun: (err: Error) => void;
    const exit = () => rejectRun(new AppError('E_KERNEL_EXIT', 'Execution worker closed during turn'));
    let abortTimer: NodeJS.Timeout | undefined;
    const abort = () => {
      port1.postMessage({ type: 'abort' });
      abortTimer = setTimeout(() => rejectRun(signal.reason), 3000);
    };
    const send = (reply: HostFrame) => { if (!local.signal.aborted) port1.postMessage(reply); };
    try {
      return await new Promise<string>((resolve, reject) => {
        rejectRun = reject;
        signal.throwIfAborted();
        signal.addEventListener('abort', abort, { once: true });
        child.once('exit', exit);
        port1.once('close', exit);
        port1.on('message', ({ data: frame }: { data: WorkerFrame }) => {
          if (local.signal.aborted) return;
          if (frame.type === 'event') {
            try { emit(frame.event); } catch (err) { reject(err); }
            return;
          }
          if (frame.type === 'complete') {
            resolve(frame.text);
            return;
          }
          if (frame.type === 'error') {
            reject(new AppError(frame.code, frame.message, frame.retryable, frame.details));
            return;
          }
          void perform(frame.op, this.auth, registry).then(value => send({ id: frame.id, ok: true, value }),
            err => {
              const e = toErrorEnvelope(err).error;
              send({ id: frame.id, ok: false, ...e });
            });
        });
        port1.start();
        this.ports.set(ctx.runId, port1);
        data.initialSteers = input.drainSteer?.() ?? [];
        child.postMessage(data, [port2]);
      });
    } finally {
      clearTimeout(abortTimer);
      this.ports.delete(ctx.runId);
      local.abort();
      signal.removeEventListener('abort', abort);
      child.off('exit', exit);
      port1.off('close', exit);
      port1.close();
    }
  }
  async dispose() {
    const child = this.worker;
    if (!child) return;
    const force = setTimeout(() => child.kill(), 1000);
    try {
      await new Promise<void>(resolve => {
        child.once('exit', () => resolve());
        child.postMessage({ type: 'shutdown' });
      });
    } finally { clearTimeout(force); }
  }
}
