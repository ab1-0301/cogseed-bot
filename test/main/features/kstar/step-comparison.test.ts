import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

let tmpDir: string;
let previous: string | undefined;
const uid = 'step-comparison-user';

beforeEach(() => {
  vi.resetModules();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-step-comparison-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = tmpDir;
});

afterEach(() => {
  if (previous === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('kstar/step-comparison — 每步与冻结预期比对', () => {
  it('computes matched/unexpected and a precision delta', async () => {
    const { computeStepComparison } = await import('../../../../src/main/features/kstar/step-comparison');

    expect(computeStepComparison(['read_file', 'write_file'], [{ name: 'read_file' }, { name: 'search' }]))
      .toMatchObject({ matchedTools: ['read_file'], unexpectedTools: ['search'], deltaA: 0.5 });
    // 无预期 → unknown（不等于 0）。
    expect(computeStepComparison([], [{ name: 'read_file' }])).toMatchObject({ deltaA: 'unknown' });
  });

  it('reads the run expectation from the action snapshots and appends monotonic steps', async () => {
    const snapshots = await import('../../../../src/main/features/kstar/action-snapshot');
    await snapshots.appendActionSnapshots(uid, { runtimeSessionId: 'mruntime-step', requestId: 'req-1' }, {
      schemaVersion: 1,
      knowledge: { basis: 'not_applicable', refs: [] },
      actions: [{
        sequence: 0, action: '整理材料', expectedTools: ['read_file', 'write_file'],
        expectedActors: [], expectedResult: '清单', acceptanceSignals: [],
      }],
    });
    const { appendStepComparison, listStepComparisons } = await import('../../../../src/main/features/kstar/step-comparison');

    const first = await appendStepComparison(uid, {
      runId: 'mruntime-step', requestId: 'req-1',
      actualTools: [{ name: 'read_file', status: 'ok' }, { name: 'search', status: 'ok' }],
    });
    const second = await appendStepComparison(uid, {
      runId: 'mruntime-step', requestId: 'req-1',
      actualTools: [{ name: 'write_file', status: 'error' }],
    });

    expect(first).toMatchObject({
      step: 1, expectedTools: ['read_file', 'write_file'],
      matchedTools: ['read_file'], unexpectedTools: ['search'], deltaA: 0.5,
    });
    expect(second).toMatchObject({ step: 2, matchedTools: ['write_file'], deltaA: 1 });
    const records = await listStepComparisons(uid, 'mruntime-step');
    expect(records.map((record) => record.step)).toEqual([1, 2]);
  });

  it('records unknown when no forecast snapshot exists for the run', async () => {
    const { appendStepComparison } = await import('../../../../src/main/features/kstar/step-comparison');
    const record = await appendStepComparison(uid, {
      runId: 'mruntime-nofcast', actualTools: [{ name: 'read_file' }],
    });
    expect(record).toMatchObject({ step: 1, expectedTools: [], deltaA: 'unknown' });
  });
});