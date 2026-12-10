import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  AccountMigrationError, importAccountMigrationFiles, previewAccountMigrationFiles,
  readAccountMigrationJournal, retryAccountMigrationFiles,
} from '../../../../src/main/features/cogseed_backend/account-migration-files';
import type { AccountMigrationScope } from '../../../../src/main/features/cogseed_backend/account-migration-types';

const UID = 'fixture-migration-a';
let root: string;
let sourceRoot: string;
let targetRoot: string;
let scope: AccountMigrationScope;
let previousRoot: string | undefined;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-migration-files-'));
  sourceRoot = path.join(root, 'source');
  targetRoot = path.join(root, 'target');
  scope = { userId: UID, migrationId: 'mig-1', sourceGeneration: 'gen-1', targetSchemaVersion: 1, sourceRoot, targetRoot };
  previousRoot = process.env.COGSEED_WORKSPACE_ROOT;
});
afterEach(() => {
  if (previousRoot === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previousRoot;
  fs.rmSync(root, { recursive: true, force: true });
});

function options(overrides: Partial<Parameters<typeof previewAccountMigrationFiles>[0]> = {}) {
  return { scope, authorizedSourceRoot: sourceRoot, authorizedTargetRoot: root, ...overrides };
}

function write(rel: string, body: string): string {
  const file = path.join(sourceRoot, UID, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  return file;
}

function seedConversation(cid: string, spaceId: string | null = null): string {
  const file = write(`cloud/chats/${cid}.jsonl`, `${JSON.stringify({ id: `${cid}-m1`, text: 'one' })}\n`);
  const indexFile = path.join(sourceRoot, UID, 'cloud/chats/_index.json');
  const rows = fs.existsSync(indexFile) ? JSON.parse(fs.readFileSync(indexFile, 'utf8')) : [];
  rows.push({ conversation_id: cid, space_id: spaceId, project_id: null, title: cid });
  fs.mkdirSync(path.dirname(indexFile), { recursive: true });
  fs.writeFileSync(indexFile, JSON.stringify(rows));
  return file;
}

it('previews/imports index-confirmed conversation files and repeats as a no-op', async () => {
  seedConversation('cid-a');
  seedConversation('cid-b');
  write('cloud/kstar/extraction-runs/run-a.json', '{}');
  const preview = await previewAccountMigrationFiles(options());
  expect(preview.phase).toBe('preview');
  expect(preview.entries).toHaveLength(2);
  expect(preview.index?.rows).toHaveLength(2);
  expect(preview.pendingDomains).toContain('kstar');
  const imported = await importAccountMigrationFiles(options());
  expect(imported.phase).toBe('verify');
  expect(imported.complete).toBe(true);
  expect(imported.entries.every(entry => entry.status === 'written')).toBe(true);
  expect(fs.existsSync(path.join(targetRoot, UID, 'cloud/chats/cid-a.jsonl'))).toBe(true);
  expect(fs.existsSync(path.join(targetRoot, UID, 'cloud/chats/_index.json'))).toBe(true);
  const repeated = await importAccountMigrationFiles(options());
  expect(repeated.complete).toBe(true);
  expect(repeated.entries.every(entry => entry.status === 'written')).toBe(true);
});

it('resumes from the journal after a partial write, and parallel callers serialize', async () => {
  seedConversation('cid-a');
  seedConversation('cid-b');
  await previewAccountMigrationFiles(options());
  const partial = await importAccountMigrationFiles({ ...options(), stopAfter: 1 });
  expect(partial.phase).toBe('write');
  expect(partial.entries.filter(entry => entry.status === 'written')).toHaveLength(1);
  expect(fs.existsSync(path.join(targetRoot, UID, 'cloud/chats/cid-b.jsonl'))).toBe(false);
  const [first, second] = await Promise.all([
    importAccountMigrationFiles(options()),
    importAccountMigrationFiles(options()),
  ]);
  expect(first.complete).toBe(true);
  expect(second.complete).toBe(true);
  expect(fs.existsSync(path.join(targetRoot, UID, 'cloud/chats/cid-b.jsonl'))).toBe(true);
});

it('rejects a symlink account root, incomplete inventory and a target alias', async () => {
  seedConversation('cid-a');
  const aliasRoot = path.join(root, 'alias');
  fs.mkdirSync(aliasRoot, { recursive: true });
  fs.symlinkSync(path.join(sourceRoot, UID), path.join(aliasRoot, UID), 'dir');
  await expect(previewAccountMigrationFiles(options({ scope: { ...scope, sourceRoot: aliasRoot }, authorizedSourceRoot: aliasRoot })))
    .rejects.toMatchObject({ code: 'E_INVENTORY_ACCOUNT_ALIAS' });

  fs.symlinkSync(path.join(sourceRoot, UID, 'cloud/chats/cid-a.jsonl'), path.join(sourceRoot, UID, 'cloud/chats/cid-link.jsonl'), 'file');
  await expect(previewAccountMigrationFiles(options())).rejects.toMatchObject({ code: 'E_MIGRATION_INCOMPLETE_SOURCE' });
  fs.unlinkSync(path.join(sourceRoot, UID, 'cloud/chats/cid-link.jsonl'));

  const targetAlias = path.join(root, 'target-alias');
  fs.symlinkSync(targetRoot, targetAlias, 'dir');
  await expect(previewAccountMigrationFiles(options({ scope: { ...scope, targetRoot: targetAlias } })))
    .rejects.toMatchObject({ code: 'E_MIGRATION_TARGET_ALIAS' });
});

it('validates the full journal scope and rejects a changed checkpoint generation', async () => {
  seedConversation('cid-a');
  await previewAccountMigrationFiles(options());
  await expect(readAccountMigrationJournal({ ...scope, sourceGeneration: 'gen-2' }, sourceRoot, root))
    .rejects.toMatchObject({ code: 'E_MIGRATION_SCOPE_CONFLICT' });
  await expect(previewAccountMigrationFiles(options({ scope: { ...scope, sourceGeneration: 'gen-2' } })))
    .rejects.toMatchObject({ code: 'E_MIGRATION_SCOPE_CONFLICT' });
  await expect(previewAccountMigrationFiles(options({ scope: { ...scope, migrationId: '../escape' } })))
    .rejects.toMatchObject({ code: 'E_MIGRATION_SCOPE_INVALID' });
  const journalFile = path.join(targetRoot, '.cogseed-migration', `${scope.migrationId}.json`);
  const tampered = JSON.parse(fs.readFileSync(journalFile, 'utf8'));
  tampered.entries[0].targetRelPath = '../escape.jsonl';
  fs.writeFileSync(journalFile, JSON.stringify(tampered));
  await expect(importAccountMigrationFiles(options())).rejects.toMatchObject({ code: 'E_MIGRATION_JOURNAL_CORRUPT' });
});

it('does not merge same-id scopes or copy damaged jsonl, and never marks a conflict complete', async () => {
  write('cloud/chats/cid-dup.jsonl', '{"id":"m1"}\n');
  write('cloud/chats/cid-bad.jsonl', '{not-json\n');
  write('cloud/chats/_index.json', JSON.stringify([
    { conversation_id: 'cid-dup', space_id: 'sp-a', project_id: null },
    { conversation_id: 'cid-dup', space_id: 'sp-b', project_id: null },
    { conversation_id: 'cid-bad', space_id: null, project_id: null },
  ]));
  const preview = await previewAccountMigrationFiles(options());
  const dup = preview.entries.find(entry => entry.sourceIdHint === 'cid-dup')!;
  const bad = preview.entries.find(entry => entry.sourceIdHint === 'cid-bad')!;
  expect(dup).toMatchObject({ status: 'conflict', reason: 'same-id-across-spaces', retryable: true });
  expect(bad).toMatchObject({ status: 'failed', reason: 'damaged-jsonl', retryable: true });
  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(false);
  expect(fs.existsSync(path.join(targetRoot, UID, 'cloud/chats/cid-dup.jsonl'))).toBe(false);
  expect(fs.existsSync(path.join(targetRoot, UID, 'cloud/chats/cid-bad.jsonl'))).toBe(false);
});

it('verifies the copied index and conversation bytes through the original chat reader', async () => {
  seedConversation('cid-read');
  await previewAccountMigrationFiles(options());
  await importAccountMigrationFiles(options());
  process.env.COGSEED_WORKSPACE_ROOT = targetRoot;
  vi.resetModules();
  const users = await import('../../../../src/main/features/users');
  users.activateUser(UID);
  const chats = await import('../../../../src/main/features/chats');
  const rows = await chats.listConversations(UID);
  expect(rows.map(row => row.conversation_id)).toContain('cid-read');
  const conversation = await chats.getConversation(UID, 'cid-read');
  expect(conversation).toMatchObject({ conversation_id: 'cid-read', title: 'cid-read' });
  expect(await chats.getMessages(UID, 'cid-read')).toMatchObject([{ id: 'cid-read-m1', text: 'one' }]);
});

it('rejects overlapping roots and a missing journal', async () => {
  seedConversation('cid-a');
  await expect(previewAccountMigrationFiles(options({ scope: { ...scope, targetRoot: path.join(sourceRoot, UID, 'nested') } })))
    .rejects.toMatchObject({ code: 'E_MIGRATION_TARGET_NOT_ISOLATED' });
  await expect(importAccountMigrationFiles(options()))
    .rejects.toMatchObject({ code: 'E_MIGRATION_JOURNAL_MISSING' });
  await expect(importAccountMigrationFiles(options({ scope: { ...scope, targetRoot: path.join(root, 'unrelated') } })))
    .rejects.toBeInstanceOf(AccountMigrationError);
});


it('accepts the original index {items} shape and publishes only verified rows', async () => {
  write('cloud/chats/cid-a.jsonl', '{"id":"a"}\n');
  write('cloud/chats/cid-b.jsonl', '{"id":"b"}\n');
  write('cloud/chats/_index.json', JSON.stringify({ items: [
    { conversation_id: 'cid-a', title: 'a' }, { conversation_id: 'cid-b', title: 'b' },
  ] }));
  const preview = await previewAccountMigrationFiles(options());
  expect(preview.entries).toHaveLength(2);
  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(true);
  const targetIndex = JSON.parse(fs.readFileSync(path.join(targetRoot, UID, 'cloud/chats/_index.json'), 'utf8'));
  expect(targetIndex.map((row: any) => row.conversation_id)).toEqual(['cid-a', 'cid-b']);
});

it('never uses a verified account preference as proof that a same-id conversation copied', async () => {
  seedConversation('account_preferences');
  seedConversation('valid-conversation');
  write('cloud/config/preferences.json', '{}');
  await previewAccountMigrationFiles(options());
  const chatRoot = path.join(targetRoot, UID, 'cloud/chats');
  fs.mkdirSync(chatRoot, { recursive: true });
  fs.writeFileSync(path.join(chatRoot, 'account_preferences.jsonl'), '{"id":"different"}\n');
  const result = await importAccountMigrationFiles(options());
  expect(result.complete).toBe(false);
  expect(result.index?.status).toBe('written');
  const rows = JSON.parse(fs.readFileSync(path.join(chatRoot, '_index.json'), 'utf8'));
  expect(rows.map((row: { conversation_id: string }) => row.conversation_id)).toEqual(['valid-conversation']);
});

it('retries a target conflict only through the explicit checkpoint', async () => {
  seedConversation('cid-retry');
  await previewAccountMigrationFiles(options());
  const target = path.join(targetRoot, UID, 'cloud/chats/cid-retry.jsonl');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, 'different bytes');
  const conflicted = await importAccountMigrationFiles(options());
  expect(conflicted.complete).toBe(false);
  expect(conflicted.entries[0]).toMatchObject({ status: 'conflict', retryable: true });
  fs.rmSync(target);
  const retry = await retryAccountMigrationFiles(options());
  expect(retry.phase).toBe('write');
  expect(retry.entries[0].status).toBe('pending');
  const completed = await importAccountMigrationFiles(options());
  expect(completed.complete).toBe(true);
});

it('rejects a symlinked journal/account path inside the target', async () => {
  seedConversation('cid-a');
  fs.mkdirSync(targetRoot, { recursive: true });
  const elsewhere = path.join(root, 'elsewhere');
  fs.mkdirSync(elsewhere, { recursive: true });
  fs.symlinkSync(elsewhere, path.join(targetRoot, '.cogseed-migration'), 'dir');
  await expect(previewAccountMigrationFiles(options())).rejects.toMatchObject({ code: 'E_MIGRATION_TARGET_ALIAS' });
});

it('verifies copied conversation bytes before publishing the index after a resumed interruption', async () => {
  const sourceFile = seedConversation('cid-race');
  await previewAccountMigrationFiles(options());
  const partial = await importAccountMigrationFiles({ ...options(), stopAfter: 1 });
  expect(partial.phase).toBe('write');
  const target = path.join(targetRoot, UID, 'cloud/chats/cid-race.jsonl');
  fs.writeFileSync(target, 'rewritten-after-copy');
  const resumed = await importAccountMigrationFiles(options());
  expect(resumed.complete).toBe(false);
  expect(resumed.entries[0]).toMatchObject({ status: 'failed', reason: 'target-hash-mismatch', retryable: true });
  expect(resumed.index).toMatchObject({ status: 'failed', reason: 'no-verified-targets' });
  expect(fs.existsSync(path.join(targetRoot, UID, 'cloud/chats/_index.json'))).toBe(false);
  expect(fs.readFileSync(sourceFile, 'utf8')).toBe('{"id":"cid-race-m1","text":"one"}\n');
});

it('rejects a target conversation symlink even when its bytes match the source', async () => {
  const sourceFile = seedConversation('cid-link');
  await previewAccountMigrationFiles(options());
  const target = path.join(targetRoot, UID, 'cloud/chats/cid-link.jsonl');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.symlinkSync(sourceFile, target, 'file');
  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(false);
  expect(imported.entries[0]).toMatchObject({ status: 'conflict', reason: 'target-alias' });
  expect(fs.lstatSync(target).isSymbolicLink()).toBe(true);
});

it('rejects a journal path that is itself a symlink', async () => {
  seedConversation('cid-journal');
  const journalDir = path.join(targetRoot, '.cogseed-migration');
  fs.mkdirSync(journalDir, { recursive: true });
  const elsewhere = path.join(root, 'journal-elsewhere.json');
  fs.writeFileSync(elsewhere, '{}');
  fs.symlinkSync(elsewhere, path.join(journalDir, `${scope.migrationId}.json`), 'file');
  await expect(previewAccountMigrationFiles(options()))
    .rejects.toMatchObject({ code: 'E_MIGRATION_TARGET_ALIAS' });
});

it('migrates the account preferences file and reads it back with the original config reader', async () => {
  const file = write('cloud/config/preferences.json', JSON.stringify({ language: 'zh', ui_language: 'zh' }));
  const preview = await previewAccountMigrationFiles(options());
  expect(preview.entries.find(entry => entry.objectKind === 'account_config')).toMatchObject({
    sourceRelPath: 'cloud/config/preferences.json', status: 'pending',
  });
  expect(preview.pendingDomains).not.toContain('config');
  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(true);
  expect(fs.readFileSync(file, 'utf8')).toBe(JSON.stringify({ language: 'zh', ui_language: 'zh' }));
  process.env.COGSEED_WORKSPACE_ROOT = targetRoot;
  vi.resetModules();
  const config = await import('../../../../src/main/features/config');
  expect(config.readPreferencesForUser(UID)).toMatchObject({ language: 'zh', ui_language: 'zh' });
});

it('migrates a synthetic agent + space and reads both back with the original owners', async () => {
  process.env.COGSEED_WORKSPACE_ROOT = sourceRoot;
  vi.resetModules();
  const users = await import('../../../../src/main/features/users');
  users.activateUser(UID);
  const agents = await import('../../../../src/main/features/agents');
  const agent = await agents.createCustomAgentForUser(UID, {
    name: 'SyntheticAgent', description: 'migration fixture', workflow: 'reply', category: 'office',
  } as never) as { agent_id: string };
  expect(agent?.agent_id).toBeTruthy();
  const spaces = await import('../../../../src/main/features/spaces');
  const created = await spaces.createSpace(UID, {
    name: 'Synthetic Space', space_id: 'sp_synthetic', extra_agents: [agent.agent_id],
  } as never);
  expect(created).toMatchObject({ ok: true, space: { space_id: 'sp_synthetic', name: 'Synthetic Space' } });
  const paths = await import('../../../../src/main/paths');
  const agentFile = path.join(paths.userAgentsDir(UID), agent.agent_id, 'agent.json');
  const metaFile = paths.spaceMetaFile(UID, 'sp_synthetic');
  const markerFile = path.join(paths.spaceContentDir(UID, 'sp_synthetic'), '.space-id');
  const agentBytes = fs.readFileSync(agentFile);
  const metaBytes = fs.readFileSync(metaFile);
  const markerBytes = fs.readFileSync(markerFile);

  const preview = await previewAccountMigrationFiles(options());
  expect(preview.entries.map(entry => entry.objectKind).sort()).toEqual(['agent', 'space_marker', 'space_meta']);
  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(true);
  expect(fs.readFileSync(agentFile)).toEqual(agentBytes);
  expect(fs.readFileSync(metaFile)).toEqual(metaBytes);
  expect(fs.readFileSync(markerFile)).toEqual(markerBytes);

  process.env.COGSEED_WORKSPACE_ROOT = targetRoot;
  vi.resetModules();
  const agentsAfter = await import('../../../../src/main/features/agents');
  const readAgent = await agentsAfter.getAgentForUser(UID, agent.agent_id);
  expect(readAgent).toMatchObject({ agent_id: agent.agent_id, name: 'SyntheticAgent' });
  const spacesAfter = await import('../../../../src/main/features/spaces');
  const readSpace = await spacesAfter.getSpace(UID, 'sp_synthetic');
  expect(readSpace).toMatchObject({ space_id: 'sp_synthetic', name: 'Synthetic Space', extra_agents: [agent.agent_id] });
  const targetMarker = path.join((await import('../../../../src/main/paths')).spaceContentDir(UID, 'sp_synthetic'), '.space-id');
  expect(fs.readFileSync(targetMarker, 'utf8').trim()).toBe('sp_synthetic');
});

it('rejects an agent target namespace alias and keeps source untouched', async () => {
  const agentFile = write('cloud/agents/agent-x/agent.json', JSON.stringify({ agent_id: 'agent-x', name: 'AgentX' }));
  await previewAccountMigrationFiles(options());
  const targetAgents = path.join(targetRoot, UID, 'cloud/agents');
  fs.mkdirSync(targetAgents, { recursive: true });
  fs.symlinkSync(path.dirname(agentFile), path.join(targetAgents, 'agent-x'), 'dir');
  await expect(importAccountMigrationFiles(options()))
    .rejects.toMatchObject({ code: 'E_MIGRATION_TARGET_ALIAS' });
  expect(fs.readFileSync(agentFile, 'utf8')).toContain('agent-x');
});

it('resumes an interrupted agent/space import and explicitly retries the failed item', async () => {
  const agentFile = write('cloud/agents/agent-y/agent.json', JSON.stringify({ agent_id: 'agent-y', name: 'AgentY' }));
  write('cloud/spaces/sp-y.json', JSON.stringify({ space_id: 'sp-y', name: 'SpaceY', extra_agents: ['agent-y'] }));
  write('cloud/spaces/SpaceY/.space-id', 'sp-y');
  const preview = await previewAccountMigrationFiles(options());
  expect(preview.entries).toHaveLength(3);
  const partial = await importAccountMigrationFiles({ ...options(), stopAfter: 1 });
  expect(partial.phase).toBe('write');
  const targetAgent = path.join(targetRoot, UID, 'cloud/agents/agent-y/agent.json');
  fs.writeFileSync(targetAgent, 'rewritten');
  const interrupted = await importAccountMigrationFiles(options());
  expect(interrupted.complete).toBe(false);
  expect(interrupted.entries.find(entry => entry.objectKind === 'agent')).toMatchObject({
    status: 'failed', reason: 'target-hash-mismatch', retryable: true,
  });
  expect(fs.readFileSync(agentFile, 'utf8')).toBe(JSON.stringify({ agent_id: 'agent-y', name: 'AgentY' }));
  fs.rmSync(targetAgent);
  await retryAccountMigrationFiles(options());
  const completed = await importAccountMigrationFiles(options());
  expect(completed.complete).toBe(true);
  expect(fs.readFileSync(targetAgent, 'utf8')).toBe(JSON.stringify({ agent_id: 'agent-y', name: 'AgentY' }));
});

it('migrates a synthetic Runtime task, session and event stream and preserves replay idempotency', async () => {
  process.env.COGSEED_WORKSPACE_ROOT = sourceRoot;
  vi.resetModules();
  const users = await import('../../../../src/main/features/users');
  users.activateUser(UID);
  const taskStore = await import('../../../../src/main/features/cogseed_backend/task-store');
  const created = await taskStore.createCogSeedTask(UID, {
    requestId: 'req-runtime-migration', task: 'Synthetic runtime task', executionKind: 'cogseed-native',
  });
  expect(created.created).toBe(true);
  const task = created.task;
  const eventStore = await import('../../../../src/main/features/cogseed_backend/event-store');
  const eventsBefore = await eventStore.readCogSeedTaskEvents(UID, task.taskId);
  expect(eventsBefore.length).toBeGreaterThan(0);
  const paths = await import('../../../../src/main/features/cogseed_backend/paths');
  const taskFile = paths.cogseedTaskFile(UID, task.taskId);
  const sessionFile = paths.cogseedSessionFile(UID, task.sessionId);
  const eventsFile = paths.cogseedTaskEventsFile(UID, task.taskId);
  const taskBytes = fs.readFileSync(taskFile);
  const sessionBytes = fs.readFileSync(sessionFile);
  const eventsBytes = fs.readFileSync(eventsFile);

  const preview = await previewAccountMigrationFiles(options());
  expect(preview.entries.map(entry => entry.objectKind)).toEqual(
    expect.arrayContaining(['runtime_task', 'runtime_session', 'runtime_task_events', 'runtime_request_claim']),
  );
  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(true);
  expect(fs.readFileSync(taskFile)).toEqual(taskBytes);
  expect(fs.readFileSync(sessionFile)).toEqual(sessionBytes);
  expect(fs.readFileSync(eventsFile)).toEqual(eventsBytes);
  await importAccountMigrationFiles(options());
  expect(fs.readFileSync(eventsFile)).toEqual(eventsBytes);

  process.env.COGSEED_WORKSPACE_ROOT = targetRoot;
  vi.resetModules();
  const taskStoreAfter = await import('../../../../src/main/features/cogseed_backend/task-store');
  const readTask = await taskStoreAfter.readCogSeedTask(UID, task.taskId);
  expect(readTask).toMatchObject({ taskId: task.taskId, sessionId: task.sessionId, requestId: task.requestId });
  const claim = await taskStoreAfter.readCogSeedTaskByRequestIdStrict(UID, task.requestId);
  expect(claim).toMatchObject({ taskId: task.taskId, requestId: task.requestId });
  const sessionStoreAfter = await import('../../../../src/main/features/cogseed_backend/session-store');
  const readSession = await sessionStoreAfter.readCogSeedSession(UID, task.sessionId);
  expect(readSession).toMatchObject({ sessionId: task.sessionId, ownerId: UID });
  const eventStoreAfter = await import('../../../../src/main/features/cogseed_backend/event-store');
  const eventsAfter = await eventStoreAfter.readCogSeedTaskEvents(UID, task.taskId);
  expect(eventsAfter.map(event => event.sequence)).toEqual(eventsBefore.map(event => event.sequence));
  expect(eventsAfter.map(event => event.type)).toEqual(eventsBefore.map(event => event.type));
});

it('keeps bad agent/space/task/event references as failed entries and never fabricates targets', async () => {
  write('cloud/agents/agent-a/agent.json', JSON.stringify({ agent_id: 'agent-b', name: 'Wrong' }));
  write('cloud/spaces/SpaceX/.space-id', 'sp-missing');
  write('cloud/cogseed/tasks/task-a.json', JSON.stringify({
    taskId: 'task-b', sessionId: 'session-a', ownerId: UID, requestId: 'req-a',
  }));
  write('cloud/cogseed/task-events/task-a.jsonl', `${JSON.stringify({
    schemaVersion: 1, eventId: 'event-1', taskId: 'task-a', sessionId: 'session-a', sequence: 1,
  })}\n`);
  const preview = await previewAccountMigrationFiles(options());
  expect(preview.entries.find(entry => entry.objectKind === 'agent')).toMatchObject({ status: 'failed', reason: 'agent-id-mismatch' });
  expect(preview.entries.find(entry => entry.objectKind === 'space_marker')).toMatchObject({ status: 'failed', reason: 'space-marker-missing-meta' });
  expect(preview.entries.find(entry => entry.objectKind === 'runtime_task')).toMatchObject({ status: 'failed', reason: 'task-id-mismatch' });
  expect(preview.entries.find(entry => entry.objectKind === 'runtime_task_events')).toMatchObject({ status: 'failed', reason: 'event-identity-mismatch' });
  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(false);
  expect(fs.existsSync(path.join(targetRoot, UID, 'cloud/agents/agent-a/agent.json'))).toBe(false);
  expect(fs.existsSync(path.join(targetRoot, UID, 'cloud/spaces/SpaceX/.space-id'))).toBe(false);
});

it('rejects legal-but-wrong cross-file references between two writer-created task lines', async () => {
  process.env.COGSEED_WORKSPACE_ROOT = sourceRoot;
  vi.resetModules();
  const users = await import('../../../../src/main/features/users');
  users.activateUser(UID);
  const taskStore = await import('../../../../src/main/features/cogseed_backend/task-store');
  const a = await taskStore.createCogSeedTask(UID, { requestId: 'req-line-a', task: 'Line A', executionKind: 'cogseed-native' });
  const b = await taskStore.createCogSeedTask(UID, { requestId: 'req-line-b', task: 'Line B', executionKind: 'cogseed-native' });
  const paths = await import('../../../../src/main/features/cogseed_backend/paths');
  const eventsA = paths.cogseedTaskEventsFile(UID, a.task.taskId);
  const claimA = paths.cogseedRequestClaimFile(UID, 'req-line-a');
  const eventRows = fs.readFileSync(eventsA, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  eventRows[0].sessionId = b.task.sessionId;
  fs.writeFileSync(eventsA, `${eventRows.map(row => JSON.stringify(row)).join('\n')}\n`);
  const claimRow = JSON.parse(fs.readFileSync(claimA, 'utf8'));
  claimRow.taskId = b.task.taskId;
  fs.writeFileSync(claimA, JSON.stringify(claimRow));
  const editedEvents = fs.readFileSync(eventsA);
  const editedClaim = fs.readFileSync(claimA);

  const preview = await previewAccountMigrationFiles(options());
  expect(preview.entries.find(entry => entry.objectKind === 'runtime_task_events'
    && entry.sourceRelPath.endsWith(`${a.task.taskId}.jsonl`))).toMatchObject({
    status: 'failed', reason: 'event-identity-mismatch',
  });
  expect(preview.entries.find(entry => entry.objectKind === 'runtime_request_claim'
    && entry.sourceRelPath.endsWith('req-line-a.json'))).toMatchObject({
    status: 'failed', reason: 'claim-request-mismatch',
  });
  expect(preview.entries.find(entry => entry.objectKind === 'runtime_task'
    && entry.sourceRelPath.endsWith(`${a.task.taskId}.json`))).toMatchObject({ status: 'pending' });
  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(false);
  expect(fs.readFileSync(eventsA)).toEqual(editedEvents);
  expect(fs.readFileSync(claimA)).toEqual(editedClaim);
  expect(fs.existsSync(path.join(targetRoot, UID, 'cloud/cogseed/task-events', `${a.task.taskId}.jsonl`))).toBe(false);
  expect(fs.existsSync(path.join(targetRoot, UID, 'cloud/cogseed/requests/req-line-a.json'))).toBe(false);
});

it('marks dependent task/event/claim entries retryable when the target session parent conflicts', async () => {
  process.env.COGSEED_WORKSPACE_ROOT = sourceRoot;
  vi.resetModules();
  const users = await import('../../../../src/main/features/users');
  users.activateUser(UID);
  const taskStore = await import('../../../../src/main/features/cogseed_backend/task-store');
  const created = await taskStore.createCogSeedTask(UID, {
    requestId: 'req-parent-conflict', task: 'Parent conflict', executionKind: 'cogseed-native',
  });
  const task = created.task;
  await previewAccountMigrationFiles(options());
  const targetSession = path.join(targetRoot, UID, 'cloud/cogseed/sessions', `${task.sessionId}.json`);
  fs.mkdirSync(path.dirname(targetSession), { recursive: true });
  fs.writeFileSync(targetSession, 'different session bytes');
  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(false);
  expect(imported.phase).toBe('write');
  expect(imported.entries.find(entry => entry.objectKind === 'runtime_session')).toMatchObject({
    status: 'conflict', reason: 'target-conflict', retryable: true,
  });
  for (const kind of ['runtime_task', 'runtime_task_events', 'runtime_request_claim']) {
    expect(imported.entries.find(entry => entry.objectKind === kind)).toMatchObject({
      status: 'failed', reason: 'parent-not-migrated', retryable: true,
    });
  }
  expect(fs.existsSync(path.join(targetRoot, UID, 'cloud/cogseed/tasks', `${task.taskId}.json`))).toBe(false);
  fs.rmSync(targetSession);
  await retryAccountMigrationFiles(options());
  const completed = await importAccountMigrationFiles(options());
  expect(completed.complete).toBe(true);
});

function seedSpaceConversation(sid: string, dir: string, cid: string, title: string, body: string, shape: 'array' | 'items' = 'array'): void {
  write(`cloud/spaces/${sid}.json`, JSON.stringify({ space_id: sid, name: title, extra_agents: [] }));
  write(`cloud/spaces/${dir}/.space-id`, sid);
  const row = { conversation_id: cid, title, space_id: sid };
  write(`cloud/spaces/${dir}/chats/_index.json`, JSON.stringify(shape === 'array' ? [row] : { items: [row] }));
  write(`cloud/spaces/${dir}/chats/${cid}.jsonl`, `${JSON.stringify({ id: `${cid}-m1`, text: body })}\n`);
}

it('migrates two same-CID space conversations independently and reads each per-space index', async () => {
  seedSpaceConversation('sp-a', 'SpaceA', 'cid-shared', 'Space A', 'body-a');
  seedSpaceConversation('sp-b', 'SpaceB', 'cid-shared', 'Space B', 'body-b', 'items');
  const preview = await previewAccountMigrationFiles(options());
  expect(preview.spaceIndexes).toHaveLength(2);
  expect(preview.entries.filter(entry => entry.objectKind === 'space_conversation_file')).toHaveLength(2);
  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(true);
  expect(imported.spaceIndexes?.every(index => index.status === 'written')).toBe(true);
  expect(fs.existsSync(path.join(targetRoot, UID, 'cloud/chats/cid-shared.jsonl'))).toBe(false);

  process.env.COGSEED_WORKSPACE_ROOT = targetRoot;
  vi.resetModules();
  const chats = await import('../../../../src/main/features/chats');
  const a = await chats.listSpaceConversationsLight(UID, 'sp-a');
  const b = await chats.listSpaceConversationsLight(UID, 'sp-b');
  expect(a).toMatchObject([{ conversation_id: 'cid-shared', title: 'Space A', space_id: 'sp-a' }]);
  expect(b).toMatchObject([{ conversation_id: 'cid-shared', title: 'Space B', space_id: 'sp-b' }]);
  const paths = await import('../../../../src/main/paths');
  expect(fs.readFileSync(paths.spaceChatJsonlFile(UID, 'sp-a', 'cid-shared'), 'utf8')).toContain('body-a');
  expect(fs.readFileSync(paths.spaceChatJsonlFile(UID, 'sp-b', 'cid-shared'), 'utf8')).toContain('body-b');
  // Original getMessages() resolves cloud/chats, not the per-space chats dir.
  expect(await chats.getMessages(UID, 'cid-shared')).toEqual([]);
  const targetA = paths.spaceChatJsonlFile(UID, 'sp-a', 'cid-shared');
  const targetB = paths.spaceChatJsonlFile(UID, 'sp-b', 'cid-shared');
  const indexA = paths.spaceChatIndexFile(UID, 'sp-a');
  const before = [fs.readFileSync(targetA), fs.readFileSync(targetB), fs.readFileSync(indexA)];
  const pageA = await chats.getSpaceMessagesPage(UID, 'sp-a', 'cid-shared');
  const pageB = await chats.getSpaceMessagesPage(UID, 'sp-b', 'cid-shared');
  expect(pageA.history).toMatchObject([{ id: 'cid-shared-m1', text: 'body-a' }]);
  expect(pageB.history).toMatchObject([{ id: 'cid-shared-m1', text: 'body-b' }]);
  expect(await chats.getSpaceMessagesPage(UID, 'sp-a', 'cid-shared')).toEqual(pageA);
  expect(await chats.getSpaceMessagesPage(UID, 'sp-b', 'cid-shared')).toEqual(pageB);
  expect(await chats.getSpaceMessagesPage(UID, 'sp-b', 'cid-missing')).toEqual({ history: [], nextCursor: null });
  expect(await chats.getSpaceMessagesPage('other-account', 'sp-a', 'cid-shared')).toEqual({ history: [], nextCursor: null });
  expect([fs.readFileSync(targetA), fs.readFileSync(targetB), fs.readFileSync(indexA)]).toEqual(before);
});

it('keeps a space index unpublished after target conflict and retries from the explicit checkpoint', async () => {
  seedSpaceConversation('sp-a', 'SpaceA', 'cid-conflict', 'Space A', 'body-a');
  await previewAccountMigrationFiles(options());
  const targetFile = path.join(targetRoot, UID, 'cloud/spaces/SpaceA/chats/cid-conflict.jsonl');
  fs.mkdirSync(path.dirname(targetFile), { recursive: true });
  fs.writeFileSync(targetFile, 'different bytes');
  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(false);
  expect(imported.spaceIndexes?.[0]).toMatchObject({ status: 'failed', reason: 'no-verified-targets' });
  expect(fs.existsSync(path.join(targetRoot, UID, 'cloud/spaces/SpaceA/chats/_index.json'))).toBe(false);
  fs.rmSync(targetFile);
  await retryAccountMigrationFiles(options());
  const completed = await importAccountMigrationFiles(options());
  expect(completed.complete).toBe(true);
  expect(fs.existsSync(path.join(targetRoot, UID, 'cloud/spaces/SpaceA/chats/_index.json'))).toBe(true);
});

it('rejects a space message alias and preserves the other space read', async () => {
  seedSpaceConversation('sp-a', 'SpaceA', 'cid-alias', 'Space A', 'body-a');
  seedSpaceConversation('sp-b', 'SpaceB', 'cid-alias', 'Space B', 'body-b');
  await previewAccountMigrationFiles(options());
  await importAccountMigrationFiles(options());
  process.env.COGSEED_WORKSPACE_ROOT = targetRoot;
  vi.resetModules();
  const paths = await import('../../../../src/main/paths');
  const chats = await import('../../../../src/main/features/chats');
  const fileA = paths.spaceChatJsonlFile(UID, 'sp-a', 'cid-alias');
  const fileB = paths.spaceChatJsonlFile(UID, 'sp-b', 'cid-alias');
  fs.rmSync(fileA);
  fs.symlinkSync(fileB, fileA, 'file');
  expect(await chats.getSpaceMessagesPage(UID, 'sp-a', 'cid-alias')).toEqual({ history: [], nextCursor: null });
  expect((await chats.getSpaceMessagesPage(UID, 'sp-b', 'cid-alias')).history).toMatchObject([{ text: 'body-b' }]);
});

it('rejects duplicate or tombstoned space index rows without side effects', async () => {
  seedSpaceConversation('sp-a', 'SpaceA', 'cid-dupe', 'Space A', 'body-a');
  await previewAccountMigrationFiles(options());
  await importAccountMigrationFiles(options());
  process.env.COGSEED_WORKSPACE_ROOT = targetRoot;
  vi.resetModules();
  const paths = await import('../../../../src/main/paths');
  const chats = await import('../../../../src/main/features/chats');
  const indexFile = paths.spaceChatIndexFile(UID, 'sp-a');
  const file = paths.spaceChatJsonlFile(UID, 'sp-a', 'cid-dupe');
  const original = fs.readFileSync(indexFile);
  const rows = JSON.parse(original.toString());
  fs.writeFileSync(indexFile, JSON.stringify([...rows, { ...rows[0] }]));
  const before = fs.readFileSync(file);
  expect(await chats.getSpaceMessagesPage(UID, 'sp-a', 'cid-dupe')).toEqual({ history: [], nextCursor: null });
  expect(fs.readFileSync(file)).toEqual(before);
  fs.writeFileSync(indexFile, JSON.stringify([{ ...rows[0], deleted_at: '2026-09-20T00:00:00.000Z' }]));
  expect(await chats.getSpaceMessagesPage(UID, 'sp-a', 'cid-dupe')).toEqual({ history: [], nextCursor: null });
  expect(fs.readFileSync(file)).toEqual(before);
  fs.writeFileSync(indexFile, original);
});

it('migrates project metadata with a verified space association and reads it through the original layout', async () => {
  seedSpaceConversation('sp-a', 'SpaceA', 'cid-project', 'Space A', 'body-a');
  const projectFile = write('cloud/projects/proj-a/project.json', JSON.stringify({
    project_id: 'proj-a', name: 'Project A', space_id: 'sp-a',
  }));
  const sourceBytes = fs.readFileSync(projectFile);
  const preview = await previewAccountMigrationFiles(options());
  expect(preview.entries.find(entry => entry.objectKind === 'project_meta')).toMatchObject({ status: 'pending' });
  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(true);
  expect(fs.readFileSync(projectFile)).toEqual(sourceBytes);

  process.env.COGSEED_WORKSPACE_ROOT = targetRoot;
  vi.resetModules();
  const layout = await import('../../../../src/main/util/project-layout');
  expect(layout.listProjectIds(UID)).toContain('proj-a');
  const paths = await import('../../../../src/main/paths');
  const read = JSON.parse(fs.readFileSync(paths.projectMetaFile(UID, 'proj-a'), 'utf8'));
  expect(read).toMatchObject({ project_id: 'proj-a', space_id: 'sp-a' });
  const spaces = await import('../../../../src/main/features/spaces');
  expect(await spaces.getSpace(UID, 'sp-a')).toMatchObject({ space_id: 'sp-a', name: 'Space A' });
});

it('keeps a project with an unverified space association pending and never writes it', async () => {
  const projectFile = write('cloud/projects/proj-b/project.json', JSON.stringify({
    project_id: 'proj-b', name: 'Project B', space_id: 'sp-missing',
  }));
  const preview = await previewAccountMigrationFiles(options());
  expect(preview.entries.find(entry => entry.objectKind === 'project_meta')).toMatchObject({
    status: 'failed', reason: 'project-space-association-unverified',
  });
  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(false);
  expect(fs.existsSync(path.join(targetRoot, UID, 'cloud/projects/proj-b/project.json'))).toBe(false);
  expect(fs.readFileSync(projectFile, 'utf8')).toContain('sp-missing');
});

it('migrates the real personal-bot shelf and visibility pair, preserving order and hidden state', async () => {
  process.env.COGSEED_WORKSPACE_ROOT = sourceRoot;
  vi.resetModules();
  const users = await import('../../../../src/main/features/users');
  users.activateUser(UID);
  const shelf = await import('../../../../src/main/features/personal_bot_shelf');
  await shelf.addPersonalBotShelfId(UID, 'shelf-a');
  await shelf.addPersonalBotShelfId(UID, 'shelf-b');
  await shelf.setPersonalBotShelfVisibility(UID, 'shelf-b', true);
  const shelfFile = path.join(sourceRoot, UID, 'cloud/personal_bot/assistant-shelf.json');
  const visibilityFile = path.join(sourceRoot, UID, 'cloud/personal_bot/assistant-shelf-visibility.json');
  const beforeShelf = fs.readFileSync(shelfFile);
  const beforeVisibility = fs.readFileSync(visibilityFile);

  const preview = await previewAccountMigrationFiles(options());
  expect(preview.entries.filter(entry => entry.objectKind.startsWith('personal_bot_shelf'))).toHaveLength(2);
  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(true);
  expect(fs.readFileSync(shelfFile)).toEqual(beforeShelf);
  expect(fs.readFileSync(visibilityFile)).toEqual(beforeVisibility);
  const firstTargetShelf = fs.readFileSync(path.join(targetRoot, UID, 'cloud/personal_bot/assistant-shelf.json'));
  expect(fs.readFileSync(path.join(targetRoot, UID, 'cloud/personal_bot/assistant-shelf-visibility.json')))
    .toEqual(beforeVisibility);
  // Repeating the same source must not rewrite or reorder the target.
  await importAccountMigrationFiles(options());
  expect(fs.readFileSync(path.join(targetRoot, UID, 'cloud/personal_bot/assistant-shelf.json'))).toEqual(firstTargetShelf);

  process.env.COGSEED_WORKSPACE_ROOT = targetRoot;
  vi.resetModules();
  const targetShelf = await import('../../../../src/main/features/personal_bot_shelf');
  await expect(targetShelf.readPersonalBotShelfIds(UID)).resolves.toEqual(['shelf-a', 'shelf-b']);
  await expect(targetShelf.readHiddenPersonalBotShelfIds(UID)).resolves.toEqual(['shelf-b']);
});

it('refuses to publish a shelf when its visibility file is corrupt or references are invalid', async () => {
  process.env.COGSEED_WORKSPACE_ROOT = sourceRoot;
  vi.resetModules();
  const users = await import('../../../../src/main/features/users');
  users.activateUser(UID);
  const shelf = await import('../../../../src/main/features/personal_bot_shelf');
  await shelf.addPersonalBotShelfId(UID, 'shelf-a');
  const visibilityFile = path.join(sourceRoot, UID, 'cloud/personal_bot/assistant-shelf-visibility.json');
  fs.writeFileSync(visibilityFile, JSON.stringify({ version: 1, hiddenAgentIds: ['bad/id'] }));
  const preview = await previewAccountMigrationFiles(options());
  expect(preview.entries.find(entry => entry.objectKind === 'personal_bot_shelf')).toMatchObject({
    status: 'failed', reason: 'visibility-invalid',
  });
  expect(preview.entries.find(entry => entry.objectKind === 'personal_bot_shelf_visibility')).toMatchObject({
    status: 'failed', reason: 'visibility-invalid',
  });
  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(false);
  expect(fs.existsSync(path.join(targetRoot, UID, 'cloud/personal_bot/assistant-shelf.json'))).toBe(false);
  expect(fs.existsSync(path.join(targetRoot, UID, 'cloud/personal_bot/assistant-shelf-visibility.json'))).toBe(false);
});

it('keeps a shelf parent retryable when the target visibility file conflicts', async () => {
  process.env.COGSEED_WORKSPACE_ROOT = sourceRoot;
  vi.resetModules();
  const users = await import('../../../../src/main/features/users');
  users.activateUser(UID);
  const shelf = await import('../../../../src/main/features/personal_bot_shelf');
  await shelf.addPersonalBotShelfId(UID, 'shelf-a');
  await shelf.setPersonalBotShelfVisibility(UID, 'shelf-a', true);
  await previewAccountMigrationFiles(options());
  const targetVisibility = path.join(targetRoot, UID, 'cloud/personal_bot/assistant-shelf-visibility.json');
  fs.mkdirSync(path.dirname(targetVisibility), { recursive: true });
  fs.writeFileSync(targetVisibility, '{"version":1,"hiddenAgentIds":[]}\n');
  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(false);
  expect(imported.entries.find(entry => entry.objectKind === 'personal_bot_shelf_visibility')).toMatchObject({
    status: 'conflict', reason: 'target-conflict', retryable: true,
  });
  expect(imported.entries.find(entry => entry.objectKind === 'personal_bot_shelf')).toMatchObject({
    status: 'failed', reason: 'parent-not-migrated', retryable: true,
  });
  expect(fs.existsSync(path.join(targetRoot, UID, 'cloud/personal_bot/assistant-shelf.json'))).toBe(false);
  fs.rmSync(targetVisibility);
  await retryAccountMigrationFiles(options());
  const completed = await importAccountMigrationFiles(options());
  expect(completed.complete).toBe(true);
  expect(fs.existsSync(path.join(targetRoot, UID, 'cloud/personal_bot/assistant-shelf.json'))).toBe(true);
});

it('keeps a missing visibility file absent and preserves the empty-hidden reader semantic', async () => {
  process.env.COGSEED_WORKSPACE_ROOT = sourceRoot;
  vi.resetModules();
  const users = await import('../../../../src/main/features/users');
  users.activateUser(UID);
  const shelf = await import('../../../../src/main/features/personal_bot_shelf');
  await shelf.addPersonalBotShelfId(UID, 'shelf-a');
  expect(fs.existsSync(path.join(sourceRoot, UID, 'cloud/personal_bot/assistant-shelf-visibility.json'))).toBe(false);
  await previewAccountMigrationFiles(options());
  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(true);
  const targetShelf = path.join(targetRoot, UID, 'cloud/personal_bot/assistant-shelf.json');
  expect(fs.existsSync(targetShelf)).toBe(true);
  expect(fs.existsSync(path.join(targetRoot, UID, 'cloud/personal_bot/assistant-shelf-visibility.json'))).toBe(false);
  process.env.COGSEED_WORKSPACE_ROOT = targetRoot;
  vi.resetModules();
  const reader = await import('../../../../src/main/features/personal_bot_shelf');
  await expect(reader.readPersonalBotShelfIds(UID)).resolves.toEqual(['shelf-a']);
  await expect(reader.readHiddenPersonalBotShelfIds(UID)).resolves.toEqual([]);
});

it('reconciles migrated user agents, hidden tombstones and a legal legacy shelf id without rebuilding it', async () => {
  process.env.COGSEED_WORKSPACE_ROOT = sourceRoot;
  vi.resetModules();
  const users = await import('../../../../src/main/features/users');
  users.activateUser(UID);
  const agents = await import('../../../../src/main/features/agents');
  const visible = await agents.createPersonalAssistantForUser(UID, { name: 'ShelfVisible', instructions: 'visible shelf fixture' });
  const hidden = await agents.createPersonalAssistantForUser(UID, { name: 'ShelfHidden', instructions: 'hidden shelf fixture' });
  expect(visible?.agent_id).toBeTruthy();
  expect(hidden?.agent_id).toBeTruthy();
  const shelf = await import('../../../../src/main/features/personal_bot_shelf');
  await shelf.addPersonalBotShelfId(UID, visible!.agent_id);
  await shelf.addPersonalBotShelfId(UID, hidden!.agent_id);
  // A syntactically legal historical id that has no Agent definition in this
  // account. It must remain a hidden tombstone, not become an Agent identity.
  await shelf.addPersonalBotShelfId(UID, 'legacy-shelf-id');
  await shelf.setPersonalBotShelfVisibility(UID, hidden!.agent_id, true);
  await shelf.setPersonalBotShelfVisibility(UID, 'legacy-shelf-id', true);

  const preview = await previewAccountMigrationFiles(options());
  expect(preview.shelfReferences).toEqual(expect.arrayContaining([
    expect.objectContaining({ agentId: visible!.agent_id, status: 'verified-user', hidden: false }),
    expect.objectContaining({ agentId: hidden!.agent_id, status: 'verified-user', hidden: true }),
    expect.objectContaining({ agentId: 'legacy-shelf-id', status: 'unverified-missing', hidden: true }),
  ]));
  expect(preview.warnings).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: 'unverified-shelf-reference', detail: 'legacy-shelf-id:unverified-missing:hidden' }),
  ]));
  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(true);
  expect(fs.existsSync(path.join(targetRoot, UID, 'cloud/agents/legacy-shelf-id/agent.json'))).toBe(false);

  process.env.COGSEED_WORKSPACE_ROOT = targetRoot;
  vi.resetModules();
  const targetUsers = await import('../../../../src/main/features/users');
  targetUsers.activateUser(UID);
  const personalBot = await import('../../../../src/main/features/personal_bot');
  const targetShelf = await import('../../../../src/main/features/personal_bot_shelf');
  const bots = await personalBot.listPersonalBotBots(UID);
  expect(bots.map((bot) => bot.agent_id)).toContain(visible!.agent_id);
  expect(bots.map((bot) => bot.agent_id)).not.toContain(hidden!.agent_id);
  expect(bots.map((bot) => bot.agent_id)).not.toContain('legacy-shelf-id');
  await expect(targetShelf.readHiddenPersonalBotShelfIds(UID)).resolves.toEqual(
    expect.arrayContaining([hidden!.agent_id, 'legacy-shelf-id']),
  );
});

async function seedRuntimeOutboxFixture() {
  process.env.COGSEED_WORKSPACE_ROOT = sourceRoot;
  vi.resetModules();
  const users = await import('../../../../src/main/features/users');
  users.activateUser(UID);
  const chats = await import('../../../../src/main/features/chats');
  const conversation = await chats.createConversation(UID, { conversationId: 'cid-outbox-a', title: 'Outbox A' });
  const generation = await chats.ensureCogSeedConversationDeliveryGeneration(UID, conversation.conversation_id);
  expect(generation).toBeTruthy();
  const taskStore = await import('../../../../src/main/features/cogseed_backend/task-store');
  const created = await taskStore.createCogSeedTask(UID, {
    requestId: 'req-outbox-a', task: 'Outbox task', executionKind: 'cogseed-native',
    conversationId: conversation.conversation_id, agentId: 'fixture-agent',
  });
  const lifecycle = await import('../../../../src/main/features/cogseed_backend/lifecycle');
  await lifecycle.transitionCogSeedTask(UID, created.task.taskId, 'queued');
  await lifecycle.transitionCogSeedTask(UID, created.task.taskId, 'running');
  const store = await import('../../../../src/main/features/cogseed_backend/result-delivery-store');
  const executionId = created.task.executionId;
  expect(executionId).toBeTruthy();
  const saved = await store.cogseedResultDeliveryStore.save(UID, {
    taskId: created.task.taskId,
    executionId: executionId!,
    conversationId: conversation.conversation_id,
    agentId: 'fixture-agent',
    sessionId: created.task.sessionId,
    destinationGeneration: generation!,
    event: { eventId: 'cogseed-event-outbox-a', type: 'task.completed', payload: { outcome: 'saved fact' } },
  });
  await lifecycle.markCogSeedTaskRecoverable(UID, created.task.taskId, 'worker_restart');
  const paths = await import('../../../../src/main/features/cogseed_backend/paths');
  return { cid: conversation.conversation_id, task: created.task, saved, generation, executionId: executionId!, outboxFile: paths.cogseedPendingResultDeliveryFile(UID, executionId!) };
}

async function seedTargetConversation(cid: string, generation: string) {
  process.env.COGSEED_WORKSPACE_ROOT = targetRoot;
  vi.resetModules();
  const users = await import('../../../../src/main/features/users');
  users.activateUser(UID);
  const chats = await import('../../../../src/main/features/chats');
  await chats.createConversation(UID, { conversationId: cid, title: 'Target outbox conversation' });
  const indexFile = path.join(targetRoot, UID, 'cloud/chats/_index.json');
  const rows = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
  const row = rows.find((entry: { conversation_id: string }) => entry.conversation_id === cid);
  row._cogseed_result_generation = generation;
  fs.writeFileSync(indexFile, JSON.stringify(rows));
}

it('migrates a real V2 result-delivery outbox with its task/session parents and preserves generation bytes', async () => {
  const fixture = await seedRuntimeOutboxFixture();
  await seedTargetConversation(fixture.cid, fixture.generation);
  const sourceBytes = fs.readFileSync(fixture.outboxFile);
  const preview = await previewAccountMigrationFiles(options());
  expect(preview.entries.find(entry => entry.objectKind === 'pending_result_delivery')).toMatchObject({
    status: 'pending', sourceIdHint: fixture.executionId,
  });
  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(true);
  expect(fs.readFileSync(fixture.outboxFile)).toEqual(sourceBytes);
  const targetOutbox = path.join(targetRoot, UID, `local/cogseed/pending-result-deliveries/${fixture.executionId}.json`);
  expect(fs.readFileSync(targetOutbox)).toEqual(sourceBytes);
  await importAccountMigrationFiles(options());
  expect(fs.readFileSync(targetOutbox)).toEqual(sourceBytes);

  process.env.COGSEED_WORKSPACE_ROOT = targetRoot;
  vi.resetModules();
  const store = await import('../../../../src/main/features/cogseed_backend/result-delivery-store');
  const read = await store.cogseedResultDeliveryStore.read(UID, fixture.executionId);
  expect(read).toMatchObject({
    schemaVersion: 2, taskId: fixture.task.taskId, conversationId: fixture.cid,
    agentId: 'fixture-agent', destinationGeneration: fixture.generation,
  });
  expect(read?.event).toEqual(fixture.saved.event);
  const targetChats = await import('../../../../src/main/features/chats');
  expect(await targetChats.readCogSeedConversationDeliveryBinding(UID, fixture.cid))
    .toEqual({ state: 'active', generation: fixture.generation });
  const targetTasks = await import('../../../../src/main/features/cogseed_backend/task-store');
  expect(await targetTasks.readCogSeedTask(UID, fixture.task.taskId)).toMatchObject({
    ownerId: UID, status: 'recoverable', executionId: fixture.executionId, sessionId: fixture.task.sessionId,
  });
  expect(await targetTasks.readCogSeedSession(UID, fixture.task.sessionId)).toMatchObject({
    ownerId: UID, lifecycleState: 'active', conversationId: fixture.cid, agentId: 'fixture-agent',
  });
});

it('reports wrong outbox ownership and parent conflicts without publishing the outbox', async () => {
  const fixture = await seedRuntimeOutboxFixture();
  await seedTargetConversation(fixture.cid, fixture.generation);
  const raw = JSON.parse(fs.readFileSync(fixture.outboxFile, 'utf8'));
  raw.agentId = 'other-agent';
  const edited = `${JSON.stringify(raw)}\n`;
  fs.writeFileSync(fixture.outboxFile, edited);
  const preview = await previewAccountMigrationFiles(options());
  expect(preview.entries.find(entry => entry.objectKind === 'pending_result_delivery')).toMatchObject({
    status: 'failed', reason: 'agent-mismatch',
  });
  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(false);
  expect(fs.readFileSync(fixture.outboxFile, 'utf8')).toBe(edited);
  expect(fs.existsSync(path.join(targetRoot, UID, `local/cogseed/pending-result-deliveries/${fixture.executionId}.json`))).toBe(false);
});

it('keeps a V1 outbox as V1 without synthesizing a destination generation', async () => {
  const fixture = await seedRuntimeOutboxFixture();
  await seedTargetConversation(fixture.cid, fixture.generation);
  const raw = JSON.parse(fs.readFileSync(fixture.outboxFile, 'utf8'));
  raw.schemaVersion = 1;
  delete raw.destinationGeneration;
  const v1 = `${JSON.stringify(raw)}\n`;
  fs.writeFileSync(fixture.outboxFile, v1);
  await previewAccountMigrationFiles(options());
  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(true);
  const targetOutbox = path.join(targetRoot, UID, `local/cogseed/pending-result-deliveries/${fixture.executionId}.json`);
  expect(fs.readFileSync(targetOutbox, 'utf8')).toBe(v1);
  process.env.COGSEED_WORKSPACE_ROOT = targetRoot;
  vi.resetModules();
  const store = await import('../../../../src/main/features/cogseed_backend/result-delivery-store');
  const read = await store.cogseedResultDeliveryStore.read(UID, fixture.executionId);
  expect(read?.schemaVersion).toBe(1);
  expect(read && 'destinationGeneration' in read).toBe(false);
});

it('keeps an outbox pending parent when the target task conflicts', async () => {
  const fixture = await seedRuntimeOutboxFixture();
  await seedTargetConversation(fixture.cid, fixture.generation);
  await previewAccountMigrationFiles(options());
  const targetTask = path.join(targetRoot, UID, 'cloud/cogseed/tasks', `${fixture.task.taskId}.json`);
  fs.mkdirSync(path.dirname(targetTask), { recursive: true });
  fs.writeFileSync(targetTask, 'different task bytes');
  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(false);
  expect(imported.entries.find(entry => entry.objectKind === 'runtime_task')).toMatchObject({
    status: 'conflict', reason: 'target-conflict', retryable: true,
  });
  expect(imported.entries.find(entry => entry.objectKind === 'pending_result_delivery')).toMatchObject({
    status: 'failed', reason: 'parent-not-migrated', retryable: true,
  });
  expect(fs.existsSync(path.join(targetRoot, UID, `local/cogseed/pending-result-deliveries/${fixture.executionId}.json`))).toBe(false);
});

it('rejects group-chat and missing exact execution bindings like the reconciler', async () => {
  const fixture = await seedRuntimeOutboxFixture();
  await seedTargetConversation(fixture.cid, fixture.generation);
  const taskFile = path.join(sourceRoot, UID, 'cloud/cogseed/tasks', `${fixture.task.taskId}.json`);
  const task = JSON.parse(fs.readFileSync(taskFile, 'utf8'));
  task.executionKind = 'group-chat';
  fs.writeFileSync(taskFile, JSON.stringify(task));
  let preview = await previewAccountMigrationFiles(options());
  expect(preview.entries.find(entry => entry.objectKind === 'pending_result_delivery')).toMatchObject({
    status: 'failed', reason: 'group-chat-unsupported',
  });

  task.executionKind = 'cogseed-native';
  delete task.executionId;
  fs.writeFileSync(taskFile, JSON.stringify(task));
  preview = await previewAccountMigrationFiles(options({ reset: true }));
  expect(preview.entries.find(entry => entry.objectKind === 'pending_result_delivery')).toMatchObject({
    status: 'failed', reason: 'execution-mismatch',
  });
});

it('requires an active V2 session with exact cid and agent binding', async () => {
  const fixture = await seedRuntimeOutboxFixture();
  await seedTargetConversation(fixture.cid, fixture.generation);
  const sessionFile = path.join(sourceRoot, UID, 'cloud/cogseed/sessions', `${fixture.task.sessionId}.json`);
  const session = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
  session.lifecycleState = 'left';
  fs.writeFileSync(sessionFile, JSON.stringify(session));
  const preview = await previewAccountMigrationFiles(options());
  expect(preview.entries.find(entry => entry.objectKind === 'pending_result_delivery')).toMatchObject({
    status: 'failed', reason: 'session-inactive',
  });
});

it('rechecks the latest target conversation and generation before outbox write, then retries safely', async () => {
  const fixture = await seedRuntimeOutboxFixture();
  await seedTargetConversation(fixture.cid, fixture.generation);
  const sourceBytes = fs.readFileSync(fixture.outboxFile);
  await previewAccountMigrationFiles(options());
  const targetIndex = path.join(targetRoot, UID, 'cloud/chats/_index.json');
  const rows = JSON.parse(fs.readFileSync(targetIndex, 'utf8'));
  const targetRow = rows.find((entry: { conversation_id: string }) => entry.conversation_id === fixture.cid);
  targetRow._cogseed_result_generation = 'cogseed-generation-changed';
  fs.writeFileSync(targetIndex, JSON.stringify(rows));

  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(false);
  expect(imported.entries.find(entry => entry.objectKind === 'pending_result_delivery')).toMatchObject({
    status: 'failed', reason: 'target-generation-changed', retryable: true,
  });
  const targetOutbox = path.join(targetRoot, UID, `local/cogseed/pending-result-deliveries/${fixture.executionId}.json`);
  expect(fs.existsSync(targetOutbox)).toBe(false);
  expect(fs.readFileSync(fixture.outboxFile)).toEqual(sourceBytes);

  targetRow._cogseed_result_generation = fixture.generation;
  fs.writeFileSync(targetIndex, JSON.stringify(rows));
  await retryAccountMigrationFiles(options());
  const retried = await importAccountMigrationFiles(options());
  expect(retried.complete).toBe(true);
  expect(fs.readFileSync(targetOutbox)).toEqual(sourceBytes);
});

it('keeps the existing destination receipt on an outbox file conflict', async () => {
  const fixture = await seedRuntimeOutboxFixture();
  await seedTargetConversation(fixture.cid, fixture.generation);
  const targetDir = path.join(targetRoot, UID, 'local/cogseed/pending-result-deliveries');
  fs.mkdirSync(targetDir, { recursive: true });
  const targetFile = path.join(targetDir, path.basename(fixture.outboxFile));
  const existing = Buffer.from('earlier destination receipt');
  fs.writeFileSync(targetFile, existing);
  await previewAccountMigrationFiles(options());
  const imported = await importAccountMigrationFiles(options());
  expect(imported.entries.find(entry => entry.objectKind === 'pending_result_delivery')).toMatchObject({
    status: 'conflict', reason: 'target-conflict',
  });
  expect(fs.readFileSync(targetFile)).toEqual(existing);
  expect(fs.readdirSync(targetDir)).toEqual([path.basename(targetFile)]);
});

it('does not accept a symlinked target account directory as conversation proof', async () => {
  const fixture = await seedRuntimeOutboxFixture();
  await seedTargetConversation(fixture.cid, fixture.generation);
  const targetAccount = path.join(targetRoot, UID);
  const realAccount = path.join(targetRoot, 'real-account');
  fs.renameSync(targetAccount, realAccount);
  fs.symlinkSync(realAccount, targetAccount, 'dir');
  const preview = await previewAccountMigrationFiles(options());
  expect(preview.entries.find(entry => entry.objectKind === 'pending_result_delivery')).toMatchObject({
    status: 'failed', reason: 'target-conversation-unverified',
  });
});
