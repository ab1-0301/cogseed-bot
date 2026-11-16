import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { runRuntimeFileTool, type RuntimeToolCallContext } from '../../../../../src/main/features/cogseed_runtime/kernel/tools/file-tools';
import { createReadReuseCache } from '../../../../../src/main/features/cogseed_runtime/kernel/read-reuse';
import { DEFAULT_RUNTIME_TOOL_POLICY } from '../../../../../src/main/features/cogseed_runtime/kernel/config';

let root: string;
let ctx: RuntimeToolCallContext;
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-reuse-')));
  const cache = createReadReuseCache();
  let version = 'v1';
  ctx = {
    userId: 'u', runtimeSessionId: 's', allowedRoots: [root], writableRoots: [root], workspaceRoot: root,
    pcDir: process.cwd(), toolPolicy: { ...DEFAULT_RUNTIME_TOOL_POLICY, fileRead: 'explicit_roots', fileWrite: 'explicit_writable_roots' },
    readReuse: cache, contentVersion: () => version,
    beforeAction: async () => undefined,
  };
  (ctx as unknown as { setVersion: (next: string) => void }).setVersion = (next: string) => { version = next; };
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

async function read(): Promise<string> {
  const result = await runRuntimeFileTool('read_file', { path: path.join(root, 'a.txt') }, ctx, {
    userId: 'u', runtimeSessionId: 's',
  });
  return result.content;
}

it('reuses only with a trusted version and invalidates after a write', async () => {
  fs.writeFileSync(path.join(root, 'a.txt'), 'one');
  expect(await read()).toContain('one');
  fs.writeFileSync(path.join(root, 'a.txt'), 'two');
  // Same trusted version => served from the snapshot, not the changed file.
  expect(await read()).toContain('one');
  (ctx as unknown as { setVersion: (next: string) => void }).setVersion('v2');
  expect(await read()).toContain('two');
  const written = await runRuntimeFileTool('write_file', { path: path.join(root, 'a.txt'), content: 'three' }, ctx, {
    userId: 'u', runtimeSessionId: 's',
  });
  expect(written.isError, written.content).not.toBe(true);
  expect(await read()).toContain('three');
});

it('freshness=verify reads storage even when a trusted snapshot entry exists', async () => {
  const target = path.join(root, 'a.txt');
  fs.writeFileSync(target, 'snapshot-one');
  expect(await read()).toContain('snapshot-one');
  fs.writeFileSync(target, 'live-two');
  const verified = await runRuntimeFileTool('read_file', { path: target, freshness: 'verify' }, ctx,
    { userId: 'u', runtimeSessionId: 's' });
  expect(verified.isError).not.toBe(true);
  expect(verified.content).toContain('live-two');
  expect(verified.content).toContain('freshness="verified"');
  expect(verified.content).not.toContain('snapshot-one');
});
