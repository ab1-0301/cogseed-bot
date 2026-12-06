import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { openStateDb } from './db';
import { language } from '../../shared/ipc-models';
import type { SecretVault } from './secrets';
import { importLegacyDomains } from './legacy-domains';
import { importChats, LegacySource } from './legacy-source';
import type { userPaths } from './paths';

const str = z.string();
const space = z.object({ space_id: str, name: str, description: str.optional(), project_dir: str.optional() }).passthrough();
const bot = z.object({
  agent_id: str, name: str, description_zh: str.optional(), description_en: str.optional(),
  system_prompt: str.optional(), enabled: z.boolean().optional(),
}).passthrough();
const ruleSchema = z.object({
  ruleId: str, assetId: str, assetVersion: str, purpose: str, sourceTaskId: str.optional(),
  confirmedAt: str, revokedAt: str.optional(),
});
const ruleBook = z.object({ agentId: str, rules: z.array(z.unknown()) });
const delegation = z.object({ protocolTaskId: str, parentTaskId: str, peerId: str, state: str }).passthrough();
const submission = z.object({ requestId: str, cid: str, fingerprint: str, status: str }).passthrough();

async function importPersonalBot(source: LegacySource, db: Database) {
  const dir = 'personal_bot';
  const addRule = db.prepare('INSERT OR IGNORE INTO rules VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  for (const file of await source.entries(join(dir, 'rules'))) {
    if (!file.isFile() || !file.name.endsWith('.json')) continue;
    const book = await source.json(join(dir, 'rules', file.name), ruleBook);
    if (book) for (const [i, raw] of book.rules.entries()) {
      const parsed = ruleSchema.safeParse(raw);
      if (!parsed.success) { source.invalid(join(dir, 'rules', file.name) + '#' + i); continue; }
      const rule = parsed.data;
      addRule.run(book.agentId, rule.ruleId, rule.assetId, rule.assetVersion, rule.purpose, rule.sourceTaskId ?? null, rule.confirmedAt, rule.revokedAt ?? null);
    }
  }
  const shelf = await source.json(join(dir, 'assistant-shelf.json'), z.object({ agentIds: str.array() }));
  const visibility = await source.json(join(dir, 'assistant-shelf-visibility.json'), z.object({ hiddenAgentIds: str.array() }));
  const ids = shelf?.agentIds ?? [];
  const hidden = new Set(visibility?.hiddenAgentIds);
  const addShelf = db.prepare('INSERT OR IGNORE INTO bot_shelf VALUES (?, ?, ?)');
  for (const id of new Set([...ids, ...hidden])) {
    const position = ids.indexOf(id);
    addShelf.run(id, position === -1 ? null : position, Number(hidden.has(id)));
  }
  for (const kind of ['delegations', 'thread-submissions'] as const) {
    for (const file of await source.entries(join(dir, kind))) {
      if (!file.isFile() || !file.name.endsWith('.json')) continue;
      const path = join(dir, kind, file.name);
      if (kind === 'delegations') {
        const row = await source.json(path, delegation);
        if (row) {
          const { protocolTaskId, parentTaskId, peerId, state, ...extra } = row;
          db.prepare('INSERT OR IGNORE INTO delegations VALUES (?, ?, ?, ?, ?)').run(protocolTaskId, parentTaskId, peerId, state, JSON.stringify(extra));
        }
      } else {
        const row = await source.json(path, submission);
        if (row && db.prepare('SELECT 1 FROM conversations WHERE id=?').get(row.cid)) {
          const { requestId, cid, fingerprint, status, ...extra } = row;
          db.prepare('INSERT OR IGNORE INTO thread_submissions VALUES (?, ?, ?, ?, ?)').run(requestId, cid, fingerprint, status, JSON.stringify(extra));
        } else if (row) source.invalid(path);
      }
    }
  }
}

async function ingest(source: LegacySource, stage: Database) {
  for (const file of await source.entries('agents')) {
    const path = file.isDirectory() ? join(file.name, 'agent.json') : file.name;
    if (!path.endsWith('.json')) continue;
    const row = await source.json(join('agents', path), bot);
    if (row) {
      const { agent_id, name, description_zh, description_en, system_prompt, enabled, ...extra } = row;
      stage.prepare('INSERT OR IGNORE INTO bots VALUES (?, ?, ?, ?, ?, ?, ?)').run(agent_id, name, description_zh ?? null,
        description_en ?? null, system_prompt ?? null, Number(enabled ?? true), JSON.stringify(extra));
    }
  }
  const spaces = await source.entries('spaces');
  for (const file of spaces.filter(e => e.isFile() && e.name.endsWith('.json'))) {
    const row = await source.json(join('spaces', file.name), space);
    if (row) {
      const { space_id, name, description, project_dir, ...extra } = row;
      stage.prepare('INSERT OR IGNORE INTO spaces VALUES (?, ?, ?, ?, ?)').run(space_id, name, description ?? null, project_dir ?? null, JSON.stringify(extra));
    }
  }
  await importChats(source, stage, 'chats');
  for (const dir of spaces.filter(e => e.isDirectory())) {
    const root = join('spaces', dir.name);
    const marker = await source.text(join(root, '.space-id')).catch(() => { source.invalid(join(root, '.space-id')); return undefined; });
    await importChats(source, stage, join(root, 'chats'), marker?.trim() ?? dir.name);
  }
  for (const dir of await source.entries('projects')) {
    if (dir.isDirectory()) await importChats(source, stage, join('projects', dir.name, 'chats'), undefined, dir.name);
  }
  await importPersonalBot(source, stage);
  const put = stage.prepare('INSERT OR IGNORE INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  for (const path of ['preferences.json', 'config/preferences.json']) {
    const prefs = await source.json(path, z.record(z.unknown()));
    for (const [name, value] of Object.entries(prefs ?? {})) {
      if (['language', 'uiLanguage', 'ui_language'].includes(name)) {
        const parsed = language.safeParse(typeof value === 'string' ? value.toLowerCase().split(/[-_]/)[0] : value);
        if (parsed.success) put.run('pref.' + (name === 'uiLanguage' ? 'ui_language' : name), JSON.stringify(parsed.data));
        else source.invalid(path + '#' + name);
      } else put.run('pref.' + name, JSON.stringify(value));
    }
  }
}

async function importCore(db: Database, paths: ReturnType<typeof userPaths>): Promise<void> {
  const key = 'migration.pre-v2';
  const done = db.prepare("SELECT 1 FROM settings WHERE key=? AND value='true'");
  const source = new LegacySource(paths.cloud);
  if (done.get(key)) return;
  // Stage streamed JSONL off the live connection. Publish rows and receipt in one short transaction.
  const dir = await mkdtemp(join(paths.local, '.import-'));
  const file = join(dir, 'staging.db');
  try {
    const stage = openStateDb(file);
    try {
      await ingest(source, stage);
    } finally { stage.close(); }
    db.prepare('ATTACH DATABASE ? AS staged').run(file);
    try {
      db.transaction(() => {
        if (done.get(key)) return;
        for (const table of ['spaces', 'bots', 'bot_shelf', 'conversations', 'rules', 'delegations', 'thread_submissions', 'settings']) {
          db.exec(`INSERT OR IGNORE INTO main.${table} SELECT * FROM staged.${table}`);
        }
        // Repair historical gaps and advance only a leaf already at the end of the imported timeline.
        const advance = db.prepare<{ id: string }>(`SELECT c.id FROM main.conversations c JOIN staged.conversations s ON s.id=c.id
          WHERE c.active_leaf_id IS NULL OR (c.active_leaf_id=(SELECT id FROM main.messages WHERE conversation_id=c.id ORDER BY seq DESC LIMIT 1)
            AND NOT EXISTS (SELECT 1 FROM main.messages m WHERE m.conversation_id=c.id
              AND NOT EXISTS (SELECT 1 FROM staged.messages s WHERE s.id=m.id AND s.conversation_id=c.id)))`).all();
        db.exec(`INSERT OR IGNORE INTO main.messages SELECT * FROM staged.messages;
        WITH repaired AS (
          SELECT m.id,(SELECT p.id FROM main.messages p WHERE p.conversation_id=m.conversation_id AND p.seq<m.seq ORDER BY p.seq DESC LIMIT 1) parent_id
          FROM main.messages m JOIN staged.messages s ON s.id=m.id AND s.conversation_id=m.conversation_id
        ) UPDATE main.messages SET parent_id=repaired.parent_id FROM repaired
          WHERE messages.id=repaired.id AND messages.parent_id IS NOT repaired.parent_id;`);
        const leaf = db.prepare(`UPDATE conversations SET active_leaf_id=(
          SELECT id FROM messages WHERE conversation_id=conversations.id ORDER BY seq DESC LIMIT 1
        ) WHERE id=?`);
        for (const { id } of advance) leaf.run(id);
        db.prepare('INSERT OR REPLACE INTO settings VALUES (?, ?)').run(key, JSON.stringify(source.failures.size ? { pending: [...source.failures] } : true));
      }).immediate();
    } finally { db.exec('DETACH DATABASE staged'); }
  } finally { await rm(dir, { recursive: true }); }
}

export async function importLegacy(db: Database, paths: ReturnType<typeof userPaths>, vault?: SecretVault) {
  await importCore(db, paths);
  await importLegacyDomains(db, paths, vault);
}
