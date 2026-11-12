/**
 * 夜间 KSTAR 演进子链路：只补跑已收口 requirement 的 evolution card 和回归观察。
 * 不再创建 capture/candidate；与 capture sweep 共用 boot scheduler，不另建 timer。
 */
import { createLogger } from '../../logger';
import { safeId } from '../../storage';
import { scheduleBootBackground, type ScheduledBootBackgroundTask } from '../../util/boot_init';
import { hasConfiguredModel } from '../auth';
import { readRecallCaptureSettings, type RecallCaptureSettingsRecord } from '../recall/capture-settings';
import { listKstarRequirements } from './requirement-store';
import { readKstarJsonRecord, replaceKstarJsonRecord } from './episode-store';
import { closeKstarRequirement } from './requirement-closure';
import { evolutionCardId, isEvolutionRetryExhausted, readEvolutionCard } from './evolution-card';
import { runKstarEvolutionForRequirement } from './evolution-evaluate';

const log = createLogger('kstar.nightly-evolution');
const TICK_MS = 15 * 60_000;
const RUN_COLLECTION = 'evolution-nightly';
const RUN_ID = 'last-run';
const DECLINE_REASONS = new Set(['model_declined', 'no_actions', 'no_plan', 'no_reusable_lesson']);

function isDeclineReason(reason: string): boolean {
  return DECLINE_REASONS.has(reason) || reason.startsWith('model_declined:');
}

let activeNightlyRun: { aborted: boolean } | null = null;

/** 请求停止当前夜间演进；模型调用不可中断，会在当前 requirement 结束后停下。 */
export function stopKstarNightlyEvolution(): boolean {
  if (!activeNightlyRun) return false;
  activeNightlyRun.aborted = true;
  log.info('kstar nightly evolution stop requested');
  return true;
}

export interface KstarNightlyEvolutionHandle {
  stop(): void;
}

interface NightlyRunRecord {
  lastRunAt?: string;
  windowKey?: string;
  trigger?: 'nightly' | 'catchup' | 'manual';
  scanned?: number;
  evaluated?: number;
  skipped?: number;
  failed?: number;
  /** 本次扫描到的 blocked 卡数（按卡片去重）。 */
  blocked?: number;
  /** 本次扫描/评估中模型放弃或没有可执行提案的卡数。 */
  declined?: number;
  /** 手动停止后提前结束。 */
  aborted?: boolean;
}

function minutesOf(value: string): number {
  const [hours, minutes] = value.split(':').map(Number);
  return (Number.isFinite(hours) ? hours : 0) * 60 + (Number.isFinite(minutes) ? minutes : 0);
}

function inNightlyWindow(now: Date, settings: RecallCaptureSettingsRecord): boolean {
  const current = now.getHours() * 60 + now.getMinutes();
  const start = minutesOf(settings.nightlyStart);
  const end = minutesOf(settings.nightlyEnd);
  return start < end ? current >= start && current < end : current >= start || current < end;
}

function windowKey(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}:${now.getHours() < 12 ? 'night' : 'late'}`;
}

function terminalAt(requirement: { closedAt?: string; updatedAt: string }): string {
  return requirement.closedAt || requirement.updatedAt;
}

export async function runNightlyEvolution(userId: string, trigger: 'nightly' | 'catchup' | 'manual' = 'nightly'): Promise<NightlyRunRecord> {
  const run = { aborted: false };
  activeNightlyRun = run;
  try {
    return await runNightlyEvolutionPass(userId, trigger, run);
  } finally {
    if (activeNightlyRun === run) activeNightlyRun = null;
  }
}

async function runNightlyEvolutionPass(
  userId: string,
  trigger: 'nightly' | 'catchup' | 'manual',
  run: { aborted: boolean },
): Promise<NightlyRunRecord> {
  const now = new Date();
  const cutoff = now.getTime() - 24 * 60 * 60_000;
  let scanned = 0;
  let evaluated = 0;
  let skipped = 0;
  let failed = 0;
  const blockedCards = new Set<string>();
  const declinedCards = new Set<string>();
  let modelAvailable = false;
  try {
    modelAvailable = hasConfiguredModel().configured;
  } catch {
    modelAvailable = false;
  }
  const requirements = await listKstarRequirements(userId);
  for (const requirement of requirements) {
    if (run.aborted) {
      log.info('kstar nightly evolution aborted by user', { userId, scanned, evaluated, skipped, failed });
      break;
    }
    if (!safeId(requirement.id)) continue;
    if (requirement.status === 'waiting_review' && Date.parse(requirement.updatedAt) < cutoff) {
      try {
        await closeKstarRequirement(userId, { requirementId: requirement.id });
      } catch (error) {
        failed += 1;
        log.warn('kstar nightly stale closure failed', {
          userId, requirementId: requirement.id, error: (error as Error).message,
        });
        continue;
      }
    }
    if (requirement.status !== 'closed' && requirement.status !== 'abandoned') continue;
    if (Date.parse(terminalAt(requirement)) < cutoff) continue;
    scanned += 1;
    const card = await readEvolutionCard(userId, evolutionCardId(requirement.id)).catch(() => null);
    if (card) {
      if (card.status === 'blocked') blockedCards.add(card.id);
      const lastReasons = card.attempts.at(-1)?.reasons || [];
      if (lastReasons.some(isDeclineReason)) declinedCards.add(card.id);
      if (['applied', 'no_change'].includes(card.status) || isEvolutionRetryExhausted(card)) {
        skipped += 1;
        continue;
      }
    }
    if (!modelAvailable) {
      skipped += 1;
      continue;
    }
    try {
      const result = await runKstarEvolutionForRequirement(userId, requirement.id, { trigger: 'nightly_catchup' });
      if (result) {
        if (result.status === 'blocked') blockedCards.add(result.id);
        const lastReasons = result.attempts?.at(-1)?.reasons || [];
        if (lastReasons.some(isDeclineReason)) declinedCards.add(result.id);
      }
      if (result && ['applied', 'awaiting_confirmation', 'no_change'].includes(result.status)) evaluated += 1;
      else skipped += 1;
    } catch (error) {
      failed += 1;
      log.warn('kstar nightly evaluation failed', {
        userId, requirementId: requirement.id, error: (error as Error).message,
      });
    }
  }
  const record: NightlyRunRecord = {
    lastRunAt: now.toISOString(),
    windowKey: windowKey(now),
    trigger,
    scanned,
    evaluated,
    skipped,
    failed,
    blocked: blockedCards.size,
    declined: declinedCards.size,
    ...(run.aborted ? { aborted: true } : {}),
  };
  await replaceKstarJsonRecord(userId, RUN_COLLECTION, {
    schemaVersion: 1,
    ownerId: userId,
    id: RUN_ID,
    ...record,
  });
  log.info('kstar nightly evolution completed', { userId, ...record });
  return record;
}

export function startKstarNightlyEvolutionLoop(userId: string): KstarNightlyEvolutionHandle {
  if (!safeId(userId)) throw new Error('invalid kstar nightly user');
  let scheduled: ScheduledBootBackgroundTask | null = null;
  let stopped = false;

  const scheduleNext = (delayMs: number): void => {
    scheduled = scheduleBootBackground('kstar:nightly-evolution-run', async () => {
      if (stopped) return;
      try {
        const settings = await readRecallCaptureSettings(userId);
        const record = await readKstarJsonRecord(userId, RUN_COLLECTION, RUN_ID)
          .then((raw) => raw as NightlyRunRecord | null)
          .catch(() => null);
        const now = new Date();
        const key = windowKey(now);
        const alreadyRan = record?.windowKey === key;
        const missedWindow = !record?.lastRunAt
          || Date.now() - Date.parse(record.lastRunAt) >= 24 * 60 * 60_000;
        const due = (!alreadyRan && inNightlyWindow(now, settings)) || (missedWindow && !inNightlyWindow(now, settings));
        if (!due) return;
        await runNightlyEvolution(userId, inNightlyWindow(now, settings) ? 'nightly' : 'catchup');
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
