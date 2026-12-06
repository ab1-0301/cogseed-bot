import type { UserContext } from '../app/container';
import { openAuthorization } from '../app/window';
import { ok, type Routes } from './types';
export function connectorRoutes(u: UserContext) {
  const c = u.connectors;
  return {
    'connectors.list': () => ({ instances: c.list() }), 'connectors.verify': async () => ({ instances: await c.verify() }),
    'connectors.resources.list': async (_, signal) => ({ resources: await c.resources(signal) }),
    'connectors.resources.read': (p, signal) => c.readResource(p.id, p.uri, signal),
    'connectors.prompts.list': async (_, signal) => ({ prompts: await c.prompts(signal) }),
    'connectors.prompts.get': (p, signal) => c.getPrompt(p.id, p.name, p.arguments ?? {}, signal),
    'connectors.add': async p => ({ instance: await c.add(p) }), 'connectors.set_enabled': async p => {
      await c.enable(p.id, p.enabled);
      return ok;
    },
    'connectors.remove': async p => {
      await c.remove(p.id);
      return ok;
    },
    'connectors.oauth.start': p => openAuthorization(c.startOAuth(p.id)),
  } satisfies Partial<Routes>;
}
