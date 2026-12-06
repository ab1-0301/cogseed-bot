import type { AppContainer } from '../app/container';
import { ok, type Routes } from './types';
export function threadRoutes(c: AppContainer) {
  const u = c.user, { threads, attachments } = u;
  return {
    'personal_bot.thread_page': p => threads.page(p),
    'personal_bot.thread_search': p => ({ results: threads.search(p) }),
    'personal_bot.thread_status': p => ({ claim: threads.status(p.requestId) }),
    'personal_bot.thread_pin': p => threads.pin(p),
    'personal_bot.thread_tasks': p => threads.tasks(p),
    'personal_bot.thread_draft_create': p => attachments.draft(p),
    'personal_bot.thread_draft_upload': async p => ({ info: await attachments.upload(p) }),
    'personal_bot.thread_draft_pick': p => c.window.pickDraft(attachments, p),
    'personal_bot.thread_draft_import': p => attachments.import(p.draftCid, p.entries.map(e => ({ path: e.sourcePath, name: e.name })), p),
    'conversations.attachments.importDropped': p => attachments.import(p.cid, p.entries),
    'cogseed.task.evidence': p => u.evidence.get(p.taskId),
    'checkpoints.list': async ({ cid }) => ({ checkpoints: await u.checkpoints.list(u.spaces.workspace(threads.get(cid).space_id), cid) }),
    'checkpoints.diff': ({ cid, fromId, toId }) => u.checkpoints.diff(u.spaces.workspace(threads.get(cid).space_id), fromId, toId, cid),
    'checkpoints.revert': ({ cid, checkpointId }) => u.turns.whileIdle(cid, async () => {
      const workspace = await u.checkpoints.workspace(u.spaces.workspace(threads.get(cid).space_id));
      return u.turns.whileWorkspaceIdle(workspace, () => u.checkpoints.revert(workspace, checkpointId, cid));
    }),
    'workspace.openFile': async p => {
      await c.window.openFile(u, p);
      return ok;
    },
  } satisfies Partial<Routes>;
}
