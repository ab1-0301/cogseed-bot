import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { UID, seedKstarFormation } from '../../../helpers/kstar-formation-fixture';

let previous: string | undefined;
let workspace: string;

beforeEach(() => {
  vi.resetModules();
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'kstar-ontology-md-'));
  process.env.COGSEED_WORKSPACE_ROOT = workspace;
});

afterEach(async () => {
  await (await import('../../../helpers/drain-main-runtime')).drainMainRuntimeForTest(UID);
  if (previous === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(workspace, { recursive: true, force: true });
});

async function draft() {
  const source = await seedKstarFormation({ formalGroupSource: true, grant: false });
  const reviews = await import('../../../../src/main/features/kstar/review-service');
  await reviews.saveKstarReviewRecord(UID, {
    ...source.review, reviewState: 'inferred', reviewStatus: 'pending', confirmedAt: undefined,
  }, source.episode.evidenceRefs);
  const store = await import('../../../../src/main/features/cognition/ontology-md/store');
  await store.createOntologyMd(UID, { id: 'private-review', title: 'Private review', access: 'owner_only' });
  await store.createOntologyMd(UID, { id: 'shared-review', title: 'Shared review', access: 'task' });
  const runModel = vi.fn(async ({ message }: { message: string }) => {
    expect(JSON.parse(message).ontologies.map(({ id }: { id: string }) => id)).toEqual(['private-review']);
    return JSON.stringify({ ontologyId: 'private-review', summary: 'Keep a verification section.',
      evidence: [`kstar-review:${source.review.id}`],
      mutation: { kind: 'upsertRule', title: 'Verify the report', body: 'Include a verification section before delivery.' } });
  });
  const { evaluateKstarEvolution } = await import('../../../../src/main/features/kstar/evolution-evaluate');
  const card = await evaluateKstarEvolution(UID, source.requirement.id, { trigger: 'manual', runModel });
  expect(card?.status).toBe('awaiting_confirmation');
  expect(runModel).toHaveBeenCalledTimes(1);
  const target = card!.targets[0];
  if (target.kind !== 'ontology') throw new Error('expected ontology target');
  const { readCognitionScanProposal } = await import('../../../../src/main/features/cognition/scan/store');
  const proposal = await readCognitionScanProposal(UID, target.candidateId);
  expect(proposal?.ontologyMdPatch).toMatchObject({ ontologyId: 'private-review', expectedVersion: 1 });
  expect(store.readOntologyMd(UID, 'private-review')?.parsed.rules).toEqual([]);
  return { source, reviews, store, proposal: proposal! };
}

it('approves a Markdown proposal through the scan inbox, writes one version, and records the same confirmed source', async () => {
  const { source, reviews, store, proposal } = await draft();
  const { resolveCognitionScanProposal } = await import('../../../../src/main/features/cognition/scan/proposals');
  const { describeScanProposal } = await import('../../../../src/main/features/cognition/scan/inbox-view');
  expect(describeScanProposal(UID, proposal)).toMatchObject({
    targetKind: 'ontology', moduleTitle: 'Private review', targetTitle: 'Verify the report',
    createFields: expect.arrayContaining([{ key: 'requirement', value: 'Include a verification section before delivery.' }]),
  });
  await expect(resolveCognitionScanProposal(UID, proposal.id, 'approve', { actor: 'system' }))
    .rejects.toThrow(/user|human|approval/i);
  const approved = await resolveCognitionScanProposal(UID, proposal.id, 'approve');
  expect(approved).toMatchObject({ status: 'applied', resolution: { ontologyRevision: 2 } });
  expect(await resolveCognitionScanProposal(UID, proposal.id, 'approve')).toEqual(approved);
  expect(store.readOntologyMd(UID, 'private-review')?.parsed).toMatchObject({
    meta: { version: 2, access: 'owner_only' }, rules: [{ title: 'Verify the report' }],
  });
  expect(store.readOntologyMd(UID, 'shared-review')?.parsed.rules).toEqual([]);
  expect(await reviews.readKstarReview(UID, source.episode.id)).toMatchObject({ reviewStatus: 'confirmed' });
  const { readEvolutionCard } = await import('../../../../src/main/features/kstar/evolution-card');
  expect(await readEvolutionCard(UID, source.card.id)).toMatchObject({ status: 'applied', targets: [{ appliedRevision: 2 }] });
  const { parseMdEvolutionCommandId } = await import('../../../../src/main/features/kstar/evolution-ontology-md');
  const command = parseMdEvolutionCommandId(approved.resolution!.commandId!);
  expect(command).toEqual({ cardId: source.card.id, ontologyId: 'private-review', prevVersion: 1 });
  const rollback = await store.rollbackOntologyMd(UID, command!.ontologyId, command!.prevVersion);
  expect(rollback.parsed).toMatchObject({ meta: { version: 3, access: 'owner_only' }, rules: [] });
  expect(store.readOntologyMdVersion(UID, 'private-review', 2)).toContain('Verify the report');
});

it.each(['review edit', 'target edit', 'proposal edit', 'proposal origin edit'])('holds Markdown publication on %s before approving the review', async change => {
  const { source, store, proposal, reviews } = await draft();
  if (change === 'review edit') {
    const active = (await reviews.readKstarReview(UID, source.episode.id))!;
    await reviews.saveKstarReviewRecord(UID, { ...active, lesson: 'Different persisted source.' }, source.episode.evidenceRefs);
  } else if (change === 'proposal edit' || change === 'proposal origin edit') {
    const { writeCognitionScanProposal } = await import('../../../../src/main/features/cognition/scan/store');
    await writeCognitionScanProposal(UID, change === 'proposal edit'
      ? { ...proposal, summary: 'Different proposal payload.' }
      : { ...proposal, workOrderId: 'scan-other-origin' });
  } else {
    await store.mutateOntologyMd(UID, 'private-review', { kind: 'upsertRule', title: 'Existing edit', body: 'Unrelated workspace edit.' });
  }
  const expected = store.readOntologyMd(UID, 'private-review')?.raw;
  const { resolveCognitionScanProposal } = await import('../../../../src/main/features/cognition/scan/proposals');
  await expect(resolveCognitionScanProposal(UID, proposal.id, 'approve')).rejects.toThrow();
  expect(store.readOntologyMd(UID, 'private-review')?.raw).toBe(expected);
  expect(await reviews.readKstarReview(UID, source.episode.id)).toMatchObject({ reviewStatus: 'pending' });
});

it('automatically publishes a reusable Markdown version for the exact source assistant and recovers without a second model call', async () => {
  const source = await seedKstarFormation({ formalGroupSource: true, grant: false });
  const { readKstarReview, saveKstarReviewRecord } = await import('../../../../src/main/features/kstar/review-service');
  await saveKstarReviewRecord(UID, {
    ...source.review, reviewState: 'inferred', reviewStatus: 'pending', confirmedAt: undefined,
  }, source.episode.evidenceRefs);
  const store = await import('../../../../src/main/features/cognition/ontology-md/store');
  await store.createOntologyMd(UID, { id: 'task-ontology', title: 'Task ontology', access: 'task' });
  const runModel = vi.fn(async ({ message }: { message: string }) => {
    const input = JSON.parse(message);
    return JSON.stringify({
      ontologyId: input.ontologies?.[0]?.id ?? 'task-ontology',
      summary: 'Preserve the verification step.',
      evidence: [`kstar-review:${source.review.id}`],
      mutation: { kind: 'upsertRule', title: 'Verify before delivery', body: 'Use a verified report before delivery.' },
    });
  });
  const { evaluateKstarEvolution } = await import('../../../../src/main/features/kstar/evolution-evaluate');
  const input = { trigger: 'requirement_closed' as const, runModel };
  const card = await evaluateKstarEvolution(UID, source.requirement.id, input);
  expect(card).toMatchObject({ status: 'applied', targets: [{ kind: 'ontology', autoApply: true, appliedRevision: 2 }] });
  const { parseMdEvolutionCommandId } = await import('../../../../src/main/features/kstar/evolution-ontology-md');
  const target = card!.targets[0];
  if (target.kind !== 'ontology') throw new Error('expected ontology target');
  const command = parseMdEvolutionCommandId(target.commandId)!;
  expect(command.ontologyId).not.toBe('task-ontology');
  const doc = store.readOntologyMd(UID, command.ontologyId);
  expect(doc).toMatchObject({
    parsed: { meta: { version: 2, access: 'task' }, rules: [{ title: 'Verify before delivery' }] },
    versions: expect.arrayContaining([expect.objectContaining({ version: 2, actor: 'system', sourceRef: source.review.id })]),
  });
  expect(store.readOntologyMd(UID, 'task-ontology')?.parsed.rules).toEqual([]);
  expect(await readKstarReview(UID, source.episode.id)).toMatchObject({ reviewStatus: 'confirmed', inferenceMethod: 'auto' });
  expect(target.observation?.recordVersions[target.recordIds[0]]).toBe(2);
  expect(target.observation?.recordFingerprints?.[target.recordIds[0]]).toMatch(/^[0-9a-f]{24}$/);

  const { readOntologyMdRecord } = await import('../../../../src/main/features/cognition/ontology-md/query');
  const sameScope = { agentId: 'assistant-evolution', resolvedWorkspaceId: null };
  expect(readOntologyMdRecord(UID, target.recordIds[0], { context: sameScope })).toMatchObject({ title: 'Verify before delivery' });
  expect(readOntologyMdRecord(UID, target.recordIds[0], { context: { ...sameScope, agentId: 'different-assistant' } }))
    .toMatchObject({ accessible: false });

  expect(readOntologyMdRecord(UID, target.recordIds[0], { context: { agentId: sameScope.agentId } }))
    .toMatchObject({ accessible: false });
  const mdPath = store.ontologyMdFile(UID, command.ontologyId);
  fs.writeFileSync(mdPath, doc!.raw.replace(/^id: .*$/m, 'id: shared-by-frontmatter'));
  expect(readOntologyMdRecord(UID, target.recordIds[0], { context: { ...sameScope, agentId: 'different-assistant' } }))
    .toMatchObject({ accessible: false });
  fs.writeFileSync(mdPath, doc!.raw);
  const { prepareCognitionBeforeTurn } = await import('../../../../src/main/features/cognition/harness/cognition-harness');
  const taskInput = { userId: UID, cid: 'later-task', fromUser: true, turnText: 'Prepare another report.', markdownOnly: true };
  const beforeTurn = await prepareCognitionBeforeTurn({ ...taskInput, ...sameScope });
  expect(beforeTurn.standingItems.map(item => item.recordId)).toContain(target.recordIds[0]);
  const otherSpace = await prepareCognitionBeforeTurn({
    ...taskInput, ...sameScope, workspaceId: 'another-space', resolvedWorkspaceId: 'another-space',
  });
  expect(otherSpace.standingItems.map(item => item.recordId)).not.toContain(target.recordIds[0]);

  const { replaceEvolutionCard } = await import('../../../../src/main/features/kstar/evolution-card');
  await replaceEvolutionCard(UID, { ...card!, status: 'evaluating', targets: [], evaluatedFingerprint: undefined });
  const replay = await evaluateKstarEvolution(UID, source.requirement.id, input);
  expect(replay).toMatchObject({ status: 'applied', targets: [{ appliedRevision: 2 }] });
  expect(runModel).toHaveBeenCalledTimes(1);
  expect(store.readOntologyMd(UID, command.ontologyId)?.parsed.meta.version).toBe(2);

  const { createOntologyTools } = await import('../../../../src/main/model/core-agent/ontology-tools');
  const { finalizeOntologyUsageCitations } = await import('../../../../src/main/features/cognition/ontology/usage-receipt');
  const { writeKstarEpisode } = await import('../../../../src/main/features/kstar/episode-store');
  const { createInitialKstarReview } = await import('../../../../src/main/features/kstar/review-service');
  const later = new Date(Date.now() + 1_000).toISOString();
  for (const index of [1, 2]) {
    const runId = `reuse-markdown-${index}`;
    const tool = createOntologyTools({ userId: UID, receiptRunId: runId, context: sameScope })[0];
    const result = JSON.parse((await tool.execute({ recordId: target.recordIds[0] })).content as string);
    expect(result.citation).toMatch(/^\[\[ontology:/);
    const applied = await finalizeOntologyUsageCitations(UID, {
      taskRunId: runId, messageId: `result-${index}`, finalText: `Verified output ${result.citation}`,
    });
    expect(applied).toMatchObject([{ recordId: target.recordIds[0], recordVersion: 2 }]);
    const episode = await writeKstarEpisode(UID, {
      ...source.episode, id: `reuse-episode-${index}`, reuseTurnIds: [runId], createdAt: later, updatedAt: later,
    });
    await saveKstarReviewRecord(UID, {
      ...createInitialKstarReview(episode), outcome: 'worse_than_expected', attribution: 'rule_gap',
      reviewStatus: 'confirmed', reviewState: 'confirmed', createdAt: later,
    });
  }
  const { sweepOntologyObservations } = await import('../../../../src/main/features/kstar/evolution-ontology-observation');
  expect(await sweepOntologyObservations(UID)).toMatchObject({ rolledBack: 1, blocked: 0 });
  expect(store.readOntologyMd(UID, command.ontologyId)?.parsed).toMatchObject({ meta: { version: 3 }, rules: [] });
  expect(store.readOntologyMdVersion(UID, command.ontologyId, 2)).toContain('Verify before delivery');

});

it('holds automatic Markdown publication when its source is paused during the model call', async () => {
  const source = await seedKstarFormation({ formalGroupSource: true, grant: false });
  const store = await import('../../../../src/main/features/cognition/ontology-md/store');
  await store.createOntologyMd(UID, { id: 'task-ontology', title: 'Task ontology', access: 'task' });
  const { pauseCognitionSource } = await import('../../../../src/main/features/recall/source-control');
  const { evaluateKstarEvolution } = await import('../../../../src/main/features/kstar/evolution-evaluate');
  const runModel = vi.fn(async ({ message }: { message: string }) => {
    const input = JSON.parse(message);
    await pauseCognitionSource(UID, source.source);
    return JSON.stringify({
      ontologyId: input.ontologies[0].id,
      summary: 'Keep the verification step.',
      evidence: [`kstar-review:${source.review.id}`],
      mutation: { kind: 'upsertRule', title: 'Must verify', body: 'Verify the source first.' },
    });
  });
  const card = await evaluateKstarEvolution(UID, source.requirement.id, { trigger: 'requirement_closed', runModel });
  expect(runModel).toHaveBeenCalledTimes(1);
  expect(card?.status).toBe('blocked');
  expect(store.listOntologiesMd(UID).map(doc => doc.id)).toEqual(['task-ontology']);
});
