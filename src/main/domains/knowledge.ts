import { randomUUID } from 'node:crypto';
import { Mutex } from 'async-mutex';
import { KnowledgeConsolidator, normalizeProposal } from './knowledge-consolidator';
import { contentHash, KnowledgeVectors, type Embedder } from './knowledge-vectors';
import type Database from 'better-sqlite3';
import type { InvokeInput, InvokeOutput } from '../../shared/ipc-contract';
import type { Push } from '../infra/events';
import { hasVectorTable } from '../infra/db';
import { textSearch, nowIso, required } from '../infra/records';
import { AppError } from '../infra/errors';
import { utf8Prefix } from '../infra/text';

type Item = InvokeInput<'knowledge.upsert'>;
type Candidate = InvokeOutput<'knowledge.candidates.list'>['candidates'][number];
const stopwords = new Set('the and for are you your please that this from with use what how can could would should about into have has was 这个 那个 可以 请问 为什么 怎么 以及 关于 我们'.split(' '));
const columns = 'i.id,i.kind,i.title,i.body,i.space_id spaceId';
export class Knowledge {
  private readonly vectors?: KnowledgeVectors;
  private readonly consolidator: KnowledgeConsolidator;
  private readonly reviews = new Mutex();
  constructor(private readonly db: Database, private readonly push: Push, index?: Database, embed?: Embedder) {
    this.consolidator = new KnowledgeConsolidator(db);
    if (index && embed && hasVectorTable(index, 'knowledge_vec'))
      this.vectors = new KnowledgeVectors(db, index, embed);
  }
  list(space?: string | null) {
    return this.db.prepare<Item>('SELECT ' + columns + ' FROM knowledge_items i WHERE (? OR i.space_id IS ?) ORDER BY i.title,i.id')
      .all(Number(space === undefined), space ?? null);
  }
  search(query: string, space?: string | null, limit = 40) {
    const match = textSearch('knowledge_fts', ['i.title', 'i.body'], query);
    return this.db.prepare<Item>(`SELECT ${columns} FROM knowledge_fts JOIN knowledge_items i ON i.rowid=knowledge_fts.rowid
      WHERE ${match.where} AND (? OR i.space_id IS ? OR i.space_id IS NULL) ORDER BY ${match.order}i.id LIMIT ?`).all(...match.args, Number(space === undefined), space ?? null, limit);
  }
  async searchHybrid(query: string, space?: string | null, limit = 40) {
    const k = Math.min(limit * 4, 512);
    const semantic = await this.vectors?.nearest(query, space, k) ?? [];
    const lexical = this.search(query, space, k);
    if (!semantic.length) return lexical.slice(0, limit);
    const lookup = this.db.prepare<Item>(`SELECT ${columns} FROM knowledge_items i WHERE id=? AND (? OR space_id IS ? OR space_id IS NULL)`);
    const related = semantic.flatMap(hit => {
      const item = lookup.get(hit.id, Number(space === undefined), space ?? null);
      return item && hit.hash === contentHash(item) ? [item] : [];
    });
    const scores = new Map<string, { item: Item; score: number }>();
    for (const list of [lexical, related]) list.forEach((item, i) => {
      scores.set(item.id, { item, score: (scores.get(item.id)?.score ?? 0) + 1 / (61 + i) });
    });
    return [...scores.values()].sort((a, b) => b.score - a.score).slice(0, limit).map(hit => hit.item);
  }
  private record(item: Item, runId?: string) {
    const saved = this.db.prepare<{ revision: number }>(`INSERT INTO knowledge_items (id,space_id,kind,title,body,provenance,revision)
      VALUES (?,?,?,?,?,?,coalesce((SELECT max(revision)+1 FROM knowledge_versions WHERE id=?),1)) ON CONFLICT(id) DO UPDATE SET
      space_id=excluded.space_id,kind=excluded.kind,title=excluded.title,body=excluded.body,provenance=excluded.provenance,
      revision=excluded.revision RETURNING revision`).get(item.id, item.spaceId ?? null, item.kind, item.title, item.body, runId ?? null, item.id)!;
    this.db.prepare('INSERT INTO knowledge_versions VALUES (?,?,?,?)').run(item.id, saved.revision, JSON.stringify(item), nowIso());
    this.linkRun(runId, item.id, saved.revision);
    return saved.revision;
  }
  private linkRun(runId: string | null | undefined, id: string, revision: number) {
    if (runId) this.db.prepare('INSERT OR IGNORE INTO run_assets VALUES (?,?,?)').run(runId, id, String(revision));
  }
  async upsert(item: Item, runId?: string) {
    this.db.transaction(() => this.record(item, runId))();
    this.push('knowledge:changed', { id: item.id, spaceId: item.spaceId });
    await this.vectors?.sync(item.id);
    return item;
  }
  async remove(id: string) {
    this.db.prepare('DELETE FROM knowledge_items WHERE id=?').run(id);
    this.push('knowledge:changed', { id });
    await this.vectors?.sync(id, true);
  }
  relate(source: string, target: string, kind: string) {
    this.db.prepare('INSERT OR IGNORE INTO knowledge_relations VALUES (?,?,?)').run(source, target, kind);
  }
  relations(id: string) { return this.db.prepare<{ targetId: string; kind: string }>('SELECT target_id targetId,kind FROM knowledge_relations WHERE source_id=?').all(id); }
  versions(id: string) {
    return this.db.prepare<{ revision: number; document: string; createdAt: string }>('SELECT revision,document,created_at createdAt FROM knowledge_versions WHERE id=? ORDER BY revision DESC').all(id)
      .map(row => ({ revision: row.revision, createdAt: row.createdAt, item: JSON.parse(row.document) as Item }));
  }
  capture(kind: Item['kind'], proposal: string, runId: string, space: string | null) {
    return this.reviews.runExclusive(async () => {
      const neighbors = await this.vectors?.nearest(proposal, space, 64, kind) ?? [];
      const text = normalizeProposal(proposal);
      const result = this.db.transaction(() => {
        const choice = this.consolidator.decide(kind, text, space, neighbors);
        if (choice.action === 'NOOP') {
          this.linkRun(runId, choice.item.id, choice.item.revision);
          return { id: choice.item.id, status: 'accepted', added: false };
        }
        const candidates = this.db.prepare<{ id: string; proposal: string; status: string }>(
          'SELECT id,proposal,status FROM learning_candidates WHERE space_id IS ? AND kind=? AND status<>\'accepted\'').all(space, kind);
        const prior = candidates.find(row => normalizeProposal(row.proposal).toLowerCase() === text.toLowerCase());
        if (prior) return { id: prior.id, status: prior.status, added: false };
        const id = randomUUID();
        this.db.prepare(`INSERT INTO learning_candidates(id,run_id,kind,proposal,status,created_at,space_id,supersedes_id)
          VALUES (?,?,?,?,'pending',?,?,?)`).run(id, runId, kind, text, nowIso(), space, choice.action === 'UPDATE' ? choice.item.id : null);
        return { id, status: 'pending', added: true };
      }).immediate();
      if (result.added) this.push('knowledge:changed', { spaceId: space });
      return { id: result.id, status: result.status };
    });
  }
  candidates(status?: string, limit = 50, offset = 0, space?: string | null): Candidate[] {
    const rows = this.db.prepare<Omit<Candidate, 'supersedesId'> & { supersedesId: string | null }>(`SELECT id,kind,proposal,status,supersedes_id supersedesId
      FROM learning_candidates WHERE (? IS NULL OR status=?) AND (? OR space_id IS ?) ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?`)
      .all(status ?? null, status ?? null, Number(space === undefined), space ?? null, limit, offset);
    return rows.map(({ supersedesId, ...row }) => ({ ...row, ...(supersedesId && { supersedesId }) }));
  }
  rollback(id: string, revision: number) {
    const row = required(this.db.prepare<{ document: string }>('SELECT document FROM knowledge_versions WHERE id=? AND revision=?').get(id, revision), 'Knowledge revision');
    return this.upsert(JSON.parse(row.document));
  }
  async contextAsync(prompt: string, space: string | null) {
    const related = prompt.trim() ? await this.searchHybrid(prompt, space, 16) : [];
    return this.context(prompt, space, related);
  }
  context(prompt: string, space: string | null, related: Item[] = []) {
    const scope = '(i.space_id IS ? OR i.space_id IS NULL)';
    const excerpts = 'i.id,i.kind,substr(i.title,1,200) title,substr(i.body,1,1200) body,i.space_id spaceId';
    const pinned = this.db.prepare<Item>(`SELECT ${excerpts} FROM knowledge_items i WHERE ${scope}
      AND kind IN ('profile','rule') ORDER BY i.space_id IS NULL,i.rowid DESC LIMIT 8`).all(space);
    const segments = new Intl.Segmenter(undefined, { granularity: 'word' }).segment(prompt.toLowerCase().slice(0, 2048));
    const terms = [...new Set([...segments].filter(w => w.isWordLike && w.segment.length >= 2 && !stopwords.has(w.segment)).map(w => w.segment))].slice(0, 8);
    const matches = new Map<string, { item: Item; score: number }>();
    for (const term of terms) {
      const match = textSearch('knowledge_fts', ['i.title', 'i.body'], term);
      const source = match.indexed ? 'knowledge_fts JOIN knowledge_items i ON i.rowid=knowledge_fts.rowid' : 'knowledge_items i';
      const rows = this.db.prepare<Item>(`SELECT ${excerpts} FROM ${source} WHERE ${match.where} AND ${scope}
        ORDER BY ${match.order}i.space_id IS NULL,i.id LIMIT 12`).all(...match.args, space);
      rows.forEach((item, index) => {
        const score = (matches.get(item.id)?.score ?? 0) + 1 + 1 / (index + 2);
        matches.set(item.id, { item, score });
      });
    }
    const ranked = [...matches.values()].sort((a, b) => b.score - a.score || Number(b.item.spaceId === space) - Number(a.item.spaceId === space) || a.item.id.localeCompare(b.item.id));
    const selected = new Map<string, Item>();
    let bytes = 2;
    for (const item of [...pinned, ...related, ...ranked.map(hit => hit.item)]) {
      if (selected.has(item.id)) continue;
      const excerpt = { ...item, title: item.title.slice(0, 200), body: utf8Prefix(item.body, 1200) };
      const cost = Buffer.byteLength(JSON.stringify(excerpt)) + Number(selected.size > 0);
      if (bytes + cost > 6000) continue;
      selected.set(item.id, excerpt);
      bytes += cost;
    }
    return [...selected.values()];
  }
  assertScope(id: string, space: string | null) {
    if (this.db.prepare('SELECT 1 FROM knowledge_items WHERE id=? AND space_id IS NOT ?').get(id, space))
      throw new AppError('E_KNOWLEDGE_SCOPE', 'Knowledge item belongs to a different space');
  }
  resolve(id: string, decision: 'accept' | 'reject') {
    return this.reviews.runExclusive(async () => {
      const status = decision === 'accept' ? 'accepted' : 'rejected';
      const candidate = this.db.prepare<{ run_id: string | null; kind: Item['kind']; proposal: string; space_id: string | null; status: string; supersedes_id: string | null }>(
        'SELECT * FROM learning_candidates WHERE id=?');
      const previous = required(candidate.get(id), 'Learning candidate');
      const neighbors = decision === 'accept' && previous.status === 'pending'
        ? await this.vectors?.nearest(previous.proposal, previous.space_id, 64, previous.kind) ?? [] : [];
      const saved = this.db.transaction(() => {
        const row = required(candidate.get(id), 'Learning candidate');
        if (row.status === status) return;
        if (row.status !== 'pending') throw new AppError('E_CANDIDATE_RESOLVED', 'Candidate was already resolved');
        this.db.prepare('UPDATE learning_candidates SET status=? WHERE id=?').run(status, id);
        if (decision === 'reject') return;
        const choice = this.consolidator.decide(row.kind, row.proposal, row.space_id, neighbors);
        if (choice.action === 'NOOP') {
          this.linkRun(row.run_id, choice.item.id, choice.item.revision);
          return;
        }
        const original = row.supersedes_id && this.db.prepare<{ id: string; title: string; revision: number }>(
          'SELECT id,title,revision FROM knowledge_items WHERE id=? AND kind=? AND space_id IS ?').get(row.supersedes_id, row.kind, row.space_id);
        const target = original || (choice.action === 'UPDATE' ? choice.item : undefined);
        if (target) this.db.prepare('UPDATE learning_candidates SET supersedes_id=?,supersedes_revision=? WHERE id=?').run(target.id, target.revision, id);
        const item = { id: target?.id ?? id, kind: row.kind, title: target?.title ?? row.proposal.slice(0, 100), body: row.proposal, spaceId: row.space_id };
        this.record(item, row.run_id ?? undefined);
        return item.id;
      }).immediate();
      this.push('knowledge:changed', { id: saved ?? id });
      if (saved) await this.vectors?.sync(saved);
    });
  }
  dispose() { return this.vectors?.dispose(); }
}
