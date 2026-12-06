import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { wrapOsSandbox, assessBashRisk } from '../../src/main/infra/sandbox';
import { openStateDb } from '../../src/main/infra/db';
import { capture } from '../../src/main/infra/child';
import { Skills } from '../../src/main/domains/skills';
import { skillTool } from '../../src/main/tools/skill';
import type { ToolContext } from '../../src/main/tools/registry';

it.runIf(process.platform === 'darwin')('executes a real sandboxed shell and denies protected files on macOS', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sb-')), workspace = join(root, 'workspace'), ssh = join(root, '.ssh'), data = join(root, 'data');
  const run = async (args: string[]) => {
    const wrapped = await wrapOsSandbox('/bin/sh', args, { cwd: workspace, writeRoots: [workspace] });
    return promisify(execFile)(wrapped.cmd, wrapped.args, { cwd: wrapped.cwd });
  };
  try {
    vi.stubEnv('HOME', root);
    vi.stubEnv('COGSEED_WORKSPACE_ROOT', data);
    for (const dir of [workspace, ssh, data]) await mkdir(dir);
    for (const dir of [ssh, data]) await writeFile(join(dir, 'fixture'), 'private fixture');
    expect((await run(['-c', 'pwd'])).stdout.trim()).toBe(await realpath(workspace));
    for (const dir of [ssh, data]) await expect(run(['-c', 'cat "$1"', 'sh', join(dir, 'fixture')])).rejects.toMatchObject({ code: 1, signal: null });
  } finally { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); }
});

it.runIf(process.platform === 'darwin')('runs a trusted staged skill with the real Node sidecar and runner', async () => {
  const root = await mkdtemp(join(tmpdir(), 'skill-test-')), custom = join(root, 'custom'), workspace = join(root, 'work');
  const db = openStateDb(':memory:');
  try {
    await mkdir(custom); await mkdir(workspace);
    const skills = new Skills(db, custom, join(root, 'market'));
    await skills.import('hello', [{ path: 'SKILL.md', content: '---\nname: Hello\n---\n' },
      { path: 'scripts/hello.cjs', content: 'module.exports = ({args}) => ({ greeting: args[0] })' }]);
    const ctx: ToolContext = { cid: 'c', runId: 'r', botId: 'b', spaceId: null, workspace, protectedRoots: [],
      attachmentFiles: [], commander: true, mode: 'workspace_approval', ask: async () => undefined, signal: new AbortController().signal };
    const runner = skillTool(skills, 'node', resolve('bin/run-skill.cjs'), () => true).find(t => t.model.name === 'run_skill')!;
    expect(await runner.run({ skill_id: 'hello', script: 'hello.cjs', args: ['world'] }, ctx)).toMatchObject({ exitCode: 0, stdout: '{"greeting":"world"}\n' });
  } finally { db.close(); await rm(root, { recursive: true, force: true }); }
});
it.runIf(process.platform === 'darwin')('selects Python beside the unpacked runner before the interpreter on PATH', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'packaged-python-')));
  try {
    const bin = join(root, 'app.asar.unpacked/bin'), skill = join(root, 'report'), fallback = join(root, 'bin');
    const python = join(root, 'runtime/python', process.platform + '-' + process.arch, 'python/bin');
    for (const dir of [bin, join(skill, 'scripts'), fallback, python]) await mkdir(dir, { recursive: true });
    for (const name of ['run-skill.cjs', 'skill-digest.cjs']) await copyFile(resolve('bin', name), join(bin, name));
    await symlink('/usr/bin/python3', join(python, 'python3'));
    await writeFile(join(fallback, 'python3'), '#!/bin/sh\nexit 43\n', { mode: 0o700 });
    await writeFile(join(skill, 'scripts', 'run.py'), 'import sys\nprint(sys.argv[1])\n');
    vi.stubEnv('PATH', fallback + delimiter + process.env.PATH);
    const result = await capture('node', [join(bin, 'run-skill.cjs'), '--host-context', 'report', 'run.py', '--', 'bundled'],
      root, new AbortController().signal, { skillDir: skill });
    expect(result).toMatchObject({ exitCode: 0, stdout: 'bundled\n' });
  } finally { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); }
});
it('recognizes environment wrappers and URL arguments', () => {
  expect(assessBashRisk('echo https://example.org').reasons).not.toContain('sensitive_path');
  expect(assessBashRisk('/usr/bin/env TASK=cleanup rm fixture').reasons).toContain('destructive');
});
