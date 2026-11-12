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
import { evolutionCardId, readEvolutionCard } from './evolution-card';
import { runKstarEvolutionForRequirement } from './evolution-evaluate';

const log = createLogger('kstar.nightly-evolution');
const TICK_MS = 15 * 60_000;
const RUN_COLLECTION = 'evolution-nightly';
const RUN_ID = 'last-run';

export interface KstarNightlyEvolutionHandle {
  stop(): void;
}

interface NightlyRunRecord {
  lastRunAt?: string;
  windowKey?: string;
  trigger?: 'nightly' | 'catchup';
  scanned?: number;
  evaluated?: number;
  skipped?: number;
  failed?: number;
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

export async function runNightlyEvolution(userId: string, trigger: 'nightly' | 'catchup' = 'nightly'): Promise<NightlyRunRecord> {  const now = new Date();
  const cutoff = now.getTime() - 24 * 60 * 60_000;
  let scanned = 0;
  let evaluated = 0;
  let skipped = 0;
  let failed = 0;
  let modelAvailable = false;
  try {
    modelAvailable = hasConfiguredModel().configured;
  } catch {
    modelAvailable = false;
  }
  const requirements = await listKstarRequirements(userId);
  for (const requirement of requirements) {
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
    if (card && ['applied', 'no_change'].includes(card.status)) {
      skipped += 1;
      continue;
    }
    if (!modelAvailable) {
      skipped += 1;
      continue;
    }
    try {
      const result = await runKstarEvolutionForRequirement(userId, requirement.id, { trigger: 'nightly_catchup' });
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
