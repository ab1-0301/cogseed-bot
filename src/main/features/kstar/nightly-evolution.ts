/**
 * KSTAR 夜间子链路：查看会话并生成待审批、巡检已有本体与技能、对账已有
 * 待审批，最后补跑近 24h 已收口 requirement 的 evolution card。
 *
 * 运行态、逐条收据和摘要都落在 evolution-nightly 集合：
 *   runtime   正在跑的指针（进程重启后据此收尾 interrupted）
 *   run-<id>  本轮逐条结果，运行中增量写入
 *   last-run  摘要 + 最近 10 轮索引，给控制台和模型状态工具读
 * 控制台只读这三份记录；提取阶段内部复用 recall 夜间 sweep，capture 记录
 * 只作过程收据，候选仍走统一候选入口。
 */
import { randomBytes } from 'node:crypto';

import { createLogger } from '../../logger';
import { safeId } from '../../storage';
import { scheduleBootBackground, type ScheduledBootBackgroundTask } from '../../util/boot_init';
import { hasConfiguredModel } from '../auth';
import {
  isWithinNightlyWindow,
  nextNightlyRunAt,
  readRecallCaptureSettings,
  type RecallCaptureSettingsRecord,
} from '../recall/capture-settings';
import { resolveRecallCaptureModelCandidates } from '../recall/capture-model-selection';
import { listRecallCandidates } from '../recall/candidate-service';
import { notifyCognitionWrite } from '../recall/store-events';
import { listKstarRequirements } from './requirement-store';
import { readKstarJsonRecord, replaceKstarJsonRecord } from './episode-store';
import { closeKstarRequirement } from './requirement-closure';
import {
  evolutionCardId,
  isEvolutionRetryExhausted,
  readEvolutionCard,
  type KstarEvolutionCardRecord,
  type KstarEvolutionTarget,
} from './evolution-card';
import { runKstarEvolutionForRequirement } from './evolution-evaluate';
import {
  conversationItem,
  runNightlyExtractionStage,
  type NightlyExtractionItem,
  type NightlyExtractionResult,
} from './nightly-extraction';
import type { KstarRequirementRecord } from './requirement-types';
import type { KstarJsonRecord } from './types';

const log = createLogger('kstar.nightly-evolution');
const TICK_MS = 15 * 60_000;
const COLLECTION = 'evolution-nightly';
const LAST_RUN_ID = 'last-run';
const RUNTIME_ID = 'runtime';
const RUN_PREFIX = 'run-';
const RECENT_LIMIT = 10;
const DAY_MS = 24 * 60 * 60_000;
const NOTIFY_THROTTLE_MS = 500;
const DECLINE_REASONS = new Set(['model_declined', 'no_actions', 'no_plan', 'no_reusable_lesson']);

export type NightlyTrigger = 'nightly' | 'catchup' | 'manual';
export type NightlyOutcome = 'applied' | 'awaiting_confirmation' | 'no_change'
  | 'blocked' | 'failed' | 'declined' | 'skipped' | 'deferred';
export type NightlyRunStage = 'conversation' | 'inspection' | 'evolution';

export interface NightlyRunTarget {
  kind: 'ontology' | 'skill';
  status: string;
  candidateId?: string;
  skillId?: string;
  proposalId?: string;
  recordIds?: string[];
}

export interface NightlyRunItem {
  /** Missing on records written before the extraction stages existed. */
  stage?: NightlyRunStage;
  requirementId?: string;
  conversationId?: string;
  captureId?: string;
  findingKey?: string;
  findingCategory?: 'duplicate' | 'outdated' | 'conflict';
  candidateIds?: string[];
  assetIds?: string[];
  title: string;
  cardId?: string;
  outcome: NightlyOutcome;
  reasons: string[];
  targets: NightlyRunTarget[];
  at: string;
}

export interface NightlyCounts {
  scanned: number;
  evaluated: number;
  awaiting: number;
  skipped: number;
  blocked: number;
  failed: number;
  declined: number;
  conversations?: number;
  candidates?: number;
  inspected?: number;
  findings?: number;
  pending?: number;
  pendingBefore?: number;
  superseded?: number;
}

export interface NightlySweepSummary {
  ran: boolean;
  reason?: string;
  reviewDay?: string;
  conversations?: number;
  candidates?: number;
  pendingBefore?: number;
  superseded?: number;
  inspected?: number;
  findings?: number;
}

export interface NightlyRunRecord extends KstarJsonRecord {
  schemaVersion: 1;
  runId: string;
  trigger: NightlyTrigger;
  windowKey: string;
  startedAt: string;
  finishedAt?: string;
  aborted?: boolean;
  interrupted?: boolean;
  items: NightlyRunItem[];
  maintenance?: { closed: number; failed: number };
  counts: NightlyCounts;
  sweep?: NightlySweepSummary;
}

export interface NightlyRuntimeRecord extends KstarJsonRecord {
  schemaVersion: 1;
  running: boolean;
  runId?: string;
  trigger?: NightlyTrigger;
  startedAt?: string;
  finishedAt?: string;
  windowKey?: string;
  total: number;
  done: number;
  phase?: 'conversations' | 'inspection' | 'evolution' | 'finalizing';
  currentRequirementId?: string;
  currentTitle?: string;
  stopRequested: boolean;
  updatedAt: string;
}

export interface NightlyRunSummary {
  runId: string;
  trigger: NightlyTrigger;
  startedAt: string;
  finishedAt?: string;
  aborted?: boolean;
  interrupted?: boolean;
  counts: NightlyCounts;
}

export interface NightlyLastRunRecord extends KstarJsonRecord {
  schemaVersion: 1;
  lastRunAt: string;
  windowKey: string;
  trigger: NightlyTrigger;
  scanned: number;
  evaluated: number;
  awaiting?: number;
  skipped: number;
  failed: number;
  blocked: number;
  declined: number;
  runId: string;
  startedAt: string;
  finishedAt?: string;
  aborted?: boolean;
  interrupted?: boolean;
  conversations?: number;
  candidates?: number;
  inspected?: number;
  findings?: number;
  pending?: number;
  pendingBefore?: number;
  superseded?: number;
  recent: NightlyRunSummary[];
}

export interface NightlyLastRunView extends NightlyRunSummary {
  lastRunAt: string;
  items: NightlyRunItem[];
}

export type NightlyWindowState = 'idle' | 'running' | 'scheduled' | 'completed'
  | 'partial' | 'failed' | 'aborted' | 'interrupted' | 'paused' | 'missed';

export interface NightlyWindowStatus {
  state: NightlyWindowState;
  withinWindow: boolean;
  nextRunAt?: string;
  lastRunAt?: string;
}

export interface NightlyStatus {
  settings: RecallCaptureSettingsRecord;
  window: NightlyWindowStatus;
  runtime: NightlyRuntimeRecord;
  lastRun: NightlyLastRunView | null;
  recentRuns: NightlyRunSummary[];
}

export interface StartNightlyEvolutionResult {
  accepted: boolean;
  runId?: string;
  reason?: string;
  pass?: Promise<NightlyRunSummary>;
}

export interface KstarNightlyEvolutionHandle {
  stop(): void;
}

interface ActiveRun {
  runId: string;
  trigger: NightlyTrigger;
  startedAt: string;
  windowKey: string;
  abortRequested: boolean;
  total: number;
  controller: AbortController;
}

let activeNightlyRun: ActiveRun | null = null;

function isDeclineReason(reason: string): boolean {
  return DECLINE_REASONS.has(reason) || reason.startsWith('model_declined:');
}

function windowKeyOf(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}:${now.getHours() < 12 ? 'night' : 'late'}`;
}

function terminalAt(requirement: { closedAt?: string; updatedAt: string }): string {
  return requirement.closedAt || requirement.updatedAt;
}

function makeRunId(): string {
  return `${RUN_PREFIX}${Date.now()}-${randomBytes(3).toString('hex')}`;
}

function boundedTitle(value: unknown): string {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, 160);
}

function emptyCounts(): NightlyCounts {
  return {
    scanned: 0, evaluated: 0, awaiting: 0, skipped: 0, blocked: 0, failed: 0, declined: 0,
    conversations: 0, candidates: 0, inspected: 0, findings: 0, pending: 0, pendingBefore: 0, superseded: 0,
  };
}

function stageOf(item: NightlyRunItem): NightlyRunStage {
  return item.stage || 'evolution';
}

function deriveCounts(items: NightlyRunItem[], sweep?: NightlySweepSummary): NightlyCounts {
  const counts = emptyCounts();
  counts.scanned = items.length;
  for (const item of items) {
    const evolution = stageOf(item) === 'evolution';
    switch (item.outcome) {
      case 'applied':
      case 'no_change':
        if (evolution) counts.evaluated += 1;
        break;
      case 'awaiting_confirmation':
        if (evolution) counts.evaluated += 1;
        counts.awaiting += 1;
        break;
      case 'blocked':
        counts.blocked += 1;
        break;
      case 'failed':
        counts.failed += 1;
        break;
      case 'declined':
        if (evolution) counts.declined += 1;
        else counts.skipped += 1;
        break;
      case 'deferred':
        counts.skipped += 1;
        break;
      default:
        counts.skipped += 1;
    }
  }
  if (sweep) {
    counts.conversations = Number(sweep.conversations) || 0;
    counts.candidates = Number(sweep.candidates) || 0;
    counts.inspected = Number(sweep.inspected) || 0;
    counts.findings = Number(sweep.findings) || 0;
    counts.pendingBefore = Number(sweep.pendingBefore) || 0;
    counts.superseded = Number(sweep.superseded) || 0;
  }
  // A partial sweep receipt can be missing while the item list already has
  // finished work (live progress, restart recovery). Items are authoritative.
  const conversationItems = items.filter(item => stageOf(item) === 'conversation');
  counts.conversations = Math.max(counts.conversations, new Set(conversationItems
    .flatMap(item => item.conversationId ? [item.conversationId] : [])).size, conversationItems.length);
  counts.candidates = Math.max(counts.candidates, new Set(items.flatMap(item => item.candidateIds || [])).size);
  counts.findings = Math.max(counts.findings, items.filter(item =>
    stageOf(item) === 'inspection' && item.findingKey).length);
  // Suggestions and findings are reviewable even when their originating item
  // is a failed conversation or a stopped stock pass.
  const evolutionAwaiting = items.filter(item =>
    stageOf(item) === 'evolution' && item.outcome === 'awaiting_confirmation').length;
  counts.pending = (counts.candidates || 0) + (counts.findings || 0) + evolutionAwaiting;
  return counts;
}

/** last-run 的 skipped 沿用旧聚合口径：跳过 + 模型放弃 + 重试耗尽的阻塞卡。 */
function legacySkippedCount(items: NightlyRunItem[], counts: NightlyCounts): number {
  const retryBlocked = items.filter((item) => item.outcome === 'blocked' && item.reasons.includes('retry_exhausted')).length;
  return counts.skipped + counts.declined + retryBlocked;
}

function lastReasons(card: KstarEvolutionCardRecord): string[] {
  const attempts = Array.isArray(card.attempts) ? card.attempts : [];
  const last = attempts.at(-1);
  return Array.isArray(last?.reasons) ? [...last.reasons] : [];
}

function mapTargets(targets: KstarEvolutionTarget[] | undefined): NightlyRunTarget[] {
  if (!Array.isArray(targets)) return [];
  return targets.map((target) => target.kind === 'ontology'
    ? {
      kind: 'ontology' as const,
      status: target.status,
      candidateId: target.candidateId,
      ...(target.recordIds?.length ? { recordIds: [...target.recordIds] } : {}),
    }
    : {
      kind: 'skill' as const,
      status: target.status,
      skillId: target.skillId,
      proposalId: target.proposalId,
    });
}

function outcomeForCardStatus(status: KstarEvolutionCardRecord['status']): NightlyOutcome {
  switch (status) {
    case 'applied': return 'applied';
    case 'awaiting_confirmation': return 'awaiting_confirmation';
    case 'no_change': return 'no_change';
    case 'blocked': return 'blocked';
    case 'failed': return 'failed';
    default: return 'skipped';
  }
}

function summaryOf(record: NightlyRunRecord): NightlyRunSummary {
  return {
    runId: record.runId,
    trigger: record.trigger,
    startedAt: record.startedAt,
    ...(record.finishedAt ? { finishedAt: record.finishedAt } : {}),
    ...(record.aborted ? { aborted: true } : {}),
    ...(record.interrupted ? { interrupted: true } : {}),
    counts: record.counts || deriveCounts(Array.isArray(record.items) ? record.items : []),
  };
}

function summaryOfView(view: NightlyLastRunView): NightlyRunSummary {
  return {
    runId: view.runId,
    trigger: view.trigger,
    startedAt: view.startedAt,
    ...(view.finishedAt ? { finishedAt: view.finishedAt } : {}),
    ...(view.aborted ? { aborted: true } : {}),
    ...(view.interrupted ? { interrupted: true } : {}),
    counts: view.counts,
  };
}

function countsFromLastRun(record: NightlyLastRunRecord): NightlyCounts {
  // 旧记录没有逐条明细：skipped 已包含 declined 与重试耗尽的阻塞卡，不能再相加。
  return {
    scanned: Number(record.scanned) || 0,
    evaluated: Number(record.evaluated) || 0,
    awaiting: Number(record.awaiting) || 0,
    skipped: Number(record.skipped) || 0,
    blocked: Number(record.blocked) || 0,
    failed: Number(record.failed) || 0,
    declined: 0,
    conversations: Number(record.conversations) || 0,
    candidates: Number(record.candidates) || 0,
    inspected: Number(record.inspected) || 0,
    findings: Number(record.findings) || 0,
    pending: Number(record.pending) || 0,
    pendingBefore: Number(record.pendingBefore) || 0,
    superseded: Number(record.superseded) || 0,
  };
}

function notifyNightly(userId: string, runId: string): void {
  notifyCognitionWrite(userId, COLLECTION, 'update', runId);
}

async function readRuntime(userId: string): Promise<NightlyRuntimeRecord | null> {
  const record = await readKstarJsonRecord(userId, COLLECTION, RUNTIME_ID).catch(() => null);
  return record ? record as NightlyRuntimeRecord : null;
}

async function readLastRun(userId: string): Promise<NightlyLastRunRecord | null> {
  const record = await readKstarJsonRecord(userId, COLLECTION, LAST_RUN_ID).catch(() => null);
  return record ? record as NightlyLastRunRecord : null;
}

export async function readNightlyRun(userId: string, runId: string): Promise<NightlyRunRecord | null> {
  if (!safeId(userId)) throw new Error('invalid kstar nightly user');
  if (!safeId(runId) || !runId.startsWith(RUN_PREFIX)) throw new Error('invalid kstar nightly run id');
  const record = await readKstarJsonRecord(userId, COLLECTION, runId);
  return record ? record as NightlyRunRecord : null;
}

function normalizeRuntime(record: NightlyRuntimeRecord | null): NightlyRuntimeRecord {
  if (!record) {
    return {
      schemaVersion: 1, ownerId: '', id: RUNTIME_ID, running: false,
      total: 0, done: 0, stopRequested: false, updatedAt: new Date().toISOString(),
    };
  }
  return {
    ...record,
    running: record.running === true,
    total: Number(record.total) || 0,
    done: Number(record.done) || 0,
    stopRequested: record.stopRequested === true,
  };
}

async function writeRuntime(userId: string, runtime: NightlyRuntimeRecord): Promise<void> {
  await replaceKstarJsonRecord(userId, COLLECTION, runtime);
}

function runtimeRecord(
  userId: string,
  context: ActiveRun,
  patch: {
    running: boolean;
    total: number;
    done: number;
    phase?: NightlyRuntimeRecord['phase'];
    currentRequirementId?: string;
    currentTitle?: string;
    finishedAt?: string;
    stopRequested?: boolean;
  },
): NightlyRuntimeRecord {
  return {
    schemaVersion: 1,
    ownerId: userId,
    id: RUNTIME_ID,
    running: patch.running,
    runId: context.runId,
    trigger: context.trigger,
    startedAt: context.startedAt,
    windowKey: context.windowKey,
    total: patch.total,
    done: patch.done,
    ...(patch.phase ? { phase: patch.phase } : {}),
    ...(patch.currentRequirementId ? { currentRequirementId: patch.currentRequirementId } : {}),
    ...(patch.currentTitle ? { currentTitle: patch.currentTitle } : {}),
    stopRequested: patch.stopRequested ?? context.abortRequested,
    updatedAt: new Date().toISOString(),
    ...(patch.finishedAt ? { finishedAt: patch.finishedAt } : {}),
  };
}

export function activeNightlyRunId(): string | null {
  return activeNightlyRun?.runId || null;
}

/** 请求停止当前夜间演进；模型调用不可中断，会在当前 requirement 结束后停下。 */
export function stopKstarNightlyEvolution(): boolean {
  if (!activeNightlyRun) return false;
  activeNightlyRun.abortRequested = true;
  activeNightlyRun.controller.abort();
  log.info('kstar nightly evolution stop requested', { runId: activeNightlyRun.runId });
  return true;
}

async function evaluateNightlyRequirement(
  userId: string,
  requirement: KstarRequirementRecord,
  modelCandidates?: readonly { provider: string; model: string }[],
): Promise<NightlyRunItem> {
  const at = new Date().toISOString();
  const base = {
    requirementId: requirement.id,
    conversationId: requirement.conversationId,
    title: boundedTitle(requirement.title || requirement.goalText),
    at,
  };
  const cardId = evolutionCardId(requirement.id);
  let card: KstarEvolutionCardRecord | null = null;
  try {
    card = await readEvolutionCard(userId, cardId);
  } catch {
    card = null;
  }
  let modelAvailable = false;
  try {
    modelAvailable = hasConfiguredModel().configured;
  } catch {
    modelAvailable = false;
  }
  if (!modelAvailable) {
    return { ...base, cardId, outcome: 'skipped', reasons: ['model_not_configured'], targets: card ? mapTargets(card.targets) : [] };
  }
  if (card?.status === 'applied') {
    return { ...base, cardId, outcome: 'skipped', reasons: ['already_applied'], targets: mapTargets(card.targets) };
  }
  if (card?.status === 'no_change') {
    const reasons = lastReasons(card);
    if (reasons.some(isDeclineReason)) {
      return { ...base, cardId, outcome: 'declined', reasons, targets: mapTargets(card.targets) };
    }
    return { ...base, cardId, outcome: 'skipped', reasons: ['already_no_change'], targets: mapTargets(card.targets) };
  }
  if (card && isEvolutionRetryExhausted(card)) {
    return { ...base, cardId, outcome: 'blocked', reasons: ['retry_exhausted', ...lastReasons(card)], targets: mapTargets(card.targets) };
  }
  try {
    const result = await runKstarEvolutionForRequirement(userId, requirement.id, {
      trigger: 'nightly_catchup',
      ...(modelCandidates?.length ? { modelCandidates } : {}),
    });
    if (!result) {
      return { ...base, cardId, outcome: 'skipped', reasons: ['no_episode'], targets: [] };
    }
    const reasons = lastReasons(result);
    let outcome = outcomeForCardStatus(result.status);
    if (outcome === 'no_change' && reasons.some(isDeclineReason)) outcome = 'declined';
    if (result.status === 'superseded') reasons.push('superseded');
    return {
      ...base,
      cardId: result.id,
      outcome,
      reasons: reasons.length ? reasons : [result.status],
      targets: mapTargets(result.targets),
    };
  } catch (error) {
    const code = (error as { code?: string })?.code || (error as Error)?.message || 'evolution_failed';
    return { ...base, cardId, outcome: 'failed', reasons: [String(code)], targets: card ? mapTargets(card.targets) : [] };
  }
}

async function finalizeNightlyRun(
  userId: string,
  context: ActiveRun,
  record: NightlyRunRecord,
  options: { aborted?: boolean; interrupted?: boolean; maintenance?: { closed: number; failed: number } },
): Promise<NightlyRunSummary> {
  const finishedAt = new Date().toISOString();
  const items = Array.isArray(record.items) ? record.items : [];
  const counts = deriveCounts(items, record.sweep);
  const finalRecord: NightlyRunRecord = {
    ...record,
    items,
    finishedAt,
    counts,
    ...(options.aborted ? { aborted: true } : {}),
    ...(options.interrupted ? { interrupted: true } : {}),
    ...(options.maintenance ? { maintenance: options.maintenance } : {}),
  };
  await replaceKstarJsonRecord(userId, COLLECTION, finalRecord);
  await writeRuntime(userId, runtimeRecord(userId, context, {
    running: false,
    total: context.total,
    done: items.length,
    finishedAt,
    stopRequested: false,
  }));
  const previous = await readLastRun(userId).catch(() => null);
  const summary = summaryOf(finalRecord);
  const recent = [summary, ...(previous?.recent || []).filter((row) => row.runId !== summary.runId)].slice(0, RECENT_LIMIT);
  const lastRun: NightlyLastRunRecord = {
    schemaVersion: 1,
    ownerId: userId,
    id: LAST_RUN_ID,
    lastRunAt: context.startedAt,
    windowKey: context.windowKey,
    trigger: context.trigger,
    scanned: counts.scanned,
    evaluated: counts.evaluated,
    ...(counts.awaiting ? { awaiting: counts.awaiting } : {}),
    skipped: legacySkippedCount(items, counts),
    failed: counts.failed,
    blocked: counts.blocked,
    declined: counts.declined,
    runId: context.runId,
    startedAt: context.startedAt,
    finishedAt,
    ...(counts.conversations ? { conversations: counts.conversations } : {}),
    ...(counts.candidates ? { candidates: counts.candidates } : {}),
    ...(counts.inspected ? { inspected: counts.inspected } : {}),
    ...(counts.findings ? { findings: counts.findings } : {}),
    ...(counts.pending ? { pending: counts.pending } : {}),
    ...(counts.pendingBefore ? { pendingBefore: counts.pendingBefore } : {}),
    ...(counts.superseded ? { superseded: counts.superseded } : {}),
    ...(finalRecord.aborted ? { aborted: true } : {}),
    ...(finalRecord.interrupted ? { interrupted: true } : {}),
    recent,
  };
  await replaceKstarJsonRecord(userId, COLLECTION, lastRun);
  notifyNightly(userId, context.runId);
  log.info('kstar nightly evolution completed', {
    userId, runId: context.runId, trigger: context.trigger, ...counts,
    ...(finalRecord.aborted ? { aborted: true } : {}),
    ...(finalRecord.interrupted ? { interrupted: true } : {}),
  });
  return summary;
}

function extractionItemToRunItem(item: NightlyExtractionItem): NightlyRunItem {
  return {
    stage: item.stage,
    ...(item.conversationId ? { conversationId: item.conversationId } : {}),
    ...(item.captureId ? { captureId: item.captureId } : {}),
    ...(item.candidateIds?.length ? { candidateIds: [...item.candidateIds] } : {}),
    ...(item.findingKey ? { findingKey: item.findingKey } : {}),
    ...(item.findingCategory ? { findingCategory: item.findingCategory } : {}),
    ...(item.assetIds?.length ? { assetIds: [...item.assetIds] } : {}),
    title: boundedTitle(item.title) || (item.stage === 'conversation' ? '未命名会话' : '已有内容'),
    outcome: item.outcome,
    reasons: [...item.reasons],
    targets: [],
    at: item.at,
  };
}

function sweepSummaryOf(extraction: NightlyExtractionResult | null, error?: string): NightlySweepSummary {
  if (!extraction) return { ran: false, ...(error ? { reason: error } : {}) };
  return {
    ran: extraction.ran,
    ...(extraction.reason ? { reason: extraction.reason } : {}),
    ...(extraction.reviewDay ? { reviewDay: extraction.reviewDay } : {}),
    ...(extraction.counts.conversations ? { conversations: extraction.counts.conversations } : {}),
    ...(extraction.counts.candidates ? { candidates: extraction.counts.candidates } : {}),
    ...(extraction.counts.inspected ? { inspected: extraction.counts.inspected } : {}),
    ...(extraction.counts.findings ? { findings: extraction.counts.findings } : {}),
    ...(extraction.counts.pendingBefore ? { pendingBefore: extraction.counts.pendingBefore } : {}),
    ...(extraction.counts.superseded ? { superseded: extraction.counts.superseded } : {}),
  };
}

async function runNightlyEvolutionPass(
  userId: string,
  context: ActiveRun,
  initialRecord: NightlyRunRecord,
): Promise<NightlyRunSummary> {
  let record = initialRecord;
  const maintenance = { closed: 0, failed: 0 };
  let aborted = false;
  let lastNotifyAt = 0;
  let lastPartialWriteAt = 0;
  let extraction: NightlyExtractionResult | null = null;
  let writeChain: Promise<void> = Promise.resolve();
  const persistRecord = () => {
    record = { ...record, counts: deriveCounts(record.items, record.sweep) };
    const snapshot = record;
    // Serialize writes so a late progress snapshot can never overwrite the
    // final receipt or a newer progress snapshot.
    writeChain = writeChain.then(async () => {
      try {
        await replaceKstarJsonRecord(userId, COLLECTION, snapshot);
      } catch (error) {
        log.warn('kstar nightly receipt write failed', { userId, runId: context.runId, error: (error as Error).message });
      }
    });
    return writeChain;
  };
  try {
    const now = new Date();
    const cutoff = now.getTime() - DAY_MS;
    const settings = await readRecallCaptureSettings(userId);
    const modelCandidates = settings.modelCandidates.length
      ? await resolveRecallCaptureModelCandidates(userId, settings.modelCandidates)
      : undefined;
    const requirements = await listKstarRequirements(userId);
    const candidates: KstarRequirementRecord[] = [];
    for (const requirement of requirements) {
      if (!safeId(requirement.id)) continue;
      if (requirement.status === 'waiting_review' && Date.parse(requirement.updatedAt) < cutoff) {
        try {
          await closeKstarRequirement(userId, { requirementId: requirement.id });
          maintenance.closed += 1;
        } catch (error) {
          maintenance.failed += 1;
          log.warn('kstar nightly stale closure failed', {
            userId, requirementId: requirement.id, error: (error as Error).message,
          });
        }
      }
      if (requirement.status !== 'closed' && requirement.status !== 'abandoned') continue;
      if (Date.parse(terminalAt(requirement)) < cutoff) continue;
      candidates.push(requirement);
    }
    candidates.sort((a, b) => Date.parse(terminalAt(a)) - Date.parse(terminalAt(b)));

    // Stage 1: conversations + existing ontology/skill inspection.
    if (!context.abortRequested) {
      await writeRuntime(userId, runtimeRecord(userId, context, {
        running: true, total: 0, done: 0, phase: 'conversations', currentTitle: '正在查看会话',
      })).catch((error) => log.warn('kstar nightly runtime update failed', { userId, error: (error as Error).message }));
      try {
        extraction = await runNightlyExtractionStage(userId, {
          trigger: context.trigger,
          signal: context.controller.signal,
          onProgress: (progress) => {
            const stock = progress.stock;
            const inspection = progress.inspection;
            const discovery = progress.discovery;
            let total = 0;
            let done = 0;
            let phase: NightlyRuntimeRecord['phase'] = 'conversations';
            let currentTitle = progress.phase === 'inventory' ? '正在清点会话' : '正在查看会话';
            if (stock?.total) {
              total = stock.total;
              done = stock.checked;
              phase = 'inspection';
              currentTitle = `正在整理已有内容（${stock.checked}/${stock.total}）`;
            } else if (inspection?.coverage) {
              total = inspection.coverage.total;
              done = inspection.coverage.evaluated;
              phase = 'inspection';
              currentTitle = '正在巡检已有内容';
            } else if (discovery?.ranges) {
              total = discovery.ranges;
              done = Math.min(total, (Number(discovery.queued) || 0) + (Number(discovery.skipped) || 0)
                + (Number(discovery.deferred) || 0) + (Number(discovery.failed) || 0));
            } else if (progress.phase === 'reconcile') {
              phase = 'inspection';
              currentTitle = '正在对账已有待审批';
            }
            void writeRuntime(userId, runtimeRecord(userId, context, {
              running: true, total, done, phase, currentTitle,
            })).catch(() => undefined);
            // Publish finished conversations and the live stock roll-up before
            // the whole extraction stage settles, so the console never shows a
            // long-running job with an empty result list.
            const at = new Date().toISOString();
            const liveItems = (progress.receipt?.items || [])
              .filter(item => item.conversationId || item.captureId)
              .map(item => extractionItemToRunItem(conversationItem(item, at)));
            if (stock) {
              const stockCandidates = [...new Set(stock.candidateIds || [])];
              const stockDone = Number(stock.remaining) === 0;
              if (stockCandidates.length || stockDone) liveItems.push({
                stage: 'inspection',
                title: stockCandidates.length ? `整理已有内容（${stockCandidates.length} 条建议）` : '整理已有内容',
                outcome: stockCandidates.length ? 'awaiting_confirmation' : stockDone ? 'no_change' : 'deferred',
                reasons: [],
                targets: [],
                at,
                ...(stockCandidates.length ? { candidateIds: stockCandidates } : {}),
              });
            }
            const preserved = record.items.filter(item => stageOf(item) === 'evolution');
            record = {
              ...record,
              items: [...preserved, ...liveItems],
              sweep: {
                ran: true,
                ...(liveItems.some(item => stageOf(item) === 'conversation')
                  ? { conversations: new Set(liveItems.flatMap(item => stageOf(item) === 'conversation' && item.conversationId
                    ? [item.conversationId] : [])).size } : {}),
                ...(progress.receipt?.candidateIds?.length ? { candidates: progress.receipt.candidateIds.length } : {}),
                ...(progress.inspection?.scanned ? { inspected: progress.inspection.scanned } : {}),
                ...(progress.receipt?.findingKeys?.length ? { findings: progress.receipt.findingKeys.length } : {}),
                ...(progress.pendingBefore ? { pendingBefore: progress.pendingBefore } : {}),
                ...(progress.reconcile?.superseded ? { superseded: progress.reconcile.superseded } : {}),
              },
            };
            const nowMs = Date.now();
            if (nowMs - lastPartialWriteAt >= 1_000) {
              lastPartialWriteAt = nowMs;
              void persistRecord();
            }
            if (nowMs - lastNotifyAt >= NOTIFY_THROTTLE_MS) {
              lastNotifyAt = nowMs;
              notifyNightly(userId, context.runId);
            }
          },
        });
        const extractionItems = extraction.items.map(extractionItemToRunItem);
        const preserved = record.items.filter(item => stageOf(item) === 'evolution');
        record = { ...record, items: [...preserved, ...extractionItems], sweep: sweepSummaryOf(extraction) };
        await persistRecord();
        notifyNightly(userId, context.runId);
      } catch (error) {
        log.warn('kstar nightly extraction stage failed', {
          userId, runId: context.runId, error: (error as Error).message,
        });
        extraction = null;
      }
    }
    if (context.abortRequested) aborted = true;

    // Stage 2: evolution cards for recently settled requirements.
    const evolutionBase = record.items.length;
    context.total = evolutionBase + candidates.length;
    await writeRuntime(userId, runtimeRecord(userId, context, {
      running: true, total: context.total, done: evolutionBase, phase: 'evolution', currentTitle: '正在补跑演进卡',
    })).catch((error) => log.warn('kstar nightly runtime update failed', { userId, error: (error as Error).message }));
    let done = evolutionBase;
    if (!context.abortRequested) {
      for (const requirement of candidates) {
        if (context.abortRequested) {
          aborted = true;
          break;
        }
        await writeRuntime(userId, runtimeRecord(userId, context, {
          running: true,
          total: context.total,
          done,
          phase: 'evolution',
          currentRequirementId: requirement.id,
          currentTitle: boundedTitle(requirement.title || requirement.goalText),
        })).catch((error) => log.warn('kstar nightly runtime update failed', { userId, error: (error as Error).message }));
        const item: NightlyRunItem = {
          ...(await evaluateNightlyRequirement(userId, requirement, modelCandidates)),
          stage: 'evolution',
        };
        record = { ...record, items: [...record.items, item] };
        await persistRecord();
        done += 1;
        await writeRuntime(userId, runtimeRecord(userId, context, { running: true, total: context.total, done, phase: 'evolution' }))
          .catch((error) => log.warn('kstar nightly runtime update failed', { userId, error: (error as Error).message }));
        const nowMs = Date.now();
        if (nowMs - lastNotifyAt >= NOTIFY_THROTTLE_MS) {
          lastNotifyAt = nowMs;
          notifyNightly(userId, context.runId);
        }
      }
    }
    if (context.abortRequested) aborted = true;
  } catch (error) {
    log.warn('kstar nightly evolution pass failed', { userId, runId: context.runId, error: (error as Error).message });
    if (extraction) record = { ...record, sweep: record.sweep || sweepSummaryOf(extraction) };
  } finally {
    try {
      return await finalizeNightlyRun(userId, context, record, { aborted, maintenance });
    } catch (error) {
      log.error('kstar nightly finalize failed', { userId, runId: context.runId, error: (error as Error).message });
      await writeRuntime(userId, runtimeRecord(userId, context, {
        running: false, total: context.total, done: record.items.length, finishedAt: new Date().toISOString(), stopRequested: false,
      })).catch(() => undefined);
      return summaryOf(record);
    }
  }
}

/** 启动一轮夜间演进：写运行态后立即返回，真实工作在后台跑。 */
export async function startNightlyEvolution(userId: string, trigger: NightlyTrigger = 'nightly'): Promise<StartNightlyEvolutionResult> {
  if (!safeId(userId)) throw new Error('invalid kstar nightly user');
  if (activeNightlyRun) {
    return { accepted: false, runId: activeNightlyRun.runId, reason: 'already_running' };
  }
  const startedAt = new Date().toISOString();
  const context: ActiveRun = {
    runId: makeRunId(),
    trigger,
    startedAt,
    windowKey: windowKeyOf(new Date()),
    abortRequested: false,
    total: 0,
    controller: new AbortController(),
  };
  activeNightlyRun = context;
  const record: NightlyRunRecord = {
    schemaVersion: 1,
    ownerId: userId,
    id: context.runId,
    runId: context.runId,
    trigger,
    windowKey: context.windowKey,
    startedAt,
    items: [],
    counts: emptyCounts(),
  };
  try {
    await replaceKstarJsonRecord(userId, COLLECTION, record);
    await writeRuntime(userId, runtimeRecord(userId, context, { running: true, total: 0, done: 0 }));
  } catch (error) {
    activeNightlyRun = null;
    throw error;
  }
  notifyNightly(userId, context.runId);
  const pass = runNightlyEvolutionPass(userId, context, record);
  const settled = pass.finally(() => {
    if (activeNightlyRun === context) activeNightlyRun = null;
  });
  void settled.catch((error) => log.error('kstar nightly evolution pass failed', {
    userId, runId: context.runId, error: (error as Error).message,
  }));
  return { accepted: true, runId: context.runId, pass: settled };
}

/** 同步跑完一轮（测试与旧入口用）；已在跑时返回当前轮摘要。 */
export async function runNightlyEvolution(userId: string, trigger: NightlyTrigger = 'nightly'): Promise<NightlyRunSummary> {
  const started = await startNightlyEvolution(userId, trigger);
  if (!started.accepted) {
    const existing = started.runId ? await readNightlyRun(userId, started.runId).catch(() => null) : null;
    if (existing) return summaryOf(existing);
    return {
      runId: started.runId || '',
      trigger,
      startedAt: new Date().toISOString(),
      counts: emptyCounts(),
    };
  }
  return await started.pass!;
}

/** 进程重启后把残留的 running 运行态收尾为 interrupted，避免页面永远显示“运行中”。 */
export async function recoverInterruptedNightlyRun(userId: string): Promise<boolean> {
  if (!safeId(userId) || activeNightlyRun) return false;
  const runtime = await readRuntime(userId);
  if (!runtime?.running) return false;
  const runId = typeof runtime.runId === 'string' ? runtime.runId : '';
  const record = runId ? await readNightlyRun(userId, runId).catch(() => null) : null;
  const context: ActiveRun = {
    runId: runId || `${RUN_PREFIX}interrupted-${Date.now()}`,
    trigger: runtime.trigger || 'nightly',
    startedAt: runtime.startedAt || runtime.updatedAt,
    windowKey: runtime.windowKey || windowKeyOf(new Date()),
    abortRequested: false,
    total: Number(runtime.total) || 0,
    controller: new AbortController(),
  };
  if (record) {
    await finalizeNightlyRun(userId, context, record, { interrupted: true });
  } else {
    await writeRuntime(userId, runtimeRecord(userId, context, {
      running: false, total: context.total, done: Number(runtime.done) || 0, finishedAt: new Date().toISOString(), stopRequested: false,
    }));
  }
  log.warn('recovered interrupted kstar nightly run', { userId, runId: context.runId });
  return true;
}

export function nightlyWindowStatus(
  settings: RecallCaptureSettingsRecord,
  lastRun: NightlyLastRunRecord | null,
  runtime: NightlyRuntimeRecord,
  now: Date,
): NightlyWindowStatus {
  const withinWindow = isWithinNightlyWindow(now, settings.nightlyStart, settings.nightlyEnd);
  const nextRunAt = nextNightlyRunAt(now, settings.nightlyStart, settings.nightlyEnd).toISOString();
  const lastRunAt = typeof lastRun?.lastRunAt === 'string' ? lastRun.lastRunAt : undefined;
  const stale = lastRunAt ? Date.now() - Date.parse(lastRunAt) >= DAY_MS : false;
  const state: NightlyWindowState = runtime.running ? 'running'
    : lastRun?.interrupted ? 'interrupted'
      : lastRun?.aborted ? 'aborted'
        : stale && settings.enabled ? 'missed'
          : lastRun ? (Number(lastRun.failed) > 0
            ? (Number(lastRun.evaluated) > 0 || Number(lastRun.candidates) > 0 || Number(lastRun.findings) > 0
              || Number(lastRun.conversations) > Number(lastRun.failed) ? 'partial' : 'failed')
            : 'completed')
            : !settings.enabled ? 'paused'
              : 'scheduled';
  return { state, withinWindow, nextRunAt, ...(lastRunAt ? { lastRunAt } : {}) };
}

async function buildLastRunView(userId: string, record: NightlyLastRunRecord): Promise<NightlyLastRunView> {
  const run = typeof record.runId === 'string' ? await readNightlyRun(userId, record.runId).catch(() => null) : null;
  const rawItems = Array.isArray(run?.items) ? run.items : [];
  // A historical stock item may reference suggestions that were ignored or
  // replaced since. Only currently pending candidates belong to this run's
  // review filter and suggestion count.
  const pendingIds = new Set((await listRecallCandidates(userId).catch(() => []))
    .filter(candidate => ['pending_review', 'deferred'].includes(candidate.status))
    .map(candidate => candidate.id));
  const items = rawItems.map(item => {
    if (!Array.isArray(item.candidateIds) || !item.candidateIds.length) return item;
    const candidateIds = [...new Set(item.candidateIds.map(String).filter(id => pendingIds.has(id)))];
    if (candidateIds.length === item.candidateIds.length) return item;
    const stock = stageOf(item) === 'inspection' && String(item.title || '').startsWith('整理已有内容');
    return {
      ...item,
      candidateIds,
      ...(stock ? {
        title: candidateIds.length ? `整理已有内容（${candidateIds.length} 条建议）` : '整理已有内容',
        ...(candidateIds.length ? {} : { outcome: 'no_change' as const, reasons: ['stock_proposal_retired'] }),
      } : {}),
    };
  });
  const counts: NightlyCounts = run?.counts ? { ...run.counts } : countsFromLastRun(record);
  if (items.length) {
    // Records written before the staged counts existed still carry the raw
    // discovery-range number; the item list is the authoritative count.
    const conversations = items.filter(item => stageOf(item) === 'conversation');
    counts.conversations = new Set(conversations.flatMap(item => item.conversationId ? [item.conversationId] : [])).size
      || conversations.length;
    counts.candidates = new Set(items.flatMap(item => item.candidateIds || [])).size;
    counts.findings = Math.max(Number(counts.findings) || 0,
      items.filter(item => stageOf(item) === 'inspection' && item.findingKey).length);
    counts.pending = (Number(counts.candidates) || 0) + (Number(counts.findings) || 0)
      + items.filter(item => stageOf(item) === 'evolution' && item.outcome === 'awaiting_confirmation').length;
  }
  return {
    runId: typeof record.runId === 'string' ? record.runId : '',
    trigger: record.trigger || 'nightly',
    startedAt: record.startedAt || record.lastRunAt || '',
    ...(record.finishedAt ? { finishedAt: record.finishedAt } : {}),
    ...(record.aborted ? { aborted: true } : {}),
    ...(record.interrupted ? { interrupted: true } : {}),
    counts,
    lastRunAt: record.lastRunAt || record.startedAt || '',
    items,
  };
}

/** 控制台唯一读入口：设置、窗口、运行态、上一轮逐条结果与最近轮索引。 */
export async function readNightlyStatus(userId: string): Promise<NightlyStatus> {
  if (!safeId(userId)) throw new Error('invalid kstar nightly user');
  const [settings, runtimeRecord, lastRunRecord] = await Promise.all([
    readRecallCaptureSettings(userId),
    readRuntime(userId),
    readLastRun(userId),
  ]);
  const runtime = normalizeRuntime(runtimeRecord);
  const lastRun = lastRunRecord ? await buildLastRunView(userId, lastRunRecord) : null;
  const recentRuns = Array.isArray(lastRunRecord?.recent) && lastRunRecord.recent.length
    ? lastRunRecord.recent
    : lastRun ? [summaryOfView(lastRun)] : [];
  return {
    settings,
    window: nightlyWindowStatus(settings, lastRunRecord, runtime, new Date()),
    runtime,
    lastRun,
    recentRuns,
  };
}

export function startKstarNightlyEvolutionLoop(userId: string): KstarNightlyEvolutionHandle {
  if (!safeId(userId)) throw new Error('invalid kstar nightly user');
  let scheduled: ScheduledBootBackgroundTask | null = null;
  let stopped = false;
  const recovered = recoverInterruptedNightlyRun(userId).catch((error) => {
    log.warn('kstar nightly recovery failed', { userId, error: (error as Error).message });
    return false;
  });

  const scheduleNext = (delayMs: number): void => {
    scheduled = scheduleBootBackground('kstar:nightly-evolution-run', async () => {
      if (stopped) return;
      await recovered;
      try {
        const settings = await readRecallCaptureSettings(userId);
        if (!settings.enabled) return;
        const record = await readLastRun(userId).catch(() => null);
        const now = new Date();
        const inWindow = isWithinNightlyWindow(now, settings.nightlyStart, settings.nightlyEnd);
        const key = windowKeyOf(now);
        const alreadyRan = record?.windowKey === key;
        const lastRunAt = typeof record?.lastRunAt === 'string' ? record.lastRunAt : '';
        const missedWindow = !lastRunAt || Date.now() - Date.parse(lastRunAt) >= DAY_MS;
        const due = (!alreadyRan && inWindow) || (missedWindow && !inWindow);
        if (!due) return;
        await runNightlyEvolution(userId, inWindow ? 'nightly' : 'catchup');
      } catch (error) {
        log.warn('kstar nightly evolution tick failed', {
          userId, error: (error as Error).message,
        });
      }
    }, delayMs, { resourceClass: 'model', preferIdle: true });
    void scheduled.promise.finally(() => {
      scheduled = null;
      if (!stopped) scheduleNext(TICK_MS);
    });
  };

  scheduleNext(0);
  return {
    stop() {
      stopped = true;
      scheduled?.cancel();
      scheduled = null;
    },
  };
}
