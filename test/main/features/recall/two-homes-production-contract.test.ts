import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('../../../../src/main/logger', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

let root: string;
let previous: string | undefined;
const uid = 'two-homes-production-user';
const AT = '2026-11-01T00:00:00.000Z';

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-two-homes-production-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = root;
  vi.resetModules();
});
afterEach(() => {
  process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(root, { recursive: true, force: true });
});

function sourceRef() {
  return { kind: 'conversation', subtype: 'session', id: 'conv-1', scope: 'conversation', title: 'fixture' };
}

function candidateRecord(id: string, proposalTarget: string) {
  return {
    schemaVersion: 2, ownerId: uid, id, status: 'pending_review', origin: 'capture',
    judgment: 'fixture judgment', value: 'fixture value', summary: 'fixture',
    suggestedType: 'cognition', suggestedScope: 'general', suggestedAction: 'create', risk: 'low',
    proposalTarget,
    sourceRefs: [sourceRef()], evidenceRefs: [sourceRef()],
    createdAt: AT, updatedAt: AT, expiresAt: '2027-11-01T00:00:00.000Z',
  };
}

function seedRetiredStore(): void {
  const store = {
    schemaVersion: 1,
    objects: {},
    appliedDeltas: {},
    appliedOrder: [],
    updatedAt: AT,
    compatibility: {
      mode: 'unified', revision: 1,
      records: { candidates: { 'cand-old': candidateRecord('cand-old', 'cognition') } },
      po: { groups: [], trash: [] },
      pendingProjection: false, migratedAt: AT,
      assetRetirement: { version: 1, at: AT, retiredIds: [] },
      assetShellRetirement: { version: 1, at: AT, retiredObjectIds: [], aliasIds: [] },
    },
  };
  const dir = path.join(root, uid, 'cloud', 'cognition');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'cognition-store.json'), JSON.stringify(store, null, 2));
}

function input(proposalTarget?: string) {
  return {
    judgment: 'fixture judgment', summary: 'fixture', suggestedType: 'cognition',
    suggestedScope: 'general', suggestedAction: 'create', risk: 'low',
    sourceRefs: [sourceRef()], evidenceRefs: [sourceRef()],
    ...(proposalTarget !== undefined ? { proposalTarget } : {}),
  };
}

describe('两家生产契约', () => {
  it('退役账号拒绝 cognition/joint/未声明 target 的新候选', async () => {
    seedRetiredStore();
    const candidates = await import('../../../../src/main/features/recall/candidate-service');
    for (const target of ['cognition', 'joint', undefined]) {
      await expect(candidates.saveRecallCandidate(uid, input(target))).rejects.toMatchObject({
        code: 'two_homes_target_retired',
      });
    }
    const submission = await import('../../../../src/main/features/cognition/candidate-submission');
    await expect(submission.submitCognitionCandidate(uid, input('cognition') as never)).rejects.toMatchObject({
      code: 'two_homes_target_retired',
    });
  });

  it('退役账号拒绝旧 pending 候选确认，不再走资产晋升', async () => {
    seedRetiredStore();
    const candidates = await import('../../../../src/main/features/recall/candidate-service');
    await expect(candidates.promoteRecallCandidate(uid, 'cand-old', { actor: 'user' }))
      .rejects.toMatchObject({ code: 'two_homes_target_retired' });
  });

  it('壳退役后任何新资产写入都被最终存储闸门拒绝', async () => {
    seedRetiredStore();
    const bridge = await import('../../../../src/main/features/cognition_bridge');
    await expect(bridge.persistCognitionSource(uid, 'ability-assets', 'aa-new', {
      schemaVersion: 2, ownerId: uid, id: 'aa-new', type: 'cognition', title: 'new',
      statement: 'new', scope: 'general', status: 'active', version: '1',
      lifecycleStatus: 'user_confirmed_unverified', maturity: 'bud', evidenceRefs: [],
      candidateId: '', reviewDecisionId: '', createdAt: AT, updatedAt: AT,
    }, async () => {})).rejects.toMatchObject({ code: 'ABILITY_ASSETS_RETIRED_READ_ONLY' });
  });
});
