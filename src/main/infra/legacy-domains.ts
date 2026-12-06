import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { skillDigest } from '../../../bin/skill-digest.cjs';
import { autoTask, knowledge } from '../../shared/ipc-models';
import { nextOccurrence } from '../orchestration/schedule';
import { anchored, walkFiles } from './files';
import { AppError, hasErrno } from './errors';
import { importCredentials, records } from './legacy-credentials';
import { LegacySource } from './legacy-source';
import { createLogger } from './logger';
import { safePathSegment, type userPaths } from './paths';
import type { SecretVault } from './secrets';

type Paths = ReturnType<typeof userPaths>;
const log = createLogger('legacy-domains'), object = z.record(z.unknown());
const keyFor = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 40);
function knownSpace(db: Database, id?: string | null) {
  if (id && !db.prepare('SELECT 1 FROM spaces WHERE id=?').get(id)) throw new AppError('E_IMPORT_SCOPE', 'Unresolved legacy space');
  return id ?? null;
}

async function migrateAttachment(db: Database, paths: Paths, cid: string, name: string, source: string) {
  const id = keyFor('attachment', cid, name), relative = join(cid, id + '-' + safePathSegment(name));
  const file = await anchored(paths.attachments, ...relative.split(/[\\/]/)), { size } = await stat(source);
  await mkdir(dirname(file), { recursive: true });
  await copyFile(source, file, constants.COPYFILE_EXCL).catch(err => { if (!hasErrno(err, 'EEXIST')) throw err; });
  db.transaction(() => {
    db.prepare('INSERT OR IGNORE INTO attachments VALUES (?,?,?,?,?,?)').run(id, cid, name, '1', relative, size);
    db.prepare('INSERT OR IGNORE INTO attached_files VALUES (?,?)').run(cid, id);
    const rows = db.prepare<{ id: string; metadata: string }>("SELECT id,metadata FROM messages WHERE conversation_id=? AND json_type(metadata,'$.attachments')='array'").all(cid);
    for (const row of rows) {
      const meta: { attachments: unknown[] } = JSON.parse(row.metadata);
      const matches = (a: unknown) => a === name || (typeof a === 'object' && a && 'name' in a && a.name === name);
      if (meta.attachments.some(matches)) {
        meta.attachments = meta.attachments.map(a => matches(a) ? { name, attachmentId: id, path: file, size } : a);
        db.prepare('UPDATE messages SET metadata=? WHERE id=?').run(JSON.stringify(meta), row.id);
      }
    }
  })();
}
async function migrateArtifact(db: Database, paths: Paths, cid: string, oldId: string, source: string) {
  const id = keyFor('artifact', cid, oldId), run = 'import-' + id, dir = await anchored(paths.artifacts, id);
  if (db.prepare('SELECT 1 FROM artifacts WHERE id=?').get(id)) return;
  const entry = await anchored(source, 'index.html'), created = (await stat(entry)).mtime.toISOString();
  const stage = await mkdtemp(join(paths.artifacts, '.import-'));
  try {
    for await (const f of walkFiles(source, 5000)) {
      const target = await anchored(stage, ...f.relative.split(/[\\/]/));
      await mkdir(dirname(target), { recursive: true }); await copyFile(f.file, target, constants.COPYFILE_EXCL);
    }
    try { await rename(stage, dir); }
    catch (err) { if (!hasErrno(err, 'ENOTEMPTY') && !hasErrno(err, 'EEXIST')) throw err; }
    db.transaction(() => {
      db.prepare(`INSERT OR IGNORE INTO runs(id,conversation_id,trace_id,actor_id,status,execution_kind,created_at,updated_at)
        SELECT ?,id,?,assistant_id,'completed','imported',?,? FROM conversations WHERE id=?`).run(run, run, created, created, cid);
      db.prepare('INSERT OR IGNORE INTO artifacts VALUES (?,?,?,?,?)').run(id, cid, run, 'index.html', created);
      db.prepare('INSERT OR IGNORE INTO published_files VALUES (?,?,?)').run(run, join(dir, 'index.html'), 'added');
    })();
  } finally { await rm(stage, { force: true, recursive: true }); }
}
export async function importLegacyDomains(db: Database, paths: Paths, vault?: SecretVault) {
  const key = 'migration.pre-v2.domains', stamp = db.prepare<{ value: string }>('SELECT value FROM settings WHERE key=?').get(key);
  if (stamp?.value === 'true') return;
  const failures = new Set<string>(), cloud = new LegacySource(paths.cloud, failures), local = new LegacySource(paths.local, failures);
  async function inspect(id: string, operation: () => Promise<void> | void) {
    try { await operation(); }
    catch (err) { failures.add(id); log.warn('Deferred legacy record', { record: id, code: err instanceof AppError ? err.code : 'E_IMPORT_RECORD' }); }
  }
  const scopes = [''];
  for (const category of ['spaces','projects']) for (const dir of await cloud.entries(category)) if (dir.isDirectory()) scopes.push(join(category, dir.name));
  for (const scope of scopes) {
    for (const e of await cloud.entries(join(scope, 'auto_tasks'))) {
      const file = join(scope, 'auto_tasks', e.name, ...(e.isDirectory() ? ['config.json'] : []));
      if (!file.endsWith('.json')) continue;
      await inspect(file, async () => {
        const raw = await cloud.text(file);
        if (!raw) return;
        const data = object.parse(JSON.parse(raw)), personal = object.safeParse(data.personal_bot).data;
        const recipient = object.safeParse(data.recipient).data;
        const bot = personal?.agentId ?? (recipient?.kind === 'agent' ? recipient.id : undefined);
        const missed = personal?.missed_run_policy;
        const row = autoTask.strip().parse({ enabled: true, ...data, personal_bot: bot ? { agentId: bot } : undefined,
          space_id: data.space_id ?? personal?.space_id, missed_policy: data.missed_policy ?? (missed === 'run_once' ? 'catch_up' : missed === 'skip' ? 'skip' : 'pause') });
        nextOccurrence(row.schedule, new Date());
        db.prepare('INSERT OR IGNORE INTO routines(id,bot_id,title,content,schedule,enabled,space_id,missed_policy) VALUES (?,?,?,?,?,?,?,?)')
          .run(row.id, row.personal_bot?.agentId ?? null, row.title ?? row.content.slice(0, 100), row.content, JSON.stringify(row.schedule),
            Number(row.enabled && !(['one_time','once'].includes(row.schedule.type) && row.last_run_at)), knownSpace(db, row.space_id), row.missed_policy ?? 'pause');
      });
    }
    for (const category of ['chat_attachments', 'chat_artifacts']) for (const group of await cloud.entries(join(scope, category))) {
      if (!group.isDirectory()) continue;
      const base = join(scope, category, group.name);
      if (!db.prepare('SELECT 1 FROM conversations WHERE id=?').get(group.name)) {
        cloud.invalid(base);
        db.prepare("UPDATE settings SET value=? WHERE key='migration.pre-v2' AND value='true'")
          .run(JSON.stringify({ pending: [base] }));
        continue;
      }
      for (const e of await cloud.entries(base)) await inspect(join(base, e.name), async () => {
        if (e.isSymbolicLink()) throw new AppError('E_IMPORT_PATH', 'Linked asset');
        const file = await cloud.path(join(base, safePathSegment(e.name)));
        if (category === 'chat_attachments' && e.isFile()) await migrateAttachment(db, paths, group.name, e.name, file);
        if (category === 'chat_artifacts' && e.isDirectory()) await migrateArtifact(db, paths, group.name, e.name, file);
      });
    }
  }
  const cognition = 'cognition/cognition-store.json';
  const knowledgeFiles = ['knowledge.json', 'knowledge/items.json', cognition, ...(await cloud.entries('knowledge')).filter(e => e.isFile() && e.name.endsWith('.json') && e.name !== 'items.json').map(e => join('knowledge', e.name))];
  for (const file of knowledgeFiles) await inspect(file, async () => {
    const raw = await cloud.text(file);
    if (!raw) return;
    const doc: unknown = JSON.parse(raw), record = object.safeParse(doc).data;
    const candidates = file === cognition ? records(record?.objects) : record?.id ? [record] : records(record?.items ?? doc);
    for (const [i, candidate] of candidates.entries()) await inspect(file + '#' + i, () => {
      const row = object.parse(candidate);
      if (file === cognition && (row.status !== 'active' || row.deletedAt || row.restricted || row.project || row.scopePolicy ||
        !['assertion','rule'].includes(String(row.kind)))) return;
      const item = knowledge.strip().parse({ ...row, spaceId: row.spaceId ?? row.space_id,
        ...(file === cognition && { body: row.statement, kind: row.kind === 'assertion' ? 'fact' : row.ruleKind === 'preference' ? 'profile' : 'rule' }) });
      const spaceId = knownSpace(db, item.spaceId);
      db.transaction(() => {
        const result = db.prepare('INSERT OR IGNORE INTO knowledge_items(id,space_id,kind,title,body) VALUES (?,?,?,?,?)').run(item.id, spaceId, item.kind, item.title, item.body);
        if (result.changes) db.prepare('INSERT OR IGNORE INTO knowledge_versions VALUES (?,1,?,?)').run(item.id, JSON.stringify({ ...item, spaceId }), new Date().toISOString());
      })();
    });
  });
  const enabled = await cloud.json('config/component-enabled.json', z.object({ skills: z.record(z.boolean()).optional() }));
  for (const [id, on] of Object.entries(enabled?.skills ?? {})) db.prepare('INSERT OR IGNORE INTO skills_meta VALUES (?,?,NULL,NULL,?)').run(id, id, Number(on));
  for (const file of await local.entries('skill_trust')) if (file.isFile() && file.name.endsWith('.json')) await inspect(file.name, async () => {
    const row = await local.json(join('skill_trust', file.name), z.object({ digest: z.string().regex(/^[0-9a-f]{64}$/), trusted: z.literal(true) }));
    if (!row) return;
    const id = safePathSegment(basename(file.name, '.json'));
    const dir = await anchored(paths.skills, id);
    if (await skillDigest(dir) !== row.digest) return;
    db.prepare('INSERT OR IGNORE INTO skills_meta VALUES (?,?,NULL,?,1)').run(id, id, row.digest);
    db.prepare('INSERT OR IGNORE INTO skill_trust VALUES (?,?)').run(id, row.digest);
  });
  if (vault) await importCredentials(db, cloud, local, basename(dirname(paths.cloud)), vault, inspect);
  else failures.add('credentials');
  db.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run(key, JSON.stringify(failures.size ? { pending: [...failures] } : true));
}
