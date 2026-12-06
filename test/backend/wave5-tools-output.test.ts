import { mkdir, readFile, readdir, realpath, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context } from '@earendil-works/pi-ai';
import { expect, it, vi } from 'vitest';
import { z } from 'zod/v4';
import { capture } from '../../src/main/infra/child';
import { utf8Prefix, utf8Suffix } from '../../src/main/infra/text';
import { ApprovalBroker } from '../../src/main/orchestration/approval-broker';
import { PermissionPolicy } from '../../src/main/orchestration/permission-policy';
import { TurnOrchestrator } from '../../src/main/orchestration/turn-orchestrator';
import { ExecutionKernel } from '../../src/main/runtime/kernel';
import { bashTool } from '../../src/main/tools/bash';
import { fileTools } from '../../src/main/tools/fs';
import { outputSpill } from '../../src/main/tools/output';
import { tool, ToolRegistry } from '../../src/main/tools/registry';
import { webTool } from '../../src/main/tools/web';
import { groupEvent, sendEvent } from '../../src/shared/ipc-models';
import { answer, fixture, gateway, model, scope } from './fixtures';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAEElEQVR4nGP4w8AARAwQCgAfjgPxzzTeXgAAAABJRU5ErkJggg==';
const jpeg = '/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYwLjMuMTAwAP/bAEMACAQEBAQEBQUFBQUFBgYGBgYGBgYGBgYGBgYGBgcHBwgICAcHBwYGBwcICAgICQkJCAgICAkJCgoKDAwLCw4ODhERFP/EAEwAAQEAAAAAAAAAAAAAAAAAAAAGAQEBAAAAAAAAAAAAAAAAAAAGBxABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIAAIAAgMBIgACEQADEQD/2gAMAwEAAhEDEQA/AIsAUX9//9k=';
const webp = 'UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoCAAIAAgA0JaACdLoB+AADsAD+8Oj3/yC5YXXI1/8gP+QH/ID/+PIAAAA=';
const gif = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

it('preserves independently bounded UTF-8 heads and tails, live chunks and the full overflow streams', async () => {
  const f = await fixture(), dir = f.paths.toolOutputs;
  try {
    await mkdir(dir);
    const chunks = { stdout: '', stderr: '' };
    const script = [
      "const body = Buffer.from('文😀'.repeat(30000));",
      "for (const name of ['stdout', 'stderr']) process[name].write(Buffer.concat([Buffer.from(name + '\\n'), body.subarray(0, 2)]));",
      "setTimeout(() => { for (const name of ['stdout', 'stderr']) process[name].write(Buffer.concat([body.subarray(2), Buffer.from('\\n' + name + '-end')])); }, 20);"
    ].join('\n');
    const ctx = { ...scope(f.paths.workspace), outputDir: dir };
    const result = await capture('node', ['-e', script], ctx.workspace, ctx.signal, undefined, undefined,
      (stream, text) => { chunks[stream] += text; }, outputSpill(ctx));
    for (const name of ['stdout', 'stderr'] as const) {
      const all = name + '\n' + '文😀'.repeat(30000) + '\n' + name + '-end';
      const head = utf8Prefix(all, 32768), tail = utf8Suffix(all, 98304);
      expect(chunks[name]).toBe(all);
      expect(result[name]).toBe(head + '\n...[' + Buffer.byteLength(all.slice(head.length, -tail.length)) + ' bytes omitted]...\n' + tail);
      expect(head + tail).not.toContain('\uFFFD');
      expect(await readFile(result[name === 'stdout' ? 'stdoutPath' : 'stderrPath']!, 'utf8')).toBe(all);
    }
    expect(utf8Suffix('a😀界', 5)).toBe('界');
    expect(utf8Suffix('😀', 3)).toBe('');
    expect(utf8Suffix('界a', 0)).toBe('');
  } finally { await f.close(); }
});

it('spills a complete oversized result atomically and grants paged reads and searches only inside the log directory', async () => {
  const f = await fixture(), dir = f.paths.toolOutputs;
  const line = '一条 UTF-8 🔎 log record\n', middle = 'only-in-the-middle';
  const value = line.repeat(60000) + middle + '\n' + line.repeat(60000) + 'final-error';
  try {
    await mkdir(dir);
    const stale = join(dir, 'old-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.txt'), unrelated = join(dir, 'notes.txt');
    await Promise.all([writeFile(stale, 'expired'), writeFile(unrelated, 'keep')]);
    await Promise.all([stale, unrelated].map(file => utimes(file, 1, 1)));
    const ctx = { ...scope(f.paths.workspace), outputDir: dir, readRoots: [dir], protectedRoots: [join(f.root, 'data')] };
    const registry = new ToolRegistry([...fileTools(), tool({ name: 'logs', description: 'Fixture output', readOnly: true, risk: 'safe',
      input: z.strictObject({}), execute: () => value })]);
    const result = await registry.execute('logs', {}, ctx);
    const notice = /\n\.\.\.\[(\d+) bytes omitted; saved to (.+?)\]\.\.\.\n/u.exec(result.text)!;
    const file = notice[2]!, head = result.text.slice(0, notice.index), tail = result.text.slice(notice.index + notice[0].length);
    expect(head).toBe(utf8Prefix(value, 16384));
    expect(value.endsWith(tail)).toBe(true);
    expect(tail).toContain('final-error');
    expect(Number(notice[1])).toBe(Buffer.byteLength(value) - Buffer.byteLength(head + tail));
    expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(65536);
    expect(await readFile(file, 'utf8')).toBe(value);
    expect(await readdir(dir)).toEqual(expect.arrayContaining(['notes.txt', expect.stringMatching(/^run-[\da-f-]{36}\.txt$/)]));
    expect(await readdir(dir)).toHaveLength(2);
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);
    const run = async (name: string, args: unknown) => JSON.parse((await registry.execute(name, args, ctx)).text);
    expect(await run('read_file', { path: file, offset: 60001, limit: 1 })).toMatchObject({ text: ' 60001  ' + middle, truncated: true });
    for (const path of [dir, file]) expect(await run('grep_files', { path, query: middle })).toEqual({
      matches: [{ path: await realpath(file), line: 60001, text: middle }], truncated: false });
    const frequent = await run('grep_files', { path: file, query: 'log record', contextLines: 2 });
    expect(frequent.truncated).toBe(true); expect(frequent.matches).toHaveLength(50);
    expect(await run('write_file', { path: file, content: 'overwrite' })).toMatchObject({ code: 'E_PATH_DENIED' });
    expect(await run('read_file', { path: join(f.paths.local, 'private.txt') })).toMatchObject({ code: 'E_PATH_DENIED' });
  } finally { await f.close(); }
});

it('follows all five redirect statuses, resolves relative locations and cancels every intermediate body', async () => {
  const cancel = vi.fn(), urls: string[] = [], ctx = scope(process.cwd());
  const statuses = [301, 302, 303, 307, 308], locations = ['../b', '/c', 'https://1.1.1.1/d', '?q=1', '/final'];
  const http: typeof fetch = async (url, init) => {
    expect(init).toMatchObject({ redirect: 'manual', signal: ctx.signal });
    const n = urls.push(String(url)) - 1;
    return n < locations.length ? new Response(new ReadableStream({ cancel }), { status: statuses[n]!, headers: { Location: locations[n]! } })
      : new Response('<p>docs</p>', { headers: { 'content-type': 'text/html' } });
  };
  expect(await webTool(http).run({ url: 'https://8.8.8.8/a/start' }, ctx)).toBe('docs');
  expect(urls).toEqual(['https://8.8.8.8/a/start', 'https://8.8.8.8/b', 'https://8.8.8.8/c', 'https://1.1.1.1/d', 'https://1.1.1.1/d?q=1', 'https://1.1.1.1/final']);
  expect(cancel).toHaveBeenCalledTimes(5);
});

it.each([
  ['private address', 'https://127.0.0.1/private', 'E_PRIVATE_HOST', 1],
  ['unsafe scheme', 'http://8.8.8.8/', 'E_EXTERNAL_URL', 1],
  ['fragment loop', '/start#fragment', 'E_WEB_REDIRECT', 1],
  ['missing Location', '', 'E_WEB_REDIRECT', 1],
  ['hop limit', 'next', 'E_WEB_REDIRECT', 6],
])('stops at a %s before issuing another request', async (_, location, code, expected) => {
  const cancel = vi.fn(), http = vi.fn(async () => new Response(new ReadableStream({ cancel }), { status: 302,
    headers: location ? { Location: location === 'next' ? '/' + http.mock.calls.length : String(location) } : {} }));
  await expect(webTool(http).run({ url: 'https://8.8.8.8/start' }, scope(process.cwd()))).rejects.toMatchObject({ code });
  expect(http).toHaveBeenCalledTimes(Number(expected));
  expect(cancel).toHaveBeenCalledTimes(Number(expected));
});

it('reads real image formats, rejects forged signatures and enforces the image size limit', async () => {
  const f = await fixture(), ctx = scope(f.paths.workspace);
  const registry = new ToolRegistry([...fileTools(), tool({ name: 'ordinary', description: 'Normal JSON', readOnly: true, risk: 'safe',
    input: z.strictObject({}), execute: () => ({ text: 'data', images: [], isError: true }) })]);
  try {
    for (const [ext, mimeType, data] of [['PNG', 'image/png', png], ['jpg', 'image/jpeg', jpeg], ['jpeg', 'image/jpeg', jpeg],
      ['gif', 'image/gif', gif], ['webp', 'image/webp', webp]] as const) {
      const path = join(ctx.workspace, 'pixel.' + ext), bytes = Buffer.from(data, 'base64');
      await writeFile(path, bytes);
      expect(await registry.execute('read_file', { path }, ctx)).toEqual({ isError: false,
        text: '[image: ' + await realpath(path) + ', ' + mimeType + ', ' + bytes.length + ' bytes]', images: [{ type: 'image', mimeType, data }] });
    }
    const path = join(ctx.workspace, 'forged.png');
    for (const invalid of [Buffer.from(jpeg, 'base64'), Buffer.from('plain text'), Buffer.from('89504e47', 'hex')]) {
      await writeFile(path, invalid);
      expect(JSON.parse((await registry.execute('read_file', { path }, ctx)).text).code).toBe('E_BINARY_FILE');
    }
    await writeFile(path, Buffer.concat([Buffer.from(png, 'base64'), Buffer.alloc(4 * 1024 * 1024)]));
    expect(JSON.parse((await registry.execute('read_file', { path }, ctx)).text).code).toBe('E_FILE_SIZE');
    expect(await registry.execute('ordinary', {}, ctx)).toEqual({ text: '{"text":"data","images":[],"isError":true}', isError: false });
  } finally { await f.close(); }
});

it.each([true, false])('filters a fresh tool image for the selected model (vision %s)', async vision => {
  const f = await fixture(), ctx = scope(f.paths.workspace), contexts: Context[] = [];
  try {
    await writeFile(join(ctx.workspace, 'sample.png'), Buffer.from(png, 'base64'));
    const native = new ExecutionKernel(gateway(context => {
      contexts.push(context);
      return contexts.length === 1 ? answer([{ type: 'toolCall', id: 'photo', name: 'read_file', arguments: { path: 'sample.png' } }], 'toolUse')
        : answer([{ type: 'text', text: 'done' }]);
    }, { ...model, input: vision ? ['text', 'image'] : ['text'] }), new ToolRegistry(fileTools()));
    await native.run({ prompt: '', messages: [{ role: 'user', content: 'Inspect the pixel', timestamp: 0 }], config: {}, ctx }, vi.fn(), vi.fn());
    expect(contexts[1]!.messages.at(-1)).toMatchObject({ role: 'toolResult', toolCallId: 'photo', content: [
      { type: 'text', text: expect.stringContaining('image/png') },
      vision ? { type: 'image', mimeType: 'image/png', data: png } : { type: 'text', text: '[image omitted: model does not support images]' }
    ] });
  } finally { await f.close(); }
});

it('commits ordered edits once, reports numbered replacements and rolls back a later failed or ambiguous hunk', async () => {
  const f = await fixture(), ctx = scope(f.paths.workspace), registry = new ToolRegistry(fileTools()), path = join(ctx.workspace, 'file.txt');
  const edit = async (args: object) => JSON.parse((await registry.execute('edit_file', { path, ...args }, ctx)).text);
  const change = (from: string, to: string) => ({ old_text: from, new_text: to });
  try {
    await writeFile(path, 'header\nA\nx x\n');
    const receipt = await edit({ edits: [change('A', 'B\nC'), change('C', 'DONE'), { ...change('x', '$&'), replace_all: true }] });
    expect(receipt).toMatchObject({ path: await realpath(path), status: 'modified', replacements: 4 });
    for (const line of ['- 2: A', '+ 2: B', '+ 3: C', '- 3: C', '+ 3: DONE', '- 4: x', '+ 4: $&']) expect(receipt.snippet).toContain(line);
    const expected = 'header\nB\nDONE\n$& $&\n';
    expect(await readFile(path, 'utf8')).toBe(expected);
    for (const [hunk, code] of [[change('absent', 'x'), 'E_EDIT_MATCH'], [change('$&', 'x'), 'E_EDIT_AMBIGUOUS']] as const) {
      expect(await edit({ edits: [change('B', 'temp'), hunk] })).toMatchObject({ code });
      expect(await readFile(path, 'utf8')).toBe(expected);
    }
    for (const args of [{}, { edits: [] }, { edits: [change('B', '')], ...change('x', '') },
      { edits: [change('B', '')], replace_all: true }, { edits: Array(51).fill(change('x', 'xx')) }])
      expect(await edit(args)).toMatchObject({ code: 'E_TOOL_INPUT' });
    expect(await edit({ old_text: 'header\n', new_text: '' })).toMatchObject({ replacements: 1 });
    expect((await edit({ edits: Array.from({ length: 50 }, (_, i) => change(i ? 'z'.repeat(160) + i : 'DONE', 'z'.repeat(160) + (i + 1))) })).snippet.length).toBeLessThanOrEqual(4000);
  } finally { await f.close(); }
});

it('streams throttled bash chunks with the model call ID before exit, flushes stderr and persists only the final receipt', async () => {
  const f = await fixture(), cid = f.threads.create('personal-assistant', null, 'Live build');
  f.settings.set('localExecMode', 'all_files_auto');
  const approvals = new ApprovalBroker(new PermissionPolicy(f.db), vi.fn(), (_scope, id) => queueMicrotask(() => approvals.respond(id, 'bash', 'allow_once')));
  const windows = process.platform === 'win32';
  const command = windows ?
    "[Console]::Out.Write('ready'); while (!(Test-Path release.txt)) { Start-Sleep -Milliseconds 50 }; [Console]::Out.Write([IO.File]::ReadAllText((Resolve-Path burst.txt))); [Console]::Error.Write('last'); exit 7" :
    "printf ready; while [ ! -f release.txt ]; do sleep 0.05; done; cat burst.txt; printf last >&2; exit 7";
  const kernel = new ExecutionKernel(gateway(context => context.messages.some(m => m.role === 'toolResult') ? answer([{ type: 'text', text: 'finished' }])
    : answer([{ type: 'toolCall', id: 'build-42', name: 'bash', arguments: { command, timeoutMs: 5000 } }], 'toolUse')), new ToolRegistry([bashTool]));
  const dir = f.paths.toolOutputs;
  const turns = new TurnOrchestrator(f.db, f.threads, f.bots, f.spaces, f.settings, approvals, kernel, { run: vi.fn() }, { run: vi.fn() },
    join(f.root, 'data'), vi.fn(), undefined, [dir], undefined, dir);
  try {
    const burst = 'b'.repeat(1024 * 1024) + '\nlast build line', chunks = { stdout: [] as string[], stderr: [] as string[] };
    await mkdir(dir); await writeFile(join(f.paths.workspace, 'burst.txt'), burst);
    const types: string[] = [];
    const started = performance.now();
    for await (const event of turns.stream({ cid, content: 'build' }, new AbortController().signal)) {
      types.push(event.type);
      if (event.type === 'tool.result') {
        const receiptPath = /; saved to (.+?)\]\.\.\.\n/.exec(event.text)![1]!;
        const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
        expect(receipt).toMatchObject({ exitCode: 7, stderr: 'last' });
        expect(await readFile(receipt.stdoutPath, 'utf8')).toBe('ready' + burst);
      }
      if (event.type !== 'tool.output') continue;
      expect(groupEvent.parse(event)).toEqual(event);
      expect(sendEvent.parse(event)).toEqual(event);
      expect(event).toMatchObject({ id: 'build-42', name: 'bash' });
      expect(Buffer.byteLength(event.text)).toBeLessThanOrEqual(4096);
      chunks[event.stream].push(event.text);
      if (event.text === 'ready') await writeFile(join(f.paths.workspace, 'release.txt'), '');
    }
    expect(chunks.stdout[0]).toBe('ready');
    expect(chunks.stdout.join('')).toContain(' bytes omitted]...');
    expect(chunks.stdout.at(-1)).toMatch(/last build line$/);
    expect(chunks.stderr).toEqual(['last']);
    expect(chunks.stdout.length).toBeLessThanOrEqual(Math.ceil((performance.now() - started) / 150) + 1);
    expect(types.indexOf('tool.start')).toBeLessThan(types.indexOf('tool.output'));
    expect(types.lastIndexOf('tool.output')).toBeLessThan(types.indexOf('tool.result'));
    expect(f.db.prepare("SELECT count(*) AS n FROM run_events WHERE type='tool.output'").get()).toEqual({ n: 0 });
    expect(f.db.prepare('SELECT count(*) AS n FROM model_steps').get()).toEqual({ n: 3 });
  } finally { await turns.dispose(); approvals.dispose(); await f.close(); }
}, 10000);
