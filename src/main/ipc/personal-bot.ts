import * as personalBot from '../features/personal_bot';
import * as personalBotRules from '../features/personal_bot_rules';
import * as personalBotRoutineRuns from '../features/personal_bot_routine_runs';
import * as personalBotDelegation from '../features/personal_bot_delegation';
import * as appConfig from '../features/config';
import { backgroundRunAvailable, describeBackgroundCapability } from '../features/background_run';

/**
 * 个人 Bot 工作台的 IPC 表（P0-A1）。
 *
 * 只透传 Agent ID 与打开模式：任务属主、工作区根、文件绝对路径和运行
 * 设备都由主进程按当前 userId 与既有记录解析，渲染层提交不了。
 */
interface PersonalBotContext { userId: string }
type Handler = (payload: Record<string, unknown>, ctx: PersonalBotContext) => Promise<unknown> | unknown;

export const invokeHandlers: Record<string, Handler> = {
  'personal_bot.open': async (payload, ctx) => personalBot.openPersonalBotConversation(ctx.userId, {
    agentId: payload.agentId,
    mode: payload.mode,
  }),

  'personal_bot.list_bots': async (_payload, ctx) => ({
    bots: await personalBot.listPersonalBotBots(ctx.userId),
  }),

  // 规则引用（A5）：正文与版本仍在既有 Recall 资产记录里，这里只存取
  // "这个 Bot 的哪类任务引用了哪一版"，装配时的权限求交在主进程完成。
  'personal_bot.list_rules': async (payload, ctx) => ({
    rules: await personalBotRules.listPersonalBotRules(ctx.userId, payload.agentId),
  }),

  'personal_bot.confirm_rule': async (payload, ctx) => ({
    rule: await personalBotRules.confirmPersonalBotRule(ctx.userId, payload),
  }),

  'personal_bot.revoke_rule': async (payload, ctx) => ({
    revoked: await personalBotRules.revokePersonalBotRule(ctx.userId, payload.agentId, payload.ruleId),
  }),

  // 后台驻留能力（B1）：只回答"关窗口后还会不会继续调度"，不改用户偏好。
  'personal_bot.background': async () => {
    const trayAvailable = backgroundRunAvailable();
    const closeToTrayEnabled = appConfig.getCloseToTrayEnabled();
    return {
      trayAvailable,
      closeToTrayEnabled,
      ...describeBackgroundCapability({
        platform: process.platform,
        trayAvailable,
        closeToTrayEnabled,
      }),
    };
  },

  // 例程派发记录（B2）：界面按例程读触发点与状态；核对只读，不触发派发。
  'personal_bot.routine_runs': async (payload, ctx) => {
    const agentId = typeof payload.agentId === 'string' ? payload.agentId : '';
    const limit = Number.isFinite(Number(payload.limit)) ? Math.max(1, Math.min(200, Math.trunc(Number(payload.limit)))) : 50;
    const routineId = typeof payload.routineId === 'string' ? payload.routineId.trim() : '';
    if (routineId) {
      return {
        routineId,
        runs: await personalBotRoutineRuns.listRoutineRuns(ctx.userId, routineId, limit),
      };
    }
    // 没有指定例程就没有可读的触发点：账本按 (routineId, plannedAt) 编址。
    void agentId;
    return { routineId: '', runs: [] };
  },

  'personal_bot.reconcile_routine': async (payload, ctx) => {
    const routineId = typeof payload.routineId === 'string' ? payload.routineId.trim() : '';
    if (!routineId) throw new Error('invalid routine id');
    // 手动核对只读账本；派发必须走既有调度入口，这里不发送任何东西。
    const result = await personalBotRoutineRuns.reconcileRoutineRuns(ctx.userId, {
      routineId,
      resolveRequest: async ({ conversationId }) => {
        if (!conversationId) return { state: 'unknown' as const };
        const { listCogSeedTasks } = await import('../features/cogseed_backend/task-store');
        const tasks = await listCogSeedTasks(ctx.userId).catch(() => []);
        const found = tasks.find((task) => task.conversationId === conversationId);
        return found ? { state: 'found' as const, taskId: found.taskId } : { state: 'unknown' as const };
      },
    });
    return result;
  },

  // P3394 单次委派（C1）：先绑定再发送；这里只暴露绑定、载荷预检与回执入口。
  // 真正发出仍走既有 bridge 出口，本表不直接发送任何东西。
  'personal_bot.delegation_payload': async (payload) => {
    const candidate = payload && typeof payload.payload === 'object' && payload.payload
      ? payload.payload as Record<string, unknown>
      : {};
    return personalBotDelegation.guardDelegationPayload(candidate);
  },

  'personal_bot.delegate': async (payload, ctx) => personalBotDelegation.sendDelegation(ctx.userId, {
    parentTaskId: String(payload.parentTaskId || ''),
    peerId: String(payload.peerId || ''),
    message: String(payload.message || ''),
    purpose: String(payload.purpose || ''),
    ...(typeof payload.workingDir === 'string' && payload.workingDir ? { workingDir: payload.workingDir } : {}),
  }),

  'personal_bot.bind_delegation': async (payload, ctx) => personalBotDelegation.bindDelegation(ctx.userId, {
    parentTaskId: String(payload.parentTaskId || ''),
    peerId: String(payload.peerId || ''),
    protocolTaskId: String(payload.protocolTaskId || ''),
    purpose: String(payload.purpose || ''),
  }),

  'personal_bot.delegation_receipt': async (payload, ctx) => personalBotDelegation.applyDelegationReceipt(ctx.userId, {
    parentTaskId: String(payload.parentTaskId || ''),
    peerId: String(payload.peerId || ''),
    protocolTaskId: String(payload.protocolTaskId || ''),
    eventId: String(payload.eventId || ''),
    outcome: payload.outcome === 'failed' ? 'failed' : payload.outcome === 'cancelled' ? 'cancelled' : 'delivered',
    ...(typeof payload.errorCode === 'string' && payload.errorCode ? { errorCode: payload.errorCode } : {}),
  }),

  'personal_bot.routines': async (payload, ctx) => ({
    routines: await personalBot.listPersonalBotRoutines(ctx.userId, payload.agentId),
  }),

  // 可委派的对端（只读注册表；未接入时返回空，界面据此说明不可用）。
  'personal_bot.delegation_peers': async () => {
    const { listP3394Peers } = await import('../features/p3394_bridge/app-wiring');
    const peers = (listP3394Peers() || [])
      .filter((peer) => !peer.disabled && peer.agent_id)
      .map((peer) => ({
        agentId: peer.agent_id,
        displayName: peer.display_name || peer.agent_id,
        locality: peer.locality || '',
        capabilities: Array.isArray(peer.capabilities) ? peer.capabilities.slice(0, 12) : [],
      }));
    return { peers };
  },

  // 补跑候选：界面上"补跑"按钮先问有没有可补的点，没有就不给按钮。
  'personal_bot.replay_candidate': async (payload, ctx) => {
    const routineId = typeof payload.routineId === 'string' ? payload.routineId.trim() : '';
    if (!routineId) throw new Error('invalid routine id');
    const { personalBotReplayCandidate } = await import('../features/auto_tasks');
    return { plannedAtUtc: await personalBotReplayCandidate(ctx.userId, routineId) };
  },

  // 补跑一次漏掉的触发点：仍走同一账本，重复点不会派发第二次。
  'personal_bot.replay_routine': async (payload, ctx) => {
    const routineId = typeof payload.routineId === 'string' ? payload.routineId.trim() : '';
    const plannedAtUtc = typeof payload.plannedAtUtc === 'string' ? payload.plannedAtUtc.trim() : '';
    if (!routineId) throw new Error('invalid routine id');
    const { replayMissedRoutineRun } = await import('../features/auto_tasks');
    return replayMissedRoutineRun(ctx.userId, routineId, plannedAtUtc);
  },

  'personal_bot.binding': async (payload, ctx) => ({
    binding: await personalBot.getPersonalBotBinding(ctx.userId, String(payload.cid || '')),
  }),

  'personal_bot.list_sessions': async (payload, ctx) => {
    const limit = Number.isFinite(Number(payload.limit)) ? Math.max(1, Math.min(100, Math.trunc(Number(payload.limit)))) : 20;
    return {
      sessions: await personalBot.listPersonalBotSessions(ctx.userId, payload.agentId, limit),
    };
  },
};
