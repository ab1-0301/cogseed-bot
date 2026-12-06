import type { UserContext } from '../app/container';
import { ok, type Routes } from './types';
export function botRoutes({ bots, spaces, turns, peers }: UserContext) {
  return {
    'agents.list': ({ summary }) => ({ agents: bots.list().map(a => summary ? { ...a, system_prompt: undefined } : a) }),
    'agents.create': p => ({ agent: bots.create(p) }),
    'agents.update': p => ({ agent: bots.update(p.agent_id, p.updates) }),
    'agents.delete': p => {
      bots.remove(p.agent_id);
      return ok;
    },
    'personal_bot.list_bots': () => bots.shelfList(),
    'personal_bot.add_to_shelf': p => ({ bot: bots.shelf(p.agentId) }),
    'personal_bot.set_shelf_visibility': p => {
      bots.visibility(p.agentId, p.hidden);
      return ok;
    },
    'personal_bot.list_rules': p => ({ rules: bots.rules(p.agentId) }),
    'personal_bot.confirm_rule': p => ({ rule: bots.confirm(p) }),
    'personal_bot.revoke_rule': p => {
      bots.revoke(p.agentId, p.ruleId);
      return ok;
    },
    'personal_bot.delegation_peers': () => ({ peers: bots.peers() }),
    'personal_bot.delegate': async (p, signal) => ({ protocolTaskId: (await turns.delegate(p, signal)).protocolTaskId }),
    'peers.configure': async p => {
      await peers.register(p.agentId, p.url, p.token);
      return ok;
    },
    'spaces.list': () => ({ spaces: spaces.list() }),
    'spaces.create': async p => ({ space: await spaces.create(p) }),
    'spaces.update': async ({ spaceId, ...p }) => ({ space: await spaces.update(spaceId, p) }),
    'spaces.delete': async p => {
      await spaces.remove(p.spaceId);
      return ok;
    },
  } satisfies Partial<Routes>;
}
