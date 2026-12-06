import { setImmediate as nextTurn } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { AppError } from '../../src/main/infra/errors';
import { RoutineScheduler } from '../../src/main/orchestration/routine-scheduler';
import { RunStore } from '../../src/main/runtime/run-store';
import { fixture } from './fixtures';

it.each(['once','one_time'])('consumes a missed %s trigger with skip exactly once and isolates catch-up errors', async type => {
  const f = await fixture(), notify = vi.fn();
  const start = vi.fn(() => { throw new AppError('E_TEST_START','fixture failure'); });
  const scheduler = new RoutineScheduler(f.db, 'device', start, () => undefined, notify);
  try {
    const at = new Date(Date.now() - 180_000).toISOString(), schedule = { type, at };
    for (const policy of ['skip','catch_up'] as const) scheduler.create({ id:policy, content:policy, schedule, missed_policy:policy });
    scheduler.reconcile(); scheduler.reconcile();
    expect(f.db.prepare('SELECT status FROM routine_runs').all()).toEqual([{status:'missed'},{status:'missed'}]);
    expect(scheduler.list().find(t=>t.id==='skip')).toMatchObject({ enabled:false, next_run_at:undefined });
    expect(scheduler.list().find(t=>t.id==='catch_up')?.pausedReason).toBe('E_TEST_START');
    expect(start).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls.filter(([,body])=>String(body).startsWith('skip '))).toHaveLength(1);
  } finally { scheduler.dispose(); await f.close(); }
});

it.each(['timezone_changed','device_changed','removed'])('advances overlapping intervals and preserves %s when an in-flight run fails', async outcome => {
  const f = await fixture(), store = new RunStore(f.db), notify = vi.fn();
  let rejectRun!: (err: Error) => void;
  const result = new Promise<string>((_, reject) => { rejectRun = reject; });
  const start = vi.fn((task: {content:string}, id:string) => {
    const cid = f.threads.create('personal-assistant',null,task.content);
    store.reserve(id,cid,'personal-assistant'); return { id, result };
  });
  const scheduler = new RoutineScheduler(f.db, 'device', start, () => undefined, notify);
  try {
    scheduler.create({ id:'repeat',content:'Review',schedule:{type:'interval',minutes:10},personal_bot:{agentId:'personal-assistant'} });
    scheduler.triggerNow('repeat');
    f.db.prepare('UPDATE routines SET next_at=? WHERE id=?').run(new Date(Date.now()-2000).toISOString(),'repeat');
    scheduler.reconcile(); scheduler.reconcile();
    expect(start).toHaveBeenCalledTimes(1);
    expect(Date.parse(scheduler.list()[0]!.next_run_at!)).toBeGreaterThan(Date.now());
    if (outcome === 'removed') scheduler.remove('repeat');
    else {
      f.db.prepare(outcome==='device_changed' ? "UPDATE routines SET device='elsewhere'" : "UPDATE routines SET zone='elsewhere'").run();
      scheduler.reconcile();
    }
    rejectRun(new Error('failed during execution'));
    await nextTurn();
    if (outcome === 'removed') {
      expect(scheduler.list()).toEqual([]);
      expect(notify).not.toHaveBeenCalled();
    } else {
      expect(scheduler.botList('personal-assistant')[0]?.pausedReason).toBe(outcome);
      expect(f.db.prepare('SELECT failure_count,paused FROM routines').get()).toEqual({failure_count:1,paused:outcome});
    }
  } finally { scheduler.dispose(); await f.close(); }
});
