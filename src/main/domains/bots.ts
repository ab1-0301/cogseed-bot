import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import type { InvokeInput, InvokeOutput } from '../../shared/ipc-contract';
import builtinCommander from '../data/commander.json';
import { AppError, hasErrno } from '../infra/errors';
import { nowIso, required } from '../infra/records';
import { createLogger } from '../infra/logger';

type Agent = InvokeOutput<'agents.list'>['agents'][number];
type Fields = InvokeInput<'agents.create'>;
type Rule = InvokeOutput<'personal_bot.list_rules'>['rules'][number];
type Row = {
  id: string; name: string; description_en: string | null; description_zh: string | null; enabled: number;
  system_prompt: string | null; metadata: string | null
};
type Metadata = Pick<Agent, 'color' | 'icon' | 'source' | 'description' | 'runtime' | 'interaction_mode'> & { skill_list?: string[] };
function metadata(row: Row): Metadata {
  const data: Metadata & { runtime?: { kind: string; cli?: string } } = JSON.parse(row.metadata ?? '{}');
  const runtime = data.runtime;
  if (runtime?.kind === 'in_process' || runtime?.kind === 'cogseed') return { ...data, runtime: { kind: 'native' } };
  if (runtime?.kind === 'cli' && runtime.cli) return { ...data, runtime: { kind: runtime.cli } };
  if (runtime?.kind === 'p3394-gateway') return { ...data, runtime: { kind: 'peer' } };
  return data;
}
function agent(row: Row): Agent {
  const { icon, color, source, description, runtime, interaction_mode } = metadata(row);
  return {
    agent_id: row.id, name: row.name, enabled: Boolean(row.enabled), icon, color, source, description, interaction_mode,
    ...(runtime && { runtime: { kind: runtime.kind } }), description_en: row.description_en ?? undefined,
    description_zh: row.description_zh ?? undefined, system_prompt: row.system_prompt ?? undefined
  };
}

export class Bots {
  private readonly log = createLogger('bots');
  constructor(private readonly db: Database, private readonly language: () => string) {
    db.transaction(() => {
      if (!db.prepare("SELECT 1 FROM bots WHERE id='personal-assistant'").get())
        this.put('personal-assistant', {
          name: 'Personal Assistant', description_en: builtinCommander.description.en, system_prompt: builtinCommander.workflow.en,
          description_zh: builtinCommander.description.zh, enabled: true
        }, { source: 'builtin' });
      if (!db.prepare('SELECT 1 FROM bot_shelf WHERE position IS NOT NULL').get()) {
        const first = db.prepare<{ id: string }>('SELECT id FROM bots ORDER BY enabled DESC,rowid LIMIT 1').get()!;
        this.shelf(first.id);
      }
    })();
  }
  async seed(root: string, commander: { description: Record<string, string>; workflow: Record<string, string> }) {
    const upsert = (id: string, fields: Fields, metadata: Metadata) => {
      const existing = this.db.prepare<{ source: string | null }>('SELECT json_extract(metadata,\'$.source\') source FROM bots WHERE id=?').get(id);
      if (!existing) this.put(id, fields, metadata);
    };
    const description = commander.description.en ?? 'Personal assistant';
    for (const id of ['personal-assistant', 'commander']) upsert(id, { name: id === 'commander' ? 'Commander' : 'Personal Assistant', description, description_en: description,
      description_zh: commander.description.zh, system_prompt: commander.workflow.en, enabled: true }, { source: 'builtin' });
    const agents = await readdir(join(root, 'marketplace', 'agents'), { withFileTypes: true }).catch(err => {
      if (hasErrno(err, 'ENOENT')) return [];
      throw err;
    });
    for (const entry of agents) {
      if (!entry.isDirectory()) continue;
      try {
        const raw = JSON.parse(await readFile(join(root, 'marketplace', 'agents', entry.name, 'agent.json'), 'utf8')) as {
          agent_id?: string; name?: string; description_en?: string; description_zh?: string; workflow?: string; icon?: string; color?: string; skill_list?: string[]; interactive?: boolean
        };
        if (!raw.agent_id || raw.agent_id === 'c045605cb916' || !raw.name || typeof raw.workflow !== 'string') continue;
        const workflow = raw.workflow.replace(/\bNone\.\s*None\.?/gi, '').trim();
        upsert(raw.agent_id, { name: raw.name, ...(raw.description_en ? { description_en: raw.description_en } : {}), ...(raw.description_zh ? { description_zh: raw.description_zh } : {}),
          system_prompt: workflow, enabled: true }, { source: 'builtin', ...(raw.icon ? { icon: raw.icon } : {}), ...(raw.color ? { color: raw.color } : {}),
          ...(raw.skill_list ? { skill_list: raw.skill_list } : {}), ...(raw.interactive ? { interaction_mode: 'interactive' } : {}) });
      } catch (err) { this.log.warn('Skipping malformed builtin agent', { directory: entry.name, err }); }
    }
    this.db.prepare("UPDATE bots SET enabled=0 WHERE id='c045605cb916' AND json_extract(metadata,'$.source')='builtin'").run();
    this.db.prepare('INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('builtin_catalog_version', JSON.stringify('3b'));
  }
  private row(id: string) { return required(this.db.prepare<Row>('SELECT * FROM bots WHERE id=?').get(id), 'Bot'); }
  get(id: string) { return agent(this.row(id)); }
  dispatchable(id: string) {
    const a = this.get(id);
    if (!a.enabled) throw new AppError('E_BOT_DISABLED', 'Bot is disabled');
    return a;
  }
  permitsSkill(id: string, skill: string) {
    const list = metadata(this.row(id)).skill_list;
    return list === undefined || list.includes(skill);
  }
  list() { return this.db.prepare<Row>('SELECT * FROM bots ORDER BY name,id').all().map(agent); }
  private put(id: string, f: Fields, meta: Metadata) {
    const extra = {
      ...meta, description: f.description ?? meta.description, color: f.color ?? meta.color, icon: f.icon ?? meta.icon, ...(f.runtime && { runtime: f.runtime }),
      ...(f.skill_list && { skill_list: f.skill_list })
    };
    this.db.prepare(`INSERT INTO bots VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,
      description_zh=excluded.description_zh,description_en=excluded.description_en,system_prompt=excluded.system_prompt,
      enabled=excluded.enabled,metadata=excluded.metadata`).run(id, f.name, f.description_zh ?? null, f.description_en ?? null,
      f.system_prompt ?? null, Number(f.enabled ?? true), JSON.stringify(extra));
    return this.get(id);
  }
  create(fields: Fields) { return this.put(randomUUID(), fields, { source: 'custom' }); }
  update(id: string, fields: InvokeInput<'agents.update'>['updates']) {
    const row = this.row(id), previous = agent(row);
    return this.put(id, { ...previous, ...fields, name: fields.name ?? previous.name, runtime: fields.runtime }, metadata(row));
  }
  remove(id: string) {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM bot_shelf WHERE bot_id=?').run(id);
      this.db.prepare('DELETE FROM rules WHERE bot_id=?').run(id);
      this.db.prepare('DELETE FROM routines WHERE bot_id=?').run(id);
      this.db.prepare('DELETE FROM bots WHERE id=?').run(id);
    })();
  }
  private summary(a: Agent, first = false) {
    return {
      agent_id: a.agent_id, name: a.name, enabled: a.enabled ?? true, icon: a.icon, color: a.color, is_default: first,
      description: (this.language() === 'zh' ? a.description_zh : a.description_en) ?? a.description ?? a.description_en ?? ''
    };
  }
  shelf(id: string) {
    const a = this.get(id);
    this.db.prepare(`INSERT INTO bot_shelf VALUES (?,(SELECT coalesce(max(position)+1,0) FROM bot_shelf),0)
      ON CONFLICT(bot_id) DO UPDATE SET position=coalesce(position,excluded.position),hidden=0`).run(id);
    return this.summary(a);
  }
  visibility(id: string, hidden: boolean) {
    this.get(id);
    this.db.prepare('INSERT INTO bot_shelf VALUES (?,NULL,?) ON CONFLICT(bot_id) DO UPDATE SET hidden=excluded.hidden').run(id, Number(hidden));
  }
  shelfList() {
    const visible = this.db.prepare<Row>(`SELECT b.* FROM bots b JOIN bot_shelf s ON b.id=s.bot_id WHERE s.position IS NOT NULL AND s.hidden=0 ORDER BY s.position`).all();
    return {
      bots: visible.map((row, i) => this.summary(agent(row), i === 0)), hidden_agent_ids:
        this.db.prepare<{ id: string }>('SELECT bot_id id FROM bot_shelf WHERE hidden=1').all().map(r => r.id)
    };
  }
  rules(id: string): Rule[] {
    return this.db.prepare<Omit<Rule, 'sourceTaskId' | 'revokedAt'> & { sourceTaskId: string | null; revokedAt: string | null }>(`SELECT
      id ruleId,asset_id assetId,asset_version assetVersion,purpose,source_task_id sourceTaskId,confirmed_at confirmedAt,
      revoked_at revokedAt FROM rules WHERE bot_id=? ORDER BY confirmed_at`).all(id)
      .map(row => ({ ...row, sourceTaskId: row.sourceTaskId ?? undefined, revokedAt: row.revokedAt ?? undefined }));
  }
  confirm(input: InvokeInput<'personal_bot.confirm_rule'>): Rule {
    required(this.db.prepare(`SELECT 1 FROM run_assets a JOIN runs r ON a.run_id=r.id WHERE r.actor_id=? AND r.id=? AND a.asset_id=? AND a.version=?`)
      .get(input.agentId, input.sourceTaskId, input.assetId, input.assetVersion), 'Task evidence');
    const result = {
      ruleId: randomUUID(), assetId: input.assetId, assetVersion: input.assetVersion, purpose: input.purpose,
      sourceTaskId: input.sourceTaskId, confirmedAt: nowIso()
    };
    this.db.prepare('INSERT INTO rules VALUES (?,?,?,?,?,?,?,NULL)').run(input.agentId, result.ruleId, result.assetId, result.assetVersion,
      result.purpose, result.sourceTaskId, result.confirmedAt);
    return result;
  }
  revoke(id: string, ruleId: string) {
    this.db.prepare('UPDATE rules SET revoked_at=coalesce(revoked_at,?) WHERE bot_id=? AND id=?').run(nowIso(), id, ruleId);
  }
  peers() {
    return this.list().filter(a => a.enabled).map(a => ({
      agentId: a.agent_id, displayName: a.name,
      locality: a.runtime?.kind === 'peer' ? 'remote' : 'local', capabilities: ['delegate']
    }));
  }
  async delegate(input: InvokeInput<'personal_bot.delegate'>, dispatch: (peer: string, message: string, parent: string, task: string) => Promise<string>) {
    const parent = required(this.db.prepare<{ actor_id: string }>('SELECT actor_id FROM runs WHERE id=?').get(input.parentTaskId), 'Parent task');
    this.dispatchable(input.peerId);
    if (parent.actor_id === input.peerId) throw new AppError('E_DELEGATION_LOOP', 'Cannot delegate a task to its owner');
    const id = randomUUID();
    this.db.prepare('INSERT INTO delegations VALUES (?,?,?,?,?)').run(id, input.parentTaskId, input.peerId, 'bound', JSON.stringify({ purpose: input.purpose }));
    try {
      const reply = await dispatch(input.peerId, input.message, input.parentTaskId, id);
      this.db.prepare("UPDATE delegations SET state=?,metadata=json_set(metadata,'$.reply',?) WHERE id=?").run('delivered', reply, id);
      return { protocolTaskId: id, reply };
    } catch (err) {
      this.db.prepare("UPDATE delegations SET state='failed',metadata=json_set(metadata,'$.errorCode',?) WHERE id=?")
        .run(err instanceof AppError ? err.code : 'E_DELEGATE', id);
      throw err;
    }
  }
}
