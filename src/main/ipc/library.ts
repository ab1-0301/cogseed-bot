import type { UserContext } from '../app/container';
import { ok, type Routes } from './types';
export function libraryRoutes({ library }: UserContext) {
  return {
    'library.read': p => library.read(p.idOrPath, p.offset, p.limit),
    'library.list': async p => ({ items: await library.list(p.path) }), 'library.search': async p => ({ items: await library.search(p.query, p.limit, p) }),
    'library.import': async p => ({ items: await library.import(p) }), 'library.delete': async p => {
      await library.remove(p.id);
      return ok;
    }
  } satisfies Partial<Routes>;
}
