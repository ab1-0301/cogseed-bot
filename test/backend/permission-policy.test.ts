import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { assessBashRisk } from '../../src/main/infra/sandbox';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { openStateDb } from '../../src/main/infra/db';
import { ApprovalBroker } from '../../src/main/orchestration/approval-broker';
import { PermissionPolicy } from '../../src/main/orchestration/permission-policy';
import { fixture } from './fixtures';

const scope = { cid: 'thread', spaceId: 'space', runId: 'run', botId: 'bot', botName: 'Bot' };
const bash = (command: string) => ({ kind: 'bash' as const, command, cwd: '/work', reason: 'review' });

it('applies deny across scopes, then prefers session over space, global and lower priority', async () => {
  const db = openStateDb(':memory:'), policy = new PermissionPolicy(db);
  try {
    await policy.upsert({ id: 'global-allow', scope: 'global', tool: 'bash', pattern: 'ls *', effect: 'allow', priority: 100 });
    await policy.upsert({ id: 'space-ask', scope: 'space', scopeId: 'space', tool: 'bash', pattern: 'ls *', effect: 'ask', priority: 10 });
    await policy.upsert({ id: 'session-ask', scope: 'session', scopeId: 'thread', tool: 'bash', pattern: 'ls *', effect: 'ask' });
    await policy.upsert({ id: 'session-allow', scope: 'session', scopeId: 'thread', tool: 'bash', pattern: 'ls -l', effect: 'allow', priority: 1 });
    expect(await policy.evaluate(scope, bash(' ls -l '))).toMatchObject({ effect: 'allow', ruleId: 'session-allow' });
    expect(await policy.evaluate({ ...scope, cid: 'another' }, bash('ls -l'))).toMatchObject({ effect: 'ask', ruleId: 'space-ask' });
    expect(await policy.evaluate({ ...scope, cid: 'another', spaceId: null }, bash('ls -l'))).toMatchObject({ effect: 'allow', ruleId: 'global-allow' });
    await policy.upsert({ id: 'global-deny', scope: 'global', tool: 'bash', pattern: 'ls *', effect: 'deny', priority: -1 });
    expect(await policy.evaluate(scope, bash('ls -l'))).toMatchObject({ effect: 'deny', ruleId: 'global-deny' });
    policy.remove('global-deny');
    expect(policy.list('session', 'thread').map(row => row.id)).toEqual(['session-allow', 'session-ask']);
  } finally { db.close(); }
});

it('requires an exact allow for high-risk commands and accepts wildcard denies, file globs and connector or skill scopes', async () => {
  const db = openStateDb(':memory:'), policy = new PermissionPolicy(db);
  try {
    await policy.upsert({ scope: 'global', tool: 'bash', pattern: '*', effect: 'allow' });
    for (const command of ['rm -rf /', '/bin/rm -rf /', 'echo a | sh', "printf '%s' a > b"])
      expect(await policy.evaluate(scope, bash(command), 'allow')).toEqual({ effect: 'ask' });
    await policy.upsert({ id: 'exact', scope: 'global', tool: 'bash', pattern: 'echo a | sh', effect: 'allow', priority: 1 });
    expect(await policy.evaluate(scope, bash(' echo a | sh '))).toMatchObject({ effect: 'allow', ruleId: 'exact' });
    await policy.upsert({ id: 'ban', scope: 'global', tool: 'bash', pattern: 'echo * | *', effect: 'deny' });
    expect(await policy.evaluate(scope, bash('echo a | sh'))).toMatchObject({ effect: 'deny', ruleId: 'ban' });
    const root = process.platform === 'win32' ? 'C:\\work' : '/work';
    await policy.upsert({ scope: 'global', tool: 'file', pattern: join(root, 'private', '**'), effect: 'deny' });
    expect(await policy.evaluate(scope, { kind: 'delete_file', path: join(root, 'private', '..', 'private', 'key'), reason: 'test' })).toMatchObject({ effect: 'deny' });
    await policy.upsert({ scope: 'global', tool: 'bridge', pattern: 'repo:*', effect: 'allow' });
    expect(await policy.evaluate(scope, { kind: 'bridge', connector_id: 'repo', tool_name: 'status' })).toMatchObject({ effect: 'allow' });
    await policy.upsert({ scope: 'global', tool: 'skill', pattern: 'report:*', effect: 'ask' });
    expect(await policy.evaluate(scope, { kind: 'action', title: 'Run skill', summary: 'Report', target: { kind: 'skill', skillId: 'report', script: 'run.sh' } }, 'allow'))
      .toMatchObject({ effect: 'ask' });
  } finally { db.close(); }
});

it('persists an exact approval across fresh SQLite and broker instances and rejects policy denies before prompting', async () => {
  const f = await fixture(), id = vi.fn(), push = vi.fn();
  const broker = new ApprovalBroker(new PermissionPolicy(f.db), push, id);
  const { signal } = new AbortController();
  try {
    const pending = broker.request(scope, bash(' echo "* " '), signal);
    await vi.waitFor(() => expect(id).toHaveBeenCalledOnce());
    broker.respond(id.mock.lastCall![1], 'bash', 'allow_always');
    await expect(pending).resolves.toBe('approved');
    const reopened = openStateDb(f.paths.stateDb), policy = new PermissionPolicy(reopened), prompts = vi.fn();
    const fresh = new ApprovalBroker(policy, push, prompts);
    try {
      expect(policy.list('space', 'space')).toHaveLength(1);
      await expect(fresh.request({ ...scope, cid: 'another', runId: 'fresh' }, bash('echo "* "'), signal)).resolves.toBe('policy');
      expect(await policy.evaluate(scope, bash('echo "something else "'))).toEqual({ effect: 'ask' });
      const deny = await policy.upsert({ scope: 'global', tool: 'bash', pattern: 'echo *', effect: 'deny' });
      await expect(fresh.request(scope, bash('echo "* "'), signal, { fallback: 'allow' }))
        .rejects.toMatchObject({ code: 'E_POLICY_DENIED', details: { ruleId: deny.id } });
      expect(prompts).not.toHaveBeenCalled();
    } finally { fresh.dispose(); reopened.close(); }
  } finally { broker.dispose(); await f.close(); }
});

it('limits wildcard grants to literal safe reads across wrappers, interpreters and private paths', async () => {
  const db = openStateDb(':memory:'), policy = new PermissionPolicy(db);
  try {
    await policy.upsert({ scope: 'global', tool: 'bash', pattern: '*', effect: 'allow' });
    for (const prefix of ['env -i', 'env -0', 'env -u PATH', 'env -C /tmp', 'env -S', 'env --unset=PATH',
      'nice -10', 'nice -n 5', 'sudo -u root', 'timeout -k 2 10', 'time -p', 'nohup', 'exec', 'command --']) {
      const command = prefix + ' rm -rf /';
      expect(assessBashRisk(command).reasons).toContain('destructive');
      expect(await policy.evaluate(scope, bash(command), 'allow')).toEqual({ effect: 'ask' });
    }
    for (const name of ['rmdir', 'dd', 'unlink', 'shred', 'truncate', 'mv', 'chmod', 'chown'])
      expect(assessBashRisk(name + ' sample').reasons).toContain('destructive');
    for (const command of ['python3 script.py', 'bash script.sh', 'sh script.sh', 'zsh script.sh', 'node -p 1', 'node --print=1', 'node -e 1', 'node --eval=1'])
      expect(assessBashRisk(command).reasons).toContain('inline_execution');
    for (const path of ['.env', './.env.production', '~/Library/Keychains/login.keychain-db']) {
      expect(assessBashRisk('cat ' + path).reasons).toContain('sensitive_path');
      expect(await policy.evaluate(scope, bash('cat ' + path), 'allow')).toEqual({ effect: 'ask' });
    }
    expect(await policy.evaluate(scope, bash('some-unknown-program'), 'allow')).toEqual({ effect: 'ask' });
    expect(await policy.evaluate(scope, bash('pwd'))).toMatchObject({ effect: 'allow' });
  } finally { db.close(); }
});

it('resolves rule aliases, restricts deletion grants, persists action decisions and cleans removed scopes', async () => {
  const f = await fixture(), policy = new PermissionPolicy(f.db), notify = vi.fn();
  const broker = new ApprovalBroker(policy, () => undefined, notify);
  const dir = join(f.root, 'real'), alias = join(f.root, 'alias'), file = join(dir, 'Private.txt');
  try {
    await mkdir(dir); await writeFile(file, 'private');
    await symlink(dir, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const spaceId = (await f.spaces.create({ name: 'Rules' })).space_id;
    const owner = { ...scope, spaceId, cid: f.threads.create('personal-assistant', spaceId, 'Rules') };
    const action = { kind: 'action' as const, title: 'Edit', summary: 'Edit file', target: { kind: 'file' as const, path: file, action: 'write' as const } };
    const deletion = { kind: 'delete_file' as const, path: file, reason: 'remove' };
    const skill = { kind: 'action' as const, title: 'Run', summary: 'Run skill', target: { kind: 'skill' as const, skillId: 'report', script: 'report.py' } };
    for (const req of [action, skill]) {
      notify.mockClear();
      const pending = broker.request(owner, req, new AbortController().signal);
      await vi.waitFor(() => expect(notify).toHaveBeenCalledOnce());
      broker.respond(notify.mock.lastCall![1], 'action', 'allow_always');
      await expect(pending).resolves.toBe('approved');
      expect(await policy.evaluate(owner, req)).toMatchObject({ effect: 'allow' });
    }
    expect(await policy.evaluate(owner, deletion)).toEqual({ effect: 'ask' });
    await policy.upsert({ scope: 'space', scopeId: spaceId, tool: 'file', pattern: join(alias, 'Private.txt'), effect: 'deny' });
    const actual = await realpath(file);
    expect(await policy.evaluate(owner, { ...deletion, path: process.platform === 'linux' ? actual : actual.toUpperCase() })).toMatchObject({ effect: 'deny' });
    const specific = await policy.upsert({ scope: 'session', scopeId: owner.cid, tool: 'delete_file', pattern: actual, effect: 'allow' });
    expect(await policy.evaluate(owner, deletion)).toMatchObject({ effect: 'allow', ruleId: specific.id });
    await f.spaces.remove(spaceId);
    expect(policy.list('space', spaceId)).toEqual([]);
    f.db.prepare('DELETE FROM conversations WHERE id=?').run(owner.cid);
    expect(policy.list('session', owner.cid)).toEqual([]);
  } finally { broker.dispose(); await f.close(); }
});
