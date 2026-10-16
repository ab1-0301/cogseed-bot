import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  registerPromotedRun,
  settlePromotedRun,
  listPromotedRuns,
  getPromotedRun,
  killAllPromotedRuns,
  __resetPromotedRunsForTest,
} from '../../../../src/main/features/local_agents/background_run_registry';

function handle(runId: string, over: Partial<Parameters<typeof registerPromotedRun>[0]> = {}) {
  return {
    runId,
    uid: 'user-a',
    cli: 'claude',
    pid: 4242,
    stop: vi.fn(),
    ...over,
  };
}

/** Contract: a promoted run outlives its turn, so this registry is the only
 *  thing that can still stop it (quit / user stop) and the only guard against
 *  one run id owning two live children. */
describe('local_agents › promoted run registry', () => {
  beforeEach(() => {
    __resetPromotedRunsForTest();
  });

  it('registers, lists and settles a promoted run', () => {
    registerPromotedRun(handle('run-1'));
    expect(listPromotedRuns().map((h) => h.runId)).toEqual(['run-1']);
    expect(getPromotedRun('run-1')?.pid).toBe(4242);

    settlePromotedRun('run-1');
    expect(getPromotedRun('run-1')).toBeNull();
    // settling an unknown id is not an error
    expect(() => settlePromotedRun('nope')).not.toThrow();
  });

  it('stops every live run on killAll and forgets them', () => {
    const a = handle('run-a');
    const b = handle('run-b');
    registerPromotedRun(a);
    registerPromotedRun(b);

    expect(killAllPromotedRuns('app-quit')).toBe(2);
    expect(a.stop).toHaveBeenCalledWith('app-quit');
    expect(b.stop).toHaveBeenCalledWith('app-quit');
    expect(listPromotedRuns()).toEqual([]);
    // idempotent: nothing left to stop
    expect(killAllPromotedRuns('app-quit')).toBe(0);
  });

  it('never lets one run id own two live children', () => {
    const first = handle('run-dup');
    const second = handle('run-dup', { pid: 9999 });
    registerPromotedRun(first);
    registerPromotedRun(second);

    expect(first.stop).toHaveBeenCalledWith('replaced');
    expect(getPromotedRun('run-dup')?.pid).toBe(9999);
    expect(listPromotedRuns()).toHaveLength(1);
  });

  it('keeps going when one stop throws', () => {
    const bad = handle('run-bad', { stop: vi.fn(() => { throw new Error('kill failed'); }) });
    const good = handle('run-good');
    registerPromotedRun(bad);
    registerPromotedRun(good);

    expect(killAllPromotedRuns('user-stop')).toBe(2);
    expect(good.stop).toHaveBeenCalledWith('user-stop');
    expect(listPromotedRuns()).toEqual([]);
  });
});
