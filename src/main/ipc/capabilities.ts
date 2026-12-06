import type { UserContext } from '../app/container';
import { openAuthorization } from '../app/window';
import { ok, type Routes } from './types';
export function capabilityRoutes(u: UserContext) {
  const { skills, auth, gateway } = u;
  return {
    'skills.list': async () => ({ skills: await skills.list() }),
    'skills.get': async p => ({ skill: await skills.get(p.id) }),
    'skills.save': p => skills.save(p),
    'skills.readFile': p => skills.readFile(p.id, p.path),
    'skills.import': p => skills.import(p.id, p.files),
    'skills.export': async p => ({ files: await skills.export(p.id) }),
    'skills.files': async p => ({ files: await skills.getFiles(p.id) }),
    'skills.set_enabled': async p => ({ skill: await skills.setEnabled(p.id, p.enabled) }),
    'skills.delete': async p => {
      await skills.remove(p.id);
      return ok;
    },
    'skills.versions': p => ({ versions: skills.versions(p.id) }),
    'skills.rollback': async p => {
      await skills.rollback(p.id, p.version);
      return ok;
    },
    'modelAuthorizations.list': () => ({ authorizations: auth.listModelAuthorizations() }),
    'models.providers.list': () => ({ providers: auth.providers() }),
    'models.providers.save': async p => {
      await auth.save(p);
      return ok;
    },
    'models.providers.delete': p => {
      auth.remove(p.providerId);
      return ok;
    },
    'models.oauth.start': ({ providerId, ...config }) => openAuthorization(auth.startOAuth(providerId, config)),
    'models.test': (p, signal) => gateway.probe(p.providerId, p.model, AbortSignal.any([signal, u.signal])),
  } satisfies Partial<Routes>;
}
