import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import type Database from 'better-sqlite3';
import { anchored } from '../infra/files';
import { AppError } from '../infra/errors';
import { nowIso } from '../infra/records';

export class Artifacts {
  constructor(private readonly db: Database, private readonly root: string, private readonly issueMedia: (file: string) => Promise<string>,
    private readonly archive: (file: string, relative: string, signal: AbortSignal) => Promise<void>) { }

  async create(cid: string, runId: string, files: { path: string; content: string }[], signal: AbortSignal) {
    if (!files.some(f => f.path === 'index.html')) throw new AppError('E_ARTIFACT_ENTRY', 'Bundle must include index.html');
    const id = randomUUID(), stage = await mkdtemp(join(this.root, '.bundle-')), dir = join(this.root, id);
    try {
      for (const item of files) {
        signal.throwIfAborted();
        const file = await anchored(stage, ...item.path.split('/'));
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, item.content, { flag: 'wx', mode: 0o600, signal });
      }
      signal.throwIfAborted();
      await rename(stage, dir);
    } finally { await rm(stage, { recursive: true, force: true }); }
    const entry = join(dir, 'index.html');
    const publish = this.db.prepare('INSERT INTO published_files VALUES (?,?,?)');
    try { await this.archive(dir, join('artifacts', id), signal); }
    catch (err) {
      await rm(dir, { recursive: true, force: true });
      publish.run(runId, entry, 'failed');
      throw err;
    }
    this.db.transaction(() => {
      this.db.prepare('INSERT INTO artifacts VALUES (?,?,?,?,?)').run(id, cid, runId, 'index.html', nowIso());
      publish.run(runId, entry, 'added');
    })();
    return { artifactId: id, url: 'chat-app://' + id + '.app/index.html', media: await this.issueMedia(entry), path: entry };
  }
  async urlForEntry(cid: string, canonicalFile: string) {
    const parts = relative(await realpath(this.root), canonicalFile).split(sep);
    if (parts.length !== 2) return;
    const match = this.db.prepare<{ id: string; entry: string }>('SELECT id,entry FROM artifacts WHERE cid=? AND id=? AND entry=?')
      .get(cid, parts[0]!, parts[1]!);
    return match && 'chat-app://' + match.id + '.app/' + match.entry;
  }
  entries(cid: string) {
    return this.db.prepare<{ id: string; entry: string }>('SELECT id,entry FROM artifacts WHERE cid=?').all(cid)
      .map(row => join(this.root, row.id, row.entry));
  }
}
