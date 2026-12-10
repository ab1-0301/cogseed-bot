/**
 * First W08.2 slice: account-scoped, isolated file migration for conversation
 * JSONL files plus the minimal `cloud/chats/_index.json` owned by the original
 * chats reader. No SQL, sync, activation or production path is touched.
 *
 * Every public operation validates the complete account scope and the real,
 * authorized source/target roots, then serializes on one account+target lock.
 * A journal is only resumed after its content, scope, entries and paths are
 * validated; source bytes are re-hashed before an exclusive target write.
 */
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { fileEditLock } from '../../util/locks';
import { safeId, writeJson } from '../../storage';
import { inventoryAccountData, type AccountInventoryEntry } from './account-migration-inventory';
import { validatePendingResultDeliveryRecord } from './result-delivery-store';
import { validateKstarEpisodeRecord } from '../kstar/episode-store';
import { validateKstarReviewRecord } from '../kstar/review-service';
import type { KstarEpisodeRecord } from '../kstar/types';
import type {
  AccountMigrationEntry, AccountMigrationJournal, AccountMigrationPhase, AccountMigrationScope,
  AccountMigrationWarning,
} from './account-migration-types';

export class AccountMigrationError extends Error {
  readonly code: string;
  constructor(code: string, message = 'account migration rejected') {
    super(message);
    this.name = 'AccountMigrationError';
    this.code = code;
  }
}

export interface AccountMigrationPreviewOptions {
  scope: AccountMigrationScope;
  authorizedSourceRoot: string;
  authorizedTargetRoot: string;
  reset?: boolean;
  now?: string;
}

export interface ImportAccountMigrationFilesOptions {
  scope: AccountMigrationScope;
  authorizedSourceRoot: string;
  authorizedTargetRoot: string;
  stopAfter?: number;
}

const CONVERSATION_FILE = /^cloud\/chats\/([^/]+)\.jsonl$/;
const JSONL_REL = /^cloud\/chats\/[^/]+\.jsonl$/;
const CONFIG_REL = /^cloud\/config\/preferences\.json$/;
const AGENT_REL = /^cloud\/agents\/[A-Za-z0-9_-]+\/agent\.json$/;
const SPACE_META_REL = /^cloud\/spaces\/[A-Za-z0-9_-]+\.json$/;
const SPACE_MARKER_REL = /^cloud\/spaces\/[^/]+\/\.space-id$/;
const RUNTIME_TASK_REL = /^cloud\/cogseed\/tasks\/[A-Za-z0-9_-]+\.json$/;
const RUNTIME_SESSION_REL = /^cloud\/cogseed\/sessions\/[A-Za-z0-9_-]+\.json$/;
const RUNTIME_EVENTS_REL = /^cloud\/cogseed\/task-events\/[A-Za-z0-9_-]+\.jsonl$/;
const RUNTIME_CLAIM_REL = /^cloud\/cogseed\/requests\/[A-Za-z0-9_-]+\.json$/;
const KSTAR_EPISODE_REL = /^cloud\/kstar\/episodes\/([A-Za-z0-9_-]+)\.json$/;
const KSTAR_REVIEW_REL = /^cloud\/kstar\/reviews\/([A-Za-z0-9_-]+)\.json$/;
const PENDING_RESULT_REL = /^local\/cogseed\/pending-result-deliveries\/(cogseed-exec-[A-Za-z0-9_-]+)\.json$/;
const SPACE_CHAT_INDEX_REL = /^cloud\/spaces\/[^/]+\/chats\/_index\.json$/;
const SPACE_CHAT_FILE_REL = /^cloud\/spaces\/[^/]+\/chats\/[A-Za-z0-9_-]+\.jsonl$/;
const PROJECT_META_REL = /^cloud\/projects\/[A-Za-z0-9_-]+\/project\.json$/;
const SHELF_REL = /^cloud\/personal_bot\/assistant-shelf\.json$/;
const SHELF_VISIBILITY_REL = /^cloud\/personal_bot\/assistant-shelf-visibility\.json$/;
const SHA256 = /^[a-f0-9]{64}$/;
const PHASES = new Set<AccountMigrationPhase>(['preview', 'validate', 'transform', 'write', 'verify']);
const ENTRY_STATUSES = new Set(['pending', 'written', 'skipped', 'conflict', 'failed']);

function assertSingleSegment(value: string, label: string): string {
  if (!value || value === '.' || value === '..' || /[/\\\0]/.test(value)) {
    throw new AccountMigrationError('E_MIGRATION_SCOPE_INVALID', `invalid ${label}`);
  }
  return value;
}

function assertScopeShape(scope: AccountMigrationScope): void {
  assertSingleSegment(scope.userId, 'user id');
  // Journal file name rule: one safe segment, no separators/dots traversal.
  if (!/^[A-Za-z0-9_-]+$/.test(scope.migrationId || '')) {
    throw new AccountMigrationError('E_MIGRATION_SCOPE_INVALID', 'invalid migration id');
  }
  if (typeof scope.sourceGeneration !== 'string' || !scope.sourceGeneration.trim() || scope.sourceGeneration.length > 200) {
    throw new AccountMigrationError('E_MIGRATION_SCOPE_INVALID', 'invalid source generation');
  }
  if (!Number.isInteger(scope.targetSchemaVersion) || scope.targetSchemaVersion < 1) {
    throw new AccountMigrationError('E_MIGRATION_SCOPE_INVALID', 'invalid target schema version');
  }
  if (!path.isAbsolute(scope.sourceRoot) || !path.isAbsolute(scope.targetRoot)) {
    throw new AccountMigrationError('E_MIGRATION_SCOPE_INVALID', 'roots must be absolute');
  }
}

function within(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function journalPath(scope: AccountMigrationScope): string {
  assertScopeShape(scope);
  return path.join(path.resolve(scope.targetRoot), '.cogseed-migration', `${scope.migrationId}.json`);
}

export function accountMigrationJournalPath(scope: AccountMigrationScope): string {
  return journalPath(scope);
}

async function existingParent(target: string): Promise<string> {
  let current = target;
  for (;;) {
    try {
      const stat = await fsp.lstat(current);
      if (stat.isSymbolicLink()) throw new AccountMigrationError('E_MIGRATION_TARGET_ALIAS');
      if (!stat.isDirectory()) throw new AccountMigrationError('E_MIGRATION_TARGET_NOT_DIRECTORY');
      return current;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = path.dirname(current);
      if (parent === current) throw new AccountMigrationError('E_MIGRATION_TARGET_UNAVAILABLE');
      current = parent;
    }
  }
}

interface PreparedRoots { userId: string; sourceRoot: string; targetRoot: string; lockKey: string; }

async function prepareRoots(scope: AccountMigrationScope, authorizedSourceRoot: string, authorizedTargetRoot: string): Promise<PreparedRoots> {
  assertScopeShape(scope);
  if (!path.isAbsolute(authorizedSourceRoot) || !path.isAbsolute(authorizedTargetRoot)) {
    throw new AccountMigrationError('E_MIGRATION_SCOPE_INVALID', 'authorized roots must be absolute');
  }
  const sourceRoot = path.resolve(scope.sourceRoot);
  const targetRoot = path.resolve(scope.targetRoot);
  const authorizedSource = path.resolve(authorizedSourceRoot);
  const authorizedTarget = path.resolve(authorizedTargetRoot);
  let sourceStat;
  try { sourceStat = await fsp.lstat(sourceRoot); }
  catch { throw new AccountMigrationError('E_MIGRATION_SOURCE_UNAVAILABLE'); }
  if (sourceStat.isSymbolicLink() || !sourceStat.isDirectory()) throw new AccountMigrationError('E_MIGRATION_SOURCE_ALIAS');
  const sourceReal = await fsp.realpath(sourceRoot);
  const authorizedSourceReal = await fsp.realpath(authorizedSource);
  if (!within(authorizedSourceReal, sourceReal)) throw new AccountMigrationError('E_MIGRATION_SOURCE_OUTSIDE_AUTHORIZED');
  let authorizedTargetStat;
  try { authorizedTargetStat = await fsp.lstat(authorizedTarget); }
  catch { throw new AccountMigrationError('E_MIGRATION_TARGET_UNAUTHORIZED'); }
  if (authorizedTargetStat.isSymbolicLink() || !authorizedTargetStat.isDirectory()) {
    throw new AccountMigrationError('E_MIGRATION_TARGET_UNAUTHORIZED');
  }
  const authorizedTargetReal = await fsp.realpath(authorizedTarget);
  const parent = await existingParent(targetRoot);
  const targetReal = path.resolve(await fsp.realpath(parent), path.relative(parent, targetRoot));
  if (!within(authorizedTargetReal, targetReal)) throw new AccountMigrationError('E_MIGRATION_TARGET_OUTSIDE_AUTHORIZED');
  if (sourceReal === targetReal || within(sourceReal, targetReal) || within(targetReal, sourceReal)) {
    throw new AccountMigrationError('E_MIGRATION_TARGET_NOT_ISOLATED');
  }
  return { userId: scope.userId, sourceRoot: sourceReal, targetRoot: targetReal, lockKey: `account-migration:${targetReal}:${scope.userId}` };
}

async function withMigrationLock<T>(roots: PreparedRoots, operation: () => Promise<T>): Promise<T> {
  return fileEditLock(roots.lockKey).runExclusive(operation);
}

function assertJournalEntry(scope: AccountMigrationScope, entry: AccountMigrationEntry): void {
  if (!entry || typeof entry !== 'object') throw new AccountMigrationError('E_MIGRATION_JOURNAL_CORRUPT');
  const pathOk = entry.objectKind === 'account_config'
    ? CONFIG_REL.test(entry.sourceRelPath) && entry.targetRelPath === 'cloud/config/preferences.json'
    : entry.objectKind === 'agent'
      ? AGENT_REL.test(entry.sourceRelPath) && entry.targetRelPath === entry.sourceRelPath
      : entry.objectKind === 'space_meta'
        ? SPACE_META_REL.test(entry.sourceRelPath) && entry.targetRelPath === entry.sourceRelPath
        : entry.objectKind === 'space_marker'
          ? SPACE_MARKER_REL.test(entry.sourceRelPath) && entry.targetRelPath === entry.sourceRelPath
          : entry.objectKind === 'runtime_task'
            ? RUNTIME_TASK_REL.test(entry.sourceRelPath) && entry.targetRelPath === entry.sourceRelPath
            : entry.objectKind === 'runtime_session'
              ? RUNTIME_SESSION_REL.test(entry.sourceRelPath) && entry.targetRelPath === entry.sourceRelPath
              : entry.objectKind === 'runtime_task_events'
                ? RUNTIME_EVENTS_REL.test(entry.sourceRelPath) && entry.targetRelPath === entry.sourceRelPath
                : entry.objectKind === 'space_conversation_file'
                  ? SPACE_CHAT_FILE_REL.test(entry.sourceRelPath) && entry.targetRelPath === entry.sourceRelPath
                  : entry.objectKind === 'project_meta'
                    ? PROJECT_META_REL.test(entry.sourceRelPath) && entry.targetRelPath === entry.sourceRelPath
                  : entry.objectKind === 'personal_bot_shelf'
                    ? SHELF_REL.test(entry.sourceRelPath) && entry.targetRelPath === entry.sourceRelPath
                    : entry.objectKind === 'personal_bot_shelf_visibility'
                      ? SHELF_VISIBILITY_REL.test(entry.sourceRelPath) && entry.targetRelPath === entry.sourceRelPath
                : entry.objectKind === 'runtime_request_claim'
                  ? RUNTIME_CLAIM_REL.test(entry.sourceRelPath) && entry.targetRelPath === entry.sourceRelPath
                  : entry.objectKind === 'pending_result_delivery'
                    ? PENDING_RESULT_REL.test(entry.sourceRelPath) && entry.targetRelPath === entry.sourceRelPath
                  : entry.objectKind === 'kstar_episode'
                    ? KSTAR_EPISODE_REL.test(entry.sourceRelPath) && entry.targetRelPath === entry.sourceRelPath
                  : entry.objectKind === 'kstar_review'
                    ? KSTAR_REVIEW_REL.test(entry.sourceRelPath) && entry.targetRelPath === entry.sourceRelPath
                  : JSONL_REL.test(entry.sourceRelPath) && entry.targetRelPath === entry.sourceRelPath;
  if (typeof entry.sourceRelPath !== 'string' || !pathOk
    || typeof entry.sourceIdHint !== 'string' || !entry.sourceIdHint
    || typeof entry.scopeKey !== 'string' || !entry.scopeKey
    || !SHA256.test(String(entry.sourceSha256)) || !ENTRY_STATUSES.has(entry.status)) {
    throw new AccountMigrationError('E_MIGRATION_JOURNAL_CORRUPT');
  }
  if (entry.targetSha256 !== undefined && !SHA256.test(entry.targetSha256)) throw new AccountMigrationError('E_MIGRATION_JOURNAL_CORRUPT');
  if (entry.status === 'failed' && !entry.reason) throw new AccountMigrationError('E_MIGRATION_JOURNAL_CORRUPT');
  void scope;
}

function assertJournal(scope: AccountMigrationScope, journal: AccountMigrationJournal): void {
  if (!journal || journal.schemaVersion !== 1 || !PHASES.has(journal.phase) || typeof journal.complete !== 'boolean') {
    throw new AccountMigrationError('E_MIGRATION_JOURNAL_CORRUPT');
  }
  for (const key of ['userId', 'migrationId', 'sourceGeneration', 'targetSchemaVersion', 'sourceRoot', 'targetRoot'] as const) {
    if (journal.scope?.[key] !== scope[key]) throw new AccountMigrationError('E_MIGRATION_SCOPE_CONFLICT');
  }
  if (!Array.isArray(journal.entries) || !Array.isArray(journal.warnings) || !Array.isArray(journal.pendingDomains)) {
    throw new AccountMigrationError('E_MIGRATION_JOURNAL_CORRUPT');
  }
  for (const entry of journal.entries) assertJournalEntry(scope, entry);
  if (journal.shelfReferences !== undefined) {
    if (!Array.isArray(journal.shelfReferences)) throw new AccountMigrationError('E_MIGRATION_JOURNAL_CORRUPT');
    for (const ref of journal.shelfReferences) {
      if (!ref || typeof ref.agentId !== 'string' || !safeId(ref.agentId)
        || !['verified-user', 'unverified-missing', 'unverified-failed'].includes(ref.status)
        || typeof ref.hidden !== 'boolean' || typeof ref.sourceRelPath !== 'string') {
        throw new AccountMigrationError('E_MIGRATION_JOURNAL_CORRUPT');
      }
    }
  }
  if (journal.spaceIndexes !== undefined) {
    if (!Array.isArray(journal.spaceIndexes)) throw new AccountMigrationError('E_MIGRATION_JOURNAL_CORRUPT');
    for (const si of journal.spaceIndexes) {
      if (!si || !SPACE_CHAT_INDEX_REL.test(si.relPath) || typeof si.spaceId !== 'string' || !si.spaceId
        || !['array', 'items'].includes(si.shape) || !Array.isArray(si.rows)
        || !SHA256.test(si.sourceSha256) || !['pending', 'written', 'failed'].includes(si.status)) {
        throw new AccountMigrationError('E_MIGRATION_JOURNAL_CORRUPT');
      }
    }
  }
  if (journal.index !== null) {
    const index = journal.index;
    if (!index || index.relPath !== 'cloud/chats/_index.json' || !Array.isArray(index.rows)
      || !SHA256.test(index.sourceSha256) || !['pending', 'written', 'failed'].includes(index.status)) {
      throw new AccountMigrationError('E_MIGRATION_JOURNAL_CORRUPT');
    }
  }
}

async function assertNoSymlinkComponents(root: string, target: string): Promise<void> {
  const rel = path.relative(root, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    if (rel) throw new AccountMigrationError('E_MIGRATION_TARGET_OUTSIDE_ROOT');
    return;
  }
  let current = root;
  for (const segment of rel.split(path.sep)) {
    if (!segment) continue;
    current = path.join(current, segment);
    try {
      const stat = await fsp.lstat(current);
      if (stat.isSymbolicLink()) throw new AccountMigrationError('E_MIGRATION_TARGET_ALIAS');
      if (!stat.isDirectory() && current !== target) throw new AccountMigrationError('E_MIGRATION_TARGET_NOT_DIRECTORY');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
  }
}

function journalPathForRoot(scope: AccountMigrationScope, targetRoot: string): string {
  return path.join(targetRoot, '.cogseed-migration', `${scope.migrationId}.json`);
}

async function readJournalUnlocked(scope: AccountMigrationScope, roots: PreparedRoots): Promise<AccountMigrationJournal | null> {
  const file = journalPathForRoot(scope, roots.targetRoot);
  try {
    const stat = await fsp.lstat(file);
    if (stat.isSymbolicLink()) throw new AccountMigrationError('E_MIGRATION_TARGET_ALIAS');
    if (!stat.isFile()) throw new AccountMigrationError('E_MIGRATION_JOURNAL_CORRUPT');
    const journal = JSON.parse(await fsp.readFile(file, 'utf8')) as AccountMigrationJournal;
    assertJournal(scope, journal);
    return journal;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    if (error instanceof AccountMigrationError) throw error;
    throw new AccountMigrationError('E_MIGRATION_JOURNAL_CORRUPT');
  }
}

async function writeJournalUnlocked(scope: AccountMigrationScope, roots: PreparedRoots, journal: AccountMigrationJournal): Promise<void> {
  assertJournal(scope, journal);
  // Use the already-authorized real target root; the lexical scope path may be
  // a platform symlink such as /var -> /private/var on macOS.
  const file = journalPathForRoot(scope, roots.targetRoot);
  await assertNoSymlinkComponents(roots.targetRoot, path.dirname(file));
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await assertNoSymlinkComponents(roots.targetRoot, path.dirname(file));
  try {
    if ((await fsp.lstat(file)).isSymbolicLink()) throw new AccountMigrationError('E_MIGRATION_TARGET_ALIAS');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  await writeJson(file, journal);
}

export async function readAccountMigrationJournal(
  scope: AccountMigrationScope,
  authorizedSourceRoot: string,
  authorizedTargetRoot: string,
): Promise<AccountMigrationJournal | null> {
  const roots = await prepareRoots(scope, authorizedSourceRoot, authorizedTargetRoot);
  return withMigrationLock(roots, () => readJournalUnlocked(scope, roots));
}

function nowOf(value?: string): string { return value ?? new Date().toISOString(); }
function hash(value: string | Buffer): string { return createHash('sha256').update(value).digest('hex'); }

async function readIndexRows(scope: AccountMigrationScope, roots: PreparedRoots): Promise<{ rows: Array<Record<string, unknown>>; malformed: boolean }> {
  const file = path.join(roots.sourceRoot, scope.userId, 'cloud/chats/_index.json');
  try {
    const raw = JSON.parse(await fsp.readFile(file, 'utf8'));
    const items = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.items) ? raw.items : null);
    if (items) return { rows: items.filter(row => row && typeof row === 'object'), malformed: false };
    return { rows: [], malformed: true };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { rows: [], malformed: false };
    throw new AccountMigrationError('E_MIGRATION_INDEX_UNREADABLE');
  }
}

async function safeDirectoryPath(root: string, target: string): Promise<boolean> {
  const rel = path.relative(root, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  let current = root;
  for (const segment of rel.split(path.sep)) {
    if (!segment) continue;
    current = path.join(current, segment);
    try {
      const stat = await fsp.lstat(current);
      if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }
  return true;
}

async function pathHasSymlink(root: string, target: string): Promise<boolean> {
  const rel = path.relative(root, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  let current = root;
  for (const segment of rel.split(path.sep)) {
    if (!segment) continue;
    current = path.join(current, segment);
    try {
      if ((await fsp.lstat(current)).isSymbolicLink()) return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }
  return false;
}

async function safeRegularPath(root: string, target: string): Promise<boolean> {
  const rel = path.relative(root, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  let current = root;
  for (const segment of rel.split(path.sep)) {
    if (!segment) continue;
    current = path.join(current, segment);
    try {
      const stat = await fsp.lstat(current);
      if (stat.isSymbolicLink()) return false;
      if (current !== target && !stat.isDirectory()) return false;
      if (current === target && !stat.isFile()) return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }
  return true;
}

/** Read only the canonical global/project chat indexes used by
 * `readCogSeedConversationDeliveryBinding`. No space indexes, no meta fallback
 * and no unverified directory scan become destination proof. */
async function readCanonicalConversationRows(root: string, userId: string, cid: string): Promise<{ rows: Array<Record<string, unknown>>; unsafe: boolean }> {
  const accountRoot = path.join(root, userId);
  if (!await safeDirectoryPath(root, accountRoot)) {
    return { rows: [], unsafe: await pathHasSymlink(root, accountRoot) };
  }
  let unsafe = false;
  const indexes = [{ file: path.join(accountRoot, 'cloud/chats/_index.json'), projectId: '' }];
  const projects = path.join(accountRoot, 'cloud/projects');
  let projectDirs: import('node:fs').Dirent[] = [];
  if (await pathHasSymlink(accountRoot, projects)) unsafe = true;
  else if (await safeDirectoryPath(accountRoot, projects)) {
    projectDirs = await fsp.readdir(projects, { withFileTypes: true });
  }
  for (const dir of projectDirs) {
    if (dir.isSymbolicLink()) { unsafe = true; continue; }
    if (!dir.isDirectory()) continue;
    const projectRoot = path.join(projects, dir.name);
    if (!await safeRegularPath(accountRoot, path.join(projectRoot, 'project.json'))) continue;
    indexes.push({ file: path.join(projectRoot, 'chats/_index.json'), projectId: dir.name });
  }
  const rows: Array<Record<string, unknown>> = [];
  for (const { file, projectId } of indexes) {
    if (await pathHasSymlink(root, file)) { unsafe = true; continue; }
    if (!await safeRegularPath(root, file)) continue;
    try {
      const raw = JSON.parse(await fsp.readFile(file, 'utf8'));
      const items = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.items) ? raw.items : []);
      for (const rawRow of items) {
        if (!rawRow || typeof rawRow !== 'object' || Array.isArray(rawRow)
          || (rawRow as { conversation_id?: unknown }).conversation_id !== cid) continue;
        let row = rawRow as Record<string, unknown>;
        const revision = Number(row._sync_rev);
        if (!Number.isFinite(revision) || revision <= 0) {
          const metaFile = path.join(path.dirname(file), cid, 'meta.json');
          if (await pathHasSymlink(root, metaFile)) unsafe = true;
          else if (await safeRegularPath(root, metaFile)) {
            try {
              const meta = JSON.parse(await fsp.readFile(metaFile, 'utf8'));
              if (meta && typeof meta === 'object' && !Array.isArray(meta)) row = { ...row, ...(meta as Record<string, unknown>) };
            } catch { /* recovery copy is non-authoritative */ }
          }
        }
        rows.push(projectId ? { ...row, project_id: projectId } : row);
      }
    } catch { /* unreadable rows are not destination proof */ }
  }
  return { rows, unsafe };
}

async function readKstarMigrationBytes(root: string, relpath: string): Promise<Buffer> {
  const file = path.join(root, relpath);
  if (!await safeRegularPath(root, file)) throw new Error('unverified KSTAR migration path');
  return fsp.readFile(file);
}

async function outboxTargetFailure(
  roots: PreparedRoots,
  scope: AccountMigrationScope,
  executionId: string,
  sourceBytes: Buffer,
): Promise<string | null> {
  let record;
  try {
    record = validatePendingResultDeliveryRecord(scope.userId, executionId, JSON.parse(sourceBytes.toString('utf8')));
  } catch { return 'outbox-invalid'; }
  const accountRoot = path.join(roots.targetRoot, scope.userId);
  const taskFile = path.join(accountRoot, 'cloud/cogseed/tasks', `${record.taskId}.json`);
  const sessionFile = path.join(accountRoot, 'cloud/cogseed/sessions', `${record.sessionId}.json`);
  if (!await safeRegularPath(roots.targetRoot, taskFile)) return 'target-task-unverified';
  let task: Record<string, unknown>;
  try { task = JSON.parse(await fsp.readFile(taskFile, 'utf8')) as Record<string, unknown>; } catch { return 'target-task-unverified'; }
  if (!task || task.ownerId !== scope.userId || task.taskId !== record.taskId || task.sessionId !== record.sessionId
    || task.executionId !== record.executionId || task.conversationId !== record.conversationId
    || task.agentId !== record.agentId) return 'target-task-binding-mismatch';
  if (task.executionKind === 'group-chat') return 'group-chat-unsupported';
  if (!await safeRegularPath(roots.targetRoot, sessionFile)) return 'target-session-unverified';
  let session: Record<string, unknown>;
  try { session = JSON.parse(await fsp.readFile(sessionFile, 'utf8')) as Record<string, unknown>; } catch { return 'target-session-unverified'; }
  if (!session || session.ownerId !== scope.userId || session.sessionId !== record.sessionId) {
    return 'target-session-binding-mismatch';
  }
  if (record.schemaVersion === 2
    && (session.conversationId !== record.conversationId || session.agentId !== record.agentId)) return 'target-session-binding-mismatch';
  if (record.schemaVersion === 2 && session.lifecycleState !== 'active') return 'target-session-inactive';
  const targetScope = await readCanonicalConversationRows(roots.targetRoot, scope.userId, record.conversationId);
  if (targetScope.unsafe || targetScope.rows.length !== 1) return 'target-conversation-unverified';
  const targetRow = targetScope.rows[0];
  if (typeof targetRow.deleted_at === 'string' && targetRow.deleted_at.length) return 'target-conversation-deleted';
  if ((targetRow.space_id ?? null) !== (task.spaceId ?? null)) return 'target-space-unverified';
  if ((targetRow.project_id ?? null) !== null) return 'target-project-unverified';
  if (record.schemaVersion === 2
    && targetRow._cogseed_result_generation !== record.destinationGeneration) return 'target-generation-changed';
  return null;
}

export async function previewAccountMigrationFiles(options: AccountMigrationPreviewOptions): Promise<AccountMigrationJournal> {
  const scope = options.scope;
  const roots = await prepareRoots(scope, options.authorizedSourceRoot, options.authorizedTargetRoot);
  return withMigrationLock(roots, async () => {
    const existing = await readJournalUnlocked(scope, roots);
    if (existing && !options.reset) {
      if (existing.scope.sourceGeneration !== scope.sourceGeneration) throw new AccountMigrationError('E_MIGRATION_CHECKPOINT_CONFLICT');
      return existing;
    }
    const inventory = await inventoryAccountData({
      root: roots.sourceRoot, authorizedRoot: options.authorizedSourceRoot, userId: scope.userId,
    });
    if (!inventory.complete) throw new AccountMigrationError('E_MIGRATION_INCOMPLETE_SOURCE');
    if (inventory.entries.some(entry => entry.hashSkipped)) throw new AccountMigrationError('E_MIGRATION_HASH_SKIPPED');
    const warnings: AccountMigrationWarning[] = [];
    const pendingDomains = new Set<string>();
    const configEntries: AccountInventoryEntry[] = [];
    const entries: AccountMigrationEntry[] = [];
    const indexRows: Array<Record<string, unknown>> = [];
    const spaceMetaIds = new Set<string>();
    const validatedSessionIds = new Set<string>();
    const sessionBindings = new Map<string, { conversationId?: string; agentId?: string; lifecycleState?: string }>();
    const taskBindings = new Map<string, { sessionId: string; requestId: string; conversationId?: string; agentId?: string; spaceId?: string; executionId?: string; executionKind?: string }>();
    for (const entry of inventory.entries) {
      if (!SPACE_META_REL.test(entry.relPath)) continue;
      try {
        const record = JSON.parse(await fsp.readFile(path.join(roots.sourceRoot, scope.userId, entry.relPath), 'utf8')) as Record<string, unknown>;
        const id = path.posix.basename(entry.relPath, '.json');
        const owner = record.owner_id ?? record.ownerId;
        if (record.space_id === id && (typeof owner !== 'string' || owner === scope.userId)) spaceMetaIds.add(id);
      } catch { /* main pass records the failure */ }
    }
    for (const entry of inventory.entries) {
      if (!RUNTIME_SESSION_REL.test(entry.relPath)) continue;
      try {
        const record = JSON.parse(await fsp.readFile(path.join(roots.sourceRoot, scope.userId, entry.relPath), 'utf8')) as Record<string, unknown>;
        const id = path.posix.basename(entry.relPath, '.json');
        if (record.sessionId === id && record.ownerId === scope.userId) {
          validatedSessionIds.add(id);
          sessionBindings.set(id, {
            ...(typeof record.conversationId === 'string' ? { conversationId: record.conversationId } : {}),
            ...(typeof record.agentId === 'string' ? { agentId: record.agentId } : {}),
            ...(typeof record.lifecycleState === 'string' ? { lifecycleState: record.lifecycleState } : {}),
          });
        }
      } catch { /* main pass records the failure */ }
    }
    for (const entry of inventory.entries) {
      if (!RUNTIME_TASK_REL.test(entry.relPath)) continue;
      try {
        const record = JSON.parse(await fsp.readFile(path.join(roots.sourceRoot, scope.userId, entry.relPath), 'utf8')) as Record<string, unknown>;
        const id = path.posix.basename(entry.relPath, '.json');
        if (record.taskId === id && record.ownerId === scope.userId
          && typeof record.sessionId === 'string' && validatedSessionIds.has(record.sessionId)
          && typeof record.requestId === 'string') {
          taskBindings.set(id, {
            sessionId: record.sessionId, requestId: record.requestId,
            ...(typeof record.conversationId === 'string' ? { conversationId: record.conversationId } : {}),
            ...(typeof record.agentId === 'string' ? { agentId: record.agentId } : {}),
            ...(typeof record.spaceId === 'string' ? { spaceId: record.spaceId } : {}),
            ...(typeof record.executionId === 'string' ? { executionId: record.executionId } : {}),
            ...(typeof record.executionKind === 'string' ? { executionKind: record.executionKind } : {}),
          });
        }
      } catch { /* main pass records the failure */ }
    }
    const markerTargets = new Map<string, number>();
    for (const entry of inventory.entries) {
      if (!SPACE_MARKER_REL.test(entry.relPath)) continue;
      try {
        const id = (await fsp.readFile(path.join(roots.sourceRoot, scope.userId, entry.relPath), 'utf8')).trim();
        markerTargets.set(id, (markerTargets.get(id) ?? 0) + 1);
      } catch { /* damaged marker handled in the main pass */ }
    }
    const spaceDirIds = new Map<string, string>();
    for (const entry of inventory.entries) {
      if (!SPACE_MARKER_REL.test(entry.relPath)) continue;
      try {
        const id = (await fsp.readFile(path.join(roots.sourceRoot, scope.userId, entry.relPath), 'utf8')).trim();
        const dir = entry.relPath.split('/')[2];
        if (dir && spaceMetaIds.has(id) && (markerTargets.get(id) ?? 0) === 1) spaceDirIds.set(dir, id);
      } catch { /* main pass records the failure */ }
    }
    const spaceIndexDrafts: NonNullable<AccountMigrationJournal['spaceIndexes']> = [];
    const indexedSpaceCids = new Set<string>();
    for (const entry of inventory.entries) {
      if (!SPACE_CHAT_INDEX_REL.test(entry.relPath)) continue;
      const dir = entry.relPath.split('/')[2] ?? '';
      const spaceId = spaceDirIds.get(dir);
      if (!spaceId) continue;
      try {
        const raw = JSON.parse(await fsp.readFile(path.join(roots.sourceRoot, scope.userId, entry.relPath), 'utf8')) as unknown;
        const shape: 'array' | 'items' = Array.isArray(raw) ? 'array' : 'items';
        const sourceRows = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items) ? (raw as { items: unknown[] }).items : null);
        if (!sourceRows) throw new Error('shape');
        const rows = sourceRows.filter((row): row is Record<string, unknown> => Boolean(row && typeof row === 'object'
          && typeof (row as { conversation_id?: unknown }).conversation_id === 'string'
          && ((row as { space_id?: unknown }).space_id === undefined || (row as { space_id?: unknown }).space_id === spaceId)));
        const expected = shape === 'array' ? rows : { items: rows };
        for (const row of rows) {
          const cid = String(row.conversation_id);
          indexedSpaceCids.add(`${dir}\u0000${cid}`);
        }
        spaceIndexDrafts.push({
          relPath: entry.relPath, spaceId, shape, rows,
          sourceSha256: hash(`${JSON.stringify(expected)}\n`), status: 'pending',
        });
      } catch {
        spaceIndexDrafts.push({
          relPath: entry.relPath, spaceId, shape: 'array', rows: [],
          sourceSha256: hash('[]\n'), status: 'failed', reason: 'damaged-space-index',
        });
      }
    }
    const claimTaskIds = new Map<string, string>();
    for (const entry of inventory.entries) {
      if (!RUNTIME_CLAIM_REL.test(entry.relPath)) continue;
      try {
        const record = JSON.parse(await fsp.readFile(path.join(roots.sourceRoot, scope.userId, entry.relPath), 'utf8')) as Record<string, unknown>;
        const requestId = path.posix.basename(entry.relPath, '.json');
        if (record.requestId === requestId && typeof record.taskId === 'string' && taskBindings.has(record.taskId)) {
          claimTaskIds.set(requestId, record.taskId);
        }
      } catch { /* main pass records the failure */ }
    }
    for (const entry of inventory.entries) {
      if (entry.domain === 'agents' || entry.domain === 'spaces') {
        const kind = entry.domain === 'agents' && AGENT_REL.test(entry.relPath) ? 'agent'
          : entry.domain === 'spaces' && SPACE_META_REL.test(entry.relPath) ? 'space_meta'
            : entry.domain === 'spaces' && SPACE_MARKER_REL.test(entry.relPath) ? 'space_marker'
              : entry.domain === 'spaces' && SPACE_CHAT_FILE_REL.test(entry.relPath) ? 'space_conversation_file'
                : null;
        if (!kind) { pendingDomains.add(entry.domain); continue; }
        if (kind === 'space_conversation_file') {
          const dir = entry.relPath.split('/')[2] ?? '';
          const cid = path.posix.basename(entry.relPath, '.jsonl');
          const spaceId = spaceDirIds.get(dir);
          const failure = !spaceId ? 'space-marker-unverified'
            : !indexedSpaceCids.has(`${dir}\u0000${cid}`) ? 'space-index-missing' : null;
          if (!spaceId) { pendingDomains.add('spaces'); continue; }
          if (failure) warnings.push({ code: 'identity-mismatch', sourceRelPath: entry.relPath, detail: failure });
          entries.push({
            sourceRelPath: entry.relPath, targetRelPath: entry.relPath, objectKind: kind,
            sourceIdHint: cid, scopeKey: spaceId, sourceSha256: entry.sha256!,
            status: failure ? 'failed' : 'pending',
            ...(failure ? { reason: failure, retryable: false } : {}),
          });
          continue;
        }
        let failure: string | null = null;
        let scopeKey = 'account';
        try {
          const text = await fsp.readFile(path.join(roots.sourceRoot, scope.userId, entry.relPath), 'utf8');
          if (kind === 'space_marker') {
            const id = text.trim();
            scopeKey = id || 'unverified';
            if (!spaceMetaIds.has(id)) failure = 'space-marker-missing-meta';
            else if ((markerTargets.get(id) ?? 0) > 1) failure = 'space-marker-conflict';
          } else {
            const record = JSON.parse(text) as Record<string, unknown>;
            if (kind === 'agent' && record.agent_id !== path.posix.basename(path.posix.dirname(entry.relPath))) failure = 'agent-id-mismatch';
            if (kind === 'space_meta' && record.space_id !== path.posix.basename(entry.relPath, '.json')) failure = 'space-id-mismatch';
            const owner = record.owner_id ?? record.ownerId;
            if (typeof owner === 'string' && owner !== scope.userId) failure = 'owner-mismatch';
          }
        } catch { failure = kind === 'space_marker' ? 'damaged-space-marker' : 'damaged-json'; }
        if (failure) warnings.push({ code: failure.startsWith('space-marker') ? 'space-marker-conflict' : 'identity-mismatch', sourceRelPath: entry.relPath, detail: failure });
        entries.push({
          sourceRelPath: entry.relPath, targetRelPath: entry.relPath, objectKind: kind,
          sourceIdHint: entry.sourceIdHint, scopeKey,
          sourceSha256: entry.sha256!,
          status: failure ? 'failed' : 'pending',
          ...(failure ? { reason: failure, retryable: false } : {}),
        });
        continue;
      }
      if (entry.domain === 'cogseed_tasks') {
        const kind = RUNTIME_TASK_REL.test(entry.relPath) ? 'runtime_task'
          : RUNTIME_SESSION_REL.test(entry.relPath) ? 'runtime_session'
            : RUNTIME_EVENTS_REL.test(entry.relPath) ? 'runtime_task_events'
              : RUNTIME_CLAIM_REL.test(entry.relPath) ? 'runtime_request_claim' : null;
        if (!kind) { pendingDomains.add('cogseed_tasks'); continue; }
        let failure: string | null = null;
        const stem = path.posix.basename(entry.relPath).replace(/\.(json|jsonl)$/, '');
        try {
          const text = await fsp.readFile(path.join(roots.sourceRoot, scope.userId, entry.relPath), 'utf8');
          if (kind === 'runtime_task_events') {
            let previous = 0;
            for (const line of text.split('\n')) {
              if (!line.trim()) continue;
              const event = JSON.parse(line) as Record<string, unknown>;
              const binding = event.taskId === stem ? taskBindings.get(stem) : undefined;
              if (event.schemaVersion !== 1 || typeof event.eventId !== 'string' || event.taskId !== stem
                || typeof event.sessionId !== 'string' || !binding || event.sessionId !== binding.sessionId
                || !Number.isInteger(event.sequence) || Number(event.sequence) <= previous) {
                failure = 'event-identity-mismatch';
                break;
              }
              previous = Number(event.sequence);
            }
            if (!failure && !taskBindings.has(stem)) failure = 'event-task-missing';
          } else {
            const record = JSON.parse(text) as Record<string, unknown>;
            if (kind === 'runtime_task' && record.taskId !== stem) failure = 'task-id-mismatch';
            if (kind === 'runtime_session' && record.sessionId !== stem) failure = 'session-id-mismatch';
            if (kind === 'runtime_request_claim' && record.requestId !== stem) failure = 'request-id-mismatch';
            if ((kind === 'runtime_task' || kind === 'runtime_session') && record.ownerId !== scope.userId) failure = 'owner-mismatch';
            if (kind === 'runtime_task' && !failure && !taskBindings.has(stem)) failure = 'task-session-missing';
            if (kind === 'runtime_request_claim') {
              if (record.ownerId !== scope.userId) failure = 'owner-mismatch';
              if (!failure && (typeof record.taskId !== 'string' || !taskBindings.has(record.taskId))) failure = 'claim-task-missing';
              if (!failure) {
                const binding = taskBindings.get(String(record.taskId))!;
                if (binding.requestId !== record.requestId) failure = 'claim-request-mismatch';
              }
            }
          }
        } catch { failure = 'damaged-json'; }
        if (failure) warnings.push({ code: 'identity-mismatch', sourceRelPath: entry.relPath, detail: failure });
        entries.push({
          sourceRelPath: entry.relPath, targetRelPath: entry.relPath, objectKind: kind,
          sourceIdHint: entry.sourceIdHint,
          scopeKey: kind === 'runtime_task' ? String(taskBindings.get(stem)?.sessionId ?? 'unverified')
            : kind === 'runtime_task_events' ? stem
              : kind === 'runtime_request_claim' ? String(claimTaskIds.get(stem) ?? 'unverified')
                : 'account',
          sourceSha256: entry.sha256!,
          status: failure ? 'failed' : 'pending',
          ...(failure ? { reason: failure, retryable: false } : {}),
        });
        continue;
      }
      if (entry.domain === 'projects') {
        if (!PROJECT_META_REL.test(entry.relPath)) { pendingDomains.add('projects'); continue; }
        const pid = entry.relPath.split('/')[2] ?? '';
        let failure: string | null = null;
        try {
          const record = JSON.parse(await fsp.readFile(path.join(roots.sourceRoot, scope.userId, entry.relPath), 'utf8')) as Record<string, unknown>;
          if (record.project_id !== pid) failure = 'project-id-mismatch';
          const owner = record.owner_id ?? record.ownerId;
          if (typeof owner === 'string' && owner !== scope.userId) failure = 'owner-mismatch';
          const spaceId = record.space_id;
          if (!failure && typeof spaceId === 'string' && !spaceMetaIds.has(spaceId)) failure = 'project-space-association-unverified';
        } catch { failure = 'damaged-json'; }
        if (failure) warnings.push({ code: 'identity-mismatch', sourceRelPath: entry.relPath, detail: failure });
        entries.push({
          sourceRelPath: entry.relPath, targetRelPath: entry.relPath, objectKind: 'project_meta',
          sourceIdHint: pid, scopeKey: 'account', sourceSha256: entry.sha256!,
          status: failure ? 'failed' : 'pending',
          ...(failure ? { reason: failure, retryable: false } : {}),
        });
        continue;
      }
      if (entry.domain === 'result_outbox') continue;
      if (entry.domain === 'kstar') {
        if (!KSTAR_EPISODE_REL.test(entry.relPath) && !KSTAR_REVIEW_REL.test(entry.relPath)) pendingDomains.add('kstar');
        continue;
      }
      if (entry.domain === 'personal_bot') {
        if (!SHELF_REL.test(entry.relPath) && !SHELF_VISIBILITY_REL.test(entry.relPath)) {
          pendingDomains.add('personal_bot');
          continue;
        }
        // handled in the paired shelf/visibility block below
        continue;
      }
      if (entry.domain === 'config') {
        if (CONFIG_REL.test(entry.relPath)) configEntries.push(entry);
        else pendingDomains.add('config');
        continue;
      }
      if (entry.domain !== 'chats') { pendingDomains.add(entry.domain); continue; }
      if (!CONVERSATION_FILE.test(entry.relPath) && /\/chats\/[^/]+\.jsonl$/.test(entry.relPath)) pendingDomains.add('project_or_space_chats');
    }
    const kstarRoot = path.join(roots.sourceRoot, scope.userId);
    const verifiedEpisodes = new Map<string, KstarEpisodeRecord>();
    for (const entry of inventory.entries) {
      const episodeId = KSTAR_EPISODE_REL.exec(entry.relPath)?.[1];
      if (entry.domain !== 'kstar' || !episodeId) continue;
      let failure: string | undefined;
      try {
        const bytes = await readKstarMigrationBytes(kstarRoot, entry.relPath);
        if (hash(bytes) !== entry.sha256) throw new Error('source changed after inventory');
        const record = JSON.parse(bytes.toString('utf8'));
        if (record?.ownerId !== scope.userId) failure = 'owner-mismatch';
        else verifiedEpisodes.set(episodeId, validateKstarEpisodeRecord(scope.userId, episodeId, record));
      } catch { failure = 'kstar-episode-damaged'; }
      if (failure) warnings.push({ code: 'identity-mismatch', sourceRelPath: entry.relPath, detail: failure });
      entries.push({
        sourceRelPath: entry.relPath, targetRelPath: entry.relPath, objectKind: 'kstar_episode',
        sourceIdHint: episodeId, scopeKey: episodeId, sourceSha256: entry.sha256!,
        status: failure ? 'failed' : 'pending',
        ...(failure ? { reason: failure, retryable: false } : {}),
      });
    }
    for (const entry of inventory.entries) {
      const reviewId = KSTAR_REVIEW_REL.exec(entry.relPath)?.[1];
      if (entry.domain !== 'kstar' || !reviewId) continue;
      let failure: string | undefined;
      let episodeId = 'unverified';
      try {
        const bytes = await readKstarMigrationBytes(kstarRoot, entry.relPath);
        if (hash(bytes) !== entry.sha256) throw new Error('source changed after inventory');
        const record = JSON.parse(bytes.toString('utf8'));
        if (typeof record?.episodeId === 'string' && safeId(record.episodeId)) episodeId = record.episodeId;
        const episode = verifiedEpisodes.get(episodeId);
        if (record?.ownerId !== scope.userId) failure = 'owner-mismatch';
        else if (!episode) failure = 'kstar-review-episode-missing';
        else if (reviewId !== `ksr-${episode.id}`) failure = 'kstar-review-id-mismatch';
        else validateKstarReviewRecord(scope.userId, episode.id, record, episode.evidenceRefs);
      } catch { failure = 'kstar-review-damaged'; }
      if (failure) warnings.push({ code: 'identity-mismatch', sourceRelPath: entry.relPath, detail: failure });
      entries.push({
        sourceRelPath: entry.relPath, targetRelPath: entry.relPath, objectKind: 'kstar_review',
        sourceIdHint: reviewId, scopeKey: episodeId, sourceSha256: entry.sha256!,
        status: failure ? 'failed' : 'pending',
        ...(failure ? { reason: failure, retryable: false } : {}),
      });
    }

    const shelfSource = inventory.entries.find(entry => entry.domain === 'personal_bot' && SHELF_REL.test(entry.relPath));
    const visibilitySource = inventory.entries.find(entry => entry.domain === 'personal_bot' && SHELF_VISIBILITY_REL.test(entry.relPath));
    let shelfFailure: string | null = null;
    let visibilityFailure: string | null = null;
    let shelfAgentIds: string[] = [];
    let hiddenAgentIds: string[] = [];
    if (shelfSource) {
      try {
        const raw = JSON.parse(await fsp.readFile(path.join(roots.sourceRoot, scope.userId, shelfSource.relPath), 'utf8')) as Record<string, unknown>;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('shape');
        // The owning reader treats an empty object as an absent shelf. Preserve
        // that legacy shape rather than inventing an empty versioned file.
        if (Object.keys(raw).length) {
          if (raw.version !== 1 || !Array.isArray(raw.agentIds)) throw new Error('version');
          for (const id of raw.agentIds) if (typeof id !== 'string' || !safeId(id)) throw new Error('agent-id');
          shelfAgentIds = raw.agentIds as string[];
        }
      } catch { shelfFailure = 'shelf-invalid'; }
    }
    if (visibilitySource) {
      try {
        const raw = JSON.parse(await fsp.readFile(path.join(roots.sourceRoot, scope.userId, visibilitySource.relPath), 'utf8')) as Record<string, unknown>;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.version !== 1 || !Array.isArray(raw.hiddenAgentIds)) throw new Error('shape');
        for (const id of raw.hiddenAgentIds) if (typeof id !== 'string' || !safeId(id)) throw new Error('hidden-id');
        hiddenAgentIds = raw.hiddenAgentIds as string[];
      } catch { visibilityFailure = 'visibility-invalid'; }
    }
    // The shelf must never publish while its hidden set is corrupt: that would
    // make previously hidden assistants visible again. Treat the pair as one
    // migration family and fail both sides when either shape is unusable.
    if (shelfFailure && visibilitySource && !visibilityFailure) visibilityFailure = 'shelf-invalid';
    if (visibilityFailure && shelfSource && !shelfFailure) shelfFailure = 'visibility-invalid';
    if (shelfSource) {
      if (shelfFailure) warnings.push({ code: 'identity-mismatch', sourceRelPath: shelfSource.relPath, detail: shelfFailure });
      entries.push({
        sourceRelPath: shelfSource.relPath, targetRelPath: shelfSource.relPath, objectKind: 'personal_bot_shelf',
        sourceIdHint: 'assistant-shelf', scopeKey: 'shelf', sourceSha256: shelfSource.sha256!,
        status: shelfFailure ? 'failed' : 'pending',
        ...(shelfFailure ? { reason: shelfFailure, retryable: false } : {}),
      });
    }
    if (visibilitySource) {
      if (visibilityFailure) warnings.push({ code: 'identity-mismatch', sourceRelPath: visibilitySource.relPath, detail: visibilityFailure });
      entries.push({
        sourceRelPath: visibilitySource.relPath, targetRelPath: visibilitySource.relPath, objectKind: 'personal_bot_shelf_visibility',
        sourceIdHint: 'assistant-shelf-visibility', scopeKey: 'shelf', sourceSha256: visibilitySource.sha256!,
        status: visibilityFailure ? 'failed' : 'pending',
        ...(visibilityFailure ? { reason: visibilityFailure, retryable: false } : {}),
      });
    }

    for (const entry of inventory.entries) {
      const match = PENDING_RESULT_REL.exec(entry.relPath);
      if (!match) {
        if (entry.domain === 'result_outbox') pendingDomains.add('result_outbox');
        continue;
      }
      const executionId = match[1];
      let failure: string | null = null;
      let retryable = false;
      let taskId = '';
      try {
        const raw = JSON.parse(await fsp.readFile(path.join(roots.sourceRoot, scope.userId, entry.relPath), 'utf8'));
        const record = validatePendingResultDeliveryRecord(scope.userId, executionId, raw);
        taskId = record.taskId;
        const task = taskBindings.get(record.taskId);
        const session = sessionBindings.get(record.sessionId);
        // This is the reconciler's exactTaskBinding contract, including its
        // refusal of group-chat tasks. A missing executionId is not a wildcard.
        if (!task) failure = 'task-parent-unverified';
        else if (task.executionKind === 'group-chat') failure = 'group-chat-unsupported';
        else if (task.executionId !== record.executionId) failure = 'execution-mismatch';
        else if (task.sessionId !== record.sessionId) failure = 'session-mismatch';
        else if (task.conversationId !== record.conversationId) failure = 'conversation-mismatch';
        else if (task.agentId !== record.agentId) failure = 'agent-mismatch';
        else if (!session) failure = 'session-parent-unverified';
        else if (record.schemaVersion === 2
          && (session.conversationId !== record.conversationId || session.agentId !== record.agentId)) {
          failure = 'session-binding-mismatch';
        } else if (record.schemaVersion === 2 && session.lifecycleState !== 'active') {
          failure = 'session-inactive';
        }
        const sourceScope = failure ? { rows: [], unsafe: false } : await readCanonicalConversationRows(roots.sourceRoot, scope.userId, record.conversationId);
        const targetScope = failure ? { rows: [], unsafe: false } : await readCanonicalConversationRows(roots.targetRoot, scope.userId, record.conversationId);
        if (!failure && (sourceScope.unsafe || sourceScope.rows.length !== 1)) failure = 'conversation-scope-unverified';
        if (!failure && (targetScope.unsafe || targetScope.rows.length !== 1)) { failure = 'target-conversation-unverified'; retryable = true; }
        const sourceRow = sourceScope.rows[0];
        const targetRow = targetScope.rows[0];
        if (!failure && typeof sourceRow.deleted_at === 'string' && sourceRow.deleted_at.length) failure = 'conversation-deleted';
        if (!failure && typeof targetRow.deleted_at === 'string' && targetRow.deleted_at.length) {
          failure = 'target-conversation-deleted';
          retryable = true;
        }
        if (!failure && (sourceRow.space_id ?? null) !== (task?.spaceId ?? null)) failure = 'space-unverified';
        if (!failure && (targetRow.space_id ?? null) !== (sourceRow.space_id ?? null)) failure = 'target-space-unverified';
        // Task records do not carry a project identity. A project-bound
        // conversation cannot be proven from the task alone, so it stays out.
        if (!failure && (sourceRow.project_id ?? null) !== null) failure = 'project-unverified';
        if (!failure && (targetRow.project_id ?? null) !== null) failure = 'target-project-unverified';
        if (!failure && record.schemaVersion === 2) {
          if (sourceRow._cogseed_result_generation !== record.destinationGeneration) failure = 'generation-unverified';
          else if (targetRow._cogseed_result_generation !== record.destinationGeneration) { failure = 'target-generation-unverified'; retryable = true; }
        }

      } catch { failure = 'outbox-invalid'; }
      if (failure) warnings.push({ code: 'identity-mismatch', sourceRelPath: entry.relPath, detail: failure });
      entries.push({
        sourceRelPath: entry.relPath, targetRelPath: entry.relPath, objectKind: 'pending_result_delivery',
        sourceIdHint: executionId, scopeKey: taskId || executionId, sourceSha256: entry.sha256!,
        status: failure ? 'failed' : 'pending',
        ...(failure ? { reason: failure, retryable } : {}),
      });
    }

    const { rows: indexSource, malformed } = await readIndexRows(scope, roots);
    if (malformed) warnings.push({ code: 'unconfirmed-conversation', detail: 'chats index is not an array' });
    const byConversation = new Map<string, Array<Record<string, unknown>>>();
    for (const row of indexSource) {
      const cid = typeof row.conversation_id === 'string' ? row.conversation_id : '';
      if (!cid) continue;
      const rows = byConversation.get(cid) ?? [];
      rows.push(row);
      byConversation.set(cid, rows);
    }
    for (const entry of inventory.entries) {
      const match = CONVERSATION_FILE.exec(entry.relPath);
      if (!match) continue;
      const cid = match[1];
      const rows = byConversation.get(cid) ?? [];
      const scopes = new Set(rows.map(row => JSON.stringify([row.space_id ?? null, row.project_id ?? null])));
      if (rows.length !== 1 || scopes.size !== 1) {
        warnings.push({
          code: rows.length ? 'same-id-across-spaces' : 'unconfirmed-conversation',
          sourceRelPath: entry.relPath,
          detail: rows.length ? 'conversation id has multiple index scopes' : 'conversation id has no index row',
        });
        entries.push({
          sourceRelPath: entry.relPath, targetRelPath: entry.relPath, objectKind: 'conversation_file',
          sourceIdHint: cid, scopeKey: 'unconfirmed', sourceSha256: entry.sha256!,
          status: 'conflict', reason: rows.length ? 'same-id-across-spaces' : 'unconfirmed-conversation', retryable: true,
        });
        continue;
      }
      const row = rows[0];
      let damaged = false;
      try {
        const text = await fsp.readFile(path.join(roots.sourceRoot, scope.userId, entry.relPath), 'utf8');
        for (const line of text.split('\n')) if (line.trim()) JSON.parse(line);
      } catch {
        damaged = true;
        warnings.push({ code: 'damaged-jsonl', sourceRelPath: entry.relPath, detail: 'conversation jsonl contains an invalid record' });
      }
      entries.push({
        sourceRelPath: entry.relPath, targetRelPath: entry.relPath, objectKind: 'conversation_file',
        sourceIdHint: cid, scopeKey: JSON.stringify([row.space_id ?? null, row.project_id ?? null]),
        sourceSha256: entry.sha256!, status: damaged ? 'failed' : 'pending', ...(damaged ? { reason: 'damaged-jsonl', retryable: true } : {}),
      });
      if (!damaged) indexRows.push(row);
    }
    for (const entry of configEntries) {
      let damaged = false;
      try { JSON.parse(await fsp.readFile(path.join(roots.sourceRoot, scope.userId, entry.relPath), 'utf8')); }
      catch { damaged = true; }
      entries.push({
        sourceRelPath: entry.relPath,
        targetRelPath: 'cloud/config/preferences.json',
        objectKind: 'account_config',
        sourceIdHint: 'account_preferences',
        scopeKey: 'account',
        sourceSha256: entry.sha256!,
        status: damaged ? 'failed' : 'pending',
        ...(damaged ? { reason: 'damaged-config', retryable: false } : {}),
      });
    }
    const shelfReferences = [...new Set([...shelfAgentIds, ...hiddenAgentIds])].map((agentId) => {
      const agent = entries.find(entry => entry.objectKind === 'agent' && entry.sourceIdHint === agentId);
      return {
        agentId,
        status: !agent ? 'unverified-missing' as const
          : agent.status === 'failed' ? 'unverified-failed' as const : 'verified-user' as const,
        hidden: hiddenAgentIds.includes(agentId),
        sourceRelPath: hiddenAgentIds.includes(agentId) && visibilitySource
          ? visibilitySource.relPath
          : shelfSource?.relPath ?? visibilitySource?.relPath ?? '',
      };
    });
    for (const ref of shelfReferences) {
      if (ref.status !== 'verified-user') {
        warnings.push({
          code: 'unverified-shelf-reference',
          sourceRelPath: ref.sourceRelPath,
          detail: `${ref.agentId}:${ref.status}${ref.hidden ? ':hidden' : ''}`,
        });
      }
      // Hidden tombstones are never discarded and never turn an unknown id
      // into an Agent definition or a permission grant.
    }

    const now = nowOf(options.now);
    const journal: AccountMigrationJournal = {
      schemaVersion: 1, scope, phase: 'preview', entries, warnings,
      pendingDomains: [...pendingDomains].sort(),
      index: indexRows.length ? {
        relPath: 'cloud/chats/_index.json', rows: indexRows, sourceSha256: hash(`${JSON.stringify(indexRows)}\n`), status: 'pending',
      } : null,
      spaceIndexes: spaceIndexDrafts,
      shelfReferences,
      complete: false, createdAt: now, updatedAt: now,
    };
    await writeJournalUnlocked(scope, roots, journal);
    return journal;
  });
}

async function verifyKstarEntry(scope: AccountMigrationScope, root: string, entry: AccountMigrationEntry, bytes: Buffer): Promise<string | null> {
  try {
    const record = JSON.parse(bytes.toString('utf8'));
    if (entry.objectKind === 'kstar_episode') {
      validateKstarEpisodeRecord(scope.userId, entry.sourceIdHint, record);
    } else {
      if (!safeId(entry.scopeKey) || entry.sourceIdHint !== `ksr-${entry.scopeKey}`) return 'target-kstar-episode-mismatch';
      const episodeBytes = await readKstarMigrationBytes(root, `cloud/kstar/episodes/${entry.scopeKey}.json`);
      const episode = validateKstarEpisodeRecord(scope.userId, entry.scopeKey, JSON.parse(episodeBytes.toString('utf8')));
      validateKstarReviewRecord(scope.userId, episode.id, record, episode.evidenceRefs);
    }
    return null;
  } catch {
    return 'target-kstar-damaged';
  }
}

async function verifyEntry(scope: AccountMigrationScope, root: string, entry: AccountMigrationEntry): Promise<void> {
  const target = path.join(root, entry.targetRelPath);
  try {
    const isKstar = entry.objectKind === 'kstar_episode' || entry.objectKind === 'kstar_review';
    const bytes = isKstar ? await readKstarMigrationBytes(root, entry.targetRelPath) : await fsp.readFile(target);
    const digest = hash(bytes);
    if (digest !== entry.sourceSha256) {
      entry.status = 'failed';
      entry.reason = 'target-hash-mismatch';
      entry.retryable = true;
    } else {
      entry.targetSha256 = digest;
      if (isKstar) {
        const kstarFailure = await verifyKstarEntry(scope, root, entry, bytes);
        if (kstarFailure) {
          entry.status = 'failed';
          entry.reason = kstarFailure;
          entry.retryable = true;
        }
      }
    }
  } catch {
    entry.status = 'failed';
    entry.reason = 'target-unreadable';
    entry.retryable = true;
  }
}

/** Publish complete bytes in one step. A pre-existing outbox record is a
 * conflict and is handled by the caller without replacing its bytes. */
async function publishPendingResultDelivery(target: string, bytes: Buffer): Promise<void> {
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await fsp.writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
    await fsp.link(temporary, target);
  } finally {
    await fsp.rm(temporary, { force: true }).catch(() => {});
  }
}

/** Explicit retry checkpoint for failures that can be retried against the same
 * isolated target (for example a target conflict removed by the operator).
 * Damaged source records are not silently copied: only target-side failures
 * return to pending; source changes still require a fresh preview. */
export async function retryAccountMigrationFiles(options: ImportAccountMigrationFilesOptions): Promise<AccountMigrationJournal> {
  const scope = options.scope;
  const roots = await prepareRoots(scope, options.authorizedSourceRoot, options.authorizedTargetRoot);
  return withMigrationLock(roots, async () => {
    const journal = await readJournalUnlocked(scope, roots);
    if (!journal) throw new AccountMigrationError('E_MIGRATION_JOURNAL_MISSING');
    if (journal.complete) return journal;
    for (const entry of journal.entries) {
      if ((entry.status === 'conflict' || entry.status === 'failed') && entry.retryable
        && ['target-conflict', 'target-unreadable', 'target-hash-mismatch', 'parent-not-migrated',
          'target-conversation-unverified', 'target-conversation-deleted', 'target-space-unverified',
          'target-project-unverified', 'target-generation-unverified', 'target-generation-changed',
          'target-task-unverified', 'target-task-binding-mismatch', 'target-session-unverified',
          'target-session-binding-mismatch', 'target-session-inactive', 'target-kstar-damaged',
          'target-kstar-owner-mismatch', 'target-kstar-id-mismatch', 'target-kstar-episode-mismatch',
          'target-kstar-episode-unverified'].includes(entry.reason ?? '')) {
        entry.status = 'pending';
        delete entry.reason;
        delete entry.targetSha256;
      }
    }
    if (journal.index && journal.index.status !== 'pending') {
      journal.index.status = 'pending';
      delete journal.index.reason;
      delete journal.index.targetSha256;
    }
    for (const si of journal.spaceIndexes ?? []) {
      if (si.status !== 'pending') {
        si.status = 'pending';
        delete si.reason;
        delete si.targetSha256;
      }
    }
    journal.phase = 'write';
    journal.updatedAt = nowOf();
    await writeJournalUnlocked(scope, roots, journal);
    return journal;
  });
}

function runtimeEntryId(entry: AccountMigrationEntry): string {
  return path.posix.basename(entry.sourceRelPath).replace(/\.(json|jsonl)$/, '');
}

function entryRank(entry: AccountMigrationEntry): number {
  if (entry.objectKind === 'kstar_episode') return 0;
  if (entry.objectKind === 'kstar_review') return 1;
  if (entry.objectKind === 'runtime_session' || entry.objectKind === 'space_meta'
    || entry.objectKind === 'agent' || entry.objectKind === 'account_config'
    || entry.objectKind === 'conversation_file' || entry.objectKind === 'space_conversation_file'
    || entry.objectKind === 'personal_bot_shelf_visibility') return 0;
  if (entry.objectKind === 'runtime_task' || entry.objectKind === 'space_marker'
    || entry.objectKind === 'personal_bot_shelf') return 1;
  return 2;
}

function parentRelFor(entry: AccountMigrationEntry, entries: AccountMigrationEntry[]): string | null {
  if (entry.objectKind === 'runtime_task') {
    return entries.find(row => row.objectKind === 'runtime_session'
      && runtimeEntryId(row) === entry.scopeKey)?.sourceRelPath ?? null;
  }
  if (entry.objectKind === 'space_marker') {
    return entries.find(row => row.objectKind === 'space_meta'
      && path.posix.basename(row.sourceRelPath, '.json') === entry.scopeKey)?.sourceRelPath ?? null;
  }
  if (entry.objectKind === 'runtime_task_events') {
    return entries.find(row => row.objectKind === 'runtime_task'
      && runtimeEntryId(row) === entry.scopeKey)?.sourceRelPath ?? null;
  }
  if (entry.objectKind === 'runtime_request_claim') {
    return entries.find(row => row.objectKind === 'runtime_task'
      && runtimeEntryId(row) === entry.scopeKey)?.sourceRelPath ?? null;
  }
  if (entry.objectKind === 'personal_bot_shelf') {
    return entries.find(row => row.objectKind === 'personal_bot_shelf_visibility')?.sourceRelPath ?? null;
  }
  if (entry.objectKind === 'pending_result_delivery') {
    return entries.find(row => row.objectKind === 'runtime_task' && row.sourceIdHint === entry.scopeKey)?.sourceRelPath ?? null;
  }
  if (entry.objectKind === 'kstar_review') {
    return entries.find(row => row.objectKind === 'kstar_episode' && row.sourceIdHint === entry.scopeKey)?.sourceRelPath ?? null;
  }
  return null;
}

export async function importAccountMigrationFiles(options: ImportAccountMigrationFilesOptions): Promise<AccountMigrationJournal> {
  const scope = options.scope;
  const roots = await prepareRoots(scope, options.authorizedSourceRoot, options.authorizedTargetRoot);
  return withMigrationLock(roots, async () => {
    const journal = await readJournalUnlocked(scope, roots);
    if (!journal) throw new AccountMigrationError('E_MIGRATION_JOURNAL_MISSING');
    if (journal.phase === 'verify' && journal.complete) return journal;
    if (journal.phase === 'verify' && journal.index?.status === 'written') {
      // A crash may have published a stale index before verification finished.
      // Rebuild it only from files verified in this pass.
      journal.index.status = 'pending';
      delete journal.index.reason;
    }
    const sourceRoot = path.join(roots.sourceRoot, scope.userId);
    const targetRoot = path.join(roots.targetRoot, scope.userId);
    let written = 0;
    const ordered = [...journal.entries].sort((a, b) => entryRank(a) - entryRank(b));
    for (const entry of ordered) {
      if (entry.status !== 'pending') continue;
      const source = path.join(sourceRoot, entry.sourceRelPath);
      const target = path.join(targetRoot, entry.targetRelPath);
      if (!within(sourceRoot, source) || !within(targetRoot, target)) throw new AccountMigrationError('E_MIGRATION_PATH_OUTSIDE_ROOT');
      const parentRel = parentRelFor(entry, journal.entries);
      if (parentRel) {
        const parent = journal.entries.find(row => row.sourceRelPath === parentRel);
        if (!parent || (parent.status !== 'written' && parent.status !== 'skipped')) {
          entry.status = 'failed';
          entry.reason = 'parent-not-migrated';
          entry.retryable = true;
          journal.updatedAt = nowOf();
          journal.phase = 'write';
          await writeJournalUnlocked(scope, roots, journal);
          continue;
        }
      }
      const isKstar = entry.objectKind === 'kstar_episode' || entry.objectKind === 'kstar_review';
      const bytes = isKstar ? await readKstarMigrationBytes(sourceRoot, entry.sourceRelPath) : await fsp.readFile(source);
      const digest = hash(bytes);
      if (digest !== entry.sourceSha256) throw new AccountMigrationError('E_MIGRATION_SOURCE_CHANGED');
      if (isKstar) {
        const failure = await verifyKstarEntry(scope, targetRoot, entry, bytes);
        const parent = journal.entries.find(row => row.sourceRelPath === parentRel);
        const parentBytes = entry.objectKind === 'kstar_review' && parent
          ? await readKstarMigrationBytes(targetRoot, parent.targetRelPath).catch(() => null)
          : null;
        if (failure || (entry.objectKind === 'kstar_review' && (!parentBytes || hash(parentBytes) !== parent?.sourceSha256))) {
          entry.status = 'failed';
          entry.reason = failure || 'target-kstar-episode-unverified';
          entry.retryable = true;
          journal.updatedAt = nowOf();
          journal.phase = 'write';
          await writeJournalUnlocked(scope, roots, journal);
          continue;
        }
      }
      if (entry.objectKind === 'pending_result_delivery') {
        const execution = PENDING_RESULT_REL.exec(entry.sourceRelPath)?.[1];
        const freshFailure = execution ? await outboxTargetFailure(roots, scope, execution, bytes) : 'outbox-invalid';
        if (freshFailure) {
          entry.status = 'failed';
          entry.reason = freshFailure;
          entry.retryable = true;
          journal.updatedAt = nowOf();
          journal.phase = 'write';
          await writeJournalUnlocked(scope, roots, journal);
          continue;
        }
      }
      await assertNoSymlinkComponents(roots.targetRoot, path.dirname(target));
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await assertNoSymlinkComponents(roots.targetRoot, path.dirname(target));
      try {
        if ((await fsp.lstat(target)).isSymbolicLink()) {
          entry.status = 'conflict';
          entry.reason = 'target-alias';
          entry.retryable = true;
          journal.updatedAt = nowOf();
          journal.phase = 'write';
          await writeJournalUnlocked(scope, roots, journal);
          continue;
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      try {
        // Write the exact verified bytes, not a later re-read of the source path.
        if (entry.objectKind === 'pending_result_delivery') await publishPendingResultDelivery(target, bytes);
        else await fsp.writeFile(target, bytes, { flag: 'wx' });
        entry.status = 'written';
        entry.targetSha256 = digest;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const existing = hash(await fsp.readFile(target));
        if (existing === digest) {
          entry.status = 'skipped'; entry.targetSha256 = digest;
        } else {
          entry.status = 'conflict'; entry.reason = 'target-conflict'; entry.retryable = true;
        }
      }
      journal.updatedAt = nowOf();
      journal.phase = 'write';
      await writeJournalUnlocked(scope, roots, journal);
      if (entry.status === 'written') written += 1;
      if (options.stopAfter !== undefined && written >= options.stopAfter) return journal;
    }
    journal.phase = 'verify';
    // Verification MUST finish before the index is published. A target file
    // rewritten after the copy but before this pass becomes failed, and its
    // conversation row can never enter the published index.
    for (const entry of journal.entries) {
      if (entry.status === 'written' || entry.status === 'skipped') await verifyEntry(scope, targetRoot, entry);
    }
    const verifiedCids = new Set(journal.entries
      .filter(entry => entry.objectKind === 'conversation_file' && (entry.status === 'written' || entry.status === 'skipped'))
      .map(entry => entry.sourceIdHint));
    const verifiedSpaceCids = new Set(journal.entries
      .filter(entry => entry.objectKind === 'space_conversation_file'
        && (entry.status === 'written' || entry.status === 'skipped'))
      .map(entry => `${entry.scopeKey}\u0000${entry.sourceIdHint}`));
    for (const si of journal.spaceIndexes ?? []) {
      if (si.status === 'failed') continue;
      const rows = si.rows.filter(row => verifiedSpaceCids.has(`${si.spaceId}\u0000${String(row.conversation_id ?? '')}`));
      if (!rows.length) {
        si.status = 'failed';
        si.reason = 'no-verified-targets';
        continue;
      }
      const target = path.join(targetRoot, si.relPath);
      await assertNoSymlinkComponents(roots.targetRoot, path.dirname(target));
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await assertNoSymlinkComponents(roots.targetRoot, path.dirname(target));
      await assertNoSymlinkComponents(roots.targetRoot, target);
      const bytes = Buffer.from(`${JSON.stringify(si.shape === 'array' ? rows : { items: rows })}\n`);
      await fsp.writeFile(target, bytes);
      si.status = 'written';
      si.targetSha256 = hash(bytes);
    }
    if (journal.index) {
      const index = journal.index;
      const verifiedRows = index.rows.filter(row => verifiedCids.has(String(row.conversation_id ?? '')));
      const target = path.join(targetRoot, index.relPath);
      const bytes = Buffer.from(`${JSON.stringify(verifiedRows)}\n`);
      const expectedDigest = hash(bytes);
      if (index.status === 'pending' && !verifiedRows.length) {
        index.status = 'failed';
        index.reason = 'no-verified-targets';
      } else if (index.status === 'pending') {
        await assertNoSymlinkComponents(roots.targetRoot, path.dirname(target));
        await fsp.mkdir(path.dirname(target), { recursive: true });
        await assertNoSymlinkComponents(roots.targetRoot, path.dirname(target));
        await assertNoSymlinkComponents(roots.targetRoot, target);
        // The index is derived migration metadata. On an explicit retry it may
        // be rebuilt from the verified rows; conversation JSONL stays exclusive.
        await fsp.writeFile(target, bytes);
        index.status = 'written';
      }
      if (index.status === 'written') {
        try {
          await assertNoSymlinkComponents(roots.targetRoot, target);
          const digest = hash(await fsp.readFile(target));
          if (digest !== expectedDigest) {
            index.status = 'failed'; index.reason = 'target-hash-mismatch';
          } else index.targetSha256 = digest;
        } catch { index.status = 'failed'; index.reason = 'target-unreadable'; }
      }
    }
    journal.complete = journal.entries.every(entry => entry.status === 'written' || entry.status === 'skipped')
      && (journal.spaceIndexes ?? []).every(si => si.status === 'written')
      && (journal.index === null ? journal.entries.length > 0 : journal.index.status === 'written');
    if (!journal.complete && journal.entries.some(entry =>
      (entry.status === 'failed' || entry.status === 'conflict') && entry.retryable)) {
      journal.phase = 'write';
    }
    journal.updatedAt = nowOf();
    await writeJournalUnlocked(scope, roots, journal);
    return journal;
  });
}
