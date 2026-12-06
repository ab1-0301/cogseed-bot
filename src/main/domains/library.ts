import { readBytes, documentText, maxDocument } from '../infra/document-text';
import type { Push } from '../infra/events';
import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { copyFile, cp, mkdir, mkdtemp, rename, rm, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { Mutex } from 'async-mutex';
import type Database from 'better-sqlite3';
import type { InvokeInput, InvokeOutput } from '../../shared/ipc-contract';
import { safePathSegment } from '../infra/paths';
import { anchored, walkFiles } from '../infra/files';
import { AppError, hasErrno } from '../infra/errors';
import { hasVectorTable } from '../infra/db';
import { textSearch, nowIso, required } from '../infra/records';
import type { EmbedClient } from '../workers/embed-client';

type FileInfo = InvokeOutput<'library.list'>['items'][number];
type Hit = { id: number; path: string; size: number; text: string; offset: number };
type FileRow = { id: number; path: string; size: number };
type Indexed = FileRow & { modified_ms: number | null; embedded: number };
const fileInfo = (r: FileRow): FileInfo => ({ id: String(r.id), path: r.path, name: basename(r.path), size: r.size });
export class Library {
  private readonly lock = new Mutex();
  private readonly vectorTable: boolean;
  private readonly stop = new AbortController();
  private scannedAt = 0;
  constructor(private readonly db: Database, private readonly root: string, private readonly embed: Pick<EmbedClient, 'available' | 'vectors' | 'dispose'>, private readonly push?: Push) {
    this.vectorTable = hasVectorTable(db, 'kb_vec');
  }
  private forgetChunks(id: number) {
    if (this.vectorTable) this.db.prepare('DELETE FROM kb_vec WHERE rowid IN (SELECT id FROM kb_chunks WHERE file_id=?)').run(id);
    this.db.prepare('DELETE FROM kb_chunks WHERE file_id=?').run(id);
  }
  private async index(file: string, path: string, existing?: Indexed, embed?: boolean) {
    const { size, mtimeMs } = await stat(file);
    const useVectors = embed ?? (this.vectorTable && await this.embed.available());
    if (existing && existing.size === size && existing.modified_ms === mtimeMs && (existing.embedded || !useVectors)) return fileInfo(existing);
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file, { signal: this.stop.signal })) hash.update(chunk);
    const digest = hash.digest('hex'), text = size <= maxDocument ? await documentText(file, await readBytes(file, maxDocument, this.stop.signal)) : undefined;
    const parts: string[] = [];
    for (let offset = 0; text && offset < text.length; offset += 1000) parts.push(text.slice(offset, offset + 1200));
    if (!parts.length) parts.push(basename(file));
    const vectors: number[][] = [];
    if (useVectors) {
      for (let i = 0; i < parts.length; i += 32) vectors.push(...await this.embed.vectors(parts.slice(i, i + 32), this.stop.signal));
    }
    this.stop.signal.throwIfAborted();
    return this.db.transaction(() => {
      const id = this.db.prepare<{ id: number }>(`INSERT INTO kb_files(path,digest,size,indexed_at,modified_ms,embedded,content_kind) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT(path) DO UPDATE SET size=excluded.size,digest=excluded.digest,indexed_at=excluded.indexed_at,
        modified_ms=excluded.modified_ms,embedded=excluded.embedded,content_kind=excluded.content_kind RETURNING id`).get(path, digest, size, nowIso(), mtimeMs, Number(useVectors), text === undefined ? 'binary' : text.length ? 'text' : 'empty')!.id;
      this.forgetChunks(id);
      const insert = this.db.prepare('INSERT INTO kb_chunks(file_id,seq,text) VALUES (?,?,?)');
      parts.forEach((chunk, seq) => {
        const row = insert.run(id, seq, chunk).lastInsertRowid;
        if (vectors[seq]) this.db.prepare('INSERT INTO kb_vec(rowid,embedding) VALUES (?,?)').run(BigInt(row), new Uint8Array(Float32Array.from(vectors[seq]).buffer));
      });
      return fileInfo({ id, path, size });
    })();
  }
  private async scan() {
    if (Date.now() - this.scannedAt < 30_000) return;
    await this.lock.runExclusive(async () => {
      if (Date.now() - this.scannedAt < 30_000) return;
      let changed = false;
      const existing = new Map(this.db.prepare<Indexed>('SELECT * FROM kb_files').all().map(row => [row.path, row]));
      const vectors = this.vectorTable && await this.embed.available();
      for await (const item of walkFiles(this.root, 100_000, this.stop.signal)) {
        const key = item.relative.split(sep).join('/');
        try { key.split('/').forEach(safePathSegment); }
        catch (err) { if (err instanceof AppError && err.code === 'E_PATH_SEGMENT') continue; throw err; }
        const row = existing.get(key), info = await stat(item.file);
        if (!row || row.size !== info.size || row.modified_ms !== info.mtimeMs || (vectors && !row.embedded)) {
          await this.index(item.file, key, row, vectors);
          changed = true;
        }
        existing.delete(key);
      }
      this.db.transaction(() => {
        for (const { id } of existing.values()) {
          this.forgetChunks(id);
          this.db.prepare('DELETE FROM kb_files WHERE id=?').run(id);
        }
      })();
      this.scannedAt = Date.now();
      if (changed || existing.size) this.push?.('library:changed', {});
    });
  }
  async list(path = '') {
    await this.scan();
    const prefix = path ? path.replace(/\/$/, '') + '/' : '';
    return this.db.prepare<FileRow>('SELECT id,path,size FROM kb_files WHERE substr(path,1,length(?))=? ORDER BY path').all(prefix, prefix).map(fileInfo);
  }
  async read(idOrPath: string, offset = 0, limit = 12000) {
    await this.scan();
    const row = required(this.db.prepare<FileRow & { content_kind: string }>('SELECT id,path,size,content_kind FROM kb_files WHERE path=? OR cast(id AS TEXT)=? ORDER BY path=? DESC LIMIT 1')
      .get(idOrPath, idOrPath, idOrPath), 'Library file');
    if (row.content_kind === 'binary') throw new AppError('E_BINARY_FILE', 'Library file has no extractable text');
    if (row.content_kind === 'empty') return { ...fileInfo(row), text: '', offset, total: 0 };
    const last = this.db.prepare<{ seq: number; text: string }>('SELECT seq,text FROM kb_chunks WHERE file_id=? ORDER BY seq DESC LIMIT 1').get(row.id);
    const total = last ? last.seq * 1000 + last.text.length : 0, end = Math.min(total, offset + limit);
    const chunks = this.db.prepare<{ seq: number; text: string }>('SELECT seq,text FROM kb_chunks WHERE file_id=? AND seq BETWEEN ? AND ? ORDER BY seq')
      .all(row.id, Math.floor(offset / 1000), Math.floor((end - 1) / 1000));
    const text = chunks.map(c => c.text.slice(Math.max(0, offset - c.seq * 1000), Math.min(1000, end - c.seq * 1000))).join('');
    return { ...fileInfo(row), text, offset, total };
  }
  async hits(query: string, limit = 30, filter: Pick<InvokeInput<'library.search'>, 'scope' | 'path' | 'projectId'> = {}) {
    await this.scan();
    const k = Math.min(limit * 4, 512);
    const columns = 'f.id,f.path,f.size,c.text,c.seq*1000 offset';
    const match = textSearch('kb_chunks_fts', ['c.text'], query);
    if (filter.scope === 'contexts' && filter.projectId) throw new AppError('E_LIBRARY_SCOPE', 'Project filter requires project scope');
    const prefix = [...(filter.projectId ? ['projects', safePathSegment(filter.projectId)] : filter.scope === 'project' ? ['projects'] : []),
      ...(filter.path ?? '').split(/[\\/]/).filter(Boolean).map(safePathSegment)].join('/');
    const scope = "(?='' OR f.path=? OR substr(f.path,1,length(?)+1)=?||'/') AND (? OR f.path NOT LIKE 'projects/%')";
    const args = [prefix, prefix, prefix, prefix, Number(filter.scope !== 'contexts')];
    const chunks = match.indexed ? 'kb_chunks_fts JOIN kb_chunks c ON c.id=kb_chunks_fts.rowid' : 'kb_chunks c';
    const lexical = this.db.prepare<Hit>(`SELECT ${columns} FROM ${chunks} JOIN kb_files f ON f.id=c.file_id
      WHERE ${match.where} AND ${scope} ORDER BY ${match.order}c.id LIMIT ?`).all(...match.args, ...args, k);
    const semantic: Hit[] = [];
    if (this.vectorTable && await this.embed.available()) {
      const [vec] = await this.embed.vectors([query], this.stop.signal);
      semantic.push(...this.db.prepare<Hit>(`SELECT ${columns} FROM kb_vec v JOIN kb_chunks c ON c.id=v.rowid JOIN kb_files f ON f.id=c.file_id
        WHERE v.embedding MATCH ? AND k=? AND v.rowid IN (SELECT c.id FROM kb_chunks c JOIN kb_files f ON f.id=c.file_id WHERE ${scope}) ORDER BY distance`).all(new Uint8Array(Float32Array.from(vec!).buffer), k, ...args));
    }
    const ranked = new Map<number, { row: Hit; score: number; chunks: Map<number, string> }>();
    for (const list of [lexical, semantic]) {
      const seen = new Set<number>();
      list.forEach((row, i) => {
        const hit = ranked.get(row.id) ?? { row, score: 0, chunks: new Map<number, string>() };
        if (hit.chunks.size < 3) hit.chunks.set(row.offset, row.text);
        if (!seen.has(row.id)) hit.score += 1 / (60 + i);
        seen.add(row.id);
        ranked.set(row.id, hit);
      });
    }
    return [...ranked.values()].sort((a, b) => b.score - a.score).slice(0, limit).map(({ row, chunks }) => ({ ...fileInfo(row), excerpt: row.text, chunks: [...chunks].map(([offset, text]) => ({ offset, text })) }));
  }
  search(query: string, limit?: number, filter?: Pick<InvokeInput<'library.search'>, 'scope' | 'path' | 'projectId'>) { return this.hits(query, limit, filter); }
  private async copy(file: string, target: string) {
    await mkdir(dirname(target), { recursive: true });
    await copyFile(file, target, constants.COPYFILE_EXCL);
    try { return await this.index(target, relative(this.root, target).split(sep).join('/')); }
    catch (err) {
      await unlink(target);
      throw err;
    }
  }
  async import(input: InvokeInput<'library.import'>) {
    return this.lock.runExclusive(async () => {
      if (input.scope === 'contexts' && input.projectId) throw new AppError('E_LIBRARY_SCOPE', 'Project filter requires project scope');
      const base = [...(input.scope === 'project' ? ['projects', required(input.projectId, 'Project')] : []), ...(input.targetDir ? input.targetDir.split(/[\\/]/).filter(Boolean) : [])];
      const items: FileInfo[] = [];
      for (const entry of input.entries) for await (const source of walkFiles(entry.path, 5000, this.stop.signal)) {
        const parts = source.relative ? [entry.name, ...source.relative.split(sep)] : [entry.name];
        const target = await anchored(this.root, ...base, ...parts);
        try { items.push(await this.copy(source.file, target)); }
        catch (err) {
          if (!hasErrno(err, 'EEXIST')) throw err;
          items.push(await this.copy(source.file, join(dirname(target), randomUUID() + '-' + basename(target))));
        }
      }
      this.push?.('library:changed', {});
      return items;
    });
  }
  async archive(file: string, path: string, signal: AbortSignal) {
    await this.lock.runExclusive(async () => {
      signal.throwIfAborted();
      const target = await anchored(this.root, ...path.split(/[\\/]/).filter(Boolean));
      await mkdir(dirname(target), { recursive: true });
      const stage = await mkdtemp(join(dirname(target), '.archive-'));
      try {
        const bundle = join(stage, 'bundle');
        await cp(file, bundle, { recursive: true, errorOnExist: true, force: false });
        signal.throwIfAborted();
        await rename(bundle, target);
        // The next list or search indexes the published bundle, including after a restart.
        this.scannedAt = 0;
      } finally { await rm(stage, { recursive: true, force: true }); }
    });
  }
  async remove(id: string) {
    await this.lock.runExclusive(async () => {
      const row = required(this.db.prepare<FileRow>('SELECT id,path,size FROM kb_files WHERE id=?').get(id), 'Library file');
      const path = await anchored(this.root, ...row.path.split('/'));
      await unlink(path);
      this.db.transaction(() => {
        this.forgetChunks(row.id);
        this.db.prepare('DELETE FROM kb_files WHERE id=?').run(row.id);
      })();
    });
  }
  async dispose() {
    this.stop.abort(new AppError('E_SHUTDOWN', 'Library closed'));
    this.embed.dispose();
    await this.lock.waitForUnlock();
  }
}
