/**
 * 个人 Bot 的规则引用（P0-A5）。
 *
 * 「用户确认一条工作规则，同一 Bot 的新会话能够引用它」——正文和版本始终
 * 只存在于既有 Recall 资产记录里；Bot 侧只保存一层**更窄的引用**：
 *
 *   { botAgentId, assetId, assetVersion, purpose, sourceTaskId }
 *
 * 这样做的三个理由：
 * - 版本只有一个来源。这里存的是"确认时看到的那一版"，不是副本；资产升级后
 *   版本对不上就停止复用，必须再确认一次。
 * - 授权只能收紧。引用先按 Bot 与用途收窄，再与 Recall 自己的权限求交；
 *   任一环节不通过就不注入。
 * - 没有实际注入就没有"规则已复用"。注入回执由既有 Recall 注入点记录，
 *   本模块不另造凭证。
 *
 * 存储：`<uid>/cloud/personal_bot/rules/<agentId>.json`（可同步的用户私有
 * 状态）。删除/撤销用 tombstone 表达，不做物理删除。
 */

import { nowIso, readJson, safeId, writeJson } from '../storage';
import { fileEditLock } from '../util/locks';
import { userPersonalBotRulesFile } from '../paths';
import { createLogger } from '../logger';
import { PersonalBotError, resolvePersonalBotAgent } from './personal_bot';

const log = createLogger('personal_bot_rules');

/** 一个 Bot 最多保留的规则引用数；超过时拒绝新增而不是静默淘汰。 */
export const MAX_PERSONAL_BOT_RULES = 20;
const MAX_PURPOSE_CHARS = 200;

export interface PersonalBotRule {
  /** 确定性的引用 ID，由 (sourceTaskId, assetId) 派生，重复确认不会产生两条。 */
  ruleId: string;
  assetId: string;
  /** 用户确认时看到的资产版本。资产升级后不再匹配，需要重新确认。 */
  assetVersion: string;
  /** 适用范围：这条规则用于这个 Bot 的哪类任务。 */
  purpose: string;
  /** 产生这条规则的来源任务，便于回查证据。 */
  sourceTaskId?: string;
  confirmedAt: string;
  revokedAt?: string;
}

interface PersonalBotRulesFile {
  version: 1;
  agentId: string;
  rules: PersonalBotRule[];
}

export interface ConfirmPersonalBotRuleInput {
  agentId?: unknown;
  assetId?: unknown;
  assetVersion?: unknown;
  purpose?: unknown;
  sourceTaskId?: unknown;
}

function boundedText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/** 引用 ID 可以被重新推导：同一任务、同一资产只会有一条引用。 */
export function personalBotRuleId(sourceTaskId: string, assetId: string): string {
  const task = safeId(sourceTaskId) ? sourceTaskId : 'no-task';
  return `pbrule_${task}_${assetId}`.slice(0, 160);
}

async function readRulesFile(userId: string, agentId: string): Promise<PersonalBotRulesFile> {
  const file = userPersonalBotRulesFile(userId, agentId);
  const raw = await readJson(file).catch(() => null) as Partial<PersonalBotRulesFile> | null;
  const rules = Array.isArray(raw?.rules) ? raw!.rules.filter((rule): rule is PersonalBotRule => (
    !!rule
    && typeof rule.ruleId === 'string'
    && safeId(rule.assetId || '')
    && typeof rule.assetVersion === 'string'
  )) : [];
  return { version: 1, agentId, rules };
}

async function writeRulesFile(userId: string, file: PersonalBotRulesFile): Promise<void> {
  await writeJson(userPersonalBotRulesFile(userId, file.agentId), file);
}

/** 会话属于哪个个人 Bot（供运行时装配判定）。普通会话返回空串。 */
export async function personalBotAgentIdForConversation(
  userId: string,
  cid: string,
): Promise<string> {
  if (!safeId(cid)) return '';
  try {
    const { getConversation } = await import('./chats');
    const conversation = await getConversation(userId, cid);
    const agentId = conversation?.personal_bot_agent_id;
    return agentId && safeId(agentId) ? agentId : '';
  } catch (error) {
    log.warn('personal bot conversation lookup failed', {
      cid,
      error: error instanceof Error ? error.message : String(error),
    });
    return '';
  }
}

/** 一个 Bot 的所有规则引用（含已撤销，界面据此展示"撤销过什么"）。 */
export async function listPersonalBotRules(
  userId: string,
  agentId: unknown,
): Promise<PersonalBotRule[]> {
  const agent = await resolvePersonalBotAgent(userId, agentId);
  const { rules } = await readRulesFile(userId, agent.agent_id);
  return rules.slice().sort((a, b) => (a.confirmedAt < b.confirmedAt ? 1 : -1));
}

/**
 * 用户确认一条规则用于这个 Bot 的同类任务。
 *
 * 版本由调用方给出（来自用户实际看到的资产版本）；这里再用既有 Recall
 * 派发路径核一次"当前能不能注入、当前是哪一版"，两者不一致就拒绝——
 * 既不能把用户没看过的版本记成已确认，也不能把不可注入的资产记成已确认。
 */
export async function confirmPersonalBotRule(
  userId: string,
  input: ConfirmPersonalBotRuleInput,
): Promise<PersonalBotRule> {
  const agent = await resolvePersonalBotAgent(userId, input.agentId);
  const assetId = boundedText(input.assetId, 160);
  if (!safeId(assetId)) throw new PersonalBotError('invalid rule asset id', 'invalid_asset_id');
  const assetVersion = boundedText(input.assetVersion, 60);
  if (!assetVersion) throw new PersonalBotError('missing rule asset version', 'invalid_rule');
  const purpose = boundedText(input.purpose, MAX_PURPOSE_CHARS);
  if (!purpose) throw new PersonalBotError('missing rule purpose', 'invalid_rule');
  const sourceTaskId = boundedText(input.sourceTaskId, 160);

  const { buildDispatchedAssetsPromptBlock } = await import('./recall/prompt-injection');
  const resolved = await buildDispatchedAssetsPromptBlock(userId, [assetId], {});
  const live = resolved.assets.find((asset) => asset.id === assetId);
  if (!live) throw new PersonalBotError('rule asset is not injectable', 'rule_asset_unavailable');
  if (live.version !== assetVersion) {
    throw new PersonalBotError('rule asset version changed', 'rule_version_changed');
  }

  const rule: PersonalBotRule = {
    ruleId: personalBotRuleId(sourceTaskId, assetId),
    assetId,
    assetVersion,
    purpose,
    ...(sourceTaskId && safeId(sourceTaskId) ? { sourceTaskId } : {}),
    confirmedAt: nowIso(),
  };

  const file = userPersonalBotRulesFile(userId, agent.agent_id);
  await fileEditLock(file).runExclusive(async () => {
    const current = await readRulesFile(userId, agent.agent_id);
    const index = current.rules.findIndex((item) => item.ruleId === rule.ruleId);
    if (index >= 0) {
      // 同一任务同一资产再次确认：覆盖版本与用途，但不产生第二条引用。
      current.rules[index] = rule;
    } else {
      const active = current.rules.filter((item) => !item.revokedAt).length;
      if (active >= MAX_PERSONAL_BOT_RULES) {
        throw new PersonalBotError('too many confirmed rules for this bot', 'rule_limit_reached');
      }
      current.rules.push(rule);
    }
    await writeRulesFile(userId, current);
  });
  log.info(`confirmed rule user=${userId} agent=${agent.agent_id} asset=${assetId} version=${assetVersion}`);
  return rule;
}

/** 撤销一条引用：保留记录，之后的新会话不再装配它。 */
export async function revokePersonalBotRule(
  userId: string,
  agentId: unknown,
  ruleId: unknown,
): Promise<boolean> {
  const agent = await resolvePersonalBotAgent(userId, agentId);
  const id = boundedText(ruleId, 160);
  if (!id) throw new PersonalBotError('missing rule id', 'invalid_rule');
  const file = userPersonalBotRulesFile(userId, agent.agent_id);
  let revoked = false;
  await fileEditLock(file).runExclusive(async () => {
    const current = await readRulesFile(userId, agent.agent_id);
    const rule = current.rules.find((item) => item.ruleId === id);
    if (!rule || rule.revokedAt) return;
    rule.revokedAt = nowIso();
    revoked = true;
    await writeRulesFile(userId, current);
  });
  return revoked;
}

export interface PersonalBotRuleResolution {
  promptBlock: string;
  /** 实际注入的资产与它们的实时版本（供注入回执使用）。 */
  assets: Array<{ id: string; version: string }>;
  /** 被排除的引用及原因：撤销 / 版本变化 / 已不可注入。 */
  dropped: Array<{ ruleId: string; assetId: string; reason: 'revoked' | 'version_changed' | 'unavailable' }>;
}

/**
 * 装配一个 Bot 在这次任务里可以引用的规则。
 *
 * 判定顺序：撤销 → 当前版本是否仍等于确认版本 → Recall 是否仍允许注入。
 * 全部通过才进入 prompt block；任何一步失败只丢这一条，不阻断任务本身。
 */
export async function resolvePersonalBotRulesForRun(
  userId: string,
  agentId: string,
  purpose = '',
): Promise<PersonalBotRuleResolution> {
  const empty: PersonalBotRuleResolution = { promptBlock: '', assets: [], dropped: [] };
  if (!safeId(agentId)) return empty;
  const { rules } = await readRulesFile(userId, agentId);
  const active = rules.filter((rule) => !rule.revokedAt);
  const dropped: PersonalBotRuleResolution['dropped'] = [];
  for (const rule of rules.filter((item) => !!item.revokedAt)) {
    dropped.push({ ruleId: rule.ruleId, assetId: rule.assetId, reason: 'revoked' });
  }
  if (!active.length) return { ...empty, dropped };
  try {
    const { buildDispatchedAssetsPromptBlock } = await import('./recall/prompt-injection');
    const resolved = await buildDispatchedAssetsPromptBlock(
      userId,
      active.map((rule) => rule.assetId),
      purpose ? { purpose } : {},
    );
    const liveById = new Map(resolved.assets.map((asset) => [asset.id, asset.version]));
    const kept: Array<{ id: string; version: string }> = [];
    for (const rule of active) {
      const live = liveById.get(rule.assetId);
      if (!live) {
        dropped.push({ ruleId: rule.ruleId, assetId: rule.assetId, reason: 'unavailable' });
        continue;
      }
      if (live !== rule.assetVersion) {
        dropped.push({ ruleId: rule.ruleId, assetId: rule.assetId, reason: 'version_changed' });
        continue;
      }
      kept.push({ id: rule.assetId, version: live });
    }
    const keptIds = new Set(kept.map((item) => item.id));
    // 资产块由 Recall 生成；若某条引用被 Recall 判为不可用，它的正文也不该
    // 出现在 block 里，因此这里只用 kept 的资产重新组一次。
    const block = kept.length
      ? (kept.length === active.length
        ? resolved.promptBlock
        : (await buildDispatchedAssetsPromptBlock(userId, [...keptIds], purpose ? { purpose } : {})).promptBlock)
      : '';
    return { promptBlock: block, assets: kept, dropped };
  } catch (error) {
    log.warn('personal bot rule resolution failed', {
      agent_id: agentId,
      error: error instanceof Error ? error.message : String(error),
    });
    return { promptBlock: '', assets: [], dropped: dropped.concat(active.map((rule) => ({
      ruleId: rule.ruleId,
      assetId: rule.assetId,
      reason: 'unavailable' as const,
    }))) };
  }
}
