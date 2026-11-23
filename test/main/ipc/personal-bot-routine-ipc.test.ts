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
const ROUTINE = 'at_ab0000aa';

beforeEach(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-pb-ipc-'));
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

async function loadHandlers() {
  const { invokeHandlers } = await import('../../../src/main/ipc/personal-bot');
  const ctx = { userId: TEST_UID } as any;
  return { invokeHandlers, ctx };
}

describe('personal_bot IPC — routine ledger', () => {
  it('lists the trigger points of one routine', async () => {
    const ledger = await import('../../../src/main/features/personal_bot_routine_runs');
    await ledger.reserveRoutineRun(TEST_UID, {
      routineId: ROUTINE, plannedAtUtc: '2026-11-16T01:00:00.000Z', source: 'normal_schedule',
    });
    await ledger.reserveRoutineRun(TEST_UID, {
      routineId: ROUTINE, plannedAtUtc: '2026-11-23T01:00:00.000Z', source: 'normal_schedule',
    });

    const { invokeHandlers, ctx } = await loadHandlers();
    const result = await invokeHandlers['personal_bot.routine_runs']({ routineId: ROUTINE }, ctx) as any;
    expect(result.routineId).toBe(ROUTINE);
    expect(result.runs.map((run: any) => run.plannedAtUtc)).toEqual([
      '2026-11-23T01:00:00.000Z',
      '2026-11-16T01:00:00.000Z',
    ]);
  });

  it('returns no rows without a routine id instead of guessing one', async () => {
    const { invokeHandlers, ctx } = await loadHandlers();
    expect(await invokeHandlers['personal_bot.routine_runs']({}, ctx)).toEqual({ routineId: '', runs: [] });
  });

  it('parks an unprovable dispatch when reconciled by hand and sends nothing', async () => {
    const ledger = await import('../../../src/main/features/personal_bot_routine_runs');
    await ledger.reserveRoutineRun(TEST_UID, {
      routineId: ROUTINE, plannedAtUtc: '2026-11-23T01:00:00.000Z', source: 'normal_schedule',
    });
    const { invokeHandlers, ctx } = await loadHandlers();
    const result = await invokeHandlers['personal_bot.reconcile_routine']({ routineId: ROUTINE }, ctx) as any;
    expect(result).toMatchObject({ checked: 1, awaiting: 1 });
    const [run] = await ledger.listRoutineRuns(TEST_UID, ROUTINE);
    expect(run.status).toBe('awaiting_reconciliation');
  });

  it('rejects reconcile without a routine id', async () => {
    const { invokeHandlers, ctx } = await loadHandlers();
    await expect(invokeHandlers['personal_bot.reconcile_routine']({}, ctx)).rejects.toThrow();
  });
});
