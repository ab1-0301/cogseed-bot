import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { Mutex } from 'async-mutex';
import type { InvokeInput } from '../../shared/ipc-contract';
import { createLogger } from '../infra/logger';
import type { EmbedClient } from '../workers/embed-client';

type Item = InvokeInput<'knowledge.upsert'>;
export type Embedder = Pick<EmbedClient, 'available' | 'vectors'>;
export type Neighbor = { id: string; hash: string; cosine: number };
export const contentHash = (item: Pick<Item, 'title' | 'body'>) => createHash('sha256').update(item.title + '\n' + item.body).digest('hex');
const log = createLogger('knowledge-vectors');

export class KnowledgeVectors {
  private readonly writes = new Mutex();
  private readonly stop = new AbortController();
  private reconciled = false;
  constructor(private readonly state: Database, private readonly index: Database, private readonly embed: Embedder) {}

  private async vector(text: string) {
    const [values] = await this.embed.vectors([text], this.stop.signal);
    this.stop.signal.throwIfAborted();
    if (values?.length !== 512) return;
    const length = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0));
    if (length > 0 && Number.isFinite(length)) return new Uint8Array(Float32Array.from(values, value => value / length).buffer);
  }
  private async store(id: string) {
    this.stop.signal.throwIfAborted();
    const item = this.state.prepare<Item>('SELECT id,title,body,kind,space_id spaceId FROM knowledge_items WHERE id=?').get(id);
    const saved = this.index.prepare<{ rowid: number; content_hash: string }>('SELECT rowid,content_hash FROM knowledge_embeddings WHERE item_id=?').get(id);
    const hash = item && contentHash(item);
    if (item && saved?.content_hash === hash) {
      this.index.prepare('UPDATE knowledge_embeddings SET space_id=?,kind=? WHERE item_id=?').run(item.spaceId ?? null, item.kind, id);
      return;
    }
    const bytes = item && await this.vector(item.title + '\n' + item.body);
    this.index.transaction(() => {
      if (saved) {
        this.index.prepare('DELETE FROM knowledge_vec WHERE rowid=?').run(BigInt(saved.rowid));
        this.index.prepare('DELETE FROM knowledge_embeddings WHERE item_id=?').run(id);
      }
      if (item && bytes && hash) {
        const { lastInsertRowid } = this.index.prepare('INSERT INTO knowledge_embeddings(item_id,space_id,kind,content_hash) VALUES (?,?,?,?)')
          .run(id, item.spaceId ?? null, item.kind, hash);
        this.index.prepare('INSERT INTO knowledge_vec(rowid,embedding) VALUES (?,?)').run(BigInt(lastInsertRowid), bytes);
      }
    })();
  }
  async sync(id: string, removed = false) {
    try {
      await this.writes.runExclusive(async () => {
        if (removed || await this.embed.available()) await this.store(id);
        else this.reconciled = false;
      });
    } catch {
      this.reconciled = false;
      if (!this.stop.signal.aborted) log.warn('Knowledge vector sync failed', { id });
    }
  }
  async nearest(query: string, space: string | null | undefined, limit: number, kind?: string): Promise<Neighbor[]> {
    try {
      if (!await this.embed.available()) return [];
      await this.writes.runExclusive(async () => {
        if (this.reconciled) return;
        // Reconcile both databases after upgrades, interrupted writes and restores.
        const ids = new Set([this.state.prepare<{ id: string }>('SELECT id FROM knowledge_items'),
          this.index.prepare<{ id: string }>('SELECT item_id id FROM knowledge_embeddings')].flatMap(q => q.all().map(r => r.id)));
        for (const id of ids) await this.store(id);
        this.reconciled = true;
      });
      const bytes = await this.vector(query);
      if (!bytes) return [];
      const hits = this.index.prepare<{ id: string; hash: string; distance: number }>(`SELECT e.item_id id,e.content_hash hash,v.distance
        FROM knowledge_vec v JOIN knowledge_embeddings e ON e.rowid=v.rowid WHERE v.embedding MATCH ? AND k=? AND v.rowid IN (
          SELECT rowid FROM knowledge_embeddings WHERE (? OR space_id IS ? OR (? AND space_id IS NULL)) AND (? IS NULL OR kind=?)
        ) ORDER BY distance`).all(bytes, limit, Number(space === undefined), space ?? null, Number(kind === undefined), kind ?? null, kind ?? null);
      // For unit vectors sqlite-vec's Euclidean distance orders by cosine similarity.
      return hits.map(({ id, hash, distance }) => ({ id, hash, cosine: 1 - distance * distance / 2 }));
    } catch { if (!this.stop.signal.aborted) log.warn('Knowledge vector search unavailable'); return []; }
  }
  dispose() { this.stop.abort(); return this.writes.waitForUnlock(); }
}
