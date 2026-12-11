import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  importAccountMigrationFiles, previewAccountMigrationFiles, retryAccountMigrationFiles,
} from '../../../../src/main/features/cogseed_backend/account-migration-files';
import type { AccountMigrationScope } from '../../../../src/main/features/cogseed_backend/account-migration-types';

const UID = 'fixture-kstar-migration';
let root: string;
let sourceRoot: string;
let targetRoot: string;
let scope: AccountMigrationScope;
let previousRoot: string | undefined;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-migration-kstar-'));
  sourceRoot = path.join(root, 'source');
  targetRoot = path.join(root, 'target');
  fs.mkdirSync(path.join(sourceRoot, UID), { recursive: true });
  fs.mkdirSync(path.join(targetRoot, UID), { recursive: true });
  scope = { userId: UID, migrationId: 'mig-kstar', sourceGeneration: 'gen-kstar', targetSchemaVersion: 1, sourceRoot, targetRoot };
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

function episode(id: string, ownerId = UID) {
  return {
    schemaVersion: 1 as const, ownerId, id, sessionId: 'gconv-kstar-migration', taskRunId: 'run-kstar-migration',
    k: { memoryRefs: [], contextRefs: [], abilityAssetRefs: [] },
    s: { conversationSummary: 'KSTAR migration fixture summary' },
    t: { userGoal: 'Migrate the KSTAR fixture', constraints: [] },
    a: { toolCalls: [], agentActions: [] },
    r: { status: 'completed' as const, finalText: 'KSTAR migration fixture conclusion', producedFiles: [] as string[] },
    evidenceRefs: [{ kind: 'execution', id: 'exec-kstar-migration' }],
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:01:00.000Z',
  };
}

async function seedSourceKstar(record = episode('kse-kstar-a')) {
  process.env.COGSEED_WORKSPACE_ROOT = sourceRoot;
  vi.resetModules();
  const users = await import('../../../../src/main/features/users');
  users.activateUser(UID);
  const episodes = await import('../../../../src/main/features/kstar/episode-store');
  const reviews = await import('../../../../src/main/features/kstar/review-service');
  const storedEpisode = await episodes.writeKstarEpisode(UID, record);
  const review = {
    ...reviews.createInitialKstarReview(storedEpisode),
    expectedResult: 'The fixture should migrate.',
    actualResult: 'The fixture migrated.',
  };
  // Initial reviews may intentionally omit optional reviewState/reviewStatus.
  await reviews.saveKstarReviewRecord(UID, review);
  const paths = await import('../../../../src/main/features/kstar/paths');
  return {
    episodeFile: paths.kstarEpisodePath(UID, record.id),
    reviewFile: paths.kstarReviewPath(UID, review.id),
    reviewId: review.id,
    episodes,
    reviews,
  };
}

it('migrates the real episode first and its optional-state review second, preserving IDs and bytes', async () => {
  const seeded = await seedSourceKstar();
  const sourceEpisodeBytes = fs.readFileSync(seeded.episodeFile);
  const sourceReviewBytes = fs.readFileSync(seeded.reviewFile);
  const preview = await previewAccountMigrationFiles(options());
  const episodeEntry = preview.entries.find(entry => entry.objectKind === 'kstar_episode');
  const reviewEntry = preview.entries.find(entry => entry.objectKind === 'kstar_review');
  expect(episodeEntry).toMatchObject({ sourceIdHint: 'kse-kstar-a', scopeKey: 'kse-kstar-a', status: 'pending' });
  expect(reviewEntry).toMatchObject({ sourceIdHint: seeded.reviewId, scopeKey: 'kse-kstar-a', status: 'pending' });
  expect(preview.entries.indexOf(episodeEntry!)).toBeLessThan(preview.entries.indexOf(reviewEntry!));
  expect(preview.pendingDomains).not.toContain('kstar');

  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(true);
  const targetEpisode = path.join(targetRoot, UID, 'cloud/kstar/episodes/kse-kstar-a.json');
  const targetReview = path.join(targetRoot, UID, `cloud/kstar/reviews/${seeded.reviewId}.json`);
  expect(fs.readFileSync(seeded.episodeFile)).toEqual(sourceEpisodeBytes);
  expect(fs.readFileSync(seeded.reviewFile)).toEqual(sourceReviewBytes);
  expect(fs.readFileSync(targetEpisode)).toEqual(sourceEpisodeBytes);
  expect(fs.readFileSync(targetReview)).toEqual(sourceReviewBytes);

  process.env.COGSEED_WORKSPACE_ROOT = targetRoot;
  vi.resetModules();
  const targetUsers = await import('../../../../src/main/features/users');
  targetUsers.activateUser(UID);
  const targetEpisodes = await import('../../../../src/main/features/kstar/episode-store');
  const targetReviews = await import('../../../../src/main/features/kstar/review-service');
  const readEpisode = await targetEpisodes.readKstarEpisode(UID, 'kse-kstar-a');
  const readReview = await targetReviews.readKstarReview(UID, 'kse-kstar-a');
  expect(readEpisode?.id).toBe('kse-kstar-a');
  expect(readReview?.id).toBe(seeded.reviewId);
  expect(readReview?.episodeId).toBe('kse-kstar-a');
  // The historical optional state remains absent. Migration must not invent it.
  expect(readReview?.reviewState).toBeUndefined();
});

it('rejects a source account owner mismatch without writing a target record', async () => {
  const sourceEpisode = path.join(sourceRoot, UID, 'cloud/kstar/episodes/kse-owner-wrong.json');
  fs.mkdirSync(path.dirname(sourceEpisode), { recursive: true });
  fs.writeFileSync(sourceEpisode, JSON.stringify(episode('kse-owner-wrong', 'another-account')));
  const preview = await previewAccountMigrationFiles(options());
  expect(preview.entries.find(entry => entry.objectKind === 'kstar_episode')).toMatchObject({
    status: 'failed', reason: 'owner-mismatch',
  });
  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(false);
  expect(fs.existsSync(path.join(targetRoot, UID, 'cloud/kstar/episodes/kse-owner-wrong.json'))).toBe(false);
  expect(fs.readFileSync(sourceEpisode).length).toBeGreaterThan(0);
});

it('rejects a review whose episodeId does not resolve to a migrated episode', async () => {
  const seeded = await seedSourceKstar();
  const paths = await import('../../../../src/main/features/kstar/paths');
  const wrongReviewPath = paths.kstarReviewPath(UID, 'ksr-kse-missing');
  const originalReview = JSON.parse(fs.readFileSync(seeded.reviewFile, 'utf8'));
  fs.writeFileSync(wrongReviewPath, JSON.stringify({ ...originalReview, id: 'ksr-kse-missing', episodeId: 'kse-missing' }));
  const preview = await previewAccountMigrationFiles(options());
  const wrong = preview.entries.find(entry => entry.objectKind === 'kstar_review' && entry.sourceIdHint === 'ksr-kse-missing');
  expect(wrong).toMatchObject({ status: 'failed', reason: 'kstar-review-episode-missing' });
  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(false);
  expect(fs.existsSync(path.join(targetRoot, UID, 'cloud/kstar/reviews/ksr-kse-missing.json'))).toBe(false);
});

it('leaves records that the original reader cannot open in the source', async () => {
  const seeded = await seedSourceKstar();
  const episodeDir = path.dirname(seeded.episodeFile);
  const reviewDir = path.dirname(seeded.reviewFile);
  const malformedEpisode = path.join(episodeDir, 'kse-incomplete.json');
  const alternateReview = path.join(reviewDir, 'ksr-wrong-key.json');
  const malformedReview = seeded.reviewFile;
  const review = JSON.parse(fs.readFileSync(seeded.reviewFile, 'utf8'));
  fs.writeFileSync(malformedEpisode, JSON.stringify({ ownerId: UID, id: 'kse-incomplete', schemaVersion: 1 }));
  fs.writeFileSync(alternateReview, JSON.stringify({ ...review, id: 'ksr-wrong-key' }));
  fs.writeFileSync(malformedReview, JSON.stringify({ ...review, schemaVersion: 999 }));

  await previewAccountMigrationFiles(options());
  const imported = await importAccountMigrationFiles(options());
  expect(imported.complete).toBe(false);
  for (const source of [malformedEpisode, alternateReview, malformedReview]) {
    const relpath = path.relative(path.join(sourceRoot, UID), source);
    expect(imported.entries.find(entry => entry.sourceRelPath === relpath)).toMatchObject({ status: 'failed', retryable: false });
    expect(fs.existsSync(path.join(targetRoot, UID, relpath))).toBe(false);
    expect(fs.existsSync(source)).toBe(true);
  }
});

it('keeps a review blocked behind a conflicted episode, then retries after the conflict is removed', async () => {
  const seeded = await seedSourceKstar();
  await previewAccountMigrationFiles(options());
  const targetEpisode = path.join(targetRoot, UID, 'cloud/kstar/episodes/kse-kstar-a.json');
  const targetReview = path.join(targetRoot, UID, `cloud/kstar/reviews/${seeded.reviewId}.json`);
  fs.mkdirSync(path.dirname(targetEpisode), { recursive: true });
  fs.writeFileSync(targetEpisode, 'conflicting episode bytes');
  const conflicted = await importAccountMigrationFiles(options());
  expect(conflicted.complete).toBe(false);
  expect(conflicted.entries.find(entry => entry.objectKind === 'kstar_episode')).toMatchObject({
    status: 'conflict', reason: 'target-conflict', retryable: true,
  });
  expect(conflicted.entries.find(entry => entry.objectKind === 'kstar_review')).toMatchObject({
    status: 'failed', reason: 'parent-not-migrated', retryable: true,
  });
  expect(fs.existsSync(targetReview)).toBe(false);

  fs.rmSync(targetEpisode);
  await retryAccountMigrationFiles(options());
  const retried = await importAccountMigrationFiles(options());
  expect(retried.complete).toBe(true);
  expect(fs.readFileSync(targetEpisode)).toEqual(fs.readFileSync(seeded.episodeFile));
  expect(fs.readFileSync(targetReview)).toEqual(fs.readFileSync(seeded.reviewFile));
});

it('verifies the published parent bytes again before resuming a review', async () => {
  const seeded = await seedSourceKstar();
  await previewAccountMigrationFiles(options());
  await importAccountMigrationFiles({ ...options(), stopAfter: 1 });
  const targetEpisode = path.join(targetRoot, UID, 'cloud/kstar/episodes/kse-kstar-a.json');
  const targetReview = path.join(targetRoot, UID, `cloud/kstar/reviews/${seeded.reviewId}.json`);
  const changed = { ...episode('kse-kstar-a'), updatedAt: '2026-12-02T00:00:00.000Z' };
  fs.writeFileSync(targetEpisode, JSON.stringify(changed));

  const resumed = await importAccountMigrationFiles(options());
  expect(resumed.complete).toBe(false);
  expect(resumed.entries.find(entry => entry.objectKind === 'kstar_review')).toMatchObject({
    status: 'failed', reason: 'target-kstar-episode-unverified', retryable: true,
  });
  expect(fs.existsSync(targetReview)).toBe(false);
  expect(JSON.parse(fs.readFileSync(targetEpisode, 'utf8'))).toEqual(changed);
});

it('reopens an isolated cross-domain import and preserves a new message during a reverse-copy conflict', async () => {
  const cid = 'cid-migration-cutover';
  const episodeId = 'kse-migration-cutover';
  const seeded = await seedSourceKstar({ ...episode(episodeId), sessionId: `gconv-${cid}` });
  const agents = await import('../../../../src/main/features/agents');
  const assistant = await agents.createPersonalAssistantForUser(UID, {
    name: 'Migration acceptance', instructions: 'Isolated cross-domain fixture.',
  });
  expect(assistant?.agent_id).toBeTruthy();
  const agentId = assistant!.agent_id;
  const shelf = await import('../../../../src/main/features/personal_bot_shelf');
  await shelf.addPersonalBotShelfId(UID, agentId);
  const chats = await import('../../../../src/main/features/chats');
  await chats.createConversation(UID, { conversationId: cid, agentId, personalBotAgentId: agentId, title: cid });
  const layout = await import('../../../../src/main/util/project-layout');
  const storage = await import('../../../../src/main/storage');
  const sourceMessageFile = layout.conversationMessageFile(UID, cid);
  const originalMessage = { id: 'm-before-cutover', ts: '2026-12-01T00:00:00.000Z', from: 'user', to: [agentId], text: 'Original fixture message' };
  await storage.appendJsonlAtomic(sourceMessageFile, originalMessage);
  const taskStore = await import('../../../../src/main/features/cogseed_backend/task-store');
  const { task } = await taskStore.createCogSeedTask(UID, {
    requestId: 'req-migration-cutover', task: 'Isolated migration task', executionKind: 'cogseed-native', conversationId: cid, agentId,
  });
  const attachments = await import('../../../../src/main/features/chat_attachments');
  const attachment = await attachments.uploadAttachment(UID, cid, 'migration-note.txt', Buffer.from('Fixture attachment'));
  expect(attachment.ok).toBe(true);
  expect(attachments.listAttachments(UID, cid)).toHaveLength(1);
  const originalMessages = fs.readFileSync(sourceMessageFile);

  const preview = await previewAccountMigrationFiles(options());
  expect(preview.pendingDomains).not.toContain('attachments');
  expect(preview.entries.find(entry => entry.objectKind === 'attachment')).toMatchObject({
    sourceRelPath: `cloud/chat_attachments/${cid}/migration-note.txt`,
    scopeKey: cid, status: 'pending',
  });
  expect(preview.entries.map(entry => entry.objectKind)).toEqual(expect.arrayContaining([
    'agent', 'personal_bot_shelf', 'conversation_file', 'runtime_task', 'runtime_session', 'kstar_episode', 'kstar_review', 'attachment',
  ]));
  const forwarded = await importAccountMigrationFiles(options());
  expect(forwarded.complete).toBe(true);
  // A file-batch verify marker is insufficient to accept full-account activation.
  expect(forwarded.pendingDomains).not.toHaveLength(0);

  process.env.COGSEED_WORKSPACE_ROOT = targetRoot;
  vi.resetModules();
  (await import('../../../../src/main/features/users')).activateUser(UID);
  const targetShelf = await import('../../../../src/main/features/personal_bot');
  expect((await targetShelf.listPersonalBotBots(UID)).map(bot => bot.agent_id)).toContain(agentId);
  const targetChats = await import('../../../../src/main/features/chats');
  expect(await targetChats.getConversation(UID, cid)).toMatchObject({ conversation_id: cid, personal_bot_agent_id: agentId });
  expect(await targetChats.getMessages(UID, cid)).toEqual([expect.objectContaining({ id: originalMessage.id })]);
  const targetTasks = await import('../../../../src/main/features/cogseed_backend/task-store');
  expect(await targetTasks.readCogSeedTask(UID, task.taskId)).toMatchObject({ ownerId: UID, conversationId: cid, sessionId: task.sessionId });
  expect(await targetTasks.readCogSeedSession(UID, task.sessionId)).toMatchObject({ ownerId: UID, conversationId: cid, agentId });
  const targetReviews = await import('../../../../src/main/features/kstar/review-service');
  expect(await targetReviews.readKstarReview(UID, episodeId)).toMatchObject({ id: seeded.reviewId, episodeId });
  const targetAttachments = await import('../../../../src/main/features/chat_attachments');
  expect(targetAttachments.listAttachments(UID, cid)).toMatchObject([
    { name: 'migration-note.txt', kind: 'text', bytes: Buffer.byteLength('Fixture attachment') },
  ]);
  const resolvedAttachment = targetAttachments.resolveAttachmentAbsPath(UID, cid, 'migration-note.txt');
  expect(resolvedAttachment).toMatchObject({ ok: true, kind: 'text' });
  if (resolvedAttachment.ok) expect(fs.readFileSync(resolvedAttachment.absPath, 'utf8')).toBe('Fixture attachment');

  // A missing parent path (index row without a conversation file) must stay a
  // per-file pending record and must not be published by directory-name guess.
  const orphanAttachmentDir = path.join(sourceRoot, UID, 'cloud/chat_attachments/cid-orphan-attachment');
  fs.mkdirSync(orphanAttachmentDir, { recursive: true });
  fs.writeFileSync(path.join(orphanAttachmentDir, 'orphan-note.txt'), 'unowned attachment');
  const missingParentPreview = await previewAccountMigrationFiles({ ...options(), reset: true });
  expect(missingParentPreview.entries.find(entry => entry.sourceRelPath.includes('cid-orphan-attachment'))).toMatchObject({
    status: 'pending', reason: 'attachment-parent-conversation-unverified', retryable: false,
  });
  const missingParentImport = await importAccountMigrationFiles(options());
  expect(missingParentImport.complete).toBe(false);
  expect(fs.existsSync(path.join(targetRoot, UID, 'cloud/chat_attachments/cid-orphan-attachment/orphan-note.txt'))).toBe(false);
  fs.rmSync(orphanAttachmentDir, { recursive: true, force: true });

  // A different target byte set stays untouched, then succeeds through the
  // explicit retry checkpoint.
  const targetAttachment = path.join(targetRoot, UID, `cloud/chat_attachments/${cid}/migration-note.txt`);
  const targetAttachmentBytes = fs.readFileSync(targetAttachment);
  fs.writeFileSync(targetAttachment, 'different target attachment');
  await previewAccountMigrationFiles({ ...options(), reset: true });
  const conflictedAttachment = await importAccountMigrationFiles(options());
  expect(conflictedAttachment.complete).toBe(false);
  expect(conflictedAttachment.entries.find(entry => entry.objectKind === 'attachment')).toMatchObject({
    status: 'conflict', reason: 'target-conflict', retryable: true,
  });
  expect(fs.readFileSync(targetAttachment, 'utf8')).toBe('different target attachment');
  fs.rmSync(targetAttachment);
  await retryAccountMigrationFiles(options());
  const retriedAttachment = await importAccountMigrationFiles(options());
  expect(retriedAttachment.complete).toBe(true);
  expect(fs.readFileSync(targetAttachment)).toEqual(targetAttachmentBytes);

  const targetLayout = await import('../../../../src/main/util/project-layout');
  const targetStorage = await import('../../../../src/main/storage');
  const targetMessageFile = targetLayout.conversationMessageFile(UID, cid);
  await targetStorage.appendJsonlAtomic(targetMessageFile, {
    ...originalMessage, id: 'm-after-cutover', ts: '2026-12-01T00:02:00.000Z', text: 'Target-only incremental write',
  });
  const changedMessages = fs.readFileSync(targetMessageFile);

  const rollbackCopy = path.join(root, 'rollback-copy');
  fs.mkdirSync(rollbackCopy);
  fs.cpSync(path.join(sourceRoot, UID), path.join(rollbackCopy, UID), { recursive: true });
  const reverse = {
    scope: { ...scope, migrationId: 'reverse-copy', sourceGeneration: 'target-candidate', sourceRoot: targetRoot, targetRoot: rollbackCopy },
    authorizedSourceRoot: targetRoot, authorizedTargetRoot: root,
  };
  await previewAccountMigrationFiles(reverse);
  const reversed = await importAccountMigrationFiles(reverse);
  expect(reversed.complete).toBe(false);
  expect(reversed.entries.find(entry => entry.objectKind === 'conversation_file')).toMatchObject({
    sourceIdHint: cid, status: 'conflict', reason: 'target-conflict',
  });
  expect(fs.readFileSync(path.join(rollbackCopy, UID, 'cloud/chats', `${cid}.jsonl`))).toEqual(originalMessages);
  expect(fs.readFileSync(sourceMessageFile)).toEqual(originalMessages);
  expect(fs.readFileSync(targetMessageFile)).toEqual(changedMessages);
});
