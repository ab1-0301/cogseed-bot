import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('../../../../src/main/logger', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

let root: string;
let previous: string | undefined;
const uid = 'action-snapshot-user';

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-action-snapshot-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = root;
  vi.resetModules();
});
afterEach(() => {
  process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(root, { recursive: true, force: true });
});

describe('kstar/action-snapshot — 行动前快照 append-only', () => {
  it('按 session 追加预期快照，可重建且不覆盖历史', async () => {
    const { appendActionSnapshots, listActionSnapshots, forecastFromSnapshot, actionSnapshotPath } = await import('../../../../src/main/features/kstar/action-snapshot');
    const request = {
      runtimeSessionId: 'mruntime-snap', requestId: 'req-1', traceId: 'trace-1',
      skillVersionPins: [{ skillId: 'cognition-asset-template', version: '8', manifestHash: 'h' }],
    };
    const first = await appendActionSnapshots(uid, request, {
      schemaVersion: 1,
      actions: [{ sequence: 0, action: '整理材料', expectedTools: ['read_file'], expectedActors: [], expectedResult: '材料清单', acceptanceSignals: ['清单存在'] }],
      knowledge: { basis: 'read', refs: [{ kind: 'ontology', id: 'rule-materials', version: '2' }] },
    });
    const second = await appendActionSnapshots(uid, { ...request, requestId: 'req-2' }, {
      schemaVersion: 1,
      actions: [{ sequence: 0, action: '写周报', expectedTools: ['write_file'], expectedActors: [], expectedResult: '周报文件', acceptanceSignals: [] }],
      knowledge: { basis: 'not_applicable', refs: [] },
    });
    expect(first).toHaveLength(1);
    expect(first[0].envelopeSequence).toBe(0);
    expect(second[0].seq).toBe(1);
    expect(second[0].id).not.toBe(first[0].id);
    expect(second[0].knowledgePin.skillVersionPins).toEqual({ 'cognition-asset-template': '8' });
    expect(first[0].knowledgePin.declared).toEqual({
      basis: 'read', refs: [{ kind: 'ontology', id: 'rule-materials', version: '2' }],
    });
    expect(second[0].knowledgePin.declared).toEqual({ basis: 'not_applicable', refs: [] });
    const snapshots = await listActionSnapshots(uid, 'mruntime-snap');
    expect(snapshots.map((snapshot) => snapshot.seq)).toEqual([0, 1]);
    const forecast = forecastFromSnapshot(snapshots[0]);
    expect(forecast.aHat.expectedTools).toEqual(['read_file']);
    expect(forecast.rHat.summary).toBe('材料清单');
    expect(forecast.knowledge).toEqual({ basis: 'read', refs: [{ kind: 'ontology', id: 'rule-materials', version: '2' }] });
    expect(fs.readFileSync(actionSnapshotPath(uid, 'mruntime-snap'), 'utf8').trim().split('\n')).toHaveLength(2);
  });

  it('只写处理引用，不落 finalText 正文', async () => {
    const { appendRuntimeObservationRef, listRuntimeObservationRefs } = await import('../../../../src/main/features/kstar/action-snapshot');
    await appendRuntimeObservationRef(uid, {
      runtimeSessionId: 'mruntime-snap', requestId: 'req-1',
      forecastIds: ['fc-1'], finalTextChars: 12, observationRefs: ['runtime:mruntime-snap:req-1'],
    });
    const refs = await listRuntimeObservationRefs(uid, 'mruntime-snap');
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ forecastIds: ['fc-1'], finalTextChars: 12 });
    expect(JSON.stringify(refs)).not.toContain('正文');
  });
});
