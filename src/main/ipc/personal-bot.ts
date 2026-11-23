import * as personalBot from '../features/personal_bot';
import * as personalBotRules from '../features/personal_bot_rules';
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
