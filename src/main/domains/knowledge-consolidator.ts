import type Database from 'better-sqlite3';
import { contentHash, type Neighbor } from './knowledge-vectors';

export const normalizeProposal = (text: string) => text.normalize('NFKC').trim().replace(/\s+/gu, ' ');
const normalized = (text: string) => normalizeProposal(text).toLowerCase();
const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
const stop = new Set('a an the to i we for of in on is my our use prefer always please instead now 默认 使用 以后 改用'.split(' '));
function tokens(text: string) {
  return new Set([...segmenter.segment(text)].filter(s => s.isWordLike && !stop.has(s.segment)).map(s => s.segment));
}
type Existing = { id: string; title: string; body: string; revision: number };
type Choice = { action: 'NOOP' | 'UPDATE'; item: Existing } | { action: 'ADD' };

export class KnowledgeConsolidator {
  constructor(private readonly db: Database) {}
  decide(kind: string, proposal: string, space: string | null, neighbors: Neighbor[]): Choice {
    const existing = this.db.prepare<Existing>('SELECT id,title,body,revision FROM knowledge_items WHERE space_id IS ? AND kind=? ORDER BY id').all(space, kind);
    const incoming = normalized(proposal), words = tokens(incoming);
    const title = normalized(proposal.split(/[:：\n]/u, 1)[0]!);
    const directive = /\b(prefer|use|always|never|avoid|switch|replace|instead|no longer|from now on|must|default)\b|默认|改用|不再|以后|不要|首选|使用/u.test(incoming);
    const scores = new Map(neighbors.map(n => [n.id, n]));
    let update: Existing | undefined, best = 0;
    for (const item of existing) {
      const body = normalized(item.body), neighbor = scores.get(item.id);
      const cosine = neighbor && neighbor.hash === contentHash(item) ? neighbor.cosine : 0;
      if (body === incoming || cosine >= 0.92) return { action: 'NOOP', item };
      const topic = tokens(normalized(item.title + ' ' + item.body));
      const common = [...words].filter(word => topic.has(word)).length;
      const overlap = common / Math.max(1, words.size + topic.size - common);
      const sameTitle = normalized(item.title) === title || normalized(item.title) === normalized(proposal.slice(0, 100));
      const score = sameTitle ? 1 : directive && (cosine >= 0.75 || overlap >= 0.5) ? Math.max(cosine, overlap) : 0;
      if (score > best) { best = score; update = item; }
    }
    return update ? { action: 'UPDATE', item: update } : { action: 'ADD' };
  }
}
