import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { openStateDb } from '../../src/main/infra/db';
import { stateMigrations } from '../../src/main/infra/schema';
import { importLegacy } from '../../src/main/infra/legacy-import';
import { userPaths } from '../../src/main/infra/paths';
import { Attachments } from '../../src/main/domains/attachments';
import { Knowledge } from '../../src/main/domains/knowledge';
import { Conversations } from '../../src/main/orchestration/conversations';
import { RoutineScheduler } from '../../src/main/orchestration/routine-scheduler';
import { Updater } from '../../src/main/domains/updater';
import { Settings } from '../../src/main/domains/settings';
import { RunStore } from '../../src/main/runtime/run-store';

let root: string, db: Database;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'wave2-state-'));
  const before = new Database(join(root, 'state.db'));
  before.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,applied_at TEXT NOT NULL) STRICT');
  before.exec(stateMigrations[0]);
  before.exec(`INSERT INTO schema_migrations VALUES(1,'2026-10-01T00:00:00Z');
    INSERT INTO knowledge_items VALUES('old',NULL,'fact','Original title','Source body',NULL,4)`);
  before.close();
  db = openStateDb(join(root, 'state.db'));
});
afterEach(async () => {
  db.close();
  await rm(root, { recursive: true, force: true });
});

it('upgrades populated Wave 1 state and preserves existing knowledge revisions across deletion and recreation', () => {
  const k = new Knowledge(db, () => { });
  expect(k.versions('old')[0]!.revision).toBe(4);
  k.upsert({ id: 'old', kind: 'fact', title: 'Second record', body: 'Searchable evidence' });
  expect(k.search('evidence').map(item => item.id)).toEqual(['old']);
  k.remove('old');
  k.upsert({ id: 'old', kind: 'fact', title: 'Replacement', body: 'another document' });
  expect(k.versions('old').map(v => v.revision)).toEqual([6, 5, 4]);
});
it('imports real JSONL across generations and paginates equal timestamps without crossing space boundaries', async () => {
  const paths = userPaths('local', root), timestamp = '2026-12-04T10:00:00Z';
  for (const dir of [paths.local, join(paths.cloud, 'chats'), join(paths.cloud, 'spaces')]) await mkdir(dir, { recursive: true });
  await writeFile(join(paths.cloud, 'spaces', 'space.json'), JSON.stringify({ space_id: 'space', name: 'Research' }));
  await writeFile(join(paths.cloud, 'spaces', 'corrupt.json'), '{not-json');
  await writeFile(join(paths.cloud, 'chats', '_index.json'), JSON.stringify([
    { conversation_id: 'group-one', agent_id: 'agent', space_id: 'space' }, { conversation_id: 'group-two', agent_id: 'agent' }]));
  const pathsFor = (cid: string) => join(paths.cloud, 'chats', cid + '.jsonl');
  const transcript = (cid: string, repaired: boolean) => [
    JSON.stringify({ id: cid + '-a', from: 'user', text: 'match a', ts: timestamp }),
    repaired ? JSON.stringify({ id: cid + '-gap', from: 'user', text: 'recovered', ts: timestamp }) : '{not-json',
    JSON.stringify({ id: cid + '-b', from: 'user', text: 'match b', ts: timestamp }),
    repaired ? JSON.stringify({ id: cid + '-tail', from: 'user', text: 'recovered final message', ts: timestamp }) : '{not-json',
  ].join('\n');
  for (const cid of ['group-one', 'group-two']) await writeFile(pathsFor(cid), transcript(cid, false));
  await importLegacy(db, paths);
  await importLegacy(db, paths);
  const threads = new Conversations(db, new Attachments(db, paths.attachments));
  const request = { assistantId: 'agent', filter: { kind: 'current-space' as const, spaceId: 'space' }, limit: 1 };
  const first = threads.page(request), second = threads.page({ ...request, cursor: first.nextCursor! });
  expect([first.items[0]!.key, second.items[0]!.key]).toEqual(['group-one-b', 'group-one-a']);
  expect(second.nextCursor).toBeNull();
  expect(threads.search({ assistantId: 'agent', spaceId: null, query: 'match' }).map(hit => hit.cid)).toEqual(['group-two', 'group-two']);
  threads.checkout('group-two', 'group-two-a');
  for (const cid of ['group-one', 'group-two']) await writeFile(pathsFor(cid), transcript(cid, true));
  await importLegacy(db, paths);
  const runs = new RunStore(db);
  expect(runs.activeBranchIds('group-one')).toEqual(['group-one-a', 'group-one-gap', 'group-one-b', 'group-one-tail']);
  expect(runs.activeBranchIds('group-two')).toEqual(['group-two-a']);
});
it('pins only selected draft revisions, rejects conflicting retries, and claims the same run on retry', async () => {
  const files = new Attachments(db, root), threads = new Conversations(db, files);
  const scope = { assistantId: 'agent', spaceId: null }, handle = { ...scope, ...files.draft(scope) };
  const [a, b] = await Promise.all(['one', 'two'].map(text => files.upload({ ...handle, name: 'note.txt', data: Buffer.from(text).toString('base64') })));
  expect(a!.attachmentId).not.toBe(b!.attachmentId);
  const pin = {
    requestId: 'r', target: { kind: 'new-work' as const, ...scope }, content: 'read',
    draftAttachments: { ...handle, selected: [a!] }, executionConfig: { provider: 'openai', model: 'gpt-5.4' },
  };
  const receipt = threads.pin(pin);
  expect(threads.pin(pin)).toMatchObject({ created: false, cid: receipt.cid });
  expect(() => threads.pin({ ...pin, content: 'different' })).toThrow();
  expect(files.files(receipt.cid).map(f => f.name)).toEqual(['note.txt']);
  const message = { cid: receipt.cid, content: 'read', attachments: receipt.attachments };
  expect(threads.claim('r', message, { model: 'gpt-5.4', provider: 'openai' }, 'run', 'msg')).toBe('run');
  expect(threads.claim('r', message, { model: 'gpt-5.4', provider: 'openai' }, 'retry', 'other')).toBe('run');
  expect(threads.status('r')).toEqual({ state: 'accepted', runId: 'run', messageId: 'msg' });
});
it('records missed triggers once and links a replay to its durable run transactionally', async () => {
  const threads = new Conversations(db, new Attachments(db, root)), runs = new RunStore(db);
  const s = new RoutineScheduler(db, 'device', (t, key) => {
    const cid = threads.create('agent', null, t.content);
    runs.reserve(key, cid, 'agent');
    return { id: key, result: Promise.resolve('complete') };
  }, () => { });
  try {
    const at = '2026-01-01T00:00:00.000Z';
    s.create({ id: 'routine', content: 'test', schedule: { type: 'once', at }, personal_bot: { agentId: 'agent' } });
    s.reconcile();
    s.reconcile();
    expect(s.botList('agent')[0]!.decision).toEqual({ plannedAtUtc: at });
    s.replay('routine', at);
    s.replay('routine', at);
    await Promise.resolve();
    expect(db.prepare('SELECT status FROM routine_runs').all()).toEqual([{ status: 'completed' }]);
    expect(s.list()[0]!.enabled).toBe(false);
  } finally { s.dispose(); }
});

it('reconciles an unfinished routine ledger with its durable turn and initializes Wave 1 schedules', () => {
  const scheduler = new RoutineScheduler(db, 'device', () => { throw new Error('Already executed'); }, () => {});
  try {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    db.prepare('INSERT INTO routines (id,title,content,schedule,enabled) VALUES (?,?,?,?,1)')
      .run('legacy', 'Legacy', 'Analyze', JSON.stringify({ type: 'once', at: future }));
    const threads = new Conversations(db, new Attachments(db, root)), runs = new RunStore(db);
    const cid = threads.create('agent', null, 'prior');
    runs.reserve('prior', cid, 'agent');
    runs.finish(runs.get('prior'), { type: 'turn.aborted' });
    db.prepare("INSERT INTO routine_runs VALUES ('ledger','legacy',?,'prior','running')").run('2026-01-01T00:00:00.000Z');
    scheduler.boot();
    expect(scheduler.list()[0]?.next_run_at).toBe(future);
    expect(db.prepare('SELECT status FROM routine_runs').get()).toEqual({ status: 'aborted' });
  } finally { scheduler.dispose(); }
});

it('preserves boot-guard failure counter when updater disposes early', async () => {
  const settings = new Settings(db);
  for (let i = 0; i < 3; i++) {
    const updater = new Updater(settings, join(root, 'updates'), '2.0.0', undefined, fetch, () => { }, async () => '');
    await updater.dispose();
  }
  const latest = new Updater(settings, join(root, 'updates'), '2.0.0', undefined, fetch, () => { }, async () => '');
  expect(latest.state().boot_guard?.unstable).toBe(true);
  await latest.dispose();
});
