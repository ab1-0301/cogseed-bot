import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { drainMainRuntimeForTest } from '../../helpers/drain-main-runtime';

vi.mock('../../../src/main/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

let tmpDir: string;
let prevWs: string | undefined;
const TEST_UID = 'u1';
const ROUTINE = 'auto-release-report';

beforeEach(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-pb-routines-'));
  prevWs = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = tmpDir;
  vi.resetModules();
  const users = await import('../../../src/main/features/users');
  users.activateUser(TEST_UID);
});

afterEach(async () => {
  await drainMainRuntimeForTest();
  process.env.COGSEED_WORKSPACE_ROOT = prevWs;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function load() {
  return import('../../../src/main/features/personal_bot_routine_runs');
}

const weekly = ['2026-11-02T01:00:00.000Z', '2026-11-09T01:00:00.000Z', '2026-11-16T01:00:00.000Z'];

describe('routine ledger — one trigger point dispatches once', () => {
  it('reserves a trigger point exactly once', async () => {
    const ledger = await load();
    const first = await ledger.reserveRoutineRun(TEST_UID, {
      routineId: ROUTINE,
      plannedAtUtc: weekly[1],
      source: 'normal_schedule',
      conversationId: 'conv-1',
      requestId: 'req-1',
    });
    expect(first.ok).toBe(true);

    const second = await ledger.reserveRoutineRun(TEST_UID, {
      routineId: ROUTINE,
      plannedAtUtc: weekly[1],
      source: 'normal_schedule',
      conversationId: 'conv-1',
      requestId: 'req-2',
    });
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.reason).toBe('already_reserved');
      expect(second.run?.requestId).toBe('req-1');
    }
    expect(await ledger.listRoutineRuns(TEST_UID, ROUTINE)).toHaveLength(1);
  });

  it('keeps one winner when two scheduler ticks reserve concurrently', async () => {
    const ledger = await load();
    const attempts = await Promise.all(Array.from({ length: 6 }, (_, index) => ledger.reserveRoutineRun(TEST_UID, {
      routineId: ROUTINE,
      plannedAtUtc: weekly[2],
      source: 'normal_schedule',
      requestId: `req-${index}`,
    })));
    expect(attempts.filter((item) => item.ok)).toHaveLength(1);
    expect(await ledger.listRoutineRuns(TEST_UID, ROUTINE)).toHaveLength(1);
  });

  it('rejects a malformed routine or planned time', async () => {
    const ledger = await load();
    expect(await ledger.reserveRoutineRun(TEST_UID, { routineId: '../x', plannedAtUtc: weekly[0], source: 'normal_schedule' }))
      .toMatchObject({ ok: false, reason: 'invalid' });
    expect(await ledger.reserveRoutineRun(TEST_UID, { routineId: ROUTINE, plannedAtUtc: 'not-a-time', source: 'normal_schedule' }))
      .toMatchObject({ ok: false, reason: 'invalid' });
  });

  it('names a manual trial apart from a scheduled trigger', async () => {
    const ledger = await load();
    await ledger.reserveRoutineRun(TEST_UID, {
      routineId: ROUTINE, plannedAtUtc: weekly[0], source: 'manual_trial', requestId: 'req-trial',
    });
    const [run] = await ledger.listRoutineRuns(TEST_UID, ROUTINE);
    expect(run.source).toBe('manual_trial');
    // A trial must not consume the next scheduled trigger point.
    expect(await ledger.reserveRoutineRun(TEST_UID, {
      routineId: ROUTINE, plannedAtUtc: weekly[1], source: 'normal_schedule',
    })).toMatchObject({ ok: true });
  });
});

describe('routine ledger — restart reconciliation', () => {
  it('only queries a reserved dispatch and never re-dispatches it', async () => {
    const ledger = await load();
    await ledger.reserveRoutineRun(TEST_UID, {
      routineId: ROUTINE, plannedAtUtc: weekly[1], source: 'normal_schedule',
      conversationId: 'conv-1', requestId: 'req-1',
    });
    const resolveRequest = vi.fn(async () => ({ state: 'unknown' as const }));

    const result = await ledger.reconcileRoutineRuns(TEST_UID, { resolveRequest });
    expect(resolveRequest).toHaveBeenCalledWith({ requestId: 'req-1', conversationId: 'conv-1', plannedAtUtc: weekly[1] });
    expect(result).toEqual({ checked: 1, awaiting: 1, completed: 0 });

    const run = await ledger.readRoutineRun(TEST_UID, ROUTINE, weekly[1]);
    expect(run).toMatchObject({ status: 'awaiting_reconciliation', reason: 'result_unknown' });

    // A second reconcile must not resurrect the trigger point as dispatchable.
    const again = await ledger.reserveRoutineRun(TEST_UID, {
      routineId: ROUTINE, plannedAtUtc: weekly[1], source: 'normal_schedule',
    });
    expect(again).toMatchObject({ ok: false, reason: 'already_reserved' });
  });

  it('attaches the original task when the send can be found', async () => {
    const ledger = await load();
    await ledger.reserveRoutineRun(TEST_UID, {
      routineId: ROUTINE, plannedAtUtc: weekly[2], source: 'normal_schedule', requestId: 'req-9',
    });
    const result = await ledger.reconcileRoutineRuns(TEST_UID, {
      resolveRequest: async () => ({ state: 'found', taskId: 'cogseed-task-9' }),
    });
    expect(result.completed).toBe(1);
    expect(await ledger.readRoutineRun(TEST_UID, ROUTINE, weekly[2]))
      .toMatchObject({ status: 'dispatched', taskId: 'cogseed-task-9' });
  });

  it('closes a trigger point once the send is proven unsent', async () => {
    const ledger = await load();
    await ledger.reserveRoutineRun(TEST_UID, {
      routineId: ROUTINE, plannedAtUtc: weekly[0], source: 'normal_schedule', requestId: 'req-3',
    });
    await ledger.reconcileRoutineRuns(TEST_UID, { resolveRequest: async () => ({ state: 'not_sent' }) });
    expect(await ledger.readRoutineRun(TEST_UID, ROUTINE, weekly[0]))
      .toMatchObject({ status: 'skipped', reason: 'not_sent' });
  });

  it('treats a throwing lookup as unknown instead of retrying the dispatch', async () => {
    const ledger = await load();
    await ledger.reserveRoutineRun(TEST_UID, {
      routineId: ROUTINE, plannedAtUtc: weekly[0], source: 'normal_schedule', requestId: 'req-4',
    });
    const result = await ledger.reconcileRoutineRuns(TEST_UID, {
      resolveRequest: async () => { throw new Error('disk busy'); },
    });
    expect(result.awaiting).toBe(1);
    expect(await ledger.readRoutineRun(TEST_UID, ROUTINE, weekly[0]))
      .toMatchObject({ status: 'awaiting_reconciliation' });
  });

  it('leaves finished runs alone', async () => {
    const ledger = await load();
    await ledger.reserveRoutineRun(TEST_UID, { routineId: ROUTINE, plannedAtUtc: weekly[0], source: 'normal_schedule' });
    await ledger.updateRoutineRun(TEST_UID, ROUTINE, weekly[0], { status: 'completed' });
    const resolveRequest = vi.fn(async () => ({ state: 'unknown' as const }));
    expect(await ledger.reconcileRoutineRuns(TEST_UID, { resolveRequest })).toEqual({ checked: 0, awaiting: 0, completed: 0 });
    expect(resolveRequest).not.toHaveBeenCalled();
  });
});

describe('routine ledger — missed runs', () => {
  it('defaults to skipping and only replays the latest point under run_once', async () => {
    const ledger = await load();
    expect(ledger.decideMissedRunAction('skip', 3)).toBe('skip');
    expect(ledger.decideMissedRunAction('run_once', 3)).toBe('run_once');
    expect(ledger.decideMissedRunAction('ask', 1)).toBe('ask');
    expect(ledger.decideMissedRunAction('run_once', 0)).toBe('skip');

    expect(ledger.planMissedTriggerPoints(weekly, 'run_once')).toEqual([
      { plannedAtUtc: weekly[0], status: 'skipped' },
      { plannedAtUtc: weekly[1], status: 'skipped' },
      { plannedAtUtc: weekly[2], status: 'run' },
    ]);
    expect(ledger.planMissedTriggerPoints(weekly, 'ask')).toEqual([
      { plannedAtUtc: weekly[0], status: 'skipped' },
      { plannedAtUtc: weekly[1], status: 'skipped' },
      { plannedAtUtc: weekly[2], status: 'pending' },
    ]);
    expect(ledger.planMissedTriggerPoints(weekly, 'skip').every((item) => item.status === 'skipped')).toBe(true);
  });

  it('never offers a point that was already dispatched as replayable', async () => {
    const ledger = await load();
    await ledger.reserveRoutineRun(TEST_UID, { routineId: ROUTINE, plannedAtUtc: weekly[2], source: 'normal_schedule' });
    expect(await ledger.latestReplayableMissedRun(TEST_UID, ROUTINE, weekly)).toBe(weekly[1]);
    expect(await ledger.latestReplayableMissedRun(TEST_UID, ROUTINE, [weekly[2]])).toBeNull();
  });

  it('survives a damaged ledger line without losing the rest', async () => {
    const ledger = await load();
    await ledger.reserveRoutineRun(TEST_UID, { routineId: ROUTINE, plannedAtUtc: weekly[0], source: 'normal_schedule' });
    const file = path.join(tmpDir, TEST_UID, 'local', 'personal_bot', 'routine-runs.jsonl');
    fs.appendFileSync(file, '{not json\n');
    await ledger.reserveRoutineRun(TEST_UID, { routineId: ROUTINE, plannedAtUtc: weekly[1], source: 'normal_schedule' });
    expect((await ledger.listRoutineRuns(TEST_UID, ROUTINE)).map((row) => row.plannedAtUtc))
      .toEqual([weekly[1], weekly[0]]);
  });
});

describe('missed boundary calculation', () => {
  const NOW = new Date('2026-11-24T05:00:00.000Z'); // local 13:00 in Asia/Shanghai

  it('finds the most recent daily or weekly boundary in the past', async () => {
    const ledger = await load();
    const daily = ledger.latestMissedBoundary({ type: 'daily', hour: 9, minute: 0 }, NOW);
    expect(daily).toBeTruthy();
    expect(new Date(daily!).getHours()).toBe(9);
    expect(new Date(daily!).getTime()).toBeLessThan(NOW.getTime());

    const weekly = ledger.latestMissedBoundary({ type: 'weekly', weekday: 1, hour: 10, minute: 30 }, NOW);
    expect(weekly).toBeTruthy();
    expect(new Date(weekly!).getDay()).toBe(1);
    expect(new Date(weekly!).getMinutes()).toBe(30);
  });

  it('never offers a boundary that already ran or is still ahead', async () => {
    const ledger = await load();
    const daily = ledger.latestMissedBoundary({ type: 'daily', hour: 23, minute: 59 }, NOW);
    // 23:59 today is still ahead -> yesterday's slot.
    expect(new Date(daily!).getTime()).toBeLessThan(NOW.getTime());
    expect(new Date(daily!).getDate()).toBe(new Date(NOW).getDate() - 1);

    const ran = ledger.latestMissedBoundary({ type: 'daily', hour: 9, minute: 0 }, NOW, {
      lastRunAt: new Date('2026-11-24T01:00:00.000Z').toISOString(),
    });
    expect(ran).toBeNull();
  });

  it('stays inside the lookback window', async () => {
    const ledger = await load();
    const old = ledger.latestMissedBoundary({ type: 'one_time', at: '2026-01-01T00:00:00.000Z' }, NOW);
    expect(old).toBeNull();
  });

  it('handles a monthly day that does not exist in the previous month', async () => {
    const ledger = await load();
    const monthly = ledger.latestMissedBoundary({ type: 'monthly', day: 31, hour: 9, minute: 0 }, new Date('2026-03-15T05:00:00.000Z'));
    expect(monthly).toBeTruthy();
    // February has no 31st -> clamped to its last day.
    expect(new Date(monthly!).getDate()).toBe(28);
  });
});
