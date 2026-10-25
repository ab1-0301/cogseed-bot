/**
 * A2A 接待运行（AC-04/05/16/18）—— 把一条入站问题交给接收方的助理，并把回答送回去。
 *
 * 与 `reception-service.ts` 的分工：那边只决定「要不要问本人、会话该是什么状态」，
 * 这边只做已经决定要做的事：在**已有会话**里跑一次普通助理回合，然后把最终回答经
 * relay 发回发起方。两者分开是为了让「首问需确认」这条规则可以被单独验证。
 *
 * 三条边界，都是硬要求而不是提示词：
 * - 只有 `role=receiver` 且 `state=active` 的会话能跑（D-04/D-11）——没有本人接受过
 *   这次接访，助理就不回答，对端也就永远收不到「自动」的回音（AC-16）；
 * - 回复走 group-chat bus 的普通入站路径（对端作为自己的 actor 说话），不新建派发
 *   通道；接待工具策略由会话 marker 在运行侧自动收口（L2），这里不再重复裁剪；
 * - 一条 relay 消息只回答一次：先落台账再跑，重复投递/重复点确认都是空操作。
 *
 * 运行失败或超时必须给对端一个答案（哪怕内容是「暂时答不上」）：relay 投递即删，
 * 让它无限等等于把提问人挂死。
 */

import { createLogger } from '../../logger';
import { createHash } from 'node:crypto';
import { readJson, safeId, writeJson, nowIso } from '../../storage';
import { userA2AReceptionLedgerFile } from '../../paths';
import { fileEditLock } from '../../util/locks';
import { t } from '../../i18n';
import { getConversation, listConversations, updateConversationAtomic } from '../chats';
import { getCachedContact } from '../contacts/store';
import { isInboundMarker, parseA2AConversationMarker, type A2AConversationMarker } from './conversation-marker';
import { isReceptionRun } from './reception-scope';
import { sendRelayMessage, type RelayMessage } from './relay-client';
import { normalizeA2AQuestionText } from './outbound-intent';

const log = createLogger('a2a-reception');

/** 一次接待运行的等待上限。超过就回一句「暂时答不上」，不让对端空等。 */
export const A2A_RECEPTION_TIMEOUT_MS = 3 * 60 * 1000;
/** 台账保留条数：只用来挡住重复投递，不需要长期历史。 */
export const A2A_RECEPTION_LEDGER_LIMIT = 200;

/** 本模块只认的保留 actor id（与 group_chat/state 一致，避免静态依赖）。 */
const COMMANDER_ACTOR_ID = 'commander';
const USER_ACTOR_ID = 'user';

function receptionMessageId(messageId: string): string {
  return `a2a-in-${createHash('sha256').update(messageId, 'utf8').digest('hex').slice(0, 20)}`;
}

export interface ReceptionQuestion {
  messageId: string;
  fromAccount: string;
  conversationId: string;
  text: string;
  /** 对端显示名（Hub 联表带回）；缺失时用账号兜底。 */
  fromName?: string;
}

export type ReceptionRunStatus = 'answered' | 'failed' | 'not_active' | 'duplicate' | 'skipped';

export interface ReceptionRunResult {
  status: ReceptionRunStatus;
  /** 实际发给对端的正文（失败时是失败说明）。 */
  text?: string;
  error?: string;
}

/** 只描述本模块用到的那部分 bus 事件（GroupEvent 的 message 分支）。 */
export interface ReceptionBusEvent {
  type: string;
  turn_end?: boolean;
  msg?: { from?: string; to?: unknown; text?: string };
}

export interface ReceptionEnqueueInput {
  uid: string;
  cid: string;
  fromActorId: string;
  /** 气泡上显示的对端原话。 */
  text: string;
  /** 模型看到的那一份（原话 + 接待口径 + 本人私下指示）。 */
  model_text?: string;
  forceTo: string[];
  skipKstarRouting: boolean;
  externalInbound: boolean;
  messageId?: string;
}

/** 运行侧依赖；缺省走真实 bus / relay，测试注入替身。 */
export interface ReceptionRunDeps {
  enqueue?: (input: ReceptionEnqueueInput) => Promise<unknown>;
  subscribe?: (userId: string, conversationId: string, listener: (ev: ReceptionBusEvent) => void) => Promise<() => void>;
  addMember?: (userId: string, conversationId: string, actor: { kind: 'agent'; id: string; name: string }) => Promise<unknown>;
  send?: (input: { to: string; conversationId: string; kind: RelayMessage['kind']; text: string }) => Promise<{ messageId: string } | null>;
  timeoutMs?: number;
  recovery?: boolean;
  afterStage?: (stage: 'reserved' | 'enqueued') => Promise<void>;
}

async function defaultEnqueue(input: ReceptionEnqueueInput): Promise<unknown> {
  const bus = await import('../group_chat/bus');
  return bus.enqueue(input as never);
}

async function defaultSubscribe(
  userId: string,
  conversationId: string,
  listener: (ev: ReceptionBusEvent) => void,
): Promise<() => void> {
  const bus = await import('../group_chat/bus');
  return bus.subscribe(userId, conversationId, listener as never);
}

async function defaultAddMember(
  userId: string,
  conversationId: string,
  actor: { kind: 'agent'; id: string; name: string },
): Promise<unknown> {
  const state = await import('../group_chat/state');
  return state.addMember(userId, conversationId, actor);
}

/** 对端在本会话里的 actor id：前缀 + 白名单字符，稳定且不会撞保留 id。 */
export function a2aPeerActorId(accountId: string): string {
  const sanitized = String(accountId || '')
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return `a2a_${sanitized || 'peer'}`;
}

/**
 * 回复正文 → 可跨方的纯文本。
 *
 * 会话消息里允许出现 HTML（气泡渲染用），但 relay 只传文字：把标签与常见实体
 * 折回文本，避免对端看到 `<span style=…>`。KStar 自评块是宿主内部信号，整段丢弃。
 */
export async function toRelayPlainText(raw: unknown): Promise<string> {
  let text = typeof raw === 'string' ? raw : '';
  if (!text) return '';
  // 宿主内部标记不能出现在对端看到的文字里：agent-result 是运行结果统计、plan-interaction
  // 是协作编排、agent-input-form 是给本人填的表单。复用 router 的实现，避免两处口径分叉。
  try {
    const router = await import('../group_chat/router');
    text = router.extractActorResultFromFinal(text).cleanText;
    text = router.extractPlanInteractionFromFinal(text).cleanText;
  } catch { /* 提取器不可用时退回纯标签剥离 */ }
  text = text.replace(/<agent-input-form\b[^>]*\/>/gi, '');
  text = text.replace(/<agent-input-form\b[^>]*>[\s\S]*?<\/agent-input-form>/gi, '');
  text = text.replace(/<kstar-review>[\s\S]*?<\/kstar-review>/gi, '');
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<\/(p|div|li|h[1-6])>/gi, '\n');
  text = text.replace(/<[^>]+>/g, '');
  text = text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, '&');
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

const ANSWER_FAILED_KEY = 'a2a.reception.answer_failed';
const ANSWER_FAILED_FALLBACK = '这件事暂时没能回答，稍后再问我一次。';

/** 失败时也要给对端一句话（relay 投递即删，不能让人无限等）。 */
export function receptionFailureText(): string {
  const text = t(ANSWER_FAILED_KEY);
  return text && text !== ANSWER_FAILED_KEY ? text : ANSWER_FAILED_FALLBACK;
}

// ── 台账：一条 relay 消息只回答一次 ────────────────────────────────────────

interface ReceptionLedgerEntry {
  messageId: string;
  conversationId: string;
  peerUserId: string;
  status: 'pending' | 'running' | 'answered' | 'failed';
  at: string;
  /** 只在 status='pending' 时出现：等本人确认时的问题原文（重启后恢复收件箱用）。 */
  text?: string;
  peerName?: string;
}

interface ReceptionLedgerFile { version: 1; entries: ReceptionLedgerEntry[] }

const LEDGER_VERSION = 1 as const;

function assertUserId(userId: string): string {
  if (!userId || !safeId(userId)) throw new Error('invalid user id');
  return userId;
}

async function readLedger(userId: string): Promise<ReceptionLedgerFile> {
  const raw = await readJson<ReceptionLedgerFile>(userA2AReceptionLedgerFile(assertUserId(userId)));
  const entries = Array.isArray(raw?.entries) ? raw.entries : [];
  return {
    version: LEDGER_VERSION,
    entries: entries.filter((row) => row && typeof row.messageId === 'string'),
  };
}

/** 记下「等本人确认」的来访原文；同一会话只留最新一条。 */
export async function rememberPendingReception(
  userId: string,
  input: {
    conversationId: string;
    messageId: string;
    peerUserId: string;
    peerName?: string;
    text: string;
  },
): Promise<void> {
  const text = normalizeA2AQuestionText(input.text);
  if (!text) return;
  await updateConversationAtomic(userId, input.conversationId, (current) => {
    const marker = parseA2AConversationMarker(current.a2a);
    if (!marker || !isInboundMarker(marker) || marker.state !== 'waiting'
      || marker.peer_user_id !== input.peerUserId) return null;
    return {
      a2a_pending_reception: {
        conversationId: input.conversationId,
        messageId: input.messageId,
        peerUserId: input.peerUserId,
        ...(input.peerName ? { peerName: input.peerName } : {}),
        text,
        receivedAt: nowIso(),
        state: 'pending',
      },
    };
  });
  // Compatibility callers may try to remember a payload after the decision
  // moved on. The atomic marker check keeps that a harmless no-op.
}

/** 待确认的来访（本地台账里的 pending 条目）。 */
export async function readPendingReceptions(
  userId: string,
): Promise<Array<{
  conversationId: string;
  messageId: string;
  peerUserId: string;
  peerName?: string;
  text: string;
  at: string;
}>> {
  const pending = [];
  for (const conversation of await listConversations(userId)) {
    const marker = parseA2AConversationMarker(conversation.a2a);
    const entry = conversation.a2a_pending_reception;
    if (!marker || !isInboundMarker(marker) || marker.state !== 'waiting' || !entry
      || entry.state !== 'pending'
      || entry.conversationId !== conversation.conversation_id
      || entry.peerUserId !== marker.peer_user_id) continue;
    pending.push({
      conversationId: entry.conversationId,
      messageId: entry.messageId,
      peerUserId: entry.peerUserId,
      ...(entry.peerName ? { peerName: entry.peerName } : {}),
      text: entry.text,
      at: entry.receivedAt,
    });
  }
  return pending;
}

export async function recoverClaimedReceptions(
  userId: string,
  deps: {
    run?: (userId: string, question: ReceptionQuestion) => Promise<ReceptionRunResult>;
    setCodingProjectDir?: (userId: string, cid: string, workspace: string) => Promise<void>;
  } = {},
): Promise<{ scheduled: number }> {
  const run = deps.run ?? ((uid: string, question: ReceptionQuestion) => runReception(uid, question, { recovery: true }));
  let scheduled = 0;
  for (const conversation of await listConversations(userId)) {
    const marker = parseA2AConversationMarker(conversation.a2a);
    const pending = conversation.a2a_pending_reception;
    if (!marker || !isReceptionRun(marker) || !pending
      || (pending.state !== 'claimed' && pending.state !== 'running')
      || pending.peerUserId !== marker.peer_user_id) continue;
    if (!(await getCachedContact(userId, marker.peer_user_id))) continue;
    if (marker.workspace) {
      if (deps.setCodingProjectDir) await deps.setCodingProjectDir(userId, pending.conversationId, marker.workspace);
      else {
        const { setCodingProjectDir } = await import('../group_chat/state');
        await setCodingProjectDir(userId, pending.conversationId, marker.workspace, { explicit: true });
      }
    }
    scheduled += 1;
    await run(userId, {
      messageId: pending.messageId,
      conversationId: pending.conversationId,
      fromAccount: pending.peerUserId,
      ...(pending.peerName ? { fromName: pending.peerName } : {}),
      text: pending.text,
    });
  }
  return { scheduled };
}

/** 占用一条消息；已经在台账里则返回 false（幂等键就在这里兑现）。 */
async function reserveReception(
  userId: string,
  question: ReceptionQuestion,
  recovery = false,
): Promise<boolean> {
  const file = userA2AReceptionLedgerFile(assertUserId(userId));
  return fileEditLock(file).runExclusive(async () => {
    const ledger = await readLedger(userId);
    // pending 条目只是「等确认」的占位（messageId 与恢复出来的收件箱行同形），
    // 不能算作已处理——否则重启后确认会被自己判成 duplicate。
    const existing = ledger.entries.find((row) => row.messageId === question.messageId);
    if (existing && existing.status !== 'pending' && !(recovery && existing.status === 'running')) return false;
    // 开跑了就不再是「等确认」：pending 条目随本次占用一起清掉。
    const next = [...ledger.entries.filter((row) => !(row.status === 'pending' && row.conversationId === question.conversationId)), {
      messageId: question.messageId,
      conversationId: question.conversationId,
      peerUserId: question.fromAccount,
      status: 'running' as const,
      at: nowIso(),
      text: question.text,
      ...(question.fromName ? { peerName: question.fromName.slice(0, 200) } : {}),
    }];
    await writeJson(file, { version: LEDGER_VERSION, entries: next.slice(-A2A_RECEPTION_LEDGER_LIMIT) });
    return true;
  });
}

/** 写回结果（覆盖同一 messageId 的 running 占位）。 */
async function recordReceptionResult(
  userId: string,
  question: { messageId: string; conversationId: string; fromAccount: string },
  status: 'answered' | 'failed',
): Promise<void> {
  const file = userA2AReceptionLedgerFile(assertUserId(userId));
  await fileEditLock(file).runExclusive(async () => {
    const ledger = await readLedger(userId);
    const entry: ReceptionLedgerEntry = {
      messageId: question.messageId,
      conversationId: question.conversationId,
      peerUserId: question.fromAccount,
      status,
      at: nowIso(),
    };
    const next = ledger.entries.filter((row) => row.messageId !== question.messageId);
    next.push(entry);
    await writeJson(file, { version: LEDGER_VERSION, entries: next.slice(-A2A_RECEPTION_LEDGER_LIMIT) });
  });
  await updateConversationAtomic(userId, question.conversationId, (current) => {
    const pending = current.a2a_pending_reception;
    if (!pending || pending.messageId !== question.messageId) return null;
    return { a2a_pending_reception: undefined };
  });
}

// ── 运行 ────────────────────────────────────────────────────────────────

/** 读会话的 A2A marker；读不到/不是接访会话都返回 null。 */
async function readReceptionMarker(userId: string, conversationId: string): Promise<A2AConversationMarker | null> {
  const conversation = await getConversation(userId, conversationId).catch(() => null);
  const marker = parseA2AConversationMarker(conversation?.a2a);
  return marker && isReceptionRun(marker) ? marker : null;
}

/**
 * 等这次接待运行的收尾回答。
 *
 * 只收「说给本人」的 end-of-turn（`to` 含 user）：commander→agent 的过程汇报也是
 * end-of-turn，但它不是给对端的答案。订阅先于入队完成，快回答不会漏。
 */
async function waitForAnswer(
  subscribe: (listener: (ev: ReceptionBusEvent) => void) => Promise<() => void>,
  excludedActors: Set<string>,
  timeoutMs: number,
): Promise<{ promise: Promise<string | null>; cancel: () => void }> {
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let unsubscribe: (() => void) | null = null;
  let resolveFn: (value: string | null) => void = () => {};

  const finish = (value: string | null) => {
    if (settled) return;
    settled = true;
    if (timer) clearTimeout(timer);
    timer = null;
    unsubscribe?.();
    unsubscribe = null;
    resolveFn(value);
  };

  const promise = new Promise<string | null>((resolve) => {
    resolveFn = resolve;
  });

  unsubscribe = await subscribe((ev) => {
    if (settled) return;
    if (!ev || ev.type !== 'message' || ev.turn_end !== true || !ev.msg) return;
    const from = String(ev.msg.from || '');
    if (!from || excludedActors.has(from)) return;
    const to = Array.isArray(ev.msg.to) ? ev.msg.to.map((row) => String(row)) : [];
    if (!to.includes(USER_ACTOR_ID)) return;
    finish(typeof ev.msg.text === 'string' ? ev.msg.text : '');
  });
  timer = setTimeout(() => finish(null), Math.max(1, timeoutMs));

  return { promise, cancel: () => finish(null) };
}

/**
 * 这次运行模型该看到的消息正文（对端原话 + 接待口径）。
 *
 * `model_text` 是 bus 既有的「模型视角」字段：气泡上仍是对方的原话，模型看到的
 * 是同一句前面多了接待规则与本人的私下指示（D-21/FR-32）。规则放提示词文件里，
 * 只有易变的那部分（范围、对面是谁）在运行期拼进去。
 */
export async function buildReceptionModelText(input: {
  userId: string;
  conversationId: string;
  peerName: string;
  question: string;
  workspace?: string;
}): Promise<string> {
  const parts: string[] = [];
  try {
    const { prompts } = await import('../../prompts/loader');
    const scope = [
      `- Visitor display name: ${input.peerName}`,
      input.workspace
        ? `- Read root (the only directory you may read): ${input.workspace}`
        : '- No directory was granted for this visit; answer from general knowledge and the user\'s own instructions only.',
      // 写/执行可以发生，但每一次都由宿主自动弹审批给接收方本人；技能脚本/连接器/网络仍不可用。
      '- Writing a file or running a command is allowed inside the scope once the user approves it; the runtime asks them automatically for each action, so attempt it directly instead of asking anyone in chat.',
      input.workspace
        ? '- Writes may only target files under the read root above.'
        : '- No directory was granted, so writes are not available for this visit.',
      '- Skill scripts, connectors and network access are unavailable in this run.',
    ].join('\n');
    const guide = prompts.load('a2a_reception', { reception_scope: scope }).trim();
    if (guide) parts.push(guide);
  } catch (error) {
    log.warn('reception prompt unavailable', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  // 接收方本人在会话里写下的私下指示：只对他自己的助理可见，绝不能发给对端。
  try {
    const { loadInstructionContext } = await import('./instructions');
    const instructions = await loadInstructionContext(input.userId, input.conversationId);
    if (instructions?.content) parts.push(instructions.content);
  } catch (error) {
    log.warn('reception instructions unavailable', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  parts.push(`<a2a-visitor-message>\n${input.question}\n</a2a-visitor-message>`);
  return parts.join('\n\n');
}

/**
 * 这次接待由谁回答。
 *
 * 本人可以在确认接待时指定一个助理（FR-22），但只有**内进程** Agent 可以接访：
 * 外接 CLI / 网关运行不经过 L2 工具策略，让它们接访等于绕过接待隔离（§15）。
 * 任何一环对不上都回落 Commander —— 宁可换人回答，也不要让一次来访无人应答。
 */
export async function resolveReceptionAssistant(userId: string, requested?: string | null): Promise<string> {
  const id = String(requested || '').trim();
  if (!id || id === COMMANDER_ACTOR_ID) return COMMANDER_ACTOR_ID;
  try {
    const { isAgentEnabled } = await import('../component_enabled');
    if (!isAgentEnabled(userId, id)) return COMMANDER_ACTOR_ID;
    const agents = await import('../agents');
    const agent = await agents.getAgentForChatDispatch(userId, id);
    if (!agent) return COMMANDER_ACTOR_ID;
    const kind = (agent.runtime as { kind?: string } | undefined)?.kind;
    if (kind === 'cli' || kind === 'p3394-gateway') return COMMANDER_ACTOR_ID;
    return id;
  } catch (error) {
    log.warn('reception assistant resolution failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    return COMMANDER_ACTOR_ID;
  }
}

/**
 * 跑一次接待：对端的问题以对端自己的身份进入会话，助理的收尾回答被捕获后发回。
 *
 * 返回 `not_active` 而不是抛错，是因为调用方（IPC）要在「还没接受接访」时安静地
 * 什么都不做；真正的失败（超时/relay 发不出去）才记为 `failed`。
 */
export async function runReception(
  userId: string,
  question: ReceptionQuestion,
  deps: ReceptionRunDeps = {},
): Promise<ReceptionRunResult> {
  const cid = String(question.conversationId || '').trim();
  const messageId = String(question.messageId || '').trim();
  const peerUserId = String(question.fromAccount || '').trim();
  const text = normalizeA2AQuestionText(question.text);
  if (!safeId(cid) || !messageId || !peerUserId || !text) {
    return { status: 'skipped', error: 'invalid question' };
  }

  const marker = await readReceptionMarker(userId, cid);
  if (!marker || marker.peer_user_id !== peerUserId || !(await getCachedContact(userId, peerUserId))) {
    // 未经本人接受的来访不回答（D-04/AC-16）。
    return { status: 'not_active' };
  }

  const normalized = { messageId, conversationId: cid, fromAccount: peerUserId };
  if (!(await reserveReception(userId, { ...question, messageId, conversationId: cid, fromAccount: peerUserId }, deps.recovery))) {
    return { status: 'duplicate' };
  }
  await updateConversationAtomic(userId, cid, (current) => {
    const pending = current.a2a_pending_reception;
    if (!pending || pending.messageId !== messageId) return null;
    return { a2a_pending_reception: { ...pending, state: 'running' } };
  });
  await deps.afterStage?.('reserved');

  const enqueue = deps.enqueue ?? defaultEnqueue;
  const addMember = deps.addMember ?? defaultAddMember;
  const send = deps.send ?? sendRelayMessage;
  const subscribe = deps.subscribe ?? defaultSubscribe;
  const peerName = String(question.fromName || '').trim() || peerUserId;
  const peerActorId = a2aPeerActorId(peerUserId);

  // 对端以自己身份出现在会话里：气泡显示对方名字，而不是「我」说的。
  try {
    await addMember(userId, cid, { kind: 'agent', id: peerActorId, name: peerName });
  } catch (error) {
    log.warn('reception peer actor registration failed', {
      cid,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  // 接访的是本人指定的助理（内进程 Agent），没有就用 Commander。
  const recipientId = await resolveReceptionAssistant(userId, marker.assistant_agent_id);

  let answer: string | null = null;
  let waiter: { promise: Promise<string | null>; cancel: () => void } | null = null;
  try {
    waiter = await waitForAnswer(
      (listener) => subscribe(userId, cid, listener),
      // 对端自己的话和本人的话都不是「助理的回答」。
      new Set([peerActorId, USER_ACTOR_ID]),
      deps.timeoutMs ?? A2A_RECEPTION_TIMEOUT_MS,
    );
    // 这次来访的授权目录：marker 上有就用它；没有（早期确认时「默认工作区」
    // 被当成空值）就退回会话自己的工作区——否则提示词会写「没有可用目录」，
    // 助理只能一直回「没有给我可查看的文件夹权限」。
    let scopeDir = marker.workspace;
    if (!scopeDir) {
      const { getConversationWorkspacePath } = await import('../group_chat/conv_workspace');
      scopeDir = await getConversationWorkspacePath(userId, cid).catch(() => '');
      if (scopeDir) {
        let scopeAuthorized = false;
        await updateConversationAtomic(userId, cid, async (current) => {
          const currentMarker = parseA2AConversationMarker(current.a2a);
          if (!currentMarker || !isReceptionRun(currentMarker)
            || currentMarker.peer_user_id !== peerUserId) return null;
          if (!(await getCachedContact(userId, peerUserId))) return null;
          scopeAuthorized = true;
          return { a2a: { ...currentMarker, workspace: scopeDir } };
        }).catch(() => {});
        if (!scopeAuthorized) {
          waiter.cancel();
          await recordReceptionResult(userId, normalized, 'failed');
          return { status: 'not_active', error: 'contact unavailable' };
        }
      }
    }
    const modelText = await buildReceptionModelText({
      userId,
      conversationId: cid,
      peerName,
      question: text,
      ...(scopeDir ? { workspace: scopeDir } : {}),
    });
    await enqueue({
      uid: userId,
      cid,
      fromActorId: peerActorId,
      // 气泡显示对端原话；模型看到同一句 + 接待口径（D-21/FR-32）。
      text,
      model_text: modelText,
      // 派给选定的内进程助理；外接运行已在 resolveReceptionAssistant 里挡掉。
      forceTo: [recipientId],
      skipKstarRouting: true,
      externalInbound: true,
      messageId: receptionMessageId(messageId),
    });
    await deps.afterStage?.('enqueued');
    answer = await toRelayPlainText(await waiter.promise);
  } catch (error) {
    log.warn('reception run failed', {
      cid,
      error: error instanceof Error ? error.message : String(error),
    });
  } finally {
    waiter?.cancel();
  }

  const ok = !!answer;
  const outbound = answer || receptionFailureText();
  let authorized = false;
  let sent: { messageId: string } | null = null;
  try {
    await updateConversationAtomic(userId, cid, async (current) => {
      const currentMarker = parseA2AConversationMarker(current.a2a);
      if (!currentMarker || !isReceptionRun(currentMarker)
        || currentMarker.peer_user_id !== peerUserId) return null;
      if (!(await getCachedContact(userId, peerUserId))) return null;
      authorized = true;
      sent = await send({ to: peerUserId, conversationId: cid, kind: 'answer', text: outbound });
      return null;
    });
  } catch (error) {
    log.warn('reception answer relay failed', {
      cid,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  await recordReceptionResult(userId, normalized, ok && sent ? 'answered' : 'failed');
  if (!authorized) return { status: 'not_active', error: 'contact unavailable' };
  if (!sent) return { status: 'failed', text: outbound, error: 'relay unavailable' };
  return ok ? { status: 'answered', text: outbound } : { status: 'failed', text: outbound, error: 'no answer' };
}
