import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';

const uid = 'legacy-fixture';
const agent = path.join(uid, 'cloud/agents/legacy-agent/agent.json');
const roots: string[] = [];

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-bot-cli-'));
  roots.push(root);
  const source = path.join(root, 'source');
  const target = path.join(root, 'target');
  fs.mkdirSync(path.join(source, path.dirname(agent)), { recursive: true });
  fs.mkdirSync(target);
  const agentBytes = JSON.stringify({ agent_id: 'legacy-agent', name: 'Legacy' });
  fs.writeFileSync(path.join(source, agent), agentBytes);
  const attachments = path.join(source, uid, 'cloud/chat_attachments/legacy-chat');
  fs.mkdirSync(attachments, { recursive: true });
  fs.writeFileSync(path.join(attachments, 'note.txt'), 'legacy attachment');
  const run = (...args: string[]) => spawnSync(process.execPath, [
    'node_modules/tsx/dist/cli.mjs', 'scripts/migrate-legacy-bot.ts',
    '--source', source, '--target', target, '--uid', uid, ...args,
  ], { encoding: 'utf8', timeout: 15_000 });
  return { source, target, agentBytes, run };
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

it('requires a preview, imports the supported files once and reports uncovered domains', () => {
  const { source, target, agentBytes, run } = fixture();
  expect(run('--apply').stderr).toContain('Run the preview first');
  expect(fs.readdirSync(target)).toEqual([]);
  const preview = run();
  expect(preview.stderr).toBe('');
  expect(preview.status).toBe(0);
  expect(JSON.parse(preview.stdout)).toMatchObject({
    phase: 'preview', pendingDomains: ['attachments'], counts: { pending: 1 },
  });
  expect(fs.existsSync(path.join(target, uid))).toBe(false);
  const applied = run('--apply');
  expect(applied.stderr).toBe('');
  expect(applied.status).toBe(2);
  expect(JSON.parse(applied.stdout)).toMatchObject({
    phase: 'verify', batchComplete: true, pendingDomains: ['attachments'], counts: { written: 1 },
  });
  expect(fs.readFileSync(path.join(target, agent), 'utf8')).toBe(agentBytes);
  expect(fs.readFileSync(path.join(source, agent), 'utf8')).toBe(agentBytes);
  const repeated = run('--apply');
  expect(repeated.status).toBe(2);
  expect(repeated.stdout).toBe(applied.stdout);
});

it('rejects a configured destination and leaves its contents untouched', () => {
  const { target, run } = fixture();
  const usersFile = path.join(target, 'users.json');
  fs.writeFileSync(usersFile, '{}');
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('empty or contain only this migration');
  expect(fs.readdirSync(target)).toEqual(['users.json']);
});
