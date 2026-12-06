import { open, readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { z } from 'zod';
import type Database from 'better-sqlite3';
import { AppError, hasErrno } from './errors';
import { safePathSegment } from './paths';
import { isPathAllowed } from './sandbox';
import { createLogger } from './logger';

const log = createLogger('legacy-import');

export class LegacySource {
  constructor(private readonly root: string, readonly failures = new Set<string>()) {}
  invalid(file: string) {
    this.failures.add(file);
    log.warn('Skipping invalid legacy record', { file });
  }

  async path(relative: string): Promise<string> {
    const file = join(this.root, relative);
    if (!await isPathAllowed(file, [this.root])) throw new AppError('E_IMPORT_PATH', 'Legacy file outside cloud directory');
    return file;
  }

  async entries(dir: string) {
    try { return await readdir(await this.path(dir), { withFileTypes: true }); }
    catch (err) {
      if (hasErrno(err, 'ENOENT')) return [];
      this.invalid(dir);
      return [];
    }
  }

  async text(file: string) {
    const path = await this.path(file);
    return readFile(path, 'utf8').catch(err => {
      if (hasErrno(err, 'ENOENT')) return undefined;
      throw err;
    });
  }

  async json<T>(file: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>): Promise<T | undefined> {
    try {
      const raw = await this.text(file);
      return raw === undefined ? undefined : schema.parse(JSON.parse(raw));
    }
    catch { this.invalid(file); return undefined; }
  }
}

const str = z.string();
const conversation = z.object({
  conversation_id: str.min(1), title: str.optional(), space_id: str.nullish(), project_id: str.nullish(),
  agent_id: str.optional(), personal_bot_agent_id: str.optional(), created_at: str.optional(),
  updated_at: str.optional(), deleted_at: str.nullish(), revision: z.number().optional(),
}).passthrough();
const index = z.union([z.unknown().array(), z.object({ items: z.unknown().array() }).transform(value => value.items)]);
const message = z.object({
  id: str.optional(), message_id: str.optional(), ts: str.optional(), from: str.optional(), role: str.optional(),
  text: str.optional(), content: str.optional(),
}).passthrough();

type LegacyConversation = z.infer<typeof conversation>;

export async function importChats(source: LegacySource, db: Database, dir: string, space?: string, project?: string) {
  const entries = await source.entries(dir);
  const rows = await source.json(join(dir, '_index.json'), index) ?? [];
  const byId = new Map<string, LegacyConversation>();
  rows.forEach((raw, i) => {
    const row = conversation.safeParse(raw);
    if (row.success) byId.set(row.data.conversation_id, row.data);
    else source.invalid(join(dir, '_index.json') + '#' + i);
  });
  const ids = new Set(byId.keys());
  for (const file of entries) {
    if (file.isFile() && file.name.endsWith('.jsonl')) ids.add(basename(file.name, '.jsonl'));
    if (file.isDirectory() && !['agent', 'skill', 'subagents'].includes(file.name)) {
      const meta = await source.json(join(dir, file.name, 'meta.json'), conversation);
      if (meta) {
        if (meta.conversation_id !== file.name) { source.invalid(join(dir, file.name, 'meta.json')); continue; }
        const row = byId.get(file.name);
        if (!row || (meta.updated_at ?? '') >= (row.updated_at ?? '')) byId.set(file.name, meta);
        ids.add(file.name);
      }
    }
  }
  const spaceRow = db.prepare('SELECT id FROM spaces WHERE id=?');
  const addConversation = db.prepare(`INSERT OR IGNORE INTO conversations
    (id,space_id,assistant_id,project_id,title,created_at,updated_at,deleted_at,metadata) VALUES (?,?,?,?,?,?,?,?,?)`);
  const addMessage = db.prepare(`INSERT OR IGNORE INTO messages
    (id,conversation_id,seq,role,sender,text,created_at,metadata) VALUES (?,?,?,?,?,?,?,?)`);
  for (const cid of ids) {
    try { safePathSegment(cid); } catch { source.invalid(join(dir, '_index.json')); continue; }
    const entry = byId.get(cid);
    const { space_id, personal_bot_agent_id, agent_id, project_id, title, created_at, updated_at, deleted_at, ...rest } = entry ?? {
      conversation_id: cid,
    };
    const spaceId = space_id || space;
    if (spaceId && !spaceRow.get(spaceId)) { source.invalid(join(dir, cid)); continue; }
    addConversation.run(cid, spaceId ?? null, personal_bot_agent_id || agent_id || null,
      project_id || project || null, title ?? null, created_at ?? null, updated_at ?? null, deleted_at ?? null, JSON.stringify(rest));
    if (!entries.some(e => e.isFile() && e.name === `${cid}.jsonl`)) continue;
    const file = join(dir, `${cid}.jsonl`);
    const transcript = await open(await source.path(file), 'r').catch(() => { source.invalid(file); return undefined; });
    if (!transcript) continue;
    let seq = 0;
    try {
      for await (const line of transcript.readLines({ autoClose: false })) {
        if (!line.trim()) continue;
        const position = seq++;
        try {
          const { id, message_id, ts, from, role, text, content, ...extra } = message.parse(JSON.parse(line));
          const body = text ?? content;
          if (body === undefined) throw new Error('Missing message text');
          addMessage.run(id ?? message_id ?? `message:${cid}:${position}`, cid, position, role ?? (from === 'user' ? 'user' : 'assistant'),
            from ?? null, body, ts ?? null, JSON.stringify(extra));
        } catch { source.invalid(join(dir, cid + '.jsonl') + '#' + position); }
      }
    } finally { await transcript.close(); }
  }
}
