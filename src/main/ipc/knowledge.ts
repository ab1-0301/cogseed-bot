import type { UserContext } from '../app/container';
import { ok, type Routes } from './types';
export function knowledgeRoutes({ knowledge: k }: UserContext) {
  return {
    'knowledge.list': p => ({ items: k.list(p.spaceId) }), 'knowledge.search': async p => ({ items: await k.searchHybrid(p.query, p.spaceId, p.limit) }),
    'knowledge.upsert': async p => ({ item: await k.upsert(p) }), 'knowledge.delete': async p => {
      await k.remove(p.id);
      return ok;
    },
    'knowledge.relate': p => {
      k.relate(p.source, p.target, p.kind);
      return ok;
    }, 'knowledge.relations': p => ({ relations: k.relations(p.id) }),
    'knowledge.versions': p => ({ versions: k.versions(p.id) }), 'knowledge.candidates.list': p => ({ candidates: k.candidates(p.status, p.limit, p.offset, p.spaceId) }),
    'knowledge.rollback': async p => ({ item: await k.rollback(p.id, p.revision) }),
    'knowledge.candidates.resolve': async p => {
      await k.resolve(p.id, p.decision);
      return ok;
    }
  } satisfies Partial<Routes>;
}
