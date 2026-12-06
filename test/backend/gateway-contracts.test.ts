import { createServer } from 'node:net';
import { once } from 'node:events';
import type { AssistantMessage, Message } from '@earendil-works/pi-ai';
import { afterEach, expect, it, vi } from 'vitest';
import { AppError } from '../../src/main/infra/errors';
import { createFetch } from '../../src/main/infra/http';
import { completions } from '../../src/main/llm/completions';
import { LlmGateway } from '../../src/main/llm/gateway';
import { OAuthManager, redirectUri } from '../../src/main/llm/oauth';
import { ExecutionKernel } from '../../src/main/runtime/kernel';
import { answer, model, scope } from './fixtures';

const sdk = vi.hoisted(() => ({ streamSimple: vi.fn() }));
vi.mock('@earendil-works/pi-ai', () => sdk);
afterEach(() => { vi.unstubAllEnvs(); sdk.streamSimple.mockReset(); });
const signal = new AbortController().signal;
const context = { messages: [{ role: 'user' as const, content: 'Hello', timestamp: 1 }] };
const auth = (ids: string[]) => ({
  select: () => model, keys: () => ids.map(id => ({ id })), token: async ({ id }: { id: string }) => id, cooldown: vi.fn(), success: vi.fn()
});
async function collect<T>(stream: AsyncIterable<T>) {
  const result: T[] = []; for await (const part of stream) result.push(part); return result;
}
const sse = (frames: unknown[]) => new Response(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join('') + 'data: [DONE]\n\n');
const chunk = (delta: unknown, finish_reason: string | null = null) => ({ choices: [{ index: 0, delta, finish_reason }] });

it('rotates native 401 and 403 credentials once each and bills partial usage on both failed attempts', async () => {
  const store = auth(['first','second','third']), native = { ...model, api: 'anthropic-messages' as const };
  const final = answer([{ type: 'text', text: 'complete' }]);
  sdk.streamSimple.mockImplementation(async function* (_model, _context, options: { apiKey: string }) {
    if (options.apiKey === 'third') yield { type: 'done', message: final };
    else yield { type: 'error', error: { ...final, errorMessage: options.apiKey === 'first' ? '401 invalid key' : '403 forbidden' } };
  });
  const gateway = new LlmGateway({ ...store, select: () => native }, fetch);
  const kernel = new ExecutionKernel(gateway, { models: () => [], readOnly: () => false, execute: async () => { throw Error('no tools'); } });
  const history: Message[] = [];
  await expect(kernel.run({ config: {}, messages: context.messages, prompt: '', ctx: scope('/tmp') }, () => undefined, m => { history.push(m); })).resolves.toBe('complete');
  expect(store.cooldown.mock.calls.map(([id]) => id)).toEqual(['first','second']);
  expect(history.map(m => (m as AssistantMessage).stopReason)).toEqual(['error','error','stop']);
  expect(history.map(m => (m as AssistantMessage).usage.totalTokens)).toEqual([3,3,3]);
});

it('records the provider’s zero-token usage receipt when a native request is aborted', async () => {
  const cancel = new AbortController();
  const native = { ...model, api: 'anthropic-messages' as const };
  const stopped = answer([], 'aborted');
  Object.assign(stopped.usage, { input: 0, output: 0, totalTokens: 0 });
  sdk.streamSimple.mockImplementation(async function* () {
    cancel.abort(new Error('User cancelled'));
    yield { type: 'error', error: stopped };
  });
  const history: Message[] = [];
  const kernel = new ExecutionKernel(new LlmGateway({ ...auth(['one']), select: () => native }, fetch), {
    models: () => [], readOnly: () => true, execute: () => { throw new Error('Unexpected tool execution'); },
  });
  await expect(kernel.run({ messages: context.messages, prompt: '', config: {}, ctx: scope('/tmp', cancel.signal) },
    () => undefined, message => { history.push(message); })).rejects.toThrow('User cancelled');
  expect(history).toEqual([expect.objectContaining({ model: model.id, stopReason: 'aborted', usage: stopped.usage })]);
});

it('propagates exhausted keyless HTTP failures and never splices output after an idle mid-stream', async () => {
  const noKey = auth([]), bad = vi.fn(async () => new Response('busy', { status: 503 }));
  await expect(collect(new LlmGateway(noKey, bad).stream(model, context, {}, 'session', signal))).rejects.toMatchObject({ code: 'E_MODEL_HTTP', details: { status: 503 } });
  expect(bad).toHaveBeenCalledTimes(3);
  const keys = auth(['one','two']);
  sdk.streamSimple.mockImplementation(async function* () {
    yield { type: 'text_delta', delta: 'partial' };
    throw new AppError('E_MODEL_IDLE','stalled');
  });
  const iterator = new LlmGateway(keys, fetch).stream({ ...model, api: 'anthropic-messages' }, context, {}, 'session', signal);
  expect((await iterator.next()).value).toEqual({ type: 'text.delta', text: 'partial' });
  await expect(iterator.next()).rejects.toMatchObject({ code: 'E_MODEL_IDLE' });
  expect(sdk.streamSimple).toHaveBeenCalledTimes(1);
});

it('uses retry-after while cooling an exhausted key once and exposes the earliest availability', async () => {
  const keys = auth(['last']); keys.cooldown.mockReturnValue(1800);
  const busy = vi.fn(async () => new Response('overloaded', { status: 429, headers: { 'retry-after': '0.001' } }));
  await expect(collect(new LlmGateway(keys, busy).stream(model, context, {}, 'r', signal))).rejects.toMatchObject({
    code: 'E_MODEL_HTTP', message: expect.stringContaining('Retry after 2 seconds'), details: { retryAfterMs: expect.any(Number) }
  });
  expect(busy).toHaveBeenCalledTimes(3);
  expect(keys.cooldown.mock.calls).toEqual([['last',1]]);
});

it('parses repeated tool metadata and reasoning, respects provider options, and rejects truncated/error frames', async () => {
  const fragment = (args: string) => ({ tool_calls: [{ index: 0, id: 'one', function: { name: 'lookup', arguments: args } }] });
  const provider = { ...model, compat: { supportsUsageInStreaming: false, supportsReasoningEffort: false } };
  const http: typeof fetch = async (_url, req) => {
    const body = JSON.parse(String(req?.body));
    expect(body).not.toHaveProperty('stream_options'); expect(body).not.toHaveProperty('reasoning_effort');
    return sse([chunk({ reasoning_content: 'plan' }),chunk(fragment('{"a":')),chunk(fragment('1}'),'tool_calls')]);
  };
  const events = await collect(completions(http, provider, context, undefined, signal,'high'));
  expect(events.at(-1)).toMatchObject({ type: 'final', message: { content: [
    { type: 'thinking', thinking: 'plan' },{ type: 'toolCall', id: 'one', name: 'lookup', arguments: { a: 1 } }] } });
  for (const frames of [[chunk(fragment('{'),'length')],[{ error: { message: 'fault' } }],[chunk({ tool_calls: [{ index: 0, function: { arguments: '{}' } }] },'tool_calls')]])
    await expect(collect(completions(async () => sse(frames), model, context, undefined, signal))).rejects.toMatchObject({ code: 'E_MODEL_PROTOCOL' });
});

it('sends both tool replies before their images and normalizes legacy image MIME types', async () => {
  const image = (mimeType: string) => ({ type: 'image' as const, mimeType, data: 'AQID' });
  const calls = ['scan', 'crop'].map(id => ({ type: 'toolCall' as const, id, name: 'inspect', arguments: {} }));
  const history: Message[] = [
    { role: 'user', content: [image('image/BMP')], timestamp: 0 },
    answer(calls, 'toolUse'),
    { role: 'toolResult', toolCallId: 'scan', toolName: 'inspect', isError: false, timestamp: 1,
      content: [image('image/PNG')] },
    { role: 'toolResult', toolCallId: 'crop', toolName: 'inspect', isError: false, timestamp: 2,
      content: [{ type: 'text', text: 'Cropped region' }, image('image/jpeg')] },
  ];
  const http: typeof fetch = async (_url, init) => {
    const { messages } = JSON.parse(String(init?.body));
    expect(messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant', 'tool', 'tool', 'user']);
    expect(messages[0].content).toEqual([{ type: 'text', text: '[image omitted: unsupported format]' }]);
    expect(messages.slice(2, 4)).toEqual([
      { role: 'tool', tool_call_id: 'scan', content: '[see attached image]' },
      { role: 'tool', tool_call_id: 'crop', content: 'Cropped region' },
    ]);
    expect(messages[4].content).toEqual([
      { type: 'text', text: 'Images from tool call scan' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AQID' } },
      { type: 'text', text: 'Images from tool call crop' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AQID' } },
    ]);
    return sse([chunk({ content: 'Read both images' }, 'stop')]);
  };
  const kernel = new ExecutionKernel(new LlmGateway(auth([]), http), {
    models: () => [], readOnly: () => true, execute: () => { throw new Error('Unexpected tool execution'); },
  });
  await expect(kernel.run({ messages: history, prompt: '', config: {}, ctx: scope('/tmp') }, () => undefined, () => undefined))
    .resolves.toBe('Read both images');
});

it('routes through lowercase socks5h without contacting the upstream host or logging URL credentials', async () => {
  const server = createServer(socket => {
    socket.once('data', () => {
      socket.write(Buffer.from([5,0]));
      socket.once('data', () => {
        socket.write(Buffer.from([5,0,0,1,127,0,0,1,0,80]));
        socket.once('data', () => socket.end('HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 2\r\n\r\nok'));
      });
    });
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const address = server.address(); if (!address || typeof address === 'string') throw Error('Missing port');
  vi.stubEnv('http_proxy','socks5h://127.0.0.1:'+address.port); vi.stubEnv('NO_PROXY',''); vi.stubEnv('no_proxy','');
  const logger = { info: vi.fn() }, http = createFetch({ development: true, logger, ollama: true });
  try {
    expect(await (await http('http://8.8.8.8/mock?private=1', { signal: AbortSignal.timeout(3000) })).text()).toBe('ok');
    expect(logger.info).toHaveBeenCalledWith('HTTP response', expect.objectContaining({ origin: 'http://8.8.8.8' }));
    await expect(http('http://user:pass@[::1]:11434')).rejects.toMatchObject({ code: 'E_EXTERNAL_URL' });
  } finally { await http.dispose(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

it('accepts numeric-string OAuth TTLs and rejects successful HTTP responses carrying an OAuth error', async () => {
  let payload: unknown = { access_token: 'fixture', expires_in: '120' };
  const oauth = new OAuthManager(async () => Response.json(payload)), commit = vi.fn();
  const config = { authorizationUrl: 'https://8.8.8.8/start', tokenUrl: 'https://8.8.8.8/token', clientId: 'fixture' };
  const callback = async () => {
    const url = new URL(await oauth.start(config,commit));
    return oauth.complete(redirectUri+'?code=fixture&state='+url.searchParams.get('state'));
  };
  try {
    await callback(); expect(commit.mock.calls[0]?.[0].expires).toBeGreaterThan(Date.now()+100_000);
    payload = { error: 'invalid_grant' };
    await expect(callback()).rejects.toMatchObject({ code: 'E_OAUTH_EXCHANGE' }); expect(commit).toHaveBeenCalledTimes(1);
  } finally { oauth.dispose(); }
});
