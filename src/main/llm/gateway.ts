import type { Api, Context, Model, SimpleStreamOptions } from '@earendil-works/pi-ai';
import type { InvokeInput } from '../../shared/ipc-contract';
import { AppError } from '../infra/errors';
import { assertNonPrivateHost, assertSafeExternalHttpUrl } from '../infra/http';
import type { AuthStore } from './auth-store';
import { completions, type GatewayEvent } from './completions';

export type ExecutionConfig = NonNullable<InvokeInput<'personal_bot.thread_pin'>['executionConfig']>;

async function* native(model: Model<Api>, context: Context, options: SimpleStreamOptions): AsyncGenerator<GatewayEvent> {
  const { streamSimple } = await import('@earendil-works/pi-ai');
  const stream = streamSimple(model, context, options);
  for await (const event of stream) {
    switch (event.type) {
      case 'text_delta': yield { type: 'text.delta', text: event.delta }; break;
      case 'thinking_delta': yield { type: 'thinking.delta', text: event.delta }; break;
      case 'toolcall_end': yield { type: 'tool.call', call: event.toolCall }; break;
      case 'done': yield { type: 'usage', usage: event.message.usage }; yield { type: 'final', message: event.message }; return;
      case 'error': {
        const usage = event.error.usage;
        if (usage) yield { type: 'usage', usage, failedAttempt: true };
        options.signal?.throwIfAborted();
        const detail = event.error.errorMessage ?? 'Model request failed';
        const status = /overloaded_error/.test(detail) ? 529 : Number(/\b(401|403|408|429|5\d\d)\b/.exec(detail)?.[1]);
        const retryAfter = Number(/retry[-_ ]after["'\s:]+([\d.]+)/i.exec(detail)?.[1]);
        throw new AppError('E_MODEL', detail, status === 408 || status === 429 || status >= 500 || /ECONN(?:RESET|REFUSED)|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|UND_ERR_(?:SOCKET|CONNECT_TIMEOUT)|fetch failed|network error|connection error|socket hang up/i.test(detail), {
          ...(Number.isFinite(status) && { status }), ...(retryAfter > 0 && { retryAfterMs: retryAfter * 1000 })
        });
      }
    }
  }
  throw new AppError('E_MODEL_PROTOCOL', 'Incomplete model stream');
}

export type KeyRef = { id: string };
export interface GatewayAuth<K extends KeyRef> {
  select: AuthStore['select'];
  keys: (id: string) => K[] | Promise<K[]>;
  token: (key: K) => Promise<string>;
  success: (id: string) => void | Promise<void>;
  cooldown: (id: string, retryAfterMs?: number) => number | void | Promise<number | void>;
}
async function validateModelEndpoint(raw: string) {
  const url = assertSafeExternalHttpUrl(raw, true);
  const local = url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !local) throw new AppError('E_MODEL_URL', 'Model endpoints require HTTPS or a loopback HTTP URL');
  if (!local) await assertNonPrivateHost(url);
}
function errorCode(err: unknown) {
  return err instanceof Error && 'code' in err && typeof err.code === 'string' ? err.code : undefined;
}
function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const finish = () => { signal.removeEventListener('abort', abort); resolve(); };
    const timer = setTimeout(finish, ms);
    const abort = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(signal.reason); };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}
export class LlmGateway<K extends KeyRef = KeyRef> {
  constructor(readonly auth: GatewayAuth<K>, private readonly http: typeof fetch) { }
  async *stream(model: Model<Api>, context: Context, config: ExecutionConfig, sessionId: string, signal: AbortSignal): AsyncGenerator<GatewayEvent> {
    const keys = await this.auth.keys(model.provider);
    const candidates = keys.length ? keys : [undefined];
    await validateModelEndpoint(model.baseUrl);
    let firstAvailable = Infinity;
    for (const [index, key] of candidates.entries()) {
      for (let attempt = 0; attempt < 3; attempt++) {
        signal.throwIfAborted();
        let started = false;
        const idle = new AbortController(), requestSignal = AbortSignal.any([signal, idle.signal]);
        const timer = setTimeout(() => idle.abort(new AppError('E_MODEL_IDLE', 'Model stream stopped reporting progress')), 300_000).unref();
        try {
          const token = key ? await this.auth.token(key) : undefined;
          const options: SimpleStreamOptions = {
            sessionId, signal: requestSignal, maxTokens: model.maxTokens, maxRetries: 0, maxRetryDelayMs: 15_000, cacheRetention: 'short', ...(token && { apiKey: token }),
            ...(config.effort && config.effort !== 'off' && { reasoning: config.effort })
          };
          const stream = model.api === 'openai-completions' ? completions(this.http, model, context, token, requestSignal, config.effort) : native(model, context, options);
          for await (const event of stream) {
            timer.refresh();
            if (event.type !== 'usage') started = true;
            yield event;
          }
          if (key) await this.auth.success(key.id);
          return;
        } catch (err) {
          if (signal.aborted) signal.throwIfAborted();
          if (idle.signal.aborted) err = idle.signal.reason;
          const status = err instanceof AppError ? Number(err.details?.status) : 0;
          const credentialFailure = status === 401 || status === 403 ||
            (err instanceof AppError && ['E_MODEL_AUTH', 'E_OAUTH_EXPIRED', 'E_OAUTH_EXCHANGE'].includes(err.code));
          const networkFailure = err instanceof TypeError || (err instanceof AppError && err.retryable) || ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'UND_ERR_SOCKET'].includes(errorCode(err) ?? '');
          const retryable = credentialFailure || status === 408 || status === 429 || (status >= 500 && status < 600) || networkFailure ||
            (err instanceof AppError && err.code === 'E_MODEL_IDLE');
          if (!retryable || started) throw err;
          const retryAfter = err instanceof AppError ? Number(err.details?.retryAfterMs) || 0 : 0;
          const exhausted = credentialFailure || attempt + 1 === 3 || retryAfter > 60_000;
          if (exhausted) {
            if (key) {
              const wait = await this.auth.cooldown(key.id, retryAfter);
              if (typeof wait === 'number') firstAvailable = Math.min(firstAvailable, Date.now() + wait);
            }
            if (index + 1 === candidates.length) {
              if (Number.isFinite(firstAvailable)) {
                const retryAfterMs = Math.max(0, firstAvailable - Date.now());
                const failure = err instanceof AppError ? err : new AppError('E_MODEL_NETWORK', err instanceof Error ? err.message : String(err));
                throw new AppError(failure.code, failure.message + '. Retry after ' + Math.ceil(retryAfterMs / 1000) + ' seconds',
                  true, { ...failure.details, retryAfterMs });
              }
              throw err;
            }
            break;
          }
          const pauseMs = retryAfter > 0 ? retryAfter : 250 * 2 ** attempt;
          await delay(pauseMs, signal);
        } finally { clearTimeout(timer); }
      }
    }
  }
  async probe(providerId: string, modelId: string, signal: AbortSignal) {
    const start = Date.now(), model = this.auth.select({ provider: providerId, model: modelId });
    let completedAt: number | undefined;
    for await (const event of this.stream({ ...model, maxTokens: 32 }, { messages: [{ role: 'user', content: 'Reply OK.', timestamp: start }] }, {}, 'probe', signal)) {
      if (event.type === 'final') completedAt = Date.now();
    }
    if (completedAt === undefined) throw new AppError('E_MODEL_PROTOCOL', 'Model probe ended without a response');
    return { ok: true as const, latencyMs: completedAt - start };
  }
}
