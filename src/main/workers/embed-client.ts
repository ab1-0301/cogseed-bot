import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { utilityProcess, type UtilityProcess } from 'electron';
import { z } from 'zod';
import { AppError, hasErrno } from '../infra/errors';
import { abortable } from '../infra/events';

const failure = z.object({ code: z.string(), message: z.string() });
const reply = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready') }), z.object({ type: z.literal('fatal'), error: failure }),
  z.object({ type: z.literal('error'), id: z.number(), error: failure }), z.object({
    type: z.literal('vectors'), id: z.number(),
    vectors: z.array(z.array(z.number()).length(512))
  })]);
export class EmbedClient {
  private child: UtilityProcess | undefined;
  private seq = 0;
  private readonly requests = new Map<number, { resolve: (v: number[][]) => void; reject: (e: Error) => void }>();
  private readonly stop = new AbortController();
  constructor(private readonly entry: string, private readonly cache: string) { }
  async available() {
    try {
      await access(join(this.cache, 'fast-bge-small-zh-v1.5', 'model_optimized.onnx'));
      return true;
    }
    catch (err) {
      if (hasErrno(err, 'ENOENT')) return false;
      throw err;
    }
  }
  private fail(err: Error) {
    for (const p of this.requests.values()) p.reject(err);
    this.requests.clear();
  }
  private start() {
    const child = utilityProcess.fork(this.entry, [this.cache], { serviceName: 'Knowledge embeddings', stdio: 'ignore' });
    this.child = child;
    child.on('message', (raw: unknown) => {
      try {
        const message = reply.parse(raw);
        if (message.type === 'ready') return;
        if (message.type === 'fatal') {
          this.fail(new AppError(message.error.code, message.error.message));
          child.kill();
          return;
        }
        const p = this.requests.get(message.id);
        if (p) {
          this.requests.delete(message.id);
          if (message.type === 'error') p.reject(new AppError(message.error.code, message.error.message));
          else p.resolve(message.vectors);
        }
      } catch (err) {
        this.fail(err as Error);
        child.kill();
      }
    });
    child.once('exit', code => {
      if (this.child === child) {
        this.child = undefined;
        this.fail(new AppError('E_EMBED_EXIT', 'Embed worker exited (' + code + ')'));
      }
    });
    return child;
  }
  async vectors(texts: string[], signal = this.stop.signal) {
    const combined = AbortSignal.any([signal, this.stop.signal, AbortSignal.timeout(120_000)]);
    combined.throwIfAborted();
    const child = this.child ?? this.start(), id = ++this.seq;
    const result = new Promise<number[][]>((resolve, reject) => {
      this.requests.set(id, { resolve, reject });
      child.postMessage({ type: 'embed', id, texts });
    });
    try { return await abortable(result, combined); }
    finally { this.requests.delete(id); }
  }
  dispose() {
    this.stop.abort();
    this.child?.kill();
  }
}
