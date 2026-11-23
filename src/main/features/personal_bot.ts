/**
 * Personal Bot — 个人 Bot 本地工作台的归属与入口（P0-A1）。
 *
 * 一个 CogSeed 应用可以管理多个具名 Bot，每个 Bot 复用用户自建的原生
 * Agent：稳定 Agent ID 是身份，显示名可改。工作台只服务当前用户自己
 * 拥有、已启用、走 CogSeed 原生 Runtime 的自建 Agent —— 市场安装的
 * Agent、外接 CLI / P3394 网关、管理专用 Agent 都不进入这条路。
 *
 * 会话归属存在 `Conversation.personal_bot_agent_id`：只有携带该字段的
 * 会话属于某个 Bot 的工作台。普通会话即便起始 Agent 相同，也不会因为
 * 参与者快照而被吸收进来。
 *
 * 本模块只管「身份校验 + 会话归属 + 规则引用」；任务、事件、产物仍然
 * 读 `cogseed_backend` 的同一套记录，不另建任务存储。
 */

import { createLogger } from '../logger';
import { getLanguage } from './config';
import { descriptionLang } from '../i18n';
import {
  getAgentForChatDispatch,
  listAgentsForUser,
  isCliAgent,
  isP3394GatewayAgent,
  type Agent,
} from './agents';
import {
  ensurePersonalBotConversation,
  listPersonalBotConversations,
  createConversation,
  getConversation,
  type Conversation,
} from './chats';
import { safeId } from '../storage';

const log = createLogger('personal_bot');

export type PersonalBotErrorCode =
  | 'invalid_agent_id'
  | 'invalid_mode'
  | 'agent_not_found'
  | 'agent_not_self_built'
  | 'agent_not_native_runtime'
  | 'agent_management_only'
  | 'agent_disabled'
  | 'conversation_not_found'
  | 'invalid_asset_id'
  | 'invalid_rule'
  | 'rule_asset_unavailable'
  | 'rule_version_changed'
  | 'rule_limit_reached';

export class PersonalBotError extends Error {
  constructor(message: string, readonly code: PersonalBotErrorCode) {
    super(message);
    this.name = 'PersonalBotError';
  }
}

/** 打开方式：`latest` 复用最近会话（不存在时创建），`new` 总是新建。 */
export type PersonalBotOpenMode = 'latest' | 'new';

export interface OpenPersonalBotConversationInput {
  agentId?: unknown;
  mode?: unknown;
}

/** Renderer 可见的 Bot 身份投影：不带 workflow / skill / 连接器等运行细节。 */
export interface PersonalBotSummary {
  agent_id: string;
  name: string;
  description: string;
  icon?: string;
  color?: string;
  enabled: boolean;
}

export interface PersonalBotSessionSummary {
  conversation_id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface OpenPersonalBotConversationResult {
  bot: PersonalBotSummary;
  conversation_id: string;
  /** true 表示这次打开新建了会话（mode=new 或首个 latest）。 */
  created: boolean;
}

/** 原生 Runtime = 无 runtime 字段或 in_process；外接 CLI / P3394 网关排除。 */
function hasNativeRuntime(agent: Agent): boolean {
  if (isCliAgent(agent) || isP3394GatewayAgent(agent)) return false;
  return !agent.runtime || agent.runtime.kind === 'in_process';
}

function projection(agent: Agent): PersonalBotSummary {
  const lang = descriptionLang(getLanguage());
  return {
    agent_id: agent.agent_id,
    name: agent.name,
    description: (lang === 'zh' ? agent.description_zh : agent.description_en) || '',
    ...(agent.icon ? { icon: agent.icon } : {}),
    ...(agent.color ? { color: agent.color } : {}),
    enabled: agent.enabled !== false,
  };
}

/**
 * 校验一个 Agent 能不能作为个人 Bot 使用，并返回运行配置。
 *
 * `submit: true` 时额外要求当前可派发（已启用、非 management_only、未被
 * Hub 停用），用于真正要执行任务的路径；只读列举时用 `submit: false`，
 * 这样停用的 Bot 仍能看到历史与规则。结论来自 Agent 注册表的加载期事实，
 * 不做第二套判定。
 */
export async function resolvePersonalBotAgent(
  userId: string,
  agentId: unknown,
  opts?: { submit?: boolean },
): Promise<Agent> {
  const id = typeof agentId === 'string' ? agentId.trim() : '';
  if (!id || !safeId(id)) {
    throw new PersonalBotError('invalid personal bot agent id', 'invalid_agent_id');
  }
  const chatDispatchable = await getAgentForChatDispatch(userId, id)
    .catch((error: unknown) => {
      log.warn('personal bot agent lookup failed', {
        agent_id: id,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    });
  const agent = chatDispatchable
    ?? (await listAgentsForUser(userId)).find((item) => item.agent_id === id)
    ?? null;
  if (!agent) throw new PersonalBotError('personal bot agent not found', 'agent_not_found');
  if (agent.source !== 'custom') {
    throw new PersonalBotError('personal bot must be a self-built agent', 'agent_not_self_built');
  }
  if (!hasNativeRuntime(agent)) {
    throw new PersonalBotError('personal bot must run on the native runtime', 'agent_not_native_runtime');
  }
  // 管理专用 Agent 有独立的管理界面，不作为可对话的个人 Bot。
  if (agent.interaction_mode === 'management_only') {
    throw new PersonalBotError('management-only agents cannot be personal bots', 'agent_management_only');
  }
  if (opts?.submit && (!chatDispatchable || agent.enabled === false)) {
    throw new PersonalBotError('personal bot agent is not dispatchable', 'agent_disabled');
  }
  return agent;
}

/** 可作为个人 Bot 的自建原生 Agent（含已停用，界面自行标注可用性）。 */
export async function listPersonalBotBots(userId: string): Promise<PersonalBotSummary[]> {
  const agents = await listAgentsForUser(userId);
  return agents
    .filter((agent) => agent.source === 'custom' && hasNativeRuntime(agent))
    .sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      return a.name.localeCompare(b.name);
    })
    .map(projection);
}

function sessionSummary(conversation: Conversation): PersonalBotSessionSummary {
  return {
    conversation_id: conversation.conversation_id,
    title: conversation.title,
    created_at: conversation.created_at,
    updated_at: conversation.updated_at,
  };
}

/** Renderer 可见的例程摘要（只读；启用/改配置仍走既有自动任务入口）。 */
export interface PersonalBotRoutineSummary {
  routineId: string;
  title: string;
  enabled: boolean;
  timezone: string;
  missedRunPolicy: string;
  backgroundConfirmed: boolean;
  scheduleType: string;
  lastRunAt?: string;
  /** 为什么这条例程现在不会触发；缺失表示按计划正常。 */
  pausedReason?: 'device_changed' | 'timezone_changed';
}

export interface PersonalBotRoutineProjectionContext {
  /** 当前设备的稳定标识（与本机不符 = 设备已更换）。 */
  currentDeviceId?: string;
  /** 当前系统 IANA 时区（与绑定不符 = 时区已变）。 */
  currentTimezone?: string;
}

/**
 * 从自动任务记录里挑出属于这个 Bot 的例程。
 *
 * 纯投影：不解析调度、不判断到点，只把既有字段摊平成界面能直接显示的形状。
 * 没有 `personal_bot` 配置段的自动任务不属于任何 Bot，不会出现在这里。
 */
export function projectPersonalBotRoutines(
  tasks: ReadonlyArray<{
    id: string;
    title?: string;
    content?: string;
    enabled?: boolean;
    device_id?: string;
    personal_bot?: {
      agentId: string;
      timezone: string;
      missed_run_policy?: string;
      background_confirmed?: boolean;
    };
    schedule?: { type?: string };
    last_run_at?: string;
  }>,
  agentId: string,
  context: PersonalBotRoutineProjectionContext = {},
): PersonalBotRoutineSummary[] {
  if (!safeId(agentId)) return [];
  return tasks
    .filter((task) => task.personal_bot && task.personal_bot.agentId === agentId)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((task) => ({
      routineId: task.id,
      title: (task.title && task.title.trim()) || (task.content || '').trim().slice(0, 60) || task.id,
      enabled: task.enabled !== false,
      timezone: task.personal_bot!.timezone,
      missedRunPolicy: task.personal_bot!.missed_run_policy === 'run_once' || task.personal_bot!.missed_run_policy === 'ask'
        ? task.personal_bot!.missed_run_policy
        : 'skip',
      backgroundConfirmed: task.personal_bot!.background_confirmed === true,
      scheduleType: task.schedule?.type || '',
      ...(task.last_run_at ? { lastRunAt: task.last_run_at } : {}),
      // 设备或时区变了就不再按原计划跑；这里只如实标出原因，暂停/重绑仍由用户确认。
      ...(pauseReasonOf(task, context) ? { pausedReason: pauseReasonOf(task, context)! } : {}),
    }));
}

function pauseReasonOf(
  task: { device_id?: string; personal_bot?: { timezone: string } },
  context: PersonalBotRoutineProjectionContext,
): 'device_changed' | 'timezone_changed' | undefined {
  if (task.device_id && context.currentDeviceId && task.device_id !== context.currentDeviceId) {
    return 'device_changed';
  }
  const bound = task.personal_bot?.timezone || '';
  if (bound && context.currentTimezone && bound !== context.currentTimezone) return 'timezone_changed';
  return undefined;
}

/** 某个 Bot 的例程（读既有自动任务记录，不另建存储）。 */
export async function listPersonalBotRoutines(
  userId: string,
  agentId: unknown,
): Promise<PersonalBotRoutineSummary[]> {
  const agent = await resolvePersonalBotAgent(userId, agentId);
  const { listTasks, getCurrentDevice } = await import('./auto_tasks');
  const tasks = await listTasks(userId);
  return projectPersonalBotRoutines(tasks as never, agent.agent_id, {
    ...(getCurrentDevice().id ? { currentDeviceId: getCurrentDevice().id } : {}),
    ...(() => {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
      return tz ? { currentTimezone: tz } : {};
    })(),
  });
}

/** 某个 Bot 的会话历史，按最近活动倒序。 */
export async function listPersonalBotSessions(
  userId: string,
  agentId: unknown,
  limit = 20,
): Promise<PersonalBotSessionSummary[]> {
  const agent = await resolvePersonalBotAgent(userId, agentId);
  const rows = await listPersonalBotConversations(userId, agent.agent_id, limit);
  return rows.map(sessionSummary);
}

/** 把会话楼层交给 Bot：首轮消息据此进入"隐含楼层 → 原生 Runtime"链路。 */
async function _assignFloor(userId: string, cid: string, agentId: string): Promise<void> {
  try {
    const { setActiveRecipient } = await import('./group_chat/state');
    await setActiveRecipient(userId, cid, agentId);
  } catch (error) {
    log.warn('personal bot floor assignment failed', {
      cid,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * 从智能体入口打开个人 Bot 工作台。
 *
 * - `latest`：最近会话（按 updated_at 倒序，同刻按会话 ID 稳定排序），
 *   没有则在同一 Bot 的串行区里创建一个；并发两次只得到一个 CID。
 * - `new`：总是新建一条独立记录的会话。
 *
 * 打开本身不产生模型请求，也不写消息。
 */
export async function openPersonalBotConversation(
  userId: string,
  input: OpenPersonalBotConversationInput = {},
): Promise<OpenPersonalBotConversationResult> {
  const mode: PersonalBotOpenMode = input.mode === 'new' ? 'new' : 'latest';
  if (input.mode !== undefined && input.mode !== 'latest' && input.mode !== 'new') {
    throw new PersonalBotError('unsupported personal bot open mode', 'invalid_mode');
  }
  const agent = await resolvePersonalBotAgent(userId, input.agentId);
  const bot = projection(agent);
  if (mode === 'new') {
    const conversation = await createConversation(userId, {
      agentId: agent.agent_id,
      personalBotAgentId: agent.agent_id,
    });
    await _assignFloor(userId, conversation.conversation_id, agent.agent_id);
    log.info(`opened personal bot conversation user=${userId} agent=${agent.agent_id} cid=${conversation.conversation_id} mode=new`);
    return { bot, conversation_id: conversation.conversation_id, created: true };
  }
  const { conversation, created } = await ensurePersonalBotConversation(userId, agent.agent_id);
  await _assignFloor(userId, conversation.conversation_id, agent.agent_id);
  log.info(`opened personal bot conversation user=${userId} agent=${agent.agent_id} cid=${conversation.conversation_id} mode=latest created=${created}`);
  return { bot, conversation_id: conversation.conversation_id, created };
}

/** 会话是否属于某个个人 Bot（供派发前与任务投影校验归属）。 */
export async function conversationBelongsToPersonalBot(
  conversation: Conversation | null | undefined,
  agentId: string,
): Promise<boolean> {
  return !!conversation
    && !!safeId(agentId)
    && conversation.personal_bot_agent_id === agentId;
}

/**
 * 一条会话的个人 Bot 绑定（工作台面板据此决定是否显示）。
 *
 * Bot 已被删除或不再可读时仍返回 `agentId`——会话归属不会因为 Bot 消失而
 * 变成普通会话；此时 `bot` 为 null，界面按"Bot 不可用"处理。
 */
export async function getPersonalBotBinding(
  userId: string,
  cid: string,
): Promise<{ agentId: string; bot: PersonalBotSummary | null } | null> {
  if (!safeId(cid)) return null;
  const conversation = await getConversation(userId, cid);
  const agentId = conversation?.personal_bot_agent_id;
  if (!agentId || !safeId(agentId)) return null;
  let bot: PersonalBotSummary | null = null;
  try {
    bot = projection(await resolvePersonalBotAgent(userId, agentId));
  } catch (error) {
    log.warn('personal bot binding resolves without a bot', {
      agent_id: agentId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return { agentId, bot };
}

/**
 * 派发前的个人 Bot 归属解析（供 `group_chat/index.ts::send` 调用）。
 *
 * 返回非 null 表示这条会话属于某个 Bot。调用方的语义是：
 * - 收件人只能是这个 Bot，别的一律拒绝（不静默改派）；
 * - 不要附加结构化单接收者路由（`userRoute` / `forceTo`），也不要解析
 *   `implicitActiveRecipient`——首轮必须走"隐含楼层 → 原生 Runtime"的既有
 *   受理链路，否则首轮会落到 Group Chat 执行器并生成 group-chat 投影任务，
 *   之后每一轮都被所有者原则留在那里。
 *
 * 楼层（`active_recipient`）在这里顺手校正：打开工作台时已写入，缺失或
 * 被改走时按绑定恢复一次。
 */
export async function resolvePersonalBotSendRoute(
  userId: string,
  cid: string,
): Promise<{ agentId: string } | null> {
  if (!safeId(cid)) return null;
  const conversation = await getConversation(userId, cid);
  const agentId = conversation?.personal_bot_agent_id;
  if (!agentId || !safeId(agentId)) return null;
  try {
    const { readState, setActiveRecipient } = await import('./group_chat/state');
    const state = await readState(userId, cid);
    if (state.active_recipient !== agentId) {
      await setActiveRecipient(userId, cid, agentId);
      log.info(`restored personal bot floor user=${userId} cid=${cid} agent=${agentId}`);
    }
  } catch (error) {
    log.warn('personal bot floor restore failed', {
      cid,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return { agentId };
}
