import { execFile } from 'node:child_process';
import { rename, readdir, mkdir, readFile, symlink, truncate, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { WorkspaceCheckpoints } from '../../src/main/domains/checkpoints';
import { ApprovalBroker } from '../../src/main/orchestration/approval-broker';
import { PermissionPolicy } from '../../src/main/orchestration/permission-policy';
import { TurnOrchestrator } from '../../src/main/orchestration/turn-orchestrator';
import { ExecutionKernel } from '../../src/main/runtime/kernel';
import { fileTools } from '../../src/main/tools/fs';
import { HookRunner } from '../../src/main/runtime/hooks';
import { checkpointHooks } from '../../src/main/orchestration/turn-checkpoint';
import { ToolRegistry } from '../../src/main/tools/registry';
import { answer, fixture, gateway } from './fixtures';

const unused = () => { throw new Error('Unexpected executor'); };

it('diffs and restores a real worktree, preserving the main Git index, ignored files and nested repositories', async () => {
  const f = await fixture(), workspace = f.paths.workspace;
  const cid = f.threads.create('personal-assistant', null, 'Snapshot'), other = f.threads.create('personal-assistant', null, 'Other');
  const checkpoints = new WorkspaceCheckpoints(f.db, f.paths.local), runGit = promisify(execFile);
  const git = (...args: string[]) => runGit('git', args, { cwd: workspace, windowsHide: true });
  const path = (name: string) => join(workspace, name);
  try {
    await git('init', '--quiet');
    await writeFile(path('.gitignore'), '!.env\n!huge.bin\n');
    await writeFile(path('.gitattributes'), 'edit.txt text eol=crlf ident\n');
    await writeFile(path('.git/info/exclude'), 'local-cache\n');
    await writeFile(path('.env'), 'secret=0');
    await writeFile(path('edit.txt'), 'first\n$Id$\n');
    await writeFile(path('remove.txt'), 'keep\n');
    await writeFile(path('huge.bin'), '');
    await truncate(path('huge.bin'), 10 * 1024 * 1024 + 1);
    await mkdir(path('nested'));
    await git('init', '--quiet', 'nested');
    await writeFile(path('nested/content'), 'nested source');
    await git('add', 'edit.txt');
    const index = await readFile(path('.git/index')), head = await readFile(path('.git/HEAD'));
    const pre = (await checkpoints.capture(workspace, { cid, label: 'pre-turn' }))!;
    await writeFile(path('edit.txt'), 'second\n');
    await unlink(path('remove.txt'));
    await mkdir(path('added'));
    await writeFile(path('added/new.txt'), 'new\n');
    await writeFile(path('.env'), 'secret=1');
    await writeFile(path('local-cache'), 'local only');
    const diff = await checkpoints.diff(workspace, pre.checkpointId);
    expect(diff.files).toEqual([
      { path: 'added/new.txt', status: 'added', additions: 1, deletions: 0 },
      { path: 'edit.txt', status: 'modified', additions: 1, deletions: 2 },
      { path: 'remove.txt', status: 'deleted', additions: 0, deletions: 1 }
    ]);
    expect(diff.patch).toContain('+second');
    await expect(checkpoints.revert(workspace, pre.checkpointId, other)).rejects.toMatchObject({ code: 'E_NOT_FOUND' });
    const { safety } = await checkpoints.revert(workspace, pre.checkpointId, cid);
    expect(safety).toMatchObject({ label: 'pre-revert', changedFiles: 3 });
    expect((await checkpoints.diff(workspace, pre.checkpointId, safety.checkpointId, cid)).files).toEqual(diff.files);
    expect(await readFile(path('edit.txt'), 'utf8')).toBe('first\n$Id$\n');
    expect(await readFile(path('remove.txt'), 'utf8')).toBe('keep\n');
    await expect(readFile(path('added/new.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(path('.env'), 'utf8')).toBe('secret=1');
    expect(await readFile(path('local-cache'), 'utf8')).toBe('local only');
    expect(await readFile(path('nested/content'), 'utf8')).toBe('nested source');
    expect(await readFile(path('.git/index'))).toEqual(index);
    expect(await readFile(path('.git/HEAD'))).toEqual(head);
    await checkpoints.revert(workspace, safety.checkpointId, cid);
    expect(await readFile(path('added/new.txt'), 'utf8')).toBe('new\n');
    expect(await checkpoints.list(workspace, cid)).toHaveLength(3);
  } finally { await f.close(); }
});

it('bounds the patch at a UTF-8 boundary and refuses to overwrite excluded files', async () => {
  const f = await fixture(), workspace = f.paths.workspace, file = join(workspace, 'notes.txt');
  const checkpoints = new WorkspaceCheckpoints(f.db, f.paths.local), cid = f.threads.create('personal-assistant', null, 'Large patch');
  try {
    await writeFile(file, 'original');
    const before = (await checkpoints.capture(workspace, { cid, label: 'pre-turn' }))!;
    await writeFile(file, '中文🧪\n'.repeat(35_000));
    const diff = await checkpoints.diff(workspace, before.checkpointId);
    expect(diff.truncated).toBe(true);
    expect(Buffer.byteLength(diff.patch)).toBeLessThanOrEqual(256 * 1024);
    expect(diff.patch).not.toContain('\uFFFD');
    await truncate(file, 10 * 1024 * 1024 + 1);
    await expect(checkpoints.revert(workspace, before.checkpointId)).rejects.toMatchObject({ code: 'E_CHECKPOINT_CONFLICT' });
    if (process.platform !== 'win32') {
      await unlink(file);
      const external = join(f.root, 'outside');
      await writeFile(external, 'outside');
      await symlink(external, file);
      await checkpoints.revert(workspace, before.checkpointId);
      expect(await readFile(external, 'utf8')).toBe('outside');
      expect(await readFile(file, 'utf8')).toBe('original');
    }
  } finally { await f.close(); }
});

it('captures one pre-turn snapshot and a post-turn snapshot only when the kernel changes files', async () => {
  const f = await fixture(), cid = f.threads.create('personal-assistant', null, 'Automatic'), workspace = f.paths.workspace;
  const checkpoints = new WorkspaceCheckpoints(f.db, f.paths.local);
  const approvals = new ApprovalBroker(new PermissionPolicy(f.db), () => undefined, unused);
  f.settings.set('localExecMode', 'all_files_auto');
  const hooks = new HookRunner([checkpointHooks(checkpoints)]);
  let step = 0;
  const kernel = new ExecutionKernel(gateway(() => {
    const at = step++;
    return at % 2 ? answer([{ type: 'text', text: 'Saved' }]) : answer([
      { type: 'toolCall', id: 'write-' + at, name: 'write_file', arguments: { path: 'state.txt', content: 'updated' } }
    ], 'toolUse');
  }), new ToolRegistry(fileTools(), undefined, undefined, hooks));
  const turns = new TurnOrchestrator(f.db, f.threads, f.bots, f.spaces, f.settings, approvals, kernel,
    { run: unused }, { run: unused }, join(f.root, 'data'), () => undefined, undefined, [], hooks);
  try {
    await writeFile(join(workspace, 'state.txt'), 'original');
    const changed = turns.send({ cid, content: 'write' });
    await expect(changed.result).resolves.toBe('Saved');
    const noChange = turns.send({ cid, content: 'repeat' });
    await noChange.result;
    const rows = await checkpoints.list(workspace, cid);
    expect(rows.map(row => [row.label, row.runId])).toEqual([
      ['pre-turn', noChange.id], ['post-turn', changed.id], ['pre-turn', changed.id]
    ]);
    expect((await checkpoints.diff(workspace, rows[2]!.checkpointId, rows[1]!.checkpointId)).patch).toContain('+updated');
    if (process.platform !== 'win32') {
      vi.stubEnv('PATH', f.root);
      await expect(checkpoints.list(workspace, cid)).rejects.toMatchObject({ code: 'E_CHECKPOINT_UNAVAILABLE' });
      await expect(turns.send({ cid, content: 'write without Git' }).result).resolves.toBe('Saved');
    }
  } finally { vi.unstubAllEnvs(); await turns.dispose(); approvals.dispose(); await f.close(); }
});

it('restores the original spelling of a tracked case-only rename', async () => {
  const f = await fixture(), dir = f.paths.workspace, cid = f.threads.create('personal-assistant', null, 'Case rename');
  const checkpoints = new WorkspaceCheckpoints(f.db, f.paths.local);
  try {
    await writeFile(join(dir, 'Readme.md'), 'original');
    const before = (await checkpoints.capture(dir, { cid, label: 'initial' }))!;
    await rename(join(dir, 'Readme.md'), join(dir, 'README.md'));
    await writeFile(join(dir, 'README.md'), 'changed');
    await checkpoints.revert(dir, before.checkpointId, cid);
    expect(await readdir(dir)).toEqual(['Readme.md']);
    expect(await readFile(join(dir, 'Readme.md'), 'utf8')).toBe('original');
  } finally { await f.close(); }
});
