import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { Message, ImageContent } from '@earendil-works/pi-ai';
import type { RunEvent, TerminalEvent } from './events';
import { nowIso, required } from '../infra/records';
import { activeBranch, branchMembers } from '../infra/message-tree';
import { projectHistory, type HistoryRow } from './history';

const branchSeed = `scoped AS (SELECT id,active_leaf_id FROM conversations WHERE id=?), ${activeBranch('SELECT * FROM scoped')}`;
const branchRows = 'messages m JOIN scoped c ON c.id=m.conversation_id';
export type Run = { id: string; cid: string; bot: string; trace: string; parent: string | null; depth: number; status: string };
type Metrics = { step_count: number; tool_count: number; input_tokens: number; output_tokens: number; cache_read_tokens: number;
  cache_write_tokens: number; cache_write_1h_tokens: number; cost_total: number; model: string | null; duration_ms: number; error_code: string | null };
export class RunStore {
  constructor(private readonly db: Database) { }
  recover() {
    this.db.transaction(() => {
      for (const { id } of this.db.prepare<{ id: string }>("SELECT id FROM runs WHERE status IN ('queued','running','waiting_approval')").all())
        this.terminal(id, 'interrupted', 'E_INTERRUPTED');
    })();
  }
  get(id: string) { return required(this.db.prepare<Run>('SELECT id,conversation_id cid,actor_id bot,trace_id trace,parent_id parent,parent_depth depth,status FROM runs WHERE id=?').get(id), 'Run'); }
  reserve(id: string, cid: string, bot: string, parent?: Run, kind = 'native') {
    const now = nowIso();
    this.db.prepare(`INSERT INTO runs(id,conversation_id,parent_id,trace_id,actor_id,status,parent_depth,execution_kind,created_at,updated_at)
      VALUES (?,?,?,?,?,'queued',?,?,?,?)`).run(id, cid, parent?.id ?? null, parent?.trace ?? id, bot, parent ? parent.depth + 1 : 0, parent ? 'delegated' : kind, now, now);
  }
  event(id: string, event: Exclude<RunEvent, { type: 'tool.output' }>) {
    this.db.prepare('INSERT INTO run_events SELECT ?,coalesce(max(seq)+1,0),?,?,? FROM run_events WHERE run_id=?')
      .run(id, event.type, JSON.stringify(event), nowIso(), id);
    if (event.type === 'tool.start' && !event.actorId) this.db.prepare('UPDATE runs SET tool_count=tool_count+1 WHERE id=?').run(id);
  }
  waiting(id: string, waiting: boolean) {
    this.db.prepare(`UPDATE runs SET status=?,revision=revision+1,updated_at=? WHERE id=? AND status=?`)
      .run(waiting ? 'waiting_approval' : 'running', nowIso(), id, waiting ? 'running' : 'waiting_approval');
  }
  cliSession(id: string, sessionId: string) {
    this.db.prepare('UPDATE runs SET cli_session_id=? WHERE id=?').run(sessionId, id);
  }
  publish(runId: string, path: string, status: 'added' | 'modified' | 'deleted' = 'modified') {
    this.db.prepare('INSERT INTO published_files(run_id,path,status) VALUES (?,?,?) ON CONFLICT(run_id,path) DO UPDATE SET status=excluded.status').run(runId, path, status);
  }
  step(id: string, msg: Message) {
    this.db.transaction(() => {
      this.db.prepare('INSERT INTO model_steps SELECT ?,coalesce(max(seq)+1,0),? FROM model_steps WHERE run_id=?').run(id, JSON.stringify(msg), id);
      if (msg.role === 'assistant') {
        const u = msg.usage;
        this.db.prepare(`UPDATE runs SET step_count=step_count+1,model=?,input_tokens=input_tokens+?,output_tokens=output_tokens+?,
          cache_read_tokens=cache_read_tokens+?,cache_write_tokens=cache_write_tokens+?,cache_write_1h_tokens=cache_write_1h_tokens+?,
          cost_total=cost_total+? WHERE id=?`).run(msg.model, u.input, u.output, u.cacheRead, u.cacheWrite, u.cacheWrite1h ?? 0, u.cost.total, id);
      }
    })();
  }
  private append(cid: string, id: string, role: string, from: string, text: string, data: unknown) {
    const now = nowIso();
    this.db.prepare(`INSERT INTO messages (id,conversation_id,seq,role,sender,text,created_at,metadata,parent_id)
      SELECT ?,c.id,coalesce((SELECT max(seq)+1 FROM messages WHERE conversation_id=c.id),0),?,?,?,?,?,
        c.active_leaf_id
      FROM conversations c WHERE c.id=?`).run(id, role, from, text, now, JSON.stringify(data), cid);
    this.db.prepare('UPDATE conversations SET updated_at=?,active_leaf_id=? WHERE id=?').run(now, id, cid);
  }
  start(run: Run, id: string, text: string, modelText: string, attachments: { attachmentId: string; name: string; path: string; size: number }[]) {
    this.db.transaction(() => {
      this.db.prepare("UPDATE runs SET status='running',revision=revision+1,updated_at=? WHERE id=?").run(nowIso(), run.id);
      this.append(run.cid, id, 'user', 'user', text, { modelText, attachments, runId: run.id });
    })();
  }
  steer(run: Run, id: string, content: string) {
    this.db.transaction(() => this.append(run.cid, id, 'user', 'user', content, { runId: run.id, steering: true }))();
  }
  private terminal(id: string, status: string, code: string | null) {
    const m = this.db.prepare<Metrics>(`UPDATE runs SET status=?,revision=revision+1,updated_at=?,error_code=?,
      duration_ms=max(0,round((julianday('now')-julianday(created_at))*86400000)) WHERE id=? RETURNING
      step_count,tool_count,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,cache_write_1h_tokens,cost_total,model,duration_ms,error_code`)
      .get(status, nowIso(), code, id)!;
    const usage = { input_tokens: m.input_tokens, output_tokens: m.output_tokens,
      total_tokens: m.input_tokens + m.output_tokens + m.cache_read_tokens + m.cache_write_tokens };
    this.db.prepare("UPDATE messages SET metadata=json_set(metadata,'$.metrics',json(?),'$.usage',json(?)) WHERE conversation_id=(SELECT conversation_id FROM runs WHERE id=?) AND json_extract(metadata,'$.runId')=?")
      .run(JSON.stringify(m), JSON.stringify(usage), id, id);
  }
  finish(run: Run, terminal: TerminalEvent, final?: Extract<RunEvent, { type: 'message.final' }>) {
    this.db.transaction(() => {
      if (final) this.append(run.cid, randomUUID(), 'assistant', run.bot, final.text, { runId: run.id, thinking: final.thinking });
      this.event(run.id, terminal);
      this.terminal(run.id, terminal.type.slice(5), terminal.type === 'turn.failed' ? terminal.code ?? 'E_RUN' : terminal.type === 'turn.aborted' ? 'E_ABORT' : null);
    })();
  }
  externalStep(id: string, model: string) {
    this.db.prepare('UPDATE runs SET model=?,step_count=step_count+1 WHERE id=?').run(model, id);
  }
  activeBranchIds(cid: string) {
    return this.db.prepare<{ id: string }>(`WITH RECURSIVE ${branchSeed}
      SELECT m.id FROM ${branchRows} WHERE ${branchMembers} ORDER BY m.seq`).all(cid).map(row => row.id);
  }
  history(cid: string, activeRun?: string, loadImage?: (id: string) => Promise<ImageContent | undefined>) {
    const saved = this.db.prepare<{ summary: string; seq: number }>(`WITH RECURSIVE ${branchSeed}
      SELECT p.summary,m.seq FROM ${branchRows} JOIN compactions p ON m.id=p.anchor_message_id AND p.conversation_id=c.id
      WHERE ${branchMembers} ORDER BY m.seq DESC,p.created_at DESC,p.rowid DESC LIMIT 1`).get(cid);
    const rows = this.db.prepare<HistoryRow>(`WITH RECURSIVE ${branchSeed}
      SELECT m.id,m.role,m.text,m.metadata,m.created_at FROM ${branchRows} LEFT JOIN runs r ON r.id=json_extract(m.metadata,'$.runId')
      WHERE ${branchMembers} AND m.seq>? AND (r.status IS NULL OR r.status='completed' OR
        (r.id=? AND json_extract(m.metadata,'$.steering') IS NULL)) ORDER BY m.seq`).all(cid, saved?.seq ?? -1, activeRun ?? null);
    const steps = this.db.prepare<{ message: string }>('SELECT message FROM model_steps WHERE run_id=? ORDER BY seq');
    return projectHistory(rows, runId => steps.all(runId).map(row => JSON.parse(row.message)), saved?.summary, loadImage);
  }
  recordCompaction(cid: string, anchorMessageId: string, summary: string, tokenEstimate: number) {
    return this.db.transaction(() => {
      required(this.db.prepare(`WITH RECURSIVE ${branchSeed}
        SELECT m.id FROM ${branchRows} WHERE ${branchMembers} AND m.id=?`).get(cid, anchorMessageId), 'Compaction anchor on the active branch');
      this.db.prepare('INSERT INTO compactions VALUES (?,?,?,?,?,?)').run(randomUUID(), cid, anchorMessageId, summary, tokenEstimate, nowIso());
    })();
  }
  result(id: string) {
    return this.db.prepare<{ text: string }>("SELECT text FROM messages WHERE role='assistant' AND json_extract(metadata,'$.runId')=?").get(id)?.text;
  }
}
