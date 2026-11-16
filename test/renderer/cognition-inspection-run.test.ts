import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const core = readFileSync(resolve(__dirname, '../../src/renderer/modules/cognition-assets/core.js'), 'utf8');

describe('手动巡检入口', () => {
  it('使用本次运行结果，不再回读旧巡检列表', async () => {
    const invoke = vi.fn(async (channel: string) => {
      if (channel === 'recall.inspection.run') {
        return { ok: true, run: { id: 'two-homes:1', findings: [{ key: 'a' }, { key: 'b' }], scanned: 2 } };
      }
      throw new Error('unexpected channel ' + channel);
    });
    const window: any = { cogseed: { invoke } };
    runInNewContext(core, { window, setTimeout, clearTimeout });
    const NS = window.CogAssets;
    NS.reload = vi.fn(async () => {});
    await NS.actions.runInspection();
    expect(invoke.mock.calls.map(([channel]) => channel)).toEqual(['recall.inspection.run']);
    expect(NS.store.inspection.latestRun).toMatchObject({ id: 'two-homes:1', scanned: 2 });
  });

  it('立即维护按两家巡检结果报告发现数', async () => {
    const invoke = vi.fn(async (channel: string) => {
      if (channel === 'recall.maintenance.run') {
        return { ok: true, inspection: { findings: [{ key: 'a' }, { key: 'b' }] }, cleanup: { items: [], uncertain: [] } };
      }
      throw new Error('unexpected channel ' + channel);
    });
    const uiToast = vi.fn();
    const window: any = { cogseed: { invoke }, uiToast };
    runInNewContext(core, { window, setTimeout, clearTimeout });
    const NS = window.CogAssets;
    NS.reload = vi.fn(async () => {});
    await NS.actions.runMaintenance();
    expect(invoke.mock.calls.map(([channel]) => channel)).toEqual(['recall.maintenance.run']);
    expect(uiToast.mock.calls[0][0]).toContain('2');
  });
});
