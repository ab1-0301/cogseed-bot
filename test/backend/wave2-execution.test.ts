import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { downloadVerified } from '../../src/main/infra/download';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { z } from 'zod/v4';
import { openStateDb } from '../../src/main/infra/db';
import { ApprovalBroker } from '../../src/main/orchestration/approval-broker';
import { PermissionPolicy } from '../../src/main/orchestration/permission-policy';
import { Semaphore } from '../../src/main/infra/semaphore';
import { StreamBatch } from '../../src/main/ipc/batching';
import { compareVersions } from '../../src/main/infra/semver';
import { childResult } from '../../src/main/runtime/child-result';
import { shimTarget } from '../../src/main/runtime/executors/cli';
import { ToolRegistry, tool, type ToolContext } from '../../src/main/tools/registry';
import { fileTools } from '../../src/main/tools/fs';
import { completions } from '../../src/main/llm/completions';
import type { StreamChannel, StreamEvent } from '../../src/shared/ipc-contract';

function context(workspace: string): ToolContext {
  return {
    runId: 'r', cid: 'c', botId: 'b', spaceId: null, workspace, attachmentFiles: [], protectedRoots: [], mode: 'all_files_auto',
    signal: new AbortController().signal, commander: false,
    ask: async (_request, _signal, fallback) => { if (fallback !== 'allow') throw new Error('Unanticipated approval'); }
  };
}
it('flushes nested text before progress, tool and terminal events without reordering', () => {
  const sent: StreamEvent<StreamChannel>[] = [];
  const b = new StreamBatch(e => sent.push(e));
  const delta = (type: string, text: string): StreamEvent<'conversations.sendStream'> => ({ type: 'event', event: { stream: 'group', data: { type: 'process', data: { type, text } } } });
  b.write(delta('delta', 'a'));
  b.write(delta('delta', 'b'));
  b.write(delta('progress', '1'));
  b.write(delta('delta', 'c'));
  const end = { type: 'message' as const, turn_end: true, msg: { text: 'abc' } };
  b.write(end);
  b.flush();
  expect(sent).toEqual([delta('delta', 'ab'), delta('progress', '1'), delta('delta', 'c'), end]);
});
it('isolates pending approvals by run and applies an exact grant within its session', async () => {
  const db = openStateDb(':memory:');
  const ids: string[] = [];
  const broker = new ApprovalBroker(new PermissionPolicy(db), (channel, data) => { if (channel === 'bash:permission' && 'request_id' in data) ids.push(data.request_id); }, () => { });
  const req = { kind: 'bash' as const, command: 'pwd', cwd: '/work', reason: 'review' };
  const scope = { runId: 'first', cid: 'cid', botId: 'bot', botName: 'Bot' }, signal = new AbortController().signal;
  const first = broker.request(scope, req, signal), second = broker.request({ ...scope, runId: 'second' }, req, signal);
  await vi.waitFor(() => expect(ids).toHaveLength(2));
  broker.cancel('first');
  await expect(first).rejects.toMatchObject({ code: 'E_ABORT' });
  broker.respond(ids[1]!, 'bash', 'allow_always');
  await second;
  await broker.request({ ...scope, runId: 'third', botId: 'peer' }, req, signal);
  expect(ids).toHaveLength(2);
  const other = broker.request({ ...scope, cid: 'other' }, req, signal);
  await vi.waitFor(() => expect(ids).toHaveLength(3));
  broker.respond(ids[2]!, 'bash', 'deny');
  await expect(other).rejects.toMatchObject({ code: 'E_APPROVAL_DENIED' });
  broker.dispose();
  db.close();
});
it('expires tools that ignore their signal and removes aborted semaphore waiters', async () => {
  const registry = new ToolRegistry([tool({
    name: 'hold', description: 'deadline fixture', readOnly: true, risk: 'safe', input: z.strictObject({}),
    execute: () => new Promise(() => { })
  })], 15);
  const result = await registry.execute('hold', {}, context(tmpdir()));
  expect(JSON.parse(result.text).code).toBe('E_RUNTIME_TOOL_TIMEOUT');
  const slots = new Semaphore(1), controller = new AbortController(), release = await slots.acquire(controller.signal);
  const waiting = slots.acquire(controller.signal);
  controller.abort();
  await expect(waiting).rejects.toThrow();
  release();
  (await slots.acquire(new AbortController().signal))();
});
it('preserves dollar replacement literals and searches both permission modes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wave2-files-'));
  try {
    const registry = new ToolRegistry(fileTools()), ctx = context(dir), path = join(dir, 'input.txt');
    await writeFile(path, 'from from');
    const value = await registry.execute('edit_file', { path, old_text: 'from', new_text: '$& $$', replace_all: true }, ctx);
    expect(value.isError).toBe(false);
    expect(await readFile(path, 'utf8')).toBe('$& $$ $& $$');
    for (const mode of ['workspace_approval', 'all_files_auto'] as const) {
      const out = await registry.execute('grep_files', { path: dir, query: '$&' }, { ...ctx, mode });
      expect(JSON.parse(out.text)).toMatchObject({ matches: [{ path: await realpath(path) }], truncated: false });
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
it('compares prerelease identifiers numerically and resolves npm Windows assignment shims', () => {
  expect(compareVersions('2.0.0-rc.10', '2.0.0-rc.2')).toBeGreaterThan(0);
  expect(compareVersions('2.0.0-rc.10', '2.0.0')).toBeLessThan(0);
  expect(compareVersions('1.0.0+one', '1.0.0+two')).toBe(0);
  expect(shimTarget('SET "NPM_CLI_JS=%~dp0node_modules\\npm\\bin\\npm-cli.js"', 'C:\\tool')).toBe('C:\\tool\\node_modules\\npm\\bin\\npm-cli.js');
});

it('keeps host result blocks out of replies and accepts only a single terminal Markdown fence', () => {
  const result = { status: 'partial', summary: 'One file prepared', files: [join(tmpdir(), 'report.md')], open_questions: ['Which audience?'] };
  const block = (body: string) => ['```cogseed-result', body, '```'].join('\r\n');
  const valid = block(JSON.stringify(result));
  expect(childResult('Prepared.\r\n' + valid)).toEqual({ reply: 'Prepared.', structured: result });
  for (const [message, code] of [
    ['completed', 'missing'], ['Example ' + valid, 'missing'], ['````markdown\n' + valid + '\n````', 'missing'],
    [valid + '\nProse after the block', 'invalid_block'], [valid + '\n' + valid, 'invalid_block'],
    ['```cogseed-result\n{', 'invalid_block'], [block('{'), 'invalid_json'], [block('[]'), 'invalid_shape'],
    [block(JSON.stringify({ ...result, files: ['relative.md'] })), 'invalid_shape'],
  ]) expect(childResult(message!).structuredError).toBe(code);
});

it('verifies a resumed HTTP transfer against the complete installer before publishing it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wave2-download-'));
  const bytes = Buffer.from('installer bytes from both responses'), offset = 8;
  const requests: Array<string | undefined> = [];
  const server = createServer((req, res) => {
    requests.push(req.headers.range);
    res.writeHead(206, { 'content-range': `bytes ${offset}-${bytes.length - 1}/${bytes.length}` });
    res.end(bytes.subarray(offset));
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const file = join(dir, 'installer'), info = {
      url: 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/package',
      sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length,
    };
    const run = () => downloadVerified(info, file, true, fetch, new AbortController().signal, () => {});
    await writeFile(file + '.part', bytes.subarray(0, offset));
    await expect(run()).resolves.toEqual({ received: bytes.length, total: bytes.length });
    expect(await readFile(file)).toEqual(bytes);
    await writeFile(file + '.part', Buffer.alloc(offset));
    await expect(run()).rejects.toMatchObject({ code: 'E_UPDATE_DIGEST' });
    expect(await readFile(file)).toEqual(bytes);
    expect(requests).toEqual(['bytes=8-', 'bytes=8-']);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});

it('parses zero-argument OpenAI completion tool calls with empty arguments string', async () => {
  const sse = [
    'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"list_connector_tools","arguments":""}}]},"finish_reason":null}]}',
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}',
    'data: [DONE]',
    '',
  ].join('\n\n');
  const http: typeof fetch = async () => new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const events: unknown[] = [];
  for await (const ev of completions(http, {
    id: 'm', name: 'm', provider: 'openai-compatible', api: 'openai-completions', baseUrl: 'https://api.example.com/v1',
    reasoning: false, input: ['text'], contextWindow: 8192, maxTokens: 1024, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }, { messages: [{ role: 'user', content: 'hi', timestamp: 0 }] }, undefined, new AbortController().signal)) {
    events.push(ev);
  }
  expect(events).toContainEqual({
    type: 'tool.call',
    call: { type: 'toolCall', id: 'call_1', name: 'list_connector_tools', arguments: {} },
  });
});
