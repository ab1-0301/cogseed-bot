import type { AppContainer } from '../app/container';
import { ok, type Routes } from './types';
export function routineRoutes(c: AppContainer) {
  const s = c.user.routines;
  return {
    'autoTasks.list': () => ({ tasks: s.list() }), 'autoTasks.create': p => ({ task: s.create(p) }),
    'autoTasks.update': p => ({ task: s.update(p.taskId, p.updates) }), 'autoTasks.delete': p => {
      s.remove(p.taskId);
      return ok;
    },
    'autoTasks.triggerNow': p => { s.triggerNow(p.taskId); return ok; },
    'personal_bot.routines': p => ({ routines: s.botList(p.agentId) }), 'personal_bot.replay_routine': p => {
      s.replay(p.routineId, p.plannedAtUtc);
      return ok;
    },
    'personal_bot.background': () => c.tray.background()
  } satisfies Partial<Routes>;
}
