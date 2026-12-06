import type { Context, Message } from '@earendil-works/pi-ai';
import { expect, it } from 'vitest';
import { summarizeCompact, textOf, tokens } from '../../src/main/runtime/context';
import { ExecutionKernel } from '../../src/main/runtime/kernel';
import type { RunEvent } from '../../src/main/runtime/events';
import { answer, gateway, model, scope } from './fixtures';

const user = (content: string): Message => ({ role: 'user', content, timestamp: 0 });
const toolCall = (id: string, path: string) => ({ type: 'toolCall' as const, id, name: 'read_file', arguments: { path } });
const tools = { models: () => [], readOnly: () => true, execute: async () => ({ isError: false, text: 'found' }) };

it('evicts complete historical turns before shortening the active tool result, including when summary room is tight', async () => {
  const output = '这是检索结果。'.repeat(45);
  const active: Message[] = [user('Display the result'), answer([toolCall('r', 'one')], 'toolUse'),
    { role: 'toolResult', toolName: 'read_file', toolCallId: 'r', isError: false, timestamp: 1, content: [{ type: 'text', text: output }] }];
  const all = [user('old request '.repeat(500)), answer([{ type: 'text', text: 'old answer' }]), ...active];
  const budget = active.reduce((s, m) => s + tokens(m), 0) + 70;
  const { messages: summary } = await summarizeCompact(all, budget, async evicted => {
    expect(evicted).toHaveLength(2); return '早先的讨论';
  });
  expect(textOf(summary[0]!)).toContain('早先的讨论');
  expect(textOf(summary.at(-1)!)).toBe(output);
  expect((await summarizeCompact(summary, budget)).messages).toEqual(summary);
  for (const summarize of [async () => '超'.repeat(3000), async () => { throw new Error('offline'); }]) {
    const { messages: kept } = await summarizeCompact(all, budget, summarize);
    expect(textOf(kept[0]!)).toContain('Goals:');
    expect(kept.reduce((s, m) => s + tokens(m), 0)).toBeLessThanOrEqual(budget);
    expect(textOf(kept.at(-1)!)).toBe(output);
  }
});

it('runs a bounded gateway summary without tools for a small-context model and retains the current request', async () => {
  const captured: Context[] = [], caps: number[] = [];
  const kernel = new ExecutionKernel(gateway((ctx, current) => {
    captured.push(ctx); caps.push(current.maxTokens);
    return answer([{ type: 'text', text: 'Prior plan' }]);
  }, { ...model, contextWindow: 2600 }), tools);
  await kernel.run({ prompt: '长'.repeat(5000), config: {}, ctx: scope('/tmp'),
    messages: [user('History '.repeat(3500)), answer([{ type: 'text', text: 'recorded' }]), user('Active request')] }, () => undefined, () => undefined);
  expect(captured).toHaveLength(2);
  expect(caps[0]).toBeLessThanOrEqual(512);
  expect(captured[0]?.tools).toEqual([]);
  expect(textOf(captured[1]!.messages[0]!)).toContain('Prior plan');
  expect(textOf(captured[1]!.messages.at(-1)!)).toBe('Active request');
});

it('retains thinking and text when a continuation reaches the final length-limited step', async () => {
  const events: RunEvent[] = [], recorded: Message[] = [], contexts: Context[] = [];
  const kernel = new ExecutionKernel(gateway(ctx => {
    contexts.push(ctx);
    const i = contexts.length;
    return answer([{ type: 'thinking', thinking: 'T' + i }, { type: 'text', text: 'F' + i },
      ...(i === 2 ? [toolCall('unfinished','x')] : [])], 'length');
  }, { ...model, input: ['text'] }), tools, 1, 2);
  const image = { type: 'image' as const, data: 'AA==', mimeType: 'image/png' };
  const messages: Message[] = [{ role: 'user', content: [image], timestamp: 1 }, answer([toolCall('image','x')], 'toolUse'),
    { role: 'toolResult', toolCallId: 'image', toolName: 'read_file', content: [image], isError: false, timestamp: 2 }];
  await expect(kernel.run({ prompt: '', config: {}, ctx: scope('/tmp'), messages }, e => events.push(e), async m => { recorded.push(m); })).resolves.toBe('F1F2');
  expect(contexts[0]!.messages.filter(m => m.role !== 'assistant').map(textOf)).toEqual(Array(2).fill('[image omitted: model does not support images]'));
  expect(events.at(-1)).toMatchObject({ type: 'message.final', text: 'F1F2', thinking: 'T1T2' });
  expect(recorded.map(m => m.role)).toEqual(['assistant','user','assistant']);
});

it('recovers independently from two loop episodes separated by different work', async () => {
  const paths = ['a','a','a','b','b','b'], steers: string[] = [];
  const kernel = new ExecutionKernel(gateway(ctx => {
    steers.push(ctx.systemPrompt ?? '');
    const next = paths.shift();
    return next ? answer([toolCall(String(steers.length), next)], 'toolUse') : answer([{ type: 'text', text: 'complete' }]);
  }), tools, 2, 8);
  await expect(kernel.run({ prompt: '', messages: [user('read')], config: {}, ctx: scope('/tmp') }, () => undefined, () => undefined)).resolves.toBe('complete');
  expect(steers.filter(s => s.includes('repeated'))).toHaveLength(2);
});

it('records parallel results in call order when cancellation arrives between completions', async () => {
  const abort = new AbortController(), events: RunEvent[] = [], steps: Message[] = [];
  const kernel = new ExecutionKernel(gateway(() => answer([toolCall('1','one'),toolCall('2','two')], 'toolUse')), {
    ...tools, execute: async (_name, input) => {
      if ((input as { path: string }).path === 'one') return { text: 'done', isError: false };
      abort.abort(new Error('stopped')); throw abort.signal.reason;
    }
  });
  await expect(kernel.run({ prompt: '', messages: [user('read')], config: {}, ctx: scope('/tmp', abort.signal) },
    e => events.push(e), m => { steps.push(m); })).rejects.toThrow('stopped');
  expect(steps.filter(m => m.role === 'toolResult').map(r => [r.toolCallId,r.isError])).toEqual([['1',false],['2',true]]);
  expect(events.map(e => e.type)).toEqual(['tool.start','tool.start','tool.result','tool.result']);
});
