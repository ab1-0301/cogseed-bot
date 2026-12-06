import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import type { InvokeInput, InvokeOutput } from '../../shared/ipc-contract';
import type { Attachments } from '../domains/attachments';
import { AppError } from '../infra/errors';
import { textSearch, nowIso, required } from '../infra/records';
import { activeBranch, branchMembers } from '../infra/message-tree';
import type { RunStore } from '../runtime/run-store';
import { summarizeCompact } from '../runtime/context';

type Page = InvokeInput<'personal_bot.thread_page'>;
type Item = InvokeOutput<'personal_bot.thread_page'>['items'][number];
type Pin = InvokeInput<'personal_bot.thread_pin'>;
type Receipt = InvokeOutput<'personal_bot.thread_pin'>;
type MessageRow = {
  id: string; cid: string; assistant: string; space: string | null; project: string | null; ts: string | null;
  role: string; sender: string | null; text: string; metadata: string | null
};
type Submission = { request_id: string; conversation_id: string; state: string; fingerprint: string; metadata: string };
type Submitted = { attachments: string[]; content: string; executionConfig?: Pin['executionConfig']; runId?: string; messageId?: string };
export type Conversation = { id: string; assistant_id: string; space_id: string | null; title: string | null; active_leaf_id: string | null };
type CliName = 'claude' | 'codex' | 'opencode' | 'hermes';
type ConversationMetadata = { cliSessions?: Record<string, string> };
const cursor = z.tuple([z.string(), z.string()]);
function unpackCursor(value: string) {
  try {
    const raw = Buffer.from(value, 'base64url').toString('utf8');
    return cursor.parse(raw.startsWith('[') ? JSON.parse(raw) : raw.split('|'));
  } catch { throw new AppError('E_IPC_REQUEST', 'Invalid pagination cursor'); }
}
const scopeSql = 'c.assistant_id=? AND c.deleted_at IS NULL AND (? OR c.space_id IS ?)';
const scopeArgs = (p: Page) => [p.assistantId, Number(p.filter.kind === 'all-readable-spaces'), p.filter.kind === 'current-space' ? p.filter.spaceId : null];

export class Conversations {
  constructor(private readonly db: Database, readonly attachments: Attachments) { }
  get(id: string) { return required(this.db.prepare<Conversation>('SELECT * FROM conversations WHERE id=? AND deleted_at IS NULL').get(id), 'Conversation'); }
  private metadata(id: string): ConversationMetadata {
    const row = required(this.db.prepare<{ metadata: string | null }>('SELECT metadata FROM conversations WHERE id=?').get(id), 'Conversation');
    return JSON.parse(row.metadata ?? '{}') as ConversationMetadata;
  }
  cliSession(cid: string, botId: string, cli: CliName) {
    return this.metadata(cid).cliSessions?.[botId + ':' + cli];
  }
  setCliSession(cid: string, botId: string, cli: CliName, sessionId: string) {
    const metadata = this.metadata(cid), cliSessions = { ...(metadata.cliSessions ?? {}), [botId + ':' + cli]: sessionId };
    this.db.prepare('UPDATE conversations SET metadata=?,updated_at=? WHERE id=?').run(JSON.stringify({ ...metadata, cliSessions }), nowIso(), cid);
  }
  clearCliSession(cid: string, botId: string, cli: CliName) {
    const metadata = this.metadata(cid), cliSessions = { ...(metadata.cliSessions ?? {}) };
    delete cliSessions[botId + ':' + cli];
    this.db.prepare('UPDATE conversations SET metadata=?,updated_at=? WHERE id=?').run(JSON.stringify({ ...metadata, cliSessions }), nowIso(), cid);
  }
  create(botId: string, spaceId: string | null, title: string, id = randomUUID() as string) {
    const now = nowIso();
    this.db.prepare('INSERT INTO conversations (id,space_id,assistant_id,title,created_at,updated_at,metadata) VALUES (?,?,?,?,?,?,?)')
      .run(id, spaceId, botId, title.slice(0, 160), now, now, '{}');
    return id;
  }
  branches(cid: string) {
    const { active_leaf_id } = this.get(cid);
    const nodes = this.db.prepare<{ id: string; parentId: string | null; role: string; preview: string; createdAt: string | null }>(
      'SELECT id,parent_id parentId,role,substr(text,1,240) preview,created_at createdAt FROM messages WHERE conversation_id=? ORDER BY seq').all(cid);
    return { activeLeafId: active_leaf_id, nodes };
  }
  checkout(cid: string, messageId: string) {
    this.get(cid);
    required(this.db.prepare('SELECT id FROM messages WHERE conversation_id=? AND id=?').get(cid, messageId), 'Conversation message');
    this.db.prepare("UPDATE conversations SET active_leaf_id=?,updated_at=?,metadata=json_remove(coalesce(metadata,'{}'),'$.cliSessions') WHERE id=? AND active_leaf_id IS NOT ?")
      .run(messageId, nowIso(), cid, messageId);
    return { activeLeafId: messageId };
  }
  async compact(cid: string, runs: RunStore) {
    this.get(cid);
    const messages = await runs.history(cid);
    const { compacted } = await summarizeCompact(messages, 2048, undefined, true);
    if (!compacted) return { compacted: false as const };
    const anchorMessageId = messages[compacted.anchorIndex]!.messageId!;
    runs.recordCompaction(cid, anchorMessageId, compacted.summary, compacted.tokenEstimate);
    return { compacted: true as const, anchorMessageId, tokenEstimate: compacted.tokenEstimate };
  }
  page(p: Page) {
    const limit = p.limit ?? 50;
    const [time, id] = p.cursor ? unpackCursor(p.cursor) : ['', ''];
    const rows = this.db.prepare<MessageRow>(`WITH RECURSIVE scoped AS (SELECT c.* FROM conversations c WHERE ${scopeSql}),
      ${activeBranch('SELECT id,active_leaf_id FROM scoped')}
      SELECT m.id,m.conversation_id cid,c.assistant_id assistant,c.space_id space,
      c.project_id project,m.created_at ts,m.role,m.sender,m.text,m.metadata FROM messages m JOIN scoped c ON c.id=m.conversation_id
      WHERE ${branchMembers} AND (? OR (coalesce(m.created_at,''),m.id)<(?,?))
      ORDER BY coalesce(m.created_at,'') DESC,m.id DESC LIMIT ?`).all(...scopeArgs(p), Number(!p.cursor), time, id, limit + 1);
    const items: Item[] = rows.slice(0, limit).map(r => {
      const meta = JSON.parse(r.metadata ?? '{}');
      return {
        key: r.id, kind: 'message', timestamp: r.ts, origin: {
          conversationId: r.cid, assistantId: r.assistant, spaceId: r.space,
          spaceScope: r.space === null ? 'legacy-unscoped' : 'explicit', projectId: r.project ?? undefined, sourceId: r.cid, messageId: r.id
        },
        message: {
          id: r.id, ts: r.ts ?? undefined, from: r.sender ?? r.role, role: r.role === 'system' ? 'system' : r.role === 'user' ? 'user' : 'assistant',
          text: r.text, thinking: meta.thinking, usage: meta.usage, attachments: meta.attachments
        }
      };
    });
    const last = items.at(-1);
    return { items, nextCursor: rows.length > limit && last ? Buffer.from(JSON.stringify([last.timestamp ?? '', last.key])).toString('base64url') : null };
  }
  search(p: InvokeInput<'personal_bot.thread_search'>) {
    const match = textSearch('messages_fts', ['m.text'], p.query);
    return this.db.prepare<{ cid: string; msg_index: number; conv_title: string; snippet: string; time: string | null; space_name: string | null }>(`WITH RECURSIVE scoped AS (SELECT c.* FROM conversations c WHERE ${scopeSql}),
      ${activeBranch('SELECT id,active_leaf_id FROM scoped')} SELECT c.id cid,
      m.seq msg_index,coalesce(c.title,'') conv_title,${match.indexed ? "snippet(messages_fts,0,'','','…',24)" : 'substr(m.text,1,240)'} snippet,m.created_at time,s.name space_name
      FROM messages_fts JOIN messages m ON m.rowid=messages_fts.rowid JOIN scoped c ON c.id=m.conversation_id
      LEFT JOIN spaces s ON s.id=c.space_id WHERE ${branchMembers} AND ${match.where} ORDER BY ${match.order}m.seq DESC LIMIT 100`)
      .all(p.assistantId, Number(p.spaceId === undefined), p.spaceId ?? null, ...match.args)
      .map(r => ({ ...r, time: r.time ?? undefined, space_name: r.space_name ?? undefined }));
  }
  private submission(id: string) { return this.db.prepare<Submission>('SELECT * FROM thread_submissions WHERE request_id=?').get(id); }
  status(id: string) {
    const row = this.submission(id);
    if (!row || row.state !== 'accepted') return null;
    const data: Submitted = JSON.parse(row.metadata);
    return { state: row.state, runId: data.runId, messageId: data.messageId };
  }
  pin(input: Pin): Receipt {
    const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    return this.db.transaction(() => {
      const old = this.submission(input.requestId);
      if (old) {
        if (old.fingerprint !== fingerprint) throw new AppError('E_REQUEST_CONFLICT', 'Request ID was reused with different content');
        const meta: Submitted = JSON.parse(old.metadata);
        return { requestId: input.requestId, cid: old.conversation_id, fingerprint, created: false, attachments: meta.attachments ?? [], claim: this.status(input.requestId) };
      }
      const assistantId = input.recipientAgentId ?? input.target.assistantId;
      const cid = this.create(assistantId, input.target.spaceId, input.content);
      const draft = input.draftAttachments;
      const attachments = draft ? this.attachments.bind(cid, input.requestId, { ...input.target, ...draft }, draft.selected) : input.attachments?.length ? this.attachments.adopt(cid, input.target, input.attachments) : [];
      this.db.prepare('INSERT INTO thread_submissions VALUES (?,?,?,?,?)').run(input.requestId, cid, fingerprint, 'pinned',
        JSON.stringify({ content: input.content, attachments, executionConfig: input.executionConfig }));
      return { requestId: input.requestId, cid, fingerprint, created: true, attachments, claim: null };
    }).immediate();
  }
  claim(request: string, input: InvokeInput<'groupChat.send'>, config: Pin['executionConfig'], runId: string, messageId: string) {
    const row = required(this.submission(request), 'Thread pin'), meta: Submitted = JSON.parse(row.metadata);
    if (input.cid !== row.conversation_id || input.content !== meta.content ||
      !isDeepStrictEqual(input.attachments ?? [], meta.attachments) ||
      !isDeepStrictEqual(config, meta.executionConfig)) throw new AppError('E_THREAD_CLAIM', 'Turn differs from pinned submission');
    if (row.state === 'accepted') return required(meta.runId, 'Accepted run');
    this.db.prepare("UPDATE thread_submissions SET state='accepted',metadata=? WHERE request_id=?")
      .run(JSON.stringify({ ...meta, runId, messageId }), request);
    return runId;
  }
  tasks(p: Page): InvokeOutput<'personal_bot.thread_tasks'> {
    const cursorValue = p.cursor ? unpackCursor(p.cursor) : undefined;
    const cursorSql = cursorValue ? ' AND (r.updated_at < ? OR (r.updated_at = ? AND r.id < ?))' : '';
    const rows = this.db.prepare<{
      id: string; cid: string; spaceId: string | null; projectId: string | null; title: string; status: string; updatedAt: string; parent: string | null; actor: string;
      routineId: string | null; runKey: string | null; kind: string | null; events: string; peers: string; files: string; delivery: string | null
    }>(`SELECT r.id,c.id cid,c.space_id spaceId,c.project_id projectId,coalesce(c.title,'') title,r.status,r.updated_at updatedAt,
      r.actor_id actor,r.parent_id parent,rr.routine_id routineId,rr.planned_at_utc runKey,r.execution_kind kind,
      (SELECT json_group_array(json(payload) ORDER BY seq) FROM run_events WHERE run_id=r.id AND type IN ('tool.start','tool.result')) events,
      (SELECT json_group_array(json_object('peerId',peer_id,'protocolTaskId',id,'state',state,'metadata',json(coalesce(metadata,'{}')),
        'artifacts',(SELECT count(*) FROM published_files WHERE run_id=json_extract(d.metadata,'$.childRunId') AND status IN ('added','modified'))) ORDER BY rowid DESC)
        FROM delegations d WHERE d.parent_task_id=r.id) peers,
      (SELECT json_group_array(json_object('path',path,'status',status) ORDER BY rowid) FROM published_files WHERE run_id=r.id) files,
      (SELECT state FROM delegations WHERE parent_task_id=r.parent_id AND json_extract(metadata,'$.childRunId')=r.id LIMIT 1) delivery FROM runs r JOIN conversations c ON c.id=r.conversation_id
      LEFT JOIN routine_runs rr ON rr.run_id=r.id WHERE ${scopeSql}${cursorSql} ORDER BY r.updated_at DESC,r.id DESC LIMIT ?`).all(
        ...scopeArgs(p), ...(cursorValue ? [cursorValue[0], cursorValue[0], cursorValue[1]] : []), (p.limit ?? 50) + 1);
    const limit = p.limit ?? 50, selected = rows.slice(0, limit);
    const items = selected.map(r => {
      const events: { id: string; name: string; actorId?: string; type: string; isError?: boolean }[] = JSON.parse(r.events);
      const steps = new Map<string, { id: string; actorId: string; title: string; status: string }>();
      for (const e of events) {
        const actorId = e.actorId ?? r.actor;
        steps.set(JSON.stringify([actorId, e.id]), { id: e.id, actorId, title: e.name, status: e.type === 'tool.start' ? 'running' : e.isError ? 'failed' : 'completed' });
      }
      const delegations: { peerId: string; protocolTaskId: string; state: string; artifacts: number; metadata: { errorCode?: string; childRunId?: string; purpose?: string } }[] = JSON.parse(r.peers);
      const published: { path: string; status: string }[] = JSON.parse(r.files);
      const head = delegations[0], waiting = delegations.find(d => d.state === 'bound');
      const delegation = head && { peerId: head.peerId, protocolTaskId: head.protocolTaskId, state: head.state, errorCode: head.metadata.errorCode };
      const collaborators = delegations.map(d => ({ agentId: d.peerId, status: d.state, artifacts: d.artifacts }));
      return {
        id: r.id, cid: r.cid, spaceId: r.spaceId, projectId: r.projectId ?? undefined, title: r.title, status: r.status, presentedState: r.status, updatedAt: r.updatedAt,
        executionKind: r.kind ?? 'native', resultDeliveryState: r.delivery ?? (r.status === 'completed' ? 'delivered' : undefined), runId: r.id, parentTaskId: r.parent ?? undefined, steps: [...steps.values()], collaborators, delegation, published_files: published, artifacts: published.filter(f => ['added','modified'].includes(f.status)).map(f => f.path),
        ...(r.status === 'waiting_approval' ? { blockedBy: 'gate' as const, waitingFor: { who: 'user' } } : r.status === 'running' && waiting ?
          { blockedBy: 'step' as const, waitingFor: { who: waiting.peerId, taskId: waiting.metadata.childRunId, summary: waiting.metadata.purpose } } : {}),
        routineRun: r.routineId ? { routineId: r.routineId, runKey: r.runKey! } : undefined
      };
    });
    const last = selected.at(-1);
    return { items, nextCursor: rows.length > limit && last ? Buffer.from(last.updatedAt + '|' + last.id).toString('base64url') : null };
  }
}
