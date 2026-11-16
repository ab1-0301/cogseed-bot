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
});
