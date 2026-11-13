import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const runnerCapture = vi.hoisted(() => ({ params: null as null | Record<string, unknown> }));
vi.mock('../../../../src/main/logger', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock('../../../../src/main/features/auth', () => ({ hasConfiguredModel: () => ({ configured: true }) }));
vi.mock('../../../../src/main/model/core-agent/runner', () => ({
  buildRunner: vi.fn(async (params: Record<string, unknown>) => {
    runnerCapture.params = params;
    return {
      runner: {
        run: async () => ({ text: '{"skip":true}', meta: { aborted: false, error: null } }),
      },
    };
  }),
}));

let tmp: string;
let previous: string | undefined;
const UID = 'user-model-order';

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  runnerCapture.params = null;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-model-order-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = tmp;
});

afterEach(() => {
  if (previous === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('KSTAR evolution model order', () => {
  it('passes the console model candidates to the ontology drafting runner in order', async () => {
    const { evolveOntologyFromReview } = await import('../../../../src/main/features/kstar/evolution-ontology');
    const now = new Date().toISOString();
    const card = {
      schemaVersion: 1, ownerId: UID, id: 'kev-ksreq-model-order', requirementId: 'ksreq-model-order',
      status: 'evaluating', riskClass: 'content', reviewIds: ['review-1'],
      evidence: { episodeIds: ['episode-1'], projectionId: 'projection-1' },
      targets: [], attempts: [], createdAt: now, updatedAt: now,
    } as never;
    const review = {
      id: 'review-1', lesson: '下次先确认口径再动手', outcome: 'worse_than_expected', attribution: 'rule_gap',
      confidence: 0.9, evidenceRefs: [], reviewState: 'confirmed', needsConfirmation: false,
      reason: '没有先确认口径', expectedResult: '', actualResult: '', deltaR: 0, deltaA: 0,
    } as never;
    const episode = {
      id: 'episode-1', evidenceRefs: [], projectionId: 'projection-1', t: { userGoal: '完成检查' },
    } as never;
    const result = await evolveOntologyFromReview(UID, { card, attempt: 1, review, episode }, {
      modelCandidates: [{ provider: 'provider-one', model: 'model-one' }, { provider: 'provider-two', model: 'model-two' }],
    });
    expect(result.status).toBe('skipped');
    expect(result.reason).toBe('model_declined');
    expect(runnerCapture.params?.modelCandidates).toEqual([
      { provider: 'provider-one', model: 'model-one' },
      { provider: 'provider-two', model: 'model-two' },
    ]);
  });

  it('keeps the system default route when no candidates are configured', async () => {
    const { evolveOntologyFromReview } = await import('../../../../src/main/features/kstar/evolution-ontology');
    const now = new Date().toISOString();
    const card = {
      schemaVersion: 1, ownerId: UID, id: 'kev-ksreq-model-default', requirementId: 'ksreq-model-default',
      status: 'evaluating', riskClass: 'content', reviewIds: ['review-2'],
      evidence: { episodeIds: ['episode-2'], projectionId: 'projection-2' },
      targets: [], attempts: [], createdAt: now, updatedAt: now,
    } as never;
    const review = {
      id: 'review-2', lesson: '先对齐再执行', outcome: 'worse_than_expected', attribution: 'rule_gap',
      confidence: 0.9, evidenceRefs: [], reviewState: 'confirmed', needsConfirmation: false,
      reason: '没有对齐', expectedResult: '', actualResult: '', deltaR: 0, deltaA: 0,
    } as never;
    const episode = {
      id: 'episode-2', evidenceRefs: [], projectionId: 'projection-2', t: { userGoal: '完成检查' },
    } as never;
    await evolveOntologyFromReview(UID, { card, attempt: 1, review, episode }, {});
    expect(runnerCapture.params).not.toHaveProperty('modelCandidates');
  });
});
