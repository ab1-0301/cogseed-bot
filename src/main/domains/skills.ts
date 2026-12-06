import { randomUUID } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type Database from 'better-sqlite3';
import { Mutex } from 'async-mutex';
import { parse } from 'yaml';
import { z } from 'zod';
import { skillDigest } from '../../../bin/skill-digest.cjs';
import type { InvokeInput } from '../../shared/ipc-contract';
import { AppError, hasErrno } from '../infra/errors';
import { readBytes } from '../infra/document-text';
import { allowedPath, anchored } from '../infra/files';
import { nowIso, required } from '../infra/records';
import { safeId, safePathSegment } from '../infra/paths';
import { createLogger } from '../infra/logger';

const front = z.object({ name: z.string().min(1), description: z.string().optional() });
function describe(content: string) {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(content);
  if (!match) throw new AppError('E_SKILL_DOCUMENT', 'SKILL.md requires YAML frontmatter');
  try { return front.parse(parse(match[1]!)); }
  catch (err) { throw new AppError('E_SKILL_DOCUMENT', err instanceof Error ? err.message : 'Invalid skill frontmatter'); }
}
async function exists(path: string) {
  try { return (await stat(path)).isDirectory(); }
  catch (err) {
    if (hasErrno(err, 'ENOENT')) return false;
    throw err;
  }
}
async function skillText(dir: string, relative: string) {
  let file = dir;
  for (const segment of relative.split(/[\\/]/)) {
    file = join(file, safePathSegment(segment));
    if ((await lstat(file)).isSymbolicLink()) throw new AppError('E_SKILL_PATH', 'Symbolic links are not valid skill files');
  }
  const bytes = await readBytes(file, 4 * 1024 * 1024);
  if (bytes.includes(0)) throw new AppError('E_SKILL_DOCUMENT', 'Expected a text file');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new AppError('E_SKILL_DOCUMENT', 'Invalid UTF-8 skill file'); }
}
export class Skills {
  private readonly lock = new Mutex();
  private readonly versionsDir: string;
  private readonly log = createLogger('skills');
  constructor(private readonly db: Database, private readonly custom: string, private readonly market: string, private readonly system?: string,
    private readonly bundledMarket?: string) {
    this.versionsDir = join(dirname(custom), 'skill-versions');
  }
  private async location(id: string) {
    safeId(id);
    for (const [root, source] of [[this.custom, 'custom'], [this.market, 'marketplace'], [this.bundledMarket, 'marketplace'], [this.system, 'system']] as const) {
      if (!root) continue;
      const dir = join(root, id);
      try {
        if (!(await lstat(dir)).isDirectory()) continue;
        const content = await skillText(dir, 'SKILL.md');
        return { dir, source, content, fields: describe(content) };
      } catch (err) {
        if (hasErrno(err, 'ENOENT')) continue;
        if (!(err instanceof AppError)) throw err;
        this.log.warn('Skipping invalid skill layer', { skillId: id, source, code: err.code });
      }
    }
    throw new AppError('E_NOT_FOUND', 'Skill not found');
  }
  async get(id: string) {
    const { source, content, fields } = await this.location(id);
    const row = this.db.prepare<{ enabled: number }>('SELECT enabled FROM skills_meta WHERE id=?').get(id);
    return { id, ...fields, source, enabled: row ? Boolean(row.enabled) : true, content };
  }
  async readFile(id: string, relative: string) {
    const { dir } = await this.location(id);
    return { path: relative, content: await skillText(dir, relative) };
  }
  async getFiles(id: string) {
    const { dir } = await this.location(id), files: { path: string; content: string }[] = [];
    const visit = async (current: string, prefix: string) => {
      for (const entry of await readdir(current, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        const path = prefix ? prefix + '/' + entry.name : entry.name, file = join(current, entry.name);
        if (entry.isDirectory()) await visit(file, path); else files.push({ path, content: await skillText(dir, path) });
      }
    };
    await visit(dir, '');
    return files;
  }
  private catalog: ReturnType<Skills['catalogEntries']> | undefined;
  list() {
    this.catalog ??= this.catalogEntries().catch(err => { this.catalog = undefined; throw err; });
    return this.catalog;
  }
  private async catalogEntries() {
    const ids = new Set<string>();
    for (const root of [this.custom, this.market, ...(this.bundledMarket ? [this.bundledMarket] : []), ...(this.system ? [this.system] : [])]) {
      if (!await exists(root)) continue;
      for (const item of await readdir(root, { withFileTypes: true })) if (item.isDirectory() && !item.name.startsWith('.')) ids.add(item.name);
    }
    const items = await Promise.all([...ids].sort().map(async id => {
      try {
        const { name, description, source, enabled } = await this.get(id);
        return { id, name, description, source, enabled };
      } catch (err) {
        this.log.warn('Skipping malformed skill', { skillId: id, err });
        return undefined;
      }
    }));
    return items.filter((item): item is NonNullable<typeof item> => item !== undefined);
  }
  private async publish(id: string, stage: string, enabled: boolean) {
    const fields = describe(await skillText(stage, 'SKILL.md'));
    const digest = await skillDigest(stage);
    const root = join(this.versionsDir, id);
    await mkdir(root, { recursive: true });
    const snapshot = await anchored(root, digest);
    if (!await exists(snapshot)) {
      const temp = await mkdtemp(join(root, '.version-'));
      try {
        await cp(stage, temp, { recursive: true });
        await rename(temp, snapshot);
      }
      finally { await rm(temp, { recursive: true, force: true }); }
    }
    const dir = await anchored(this.custom, id), backup = join(this.custom, '.old-' + randomUUID());
    const previous = await exists(dir);
    if (previous) await rename(dir, backup);
    try {
      await rename(stage, dir);
      this.db.transaction(() => {
        this.db.prepare(`INSERT INTO skills_meta VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,
          description=excluded.description,current_version=excluded.current_version,enabled=excluded.enabled`)
          .run(id, fields.name, fields.description ?? null, digest, Number(enabled));
        this.db.prepare('INSERT OR IGNORE INTO skill_versions VALUES (?,?,?)').run(id, digest, nowIso());
      })();
    } catch (err) {
      await rm(dir, { recursive: true, force: true });
      if (previous) await rename(backup, dir);
      throw err;
    }
    this.catalog = undefined;
    if (previous) await rm(backup, { recursive: true });
    return { skill: { id, ...fields, enabled, source: 'custom' }, version: digest };
  }
  async save(input: InvokeInput<'skills.save'>) {
    const id = safeId(input.id);
    if (input.path && input.path !== 'SKILL.md') return this.saveFile(id, input.path, input.content, input.enabled);
    describe(input.content);
    return this.lock.runExclusive(async () => {
      const stage = await mkdtemp(join(this.custom, '.edit-'));
      try {
        const current = await this.location(id).catch(err => {
          if (!(err instanceof AppError && err.code === 'E_NOT_FOUND')) throw err;
        });
        if (current) {
          await skillDigest(current.dir);
          await cp(current.dir, stage, { recursive: true });
        }
        await writeFile(join(stage, 'SKILL.md'), input.content);
        return await this.publish(id, stage, input.enabled ?? this.enabled(id));
      } finally { await rm(stage, { recursive: true, force: true }); }
    });
  }
  async saveFile(id: string, relative: string, content: string, enabled?: boolean) {
    safeId(id);
    const parts = relative.split(/[\\/]/).map(safePathSegment);
    if (!parts.length || parts.some(part => !part || part === '.' || part === '..')) throw new AppError('E_SKILL_PATH', 'Invalid skill file path');
    return this.lock.runExclusive(async () => {
      const current = await this.location(id), stage = await mkdtemp(join(this.custom, '.edit-'));
      try {
        await skillDigest(current.dir);
        await cp(current.dir, stage, { recursive: true });
        const file = join(stage, ...parts);
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, content, { flag: 'w' });
        return await this.publish(id, stage, enabled ?? this.enabled(id));
      } finally { await rm(stage, { recursive: true, force: true }); }
    });
  }
  private enabled(id: string) {
    return this.db.prepare<{ enabled: number }>('SELECT enabled FROM skills_meta WHERE id=?').get(id)?.enabled !== 0;
  }
  export(id: string) { return this.getFiles(id); }
  async import(id: string, files: { path: string; content: string }[]) {
    safeId(id);
    return this.lock.runExclusive(async () => {
      const stage = await mkdtemp(join(this.custom, '.import-'));
      try {
        for (const entry of files) {
          const file = join(stage, ...entry.path.split(/[\\/]/).map(safePathSegment));
          await mkdir(dirname(file), { recursive: true });
          await writeFile(file, entry.content, { flag: 'wx' });
        }
        return await this.publish(id, stage, this.enabled(id));
      } finally { await rm(stage, { recursive: true, force: true }); }
    });
  }
  async setEnabled(id: string, enabled: boolean) {
    return this.lock.runExclusive(async () => {
      const current = await this.get(id);
      this.db.prepare('INSERT INTO skills_meta(id,name,description,current_version,enabled) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled')
        .run(id, current.name, current.description ?? null, null, Number(enabled));
      this.catalog = undefined;
      return { ...current, enabled };
    });
  }
  versions(id: string) { return this.db.prepare<{ digest: string; createdAt: string }>('SELECT digest,created_at createdAt FROM skill_versions WHERE skill_id=? ORDER BY created_at DESC').all(id); }
  async rollback(id: string, digest: string) {
    safeId(id);
    required(this.db.prepare('SELECT 1 FROM skill_versions WHERE skill_id=? AND digest=?').get(id, digest), 'Skill version');
    return this.lock.runExclusive(async () => {
      const src = await anchored(this.versionsDir, id, digest);
      if (await skillDigest(src) !== digest) throw new AppError('E_SKILL_DIGEST', 'Skill snapshot has changed');
      const stage = await mkdtemp(join(this.custom, '.restore-'));
      try {
        await cp(src, stage, { recursive: true });
        await this.publish(id, stage, (await this.get(id)).enabled);
      }
      finally { await rm(stage, { recursive: true, force: true }); }
    });
  }
  async trust(id: string, digest: string) {
    const { dir } = await this.location(id);
    if (await skillDigest(dir) !== digest) throw new AppError('E_SKILL_DIGEST', 'Skill contents changed before approval');
    const doc = await this.get(id);
    this.db.transaction(() => {
      this.db.prepare('INSERT OR IGNORE INTO skills_meta VALUES (?,?,?,?,?)').run(id, doc.name, doc.description ?? null, digest, 1);
      this.db.prepare('INSERT OR REPLACE INTO skill_trust VALUES (?,?)').run(id, digest);
    })();
  }
  async inspect(id: string, script: string) {
    const { dir } = await this.location(id);
    const entry = await allowedPath(join(dir, 'scripts', safeId(script)), [dir]);
    if (!(await stat(entry)).isFile()) throw new AppError('E_SKILL_ENTRY', 'Expected a skill script');
    const { enabled } = await this.get(id);
    if (!enabled) throw new AppError('E_SKILL_DISABLED', 'Skill is disabled');
    const digest = await skillDigest(dir);
    const trusted = Boolean(this.db.prepare('SELECT 1 FROM skill_trust WHERE skill_id=? AND digest=?').get(id, digest));
    return { digest, trusted, dir };
  }
  async remove(id: string) {
    return this.lock.runExclusive(async () => {
      const { dir, source } = await this.location(id);
      if (source !== 'custom') throw new AppError('E_SKILL_SOURCE', 'Only custom skills can be deleted');
      await rm(dir, { recursive: true });
      this.catalog = undefined;
      await rm(join(this.versionsDir, safeId(id)), { recursive: true, force: true });
      this.db.prepare('DELETE FROM skills_meta WHERE id=?').run(id);
    });
  }
}
