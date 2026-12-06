import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, mkdir, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, extname, join, relative, sep } from 'node:path';
import type Database from 'better-sqlite3';
import type { InvokeInput, InvokeOutput } from '../../shared/ipc-contract';
import { AppError, hasErrno } from '../infra/errors';
import { anchored, walkFiles } from '../infra/files';
import { safePathSegment } from '../infra/paths';
import { readBytes } from '../infra/document-text';
import { required } from '../infra/records';

type Handle = InvokeInput<'personal_bot.thread_draft_upload'>;
type Binding = Pick<Handle, 'assistantId' | 'spaceId' | 'draftCid' | 'bindingToken'>;
type FileInfo = InvokeOutput<'personal_bot.thread_draft_upload'>['info'];
type Row = FileInfo & { file: string; size: number };
type ImportResult = InvokeOutput<'personal_bot.thread_draft_import'>;
const digest = (s: string) => createHash('sha256').update(s).digest();
const columns = 'a.id attachmentId,a.name,a.revision,a.file,a.size';

export class Attachments {
  constructor(private readonly db: Database, private readonly root: string) { }
  draft({ assistantId, spaceId }: InvokeInput<'personal_bot.thread_draft_create'>) {
    const draftCid = randomUUID(), bindingToken = randomBytes(32).toString('base64url');
    this.db.prepare('INSERT INTO drafts VALUES (?,?,?,?,NULL)').run(draftCid, digest(bindingToken).toString('hex'), assistantId, spaceId);
    return { draftCid, bindingToken };
  }
  validate(handle: Binding) {
    const row = required(this.db.prepare<{ token: string; claimed_by: string | null }>(
      'SELECT token,claimed_by FROM drafts WHERE id=? AND bot_id=? AND space_id IS ?').get(handle.draftCid, handle.assistantId, handle.spaceId), 'Draft');
    if (row.claimed_by || !timingSafeEqual(digest(handle.bindingToken), Buffer.from(row.token, 'hex')))
      throw new AppError('E_DRAFT_BINDING', 'Expired or invalid draft binding');
  }
  private async store(pool: string, name: string, save: (target: string) => Promise<void>, draft?: Binding) {
    const dir = await anchored(this.root, pool);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const info = { attachmentId: randomUUID(), name: safePathSegment(name), revision: '1' };
    const leaf = info.attachmentId + '-' + info.name;
    const file = await anchored(dir, leaf);
    await save(file);
    try {
      const size = (await stat(file)).size;
      this.db.transaction(() => {
        if (draft) this.validate(draft);
        this.db.prepare('INSERT INTO attachments VALUES (?,?,?,?,?,?)').run(info.attachmentId, pool, info.name, info.revision, join(pool, leaf), size);
        if (!draft) this.db.prepare('INSERT INTO attached_files VALUES (?,?)').run(pool, info.attachmentId);
      })();
      return info;
    } catch (err) {
      await unlink(file);
      throw err;
    }
  }
  upload(handle: Handle) {
    this.validate(handle);
    return this.store(handle.draftCid, handle.name, file => writeFile(file, Buffer.from(handle.data, 'base64'), { flag: 'wx', mode: 0o600 }), handle);
  }
  async import(pool: string, entries: { path: string; name: string }[], draft?: Binding): Promise<ImportResult> {
    if (draft) this.validate(draft);
    else required(this.db.prepare('SELECT 1 FROM conversations WHERE id=?').get(pool), 'Conversation');
    const result: ImportResult = { items: [], errors: [] };
    for (const entry of entries) {
      try {
        for await (const source of walkFiles(entry.path, 1000)) {
          if (result.items.length >= 200) throw new AppError('E_FILE_LIMIT', 'Attachment limit exceeded');
          result.items.push(await this.store(pool, source.relative ? basename(source.file) : entry.name,
            target => copyFile(source.file, target, constants.COPYFILE_EXCL), draft));
        }
      } catch (err) { result.errors.push({ name: entry.name, error: err instanceof Error ? err.message : 'Import failed' }); }
    }
    return result;
  }
  // Called inside the pin transaction. Only selected files become visible in the conversation.
  bind(cid: string, requestId: string, handle: Binding, selected: FileInfo[]) {
    this.validate(handle);
    const find = this.db.prepare<{ file: string }>('SELECT file FROM attachments WHERE id=? AND pool=? AND revision=? AND name=?');
    const attach = this.db.prepare('INSERT INTO attached_files VALUES (?,?)');
    const names = selected.map(info => {
      const row = required(find.get(info.attachmentId, handle.draftCid, info.revision, info.name), 'Draft file revision');
      attach.run(cid, info.attachmentId);
      return basename(row.file);
    });
    this.db.prepare('UPDATE drafts SET claimed_by=? WHERE id=?').run(requestId, handle.draftCid);
    return names;
  }
  private select(rows: Row[], names: string[]) {
    return names.map(name => {
      const stored = rows.find(row => basename(row.file) === name || row.attachmentId === name);
      if (stored) return stored;
      const matches = rows.filter(row => row.name === name);
      if (matches.length > 1) throw new AppError('E_ATTACHMENT_AMBIGUOUS', 'Multiple attachments have this name');
      return required(matches[0], 'Conversation attachment');
    });
  }
  adopt(cid: string, scope: InvokeInput<'personal_bot.thread_draft_create'>, names: string[]) {
    const rows = this.db.prepare<Row>(`SELECT DISTINCT ${columns} FROM attachments a JOIN attached_files f ON f.attachment_id=a.id
      JOIN conversations c ON c.id=f.cid WHERE c.assistant_id=? AND c.space_id IS ? AND c.deleted_at IS NULL`).all(scope.assistantId, scope.spaceId);
    return this.select(rows, names).map(row => {
      this.db.prepare('INSERT OR IGNORE INTO attached_files VALUES (?,?)').run(cid, row.attachmentId);
      return basename(row.file);
    });
  }
  files(cid: string, names?: string[]) {
    const rows = this.db.prepare<Row>(`SELECT ${columns} FROM attachments a JOIN attached_files f ON f.attachment_id=a.id WHERE f.cid=?`).all(cid);
    const selected = names ? this.select(rows, names) : rows;
    return selected.map(row => ({ attachmentId: row.attachmentId, name: row.name, path: join(this.root, row.file), size: row.size }));
  }
  imageLoader(cid: string, signal: AbortSignal) {
    const files = new Map(this.files(cid).flatMap(f => [[f.attachmentId, f], [f.path, f]] as const));
    return async (id: string) => {
      const f = files.get(id);
      if (!f || f.size > 10 * 1024 * 1024) return;
      const ext = extname(f.name).slice(1).toLowerCase();
      if (!['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext)) return;
      const file = await anchored(this.root, ...relative(this.root, f.path).split(sep));
      const data = await readBytes(file, 10 * 1024 * 1024, signal).catch(err => {
        if (!hasErrno(err, 'ENOENT')) throw err;
      });
      if (!data) return;
      return { type: 'image' as const, data: data.toString('base64'), mimeType: 'image/' + (ext === 'jpg' ? 'jpeg' : ext) };
    };
  }
  share(sourceCid: string, targetCid: string, paths: readonly string[]) {
    const rows = this.db.prepare<{ id: string; name: string; file: string }>(`SELECT a.id,a.name,a.file FROM attachments a
      JOIN attached_files f ON f.attachment_id=a.id WHERE f.cid=?`).all(sourceCid)
      .filter(row => paths.includes(join(this.root, row.file)));
    this.db.transaction(() => {
      const attach = this.db.prepare('INSERT OR IGNORE INTO attached_files VALUES (?,?)');
      for (const row of rows) attach.run(targetCid, row.id);
    })();
    return rows.map(row => row.id);
  }
}
