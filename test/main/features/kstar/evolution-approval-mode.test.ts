import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { UID, seedKstarFormation, ruleProposal } from '../../../helpers/kstar-formation-fixture';

let root: string;
let previous: string | undefined;
beforeEach(() => {
  vi.resetModules();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'kstar-approval-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = root;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await (await import('../../../helpers/drain-main-runtime')).drainMainRuntimeForTest(UID);
  if (previous === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(root, { recursive: true, force: true });
});

describe('event-driven approval split', () => {
  it('keeps nightly work manual and task-time work automatic', async () => {
    const { evolutionApprovalMode } = await import('../../../../src/main/features/kstar/evolution-approval');
    expect(evolutionApprovalMode('nightly_catchup')).toBe('manual');
    expect(evolutionApprovalMode('manual')).toBe('manual');
    expect(evolutionApprovalMode(undefined)).toBe('manual');
    expect(evolutionApprovalMode('review_confirmed')).toBe('auto');
    expect(evolutionApprovalMode('requirement_closed')).toBe('auto');
    expect(evolutionApprovalMode('requirement_abandoned')).toBe('auto');
  });

  it('commits a task-time ontology change without a pending confirmation card', async () => {
    const f = await seedKstarFormation();
    const evaluator = await import('../../../../src/main/features/kstar/evolution-evaluate');
    const service = await import('../../../../src/main/features/recall/candidate-service');
    const ontology = await import('../../../../src/main/features/cognition/ontology/service');
    const model = vi.fn(async () => JSON.stringify(ruleProposal(f.review.id, f.episode.id)));
    const card = await evaluator.evaluateKstarEvolution(UID, f.requirement.id, { runModel: model, trigger: 'requirement_closed' });
    expect(card?.status).toBe('applied');
    expect(card?.approvalMode).toBe('auto');
    expect(card?.targets).toMatchObject([{ kind: 'ontology', status: 'applied', autoApply: true }]);
    expect(ontology.readOntologyDocument(UID).records['rule-kstar-verify']).toBeDefined();
    expect((await service.listRecallCandidates(UID)).filter(row => row.kstarProvenance)).toHaveLength(1);
    expect((await service.listRecallCandidates(UID)).find(row => row.kstarProvenance)?.status).toBe('integrated');
  });

  it('commits a pending review draft even when the nightly draft toggle is off', async () => {
    const f = await seedKstarFormation();
    const reviews = await import('../../../../src/main/features/kstar/review-service');
    await reviews.saveKstarReviewRecord(UID, {
      ...f.review, reviewState: 'inferred', reviewStatus: 'pending', confirmedAt: undefined,
    } as Parameters<typeof reviews.saveKstarReviewRecord>[1], f.episode.evidenceRefs);
    const settings = await import('../../../../src/main/features/recall/capture-settings');
    await settings.updateRecallCaptureSettings(UID, { kstarDraftsEnabled: false });
    const evaluator = await import('../../../../src/main/features/kstar/evolution-evaluate');
    const ontology = await import('../../../../src/main/features/cognition/ontology/service');
    const model = vi.fn(async () => JSON.stringify(ruleProposal(f.review.id, f.episode.id)));
    const card = await evaluator.evaluateKstarEvolution(UID, f.requirement.id, { runModel: model, trigger: 'requirement_closed' });
    expect(card?.status).toBe('applied');
    expect(card?.targets).toMatchObject([{ kind: 'ontology', status: 'applied', autoApply: true }]);
    expect(ontology.readOntologyDocument(UID).records['rule-kstar-verify']).toBeDefined();
    expect(await reviews.readKstarReview(UID, f.episode.id)).toMatchObject({
      reviewStatus: 'confirmed', reviewState: 'confirmed', inferenceMethod: 'auto',
    });
  });

  it('keeps a nightly ontology outcome waiting for the user', async () => {
    const f = await seedKstarFormation();
    const evaluator = await import('../../../../src/main/features/kstar/evolution-evaluate');
    const service = await import('../../../../src/main/features/recall/candidate-service');
    const ontology = await import('../../../../src/main/features/cognition/ontology/service');
    const model = vi.fn(async () => JSON.stringify(ruleProposal(f.review.id, f.episode.id)));
    const card = await evaluator.evaluateKstarEvolution(UID, f.requirement.id, { runModel: model, trigger: 'nightly_catchup' });
    expect(card?.status).toBe('awaiting_confirmation');
    expect(card?.approvalMode).toBe('manual');
    expect(card?.targets).toMatchObject([{ kind: 'ontology', status: 'awaiting_confirmation', autoApply: false }]);
    expect(ontology.readOntologyDocument(UID).records['rule-kstar-verify']).toBeUndefined();
    expect((await service.listRecallCandidates(UID)).find(row => row.kstarProvenance)?.status).toBe('pending_review');
  });
});
