import type { Api, AssistantMessage, Context, ImageContent, Message, Model, TextContent, ToolCall } from '@earendil-works/pi-ai';
import { z } from 'zod';
import { AppError } from '../infra/errors';

const piece = z.object({
  error: z.unknown().optional(),
  choices: z.array(z.object({
    index: z.number(), finish_reason: z.string().nullable().optional(),
    delta: z.object({
      content: z.string().nullish(), reasoning_content: z.string().nullish(), reasoning: z.string().nullish(), tool_calls: z.array(z.object({
        index: z.number().int().nonnegative(), id: z.string().optional(), function: z.object({
          name: z.string().optional(), arguments: z.string().nullish()
        }).optional()
      })).optional()
    })
  })).optional(),
  usage: z.object({
    prompt_tokens: z.number(), completion_tokens: z.number(), total_tokens: z.number(),
    prompt_cache_hit_tokens: z.number().optional(),
    prompt_tokens_details: z.object({ cached_tokens: z.number().optional() }).nullish(),
  }).nullish()
});

async function* dataEvents(body: ReadableStream<Uint8Array>, signal: AbortSignal) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '', lines: string[] = [];
  try {
    for (; ;) {
      const { value, done } = await reader.read().catch(err => {
        signal.throwIfAborted();
        throw new AppError('E_MODEL_PROTOCOL', 'Completion stream interrupted', false, { cause: err instanceof Error ? err.message : String(err) });
      });
      buffer += decoder.decode(value, { stream: !done });
      let end: number;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).replace(/\r$/, '');
        buffer = buffer.slice(end + 1);
        if (line === '' && lines.length) {
          yield lines.join('\n');
          lines = [];
        }
        else if (line.startsWith('data:')) lines.push(line.slice(5).trimStart());
      }
      if (buffer.length > 1_048_576 || lines.length > 512) throw new AppError('E_MODEL_PROTOCOL', 'Oversized stream frame');
      if (done) {
        if (buffer.startsWith('data:')) lines.push(buffer.slice(5).trimStart());
        if (lines.length) yield lines.join('\n');
        break;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function wirePart(part: ImageContent | TextContent) {
  return part.type === 'image' ? { type: 'image_url', image_url: { url: `data:${part.mimeType};base64,${part.data}` } }
    : { type: 'text', text: part.text };
}
function wireAssistant(message: AssistantMessage) {
  const calls = message.content.filter(item => item.type === 'toolCall').map(call => ({
    id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) }
  }));
  const reasoning = message.content.filter(item => item.type === 'thinking').map(item => item.thinking).join('');
  return {
    role: 'assistant', content: message.content.filter(item => item.type === 'text').map(item => item.text).join(''),
    ...(reasoning && { reasoning_content: reasoning }), ...(calls.length && { tool_calls: calls })
  };
}

function* wireMessages(messages: Message[]) {
  const images: (ImageContent | TextContent)[] = [];
  for (const [index, message] of messages.entries()) {
    if (message.role === 'user') {
      yield { role: 'user', content: typeof message.content === 'string' ? message.content : message.content.map(wirePart) };
    } else if (message.role === 'assistant') {
      yield wireAssistant(message);
    } else {
      const text = message.content.filter(part => part.type === 'text').map(part => part.text).join('\n');
      const attachments = message.content.filter(part => part.type === 'image');
      if (attachments.length) images.push({ type: 'text', text: 'Images from tool call ' + message.toolCallId }, ...attachments);
      yield { role: 'tool', tool_call_id: message.toolCallId, content: text || (attachments.length ? '[see attached image]' : '') };
      // Tool messages accept text only. Keep all results contiguous before sending the images.
      if (images.length && messages[index + 1]?.role !== 'toolResult') {
        yield { role: 'user', content: images.map(wirePart) };
        images.length = 0;
      }
    }
  }
}

export type GatewayEvent = { type: 'text.delta' | 'thinking.delta'; text: string } | { type: 'tool.call'; call: ToolCall }
  | { type: 'usage'; usage: AssistantMessage['usage']; failedAttempt?: boolean } | { type: 'final'; message: AssistantMessage };
function retryAfter(response: Response) {
  const value = response.headers.get('retry-after');
  if (!value) return undefined;
  const seconds = Number(value);
  const milliseconds = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(milliseconds) && milliseconds > 0 ? milliseconds : undefined;
}
export async function* completions(http: typeof fetch, model: Model<Api>, context: Context, key: string | undefined,
  signal: AbortSignal, effort?: string): AsyncGenerator<GatewayEvent> {
  const maxTokensField = model.compat && 'maxTokensField' in model.compat && model.compat.maxTokensField === 'max_completion_tokens'
    ? 'max_completion_tokens' : 'max_tokens';
  const response = await http(model.baseUrl.replace(/\/$/, '') + '/chat/completions', {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json', ...(key && { Authorization: 'Bearer ' + key }) },
    body: JSON.stringify({
      model: model.id, stream: true, ...((!model.compat || !('supportsUsageInStreaming' in model.compat) || model.compat.supportsUsageInStreaming !== false) && { stream_options: { include_usage: true } }), [maxTokensField]: model.maxTokens,
      ...(effort && effort !== 'off' && model.reasoning && (!model.compat || !('supportsReasoningEffort' in model.compat) || model.compat.supportsReasoningEffort !== false) && { reasoning_effort: effort }), messages: [
        ...(context.systemPrompt ? [{ role: 'system', content: context.systemPrompt }] : []), ...wireMessages(context.messages)],
      ...(context.tools?.length && { tools: context.tools.map(({ name, description, parameters }) => ({ type: 'function', function: { name, description, parameters } })) })
    })
  });
  if (!response.ok || !response.body) {
    const detail = (await response.text().catch(() => '')).slice(0, 4096);
    const retryAfterMs = retryAfter(response);
    throw new AppError('E_MODEL_HTTP', 'Model endpoint returned HTTP ' + response.status + (detail ? ': ' + detail : ''), response.status === 429 || response.status >= 500, {
      status: response.status, body: detail, ...(retryAfterMs ? { retryAfterMs } : {})
    });
  }
  const calls = new Map<number, { id: string; name: string; args: string }>();
  let text = '', thinking = '', reason: string | undefined, done = false;
  const message: AssistantMessage = {
    role: 'assistant', model: model.id, provider: model.provider, api: model.api, content: [], timestamp: Date.now(),
    stopReason: 'stop', usage: { input: 0, output: 0, totalTokens: 0, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
  };
  for await (const raw of dataEvents(response.body, signal)) {
    if (raw.trim() === '[DONE]') { done = true; break; }
    let frame: z.infer<typeof piece>;
    try { frame = piece.parse(JSON.parse(raw)); }
    catch (err) { throw new AppError('E_MODEL_PROTOCOL', 'Malformed completion stream frame', false, { cause: err instanceof Error ? err.message : String(err) }); }
    if (frame.error !== undefined) throw new AppError('E_MODEL_PROTOCOL', 'Completion endpoint returned an error frame', false, { error: frame.error });
    if (frame.usage) {
      const cacheRead = frame.usage.prompt_cache_hit_tokens ?? frame.usage.prompt_tokens_details?.cached_tokens ?? 0;
      Object.assign(message.usage, {
        input: Math.max(0, frame.usage.prompt_tokens - cacheRead), output: frame.usage.completion_tokens, cacheRead,
        totalTokens: frame.usage.total_tokens,
      });
    }
    for (const choice of frame.choices ?? []) {
      if (choice.index !== 0) continue;
      const delta = choice.delta;
      const thought = delta.reasoning_content || delta.reasoning;
      if (thought) {
        thinking += thought;
        yield { type: 'thinking.delta', text: thought };
      }
      if (delta.content) {
        text += delta.content;
        yield { type: 'text.delta', text: delta.content };
      }
      for (const part of delta.tool_calls ?? []) {
        const call = calls.get(part.index) ?? { id: '', name: '', args: '' };
        call.id ||= part.id ?? '';
        call.name ||= part.function?.name ?? '';
        call.args += part.function?.arguments ?? '';
        calls.set(part.index, call);
      }
      if (choice.finish_reason) reason = choice.finish_reason;
    }
  }
  if (!reason && !done) throw new AppError('E_MODEL_PROTOCOL', 'Model stream ended before a terminal frame');
  if (!text.trim() && !thinking.trim() && !calls.size) throw new AppError('E_MODEL_PROTOCOL', 'Model stream contained no output');
  if (reason === 'length' && calls.size) throw new AppError('E_MODEL_PROTOCOL', 'Model truncated tool arguments');
  if (thinking) message.content.push({ type: 'thinking', thinking });
  if (text) message.content.push({ type: 'text', text });
  for (const [, entry] of [...calls].sort(([a], [b]) => a - b)) {
    if (!entry.id || !entry.name) throw new AppError('E_MODEL_PROTOCOL', 'Tool call requires an id and name');
    const call: ToolCall = {
      type: 'toolCall', id: entry.id, name: entry.name,
      arguments: (() => {
        try { return z.record(z.unknown()).parse(entry.args.trim() ? JSON.parse(entry.args) : {}); }
        catch (err) { throw new AppError('E_MODEL_PROTOCOL', 'Malformed tool arguments', false, { cause: err instanceof Error ? err.message : String(err) }); }
      })()
    };
    message.content.push(call);
    yield { type: 'tool.call', call };
  }
  message.stopReason = calls.size ? 'toolUse' : reason === 'length' ? 'length' : 'stop';
  (await import('@earendil-works/pi-ai/base')).calculateCost(model, message.usage);
  yield { type: 'usage', usage: message.usage };
  yield { type: 'final', message };
}
