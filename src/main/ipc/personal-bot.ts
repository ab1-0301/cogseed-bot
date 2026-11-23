import * as personalBot from '../features/personal_bot';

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
