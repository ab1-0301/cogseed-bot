/** Required task-owned source contract at the ORIGINAL ontology adoption owner.
 * Private bounded copy of the genuine group fixture (no cross-owner refactor).
 * Real send/claim/Run/formal F/backend root/KSTAR review/card/source/save, real
 * user confirmation -> canonical rule/receipt/review decision/alias. Only the
 * external business, review and proposal outputs are fixed, never final owner
 * success. No synthetic approved row, Run, terminal, origin or receipt is seeded.
 * Parent owns RED/GREEN execution. Alias bundle schema assertion is a separate
 * case, so it cannot hide an original approval setup failure. No live claim.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import childProcess from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import { createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { drainMainRuntimeForTest } from '../../../helpers/drain-main-runtime';

const state = vi.hoisted(() => ({ forbidden: [] as string[], businessCalls: 0, trackTask: false, opened: null as any }));
vi.mock('../../../../src/main/logger', () => ({ createLogger: () => ({ debug() {}, info() {}, warn() {}, error() {} }) }));
vi.mock('../../../../src/main/features/kb_embed', () => ({ embedQuery: async () => { throw new Error('No fixture embedding'); }, closeEmbedder() {} }));
vi.mock('../../../../src/main/model/client', () => ({
  async *streamChatWithModel(options: any) {
    state.businessCalls++;
    if (state.trackTask) {
      const tool = options.extraTools?.find((candidate: any) => candidate.name === 'kstar_task');
      if (!tool) throw new Error('Genuine root kstar_task capability is required');
      state.opened = JSON.parse((await tool.execute({ action: 'open',
        goal: 'Explain the reconciliation method and its independent cross-check.' })).content);
      if (!state.opened?.ok) throw new Error('Original KSTAR task owner refused open: ' + JSON.stringify(state.opened));
    }
    yield { type: 'final', text: 'Reconciliation method: add the input rows; independently verify original equals allowed plus excluded. <agent-result status="success" />' };
    yield { type: 'done' };
  },
  async chatWithModel() { return { ok: true, text: '', error: '', aborted: false }; },
  abortActiveSessionsForConversation: () => 0, hasActiveSession: () => false,
}));
vi.mock('../../../../src/main/model/core-agent/runner', () => ({ buildRunner: async () => {
  state.forbidden.push('learning model'); throw new Error('Admission/provenance fixture never calls a learning model');
} }));
vi.mock('../../../../src/main/features/cogseed_runtime/worker-process', async original => {
  const actual = await original<typeof import('../../../../src/main/features/cogseed_runtime/worker-process')>();
  const blocked = { async *run() { state.forbidden.push('worker'); throw new Error('Worker forbidden'); }, async shutdown() {} };
  return { ...actual, createRuntimeWorkerService: () => blocked, defaultRuntimeWorkerService: blocked };
});

const uid = 'task-adoption-user', assistantId = 'adoption-source-assistant';
const moduleId = 'module-task-source-adoption', ruleId = 'rule-task-source-adoption';
let root: string, previous: string | undefined, cid: string, workspaceId: string;
beforeEach(async () => {
  vi.resetModules(); state.forbidden = []; state.businessCalls = 0; state.trackTask = false; state.opened = null; cid = '';
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'task-contract-adoption-'));
  process.env.COGSEED_WORKSPACE_ROOT = root;
  const block = (name: string) => (() => { state.forbidden.push(name); throw new Error('Forbidden ' + name); }) as any;
  vi.spyOn(childProcess, 'spawn').mockImplementation(block('spawn'));
  vi.spyOn(childProcess, 'execFile').mockImplementation(block('execFile'));
  vi.spyOn(http, 'request').mockImplementation(block('http'));
  vi.spyOn(https, 'request').mockImplementation(block('https'));
  vi.spyOn(globalThis, 'fetch').mockImplementation(block('fetch'));
  syncBuiltinESMExports();
  (await import('../../../../src/main/features/users')).activateUser(uid);
  // Empty compatibility environment, no candidate/receipt/approved row seeded.
  await (await import('../../../../src/main/features/cognition_bridge')).replaceCognitionSources(uid, {
    mode: 'unified', revision: 1, records: { 'ability-assets': {}, candidates: {} },
    po: { groups: [], trash: [] }, pendingProjection: false, migratedAt: new Date().toISOString(),
  });
  const dir = path.join(root, uid, 'cloud', 'agents', assistantId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agent.json'), JSON.stringify({ agent_id: assistantId,
    name: 'A display label, never source identity', workflow: 'Explain the bounded reconciliation method.', skill_list: [] }));
  const spaces = await import('../../../../src/main/features/spaces');
  const made = await spaces.createSpace(uid, { name: 'Synthetic source space', extra_agents: [assistantId] });
  workspaceId = made.space.space_id;
  // Pre-existing workspace module through the real canonical command owner.
  // The learned rule itself is created only by final user adoption below.
  const ontology = await import('../../../../src/main/features/cognition/ontology/service');
  await ontology.commitOntologyCommand(uid, { commandId: 'original-workspace-module',
    expectedRevision: ontology.readOntologyDocument(uid).revision,
    actions: [{ intent: 'create', recordId: moduleId, sourceLabel: 'Synthetic initial workspace configuration',
      record: { kind: 'module', name: 'Original source workspace', description: '',
        scope: { kind: 'workspace', id: workspaceId }, access: 'task' } }],
  });
  cid = (await (await import('../../../../src/main/features/personal_bot')).openPersonalBotConversation(uid, { agentId: assistantId })).conversation_id;
  await (await import('../../../../src/main/features/chats')).updateConversation(uid, cid, {
    title: 'Synthetic ordinary explanation', title_manually_set: true, space_id: workspaceId,
  });
});
afterEach(async () => {
  if (cid) await (await import('../../../../src/main/features/group_chat/bus')).dropConv(uid, cid);
  // Original cleanup only, after assertions; never used to admit a proof.
  await (await import('../../../../src/main/features/kstar/nightly-evolution')).stopKstarEvolution(uid);
  await drainMainRuntimeForTest(uid);
  (await import('../../../../src/main/util/boot_init'))._resetForTests();
  vi.restoreAllMocks(); syncBuiltinESMExports();
  if (previous === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(root, { recursive: true, force: true });
});

async function delivered(requestId: string) {
  const api = await import('../../../../src/main/features/group_chat');
  const bus = await import('../../../../src/main/features/group_chat/bus');
  const sent = await api.send({ userId: uid, cid,
    text: 'Explain a reusable reconciliation method with row addition and independent allowed/excluded cross-checks.',
    submit_request_id: requestId,
  });
  expect(sent.ok, sent.error).toBe(true);
  await vi.waitFor(() => expect(bus.isQuiescent(uid, cid)).toBe(true));
  const claim = await api._readSubmitClaimStrict(uid, cid, requestId);
  expect(claim, JSON.stringify({ stage: 'original strict submit owner', requestId }))
    .toMatchObject({ state: 'accepted', message_id: sent.msg!.id, run_id: sent.msg!.run_id });
  const runs = await import('../../../../src/main/features/group_chat/run_store');
  // isQuiescent observes worker queues, not the asynchronous durable Run
  // finalization/publication. Wait for the exact original summary receipt and
  // its durable projected row before taking the complete no-write Run snapshot.
  const run = await vi.waitFor(async () => {
    const current = await runs.readRun(uid, cid, sent.msg!.run_id!);
    expect(current, JSON.stringify({ busQuiescent: bus.isQuiescent(uid, cid), runId: sent.msg!.run_id,
      status: current?.status, actors: current?.actors.map(actor => ({ agentId: actor.agent_id,
        terminal: actor.terminal, reason: actor.reason, dispatched: actor.dispatched })) }))
      .toMatchObject({ status: 'completed', input_snapshot: { personal_bot_root: true, personal_bot_owner_id: assistantId },
        summary_publication: { status: 'published' } });
    const publication = current!.summary_publication!;
    const rows = await api.readMessages(uid, cid, 2000);
    expect(rows.filter(row => row.id === publication.message_id), 'original exact summary row must be durable').toHaveLength(1);
    expect(rows.find(row => row.id === publication.message_id)).toMatchObject({
      run_id: current!.run_id, run_summary: { run_id: current!.run_id, status: current!.status },
    });
    const settled = await runs.readRun(uid, cid, sent.msg!.run_id!);
    expect(settled, 'original complete Run must stay settled across the summary read').toEqual(current);
    return settled!;
  }, { timeout: 5000, interval: 10 });
  const messages = await api.readMessages(uid, cid, 2000);
  expect(run.owner_final_delivery_step_id, 'SETUP: original host must write formal F, never repaired by this fixture').toBeTruthy();
  const formalRows = messages.filter(row => row.id === run.owner_final_delivery_step_id);
  expect(formalRows, 'SETUP: original formal pointer must uniquely resolve').toHaveLength(1);
  const terminal = formalRows[0];
  expect(terminal).toMatchObject({ from: assistantId, run_id: run.run_id, turn_end: true,
    to: expect.arrayContaining(['user']) });
  expect(terminal.form).toBeUndefined(); expect(terminal.deleted_at).toBeUndefined();
  expect(terminal.failure_kind).toBeUndefined(); expect(terminal.failure_code).toBeUndefined();
  expect(terminal.terminal_status === undefined || terminal.terminal_status === 'completed').toBe(true);
  const backend = await import('../../../../src/main/features/cogseed_backend/task-store');
  const roots = (await backend.listCogSeedTasks(uid)).filter(row => row.ownerId === uid
    && row.conversationId === cid && row.groupChatRunId === run.run_id
    && row.executionKind === 'group-chat' && !row.parentTaskId && !row.archivedAt);
  expect(roots, 'SETUP: genuine hyphen owner must have its original backend root').toHaveLength(1);
  expect(roots[0]).toMatchObject({ agentId: assistantId, status: 'completed' });
  expect(run?.actors.find(actor => actor.agent_id === assistantId)?.dispatched).toContain(terminal!.turn_id);
  expect(run?.actors.find(actor => actor.agent_id === assistantId)?.terminal).toBe('done');
  return { api, run: run!, claim: claim!, terminal: terminal!, messages,
    input: { userId: uid, conversationId: cid, runId: run!.run_id, terminalMessageId: terminal!.id } };
}

async function taskSourceFixture() {
  state.trackTask = true;
  const f = await delivered('source-contract-root');
  expect(state.opened).toMatchObject({ ok: true, action: 'open', task_id: expect.any(String),
    requirement_id: expect.any(String), projection_id: expect.any(String) });
  const requirements = await import('../../../../src/main/features/kstar/requirement-store');
  const task = await requirements.readKstarTask(uid, state.opened.task_id);
  const requirement = await requirements.readKstarRequirement(uid, state.opened.requirement_id);
  const projection = await (await import('../../../../src/main/features/recall/context-projection'))
    .readContextProjection(uid, state.opened.projection_id, { preserveSourceBindings: true });
  // Producer readiness is a distinct precondition, not a sourceOrigin policy
  // RED. Never fill these owned records from today's conversation to proceed.
  const producerDiagnostic = JSON.stringify({ stage: 'original KSTAR scope producers', task, requirement, projection });
  expect(task, producerDiagnostic).toMatchObject({ id: state.opened.task_id, conversationId: cid,
    workspaceId, requirementIds: expect.arrayContaining([state.opened.requirement_id]) });
  expect(requirement, producerDiagnostic).toMatchObject({ id: state.opened.requirement_id,
    taskId: task!.id, conversationId: cid, workspaceId,
    userMessageIds: expect.arrayContaining([f.claim.message_id]),
    projectionIds: expect.arrayContaining([projection.id]) });
  expect(projection, producerDiagnostic).toMatchObject({ taskRunId: task!.id, conversationId: cid,
    status: 'confirmed', workspaceId });
  expect(projection.projectId, producerDiagnostic).toBeUndefined();
  expect(f.terminal.source_scope, 'original terminal producer scope is required').toEqual({ version: 1,
    assistant_id: assistantId, workspace_id: workspaceId });
  const originalRoot = await (await import('../../../../src/main/features/recall/execution-result-content'))
    .readDispatchSourceMessage(uid, cid, f.run.run_id, f.claim.message_id);
  expect(originalRoot, 'original accepted-submit root is required').toMatchObject({ id: f.claim.message_id,
    from: 'user', run_id: f.run.run_id, text: f.run.input_snapshot.submitted_text });
  const closure = await (await import('../../../../src/main/features/kstar/task-closure')).captureGroupKstarClosure({
    userId: uid, runId: f.run.run_id, conversationId: cid, status: 'completed',
    taskId: state.opened.task_id, requirementId: state.opened.requirement_id, projectionId: state.opened.projection_id,
    startedAtMs: Date.parse(f.run.created_at), finishedAtMs: Date.now(), messages: f.messages,
    inferReview: async (_userId, episode) => ({
      review: { expectedResult: episode.t.userGoal, actualResult: episode.r.finalText || 'Reconciliation explanation delivered.',
        outcome: 'met_expected', attribution: 'rule_gap', deltaR: 'unknown', deltaA: 0,
        confidence: 0.9, needsConfirmation: false, lesson: 'Add source rows, then independently cross-check original against allowed plus excluded.',
        reason: 'Fixed external review output about a synthetic reconciliation explanation.', evidenceRefs: episode.evidenceRefs },
      reviewState: 'inferred', inferenceMethod: 'model', needsConfirmation: false,
    }),
  });
  expect(closure.episode).toMatchObject({ taskId: state.opened.task_id, requirementId: state.opened.requirement_id,
    projectionId: state.opened.projection_id, taskRunId: f.run.run_id, r: { status: 'completed' } });
  const cards = await import('../../../../src/main/features/kstar/evolution-card');
  const card = await cards.notifyRequirementSettled(uid, state.opened.requirement_id, 'requirement_closed');
  expect(card).toBeTruthy();
  // The custom fixed review above closes the requirement and schedules the
  // original detached legacy evolution. notify does not join that owner. Wait
  // for THIS requirement/card's durable natural settlement before issuing a
  // task-owned proof; initial idle is not proof that admission has finished.
  const evolution = await import('../../../../src/main/features/kstar/nightly-evolution');
  let originalEvolutionRunId: string | undefined;
  const settled = await vi.waitFor(async () => {
    const runtime = evolution.readKstarEvolutionRuntime(uid);
    const last = await evolution.readKstarEvolutionRun(uid);
    const runIds = originalEvolutionRunId ? [originalEvolutionRunId] : [...new Set([
      evolution.activeNightlyRunId(uid), last?.runId,
    ].filter((id): id is string => typeof id === 'string'))];
    const runs = await Promise.all(runIds.map(id => evolution.readNightlyRun(uid, id)));
    const run = runs.find(row => row?.items.some(item => item.stage === 'evolution'
      && item.requirementId === state.opened.requirement_id && item.cardId === card!.id));
    if (run) originalEvolutionRunId = run.runId;
    const freshCard = await cards.readEvolutionCard(uid, card!.id);
    const diagnostic = JSON.stringify({ stage: 'original evolution natural settlement',
      requirementId: state.opened.requirement_id, cardId: card!.id, originalEvolutionRunId,
      runtime, last, runs, card: freshCard });
    expect(run, diagnostic).toBeTruthy();
    expect(run!.ownerId, diagnostic).toBe(uid);
    expect(['completed', 'held', 'failed'], diagnostic).toContain(run!.status);
    expect(Number.isFinite(Date.parse(run!.finishedAt || '')), diagnostic).toBe(true);
    expect(run!.aborted, diagnostic).not.toBe(true);
    expect(run!.interrupted, diagnostic).not.toBe(true);
    expect(runtime, diagnostic).toMatchObject({ running: false, queued: 0 });
    expect(freshCard, diagnostic).toMatchObject({ id: card!.id,
      requirementId: state.opened.requirement_id, taskId: state.opened.task_id,
      fingerprint: card!.fingerprint, reviewIds: expect.arrayContaining([closure.review.id]),
      evidence: { episodeIds: expect.arrayContaining([closure.episode.id]) } });
    expect(freshCard!.checkpoint?.state, diagnostic).not.toBe('started');
    return { run: run!, card: freshCard! };
  }, { timeout: 5000, interval: 10 });
  // Keep the actual original attempt history, including its legacy locator
  // failure. No stop, enqueue-as-join, record rewrite, grant reset or sleep.
  const api = await import('../../../../src/main/features/recall/kstar-formation-provenance');
  const source = await api.captureKstarFormationSource(uid, { cardId: settled.card.id, episodeId: closure.episode.id,
    reviewId: closure.review.id, target: 'ontology', expectedAttempt: settled.card.attempts.length + 1,
    expectedFingerprint: settled.card.fingerprint }, { taskOwnedDraft: true });
  const expectedOrigin = { version: 1, kind: 'task', conversationId: cid, assistantId, workspaceId,
    taskId: state.opened.task_id,
    requirementId: state.opened.requirement_id, episodeIds: [closure.episode.id] };
  expect(source.provenance.sourceOrigin, 'SETUP: actual task origin must be derived before proposal').toEqual(expectedOrigin);
  const owner = await import('../../../../src/main/features/recall/candidate-service');
  const formation = await import('../../../../src/main/features/recall/ontology-formation');
  const ontology = await import('../../../../src/main/features/cognition/ontology/service');
  const captureKey = api.kstarFormationCaptureKey(source.provenance);
  // Fixed external proposal output; the original parser/reducer/scope/source
  // owners validate it. No source verdict, approval or alias owner is mocked.
  const plan = formation.parseOntologyFormationProposal(ontology.readOntologyDocument(uid), owner.candidateIdForCaptureKey(captureKey), {
    reason: 'Persisted original task review supplies the reconciliation method.',
    evidence: [`kstar-review:${closure.review.id}`, `kstar-episode:${closure.episode.id}`],
    actions: [{ intent: 'create', recordId: ruleId, sourceLabel: 'Synthetic external proposal from the actual review',
      record: { kind: 'rule', moduleId, name: 'Reconciliation cross-check', requirement: closure.review.lesson!,
        access: 'task', strength: 'suggestion', condition: null, effect: { kind: 'note' }, exception: '' } }],
    refs: [{ moduleId, recordId: ruleId, versionPolicy: 'current' }], identityEvidence: [],
  }, closure.review.lesson!, undefined, 'ontology');
  expect(plan, 'SETUP: original parser must produce an ontology plan').toBeDefined();
  expect(plan!.blockedReasons, 'SETUP: actual plan must be usable before testing adoption').toEqual([]);
  expect(formation.validateOntologyFormationScope(uid, ontology.readOntologyDocument(uid), plan!, source.scopePolicy)!.blockedReasons,
    'SETUP: proposal must fit the actual assistant/workspace source policy').toEqual([]);
  const input: import('../../../../src/main/features/recall/candidate-service').SaveRecallCandidateInput = {
    rawStatement: true, proposalTarget: 'ontology', suggestedType: 'rule', suggestedAction: 'create',
    suggestedScope: `space:${workspaceId}`, risk: 'low', spaceId: workspaceId,
    judgment: closure.review.lesson!, value: 'Independently reconcile totals within the original source workspace.',
    summary: 'Reconciliation cross-check', sourceRefs: source.sourceRefs, evidenceRefs: source.sourceRefs,
    kstarProvenance: source.provenance, captureKey, scopePolicy: source.scopePolicy, ontologyFormation: plan!,
    learningProvenance: { projectionId: closure.episode.projectionId!, episodeId: closure.episode.id,
      ruleRefs: [], attribution: closure.review.attribution },
  };
  return { f, source, closure, expectedOrigin, input, api };
}


/** The valid source/save/approval gates are diagnosed before any adverse edit.
 * An absent source/card/grant/plan/bundle is SETUP failure, not adoption RED. */
async function draftFixture() {
  const f = await taskSourceFixture();
  const owner = await import('../../../../src/main/features/recall/candidate-service');
  const store = await import('../../../../src/main/features/recall/store');
  const ontology = await import('../../../../src/main/features/cognition/ontology/service');
  const bridge = await import('../../../../src/main/features/cognition_bridge');
  await expect(f.api.verifyKstarFormationCandidate(uid, f.input, { newWrite: true }),
    'SETUP: original fresh source/grant must admit this scoped proposal').resolves.toEqual(f.source.provenance);
  const candidate = await (await import('../../../../src/main/features/cognition/candidate-submission')).submitCognitionCandidate(uid, f.input);
  expect(candidate, 'SETUP: original submit must deliver an unapproved ontology draft').toMatchObject({
    ownerId: uid, status: 'pending_review', proposalTarget: 'ontology', spaceId: workspaceId,
    scopePolicy: { agentIds: [assistantId], workspaceIds: [workspaceId] },
    crystallizationGate: { level: 'confirm' }, kstarProvenance: f.source.provenance,
  });
  expect(candidate.reviewDecisionId).toBeUndefined(); expect(candidate.ontologyHandoff).toBeUndefined();
  const key = f.input.captureKey!;
  const receiptId = owner.candidateIdForCaptureKey(key);
  const raw = (await store.readRecallJsonRecord(uid, 'candidates', candidate.id))!;
  const receipt = (await store.readRecallJsonRecord(uid, 'capture-candidate-receipts', receiptId))!;
  const expectedContract = { version: 1, originRequired: true, sourceOrigin: f.expectedOrigin };
  expect(raw, 'SETUP: original save must already store the required candidate bundle').toMatchObject({
    captureReceiptBindings: { [key]: { sourceRevision: f.source.provenance.sourceRevision,
      payloadDigest: f.api.kstarFormationPayloadDigest(f.input), sourceContract: expectedContract } },
  });
  expect(receipt, 'SETUP: independent original receipt must already agree').toMatchObject({
    captureKey: key, candidateId: candidate.id, sourceRevision: f.source.provenance.sourceRevision,
    payloadDigest: f.api.kstarFormationPayloadDigest(f.input), sourceContract: expectedContract,
  });
  await expect(f.api.verifyKstarFormationCandidate(uid, candidate, { publication: true }),
    'SETUP: actual current source and scope must pass before adoption fault injection').resolves.toBeDefined();
  await expect((await import('../../../../src/main/features/cognition/human-instruction-provenance'))
    .verifyCandidateFormationForPromotion(uid, candidate), 'SETUP: original final source/review gate').resolves.toBeUndefined();
  expect(ontology.readOntologyDocument(uid).records[ruleId], 'SETUP: the draft must not create the rule').toBeUndefined();
  expect(Object.values(bridge.cognitionCompatibility(uid)?.assetAliases ?? {})
    .filter((alias: any) => alias.candidateId === candidate.id)).toEqual([]);
  await drainMainRuntimeForTest(uid);
  return { ...f, owner, store, ontology, bridge, candidate, key, receiptId, raw, receipt, expectedContract };
}
type Draft = Awaited<ReturnType<typeof draftFixture>>;

async function originalUserAdoption(f: Draft) {
  const result = await f.owner.confirmRecallOntologyCandidate(uid, f.candidate.id, { actor: 'user' });
  expect(result.candidate, 'SETUP: original user adoption must actually commit').toMatchObject({
    id: f.candidate.id, status: 'integrated', proposalTarget: 'ontology',
    ontologyHandoff: { status: 'integrated', recordIds: [ruleId], moduleIds: [moduleId] },
  });
  const document = f.ontology.readOntologyDocument(uid);
  const handoff = result.candidate.ontologyHandoff!;
  expect(document.records[ruleId]).toMatchObject({ kind: 'rule', moduleId,
    requirement: f.closure.review.lesson, source: { kind: 'candidate', recordId: f.candidate.id } });
  expect(document.receipts[handoff.commandId], 'SETUP: original canonical commit receipt').toMatchObject({
    changedIds: [ruleId], revision: handoff.ontologyRevision,
  });
  expect(document.records[moduleId]).toMatchObject({ kind: 'module', scope: { kind: 'workspace', id: workspaceId } });
  const decision = await (await import('../../../../src/main/features/cognition/review-decision'))
    .readReviewDecision(uid, `recall_candidate:${f.candidate.id}`, result.candidate.reviewDecisionId!);
  expect(decision, 'SETUP: original user review decision must be durable').toMatchObject({
    actor: 'user', decision: 'integrate_to_ontology', antecedent_ref: f.candidate.id,
  });
  const aliases = Object.values(f.bridge.cognitionCompatibility(uid)?.assetAliases ?? {})
    .filter((alias: any) => alias.candidateId === f.candidate.id) as Array<Record<string, any>>;
  expect(aliases, 'SETUP: original canonical adoption must attach its actual alias').toHaveLength(1);
  const alias = aliases[0];
  expect(alias).toMatchObject({ candidateId: f.candidate.id, reviewDecisionId: result.candidate.reviewDecisionId,
    spaceId: workspaceId, scopePolicy: { agentIds: [assistantId], workspaceIds: [workspaceId] },
    ontologyRefs: [expect.objectContaining({ moduleId, recordId: ruleId })] });
  expect(alias.lifecycleStatus).toBe('user_confirmed_unverified');
  expect(state.forbidden).toEqual([]);
  return { result, alias, document };
}

function treeSnapshot(directory: string) {
  const result: Array<{ name: string; kind: string; mtime: number; hash?: string; size?: number }> = [];
  function visit(file: string) {
    const stat = fs.lstatSync(file), name = path.relative(directory, file);
    if (stat.isDirectory()) {
      result.push({ name, kind: 'dir', mtime: stat.mtimeMs });
      for (const entry of fs.readdirSync(file).sort()) visit(path.join(file, entry));
    } else if (stat.isFile()) result.push({ name, kind: 'file', mtime: stat.mtimeMs, size: stat.size,
      hash: createHash('sha256').update(fs.readFileSync(file)).digest('hex') });
    else throw new Error('Unexpected cognition fixture entry: ' + name);
  }
  visit(directory); return result;
}

describe('PR327 required task source contract at original ontology adoption', () => {
  it('adopts the genuine scoped task draft through original user confirmation and canonical alias', async () => {
    const f = await draftFixture();
    await originalUserAdoption(f);
    expect(await f.store.readRecallJsonRecord(uid, 'capture-candidate-receipts', f.receiptId)).toEqual(f.receipt);
    expect((await (await import('../../../../src/main/features/group_chat/run_store')).readRun(uid, cid, f.f.run.run_id))).toEqual(f.f.run);
  });

  it('freezes the required original source bindings in the real approved alias snapshot', async () => {
    const f = await draftFixture();
    const approved = await originalUserAdoption(f); // Complete approval precondition before schema RED.
    expect(approved.alias.captureReceiptBindings,
      'SCHEMA: approved alias must retain the exact original per-key source binding map').toEqual(f.raw.captureReceiptBindings);
    expect(approved.alias.captureReceiptBindings?.[f.key]?.sourceContract).toEqual(f.expectedContract);
  });

  it('withholds approved task rule body when paired contract changes after the real read guard returns', async () => {
    const f = await draftFixture();
    const approved = await originalUserAdoption(f);
    const admission = await import('../../../../src/main/features/cognition/ontology/source-admission');
    const query = await import('../../../../src/main/features/cognition/ontology/task-query');
    const journal = await import('../../../../src/main/features/cognition/review-decision');
    const context = { agentId: assistantId, workspaceId, resolvedWorkspaceId: workspaceId };
    const request = { userId: uid, context, query: ruleId, moduleId, at: '2026-12-03' };
    // A pre-existing source/schema hold is SETUP failure, never the race RED.
    expect((await admission.assessOntologySources(uid, approved.document, context)).get(ruleId),
      'SETUP: genuine approved required-contract rule must be admitted').toBe('allowed');
    const baseline = await query.runOntologyTaskQuery(request);
    expect(baseline.rules, 'SETUP: real task query must expose the approved rule before injection')
      .toEqual(expect.arrayContaining([expect.objectContaining({ source: expect.objectContaining({ recordId: ruleId }),
        requirement: f.closure.review.lesson })]));
    const beforeCandidate = structuredClone(await f.owner.readRecallCandidate(uid, f.candidate.id));
    const beforeDocument = structuredClone(f.ontology.readOntologyDocument(uid));
    const beforeCompatibility = structuredClone(f.bridge.cognitionCompatibility(uid));
    const beforeReceipt = (await f.store.readRecallJsonRecord(uid, 'capture-candidate-receipts', f.receiptId))!;
    expect(beforeReceipt.sourceContract).toEqual(f.expectedContract);

    const realVerify = f.owner.assertOntologyCandidateSourceContracts;
    const realReadDecision = journal.readReviewDecision;
    let returnedGuard: (() => void) | undefined;
    let guardReturns = 0, pauseReached = false, pausedAfterGuardReturns = 0;
    let decisionAtPause: Awaited<ReturnType<typeof realReadDecision>>;
    let releaseRead!: () => void;
    const resumeRead = new Promise<void>(resolve => { releaseRead = resolve; });
    // Call through the entire original verifier; return its exact actual guard.
    // No successful source verdict, approval, decision or status is fabricated.
    const verifier = vi.spyOn(f.owner, 'assertOntologyCandidateSourceContracts').mockImplementation(async (...args) => {
      const guard = await realVerify(...args);
      if (args[0] === uid && args[1].id === f.candidate.id && typeof guard === 'function') {
        guard(); returnedGuard = guard; guardReturns++;
      }
      return guard;
    });
    const decisionReader = vi.spyOn(journal, 'readReviewDecision').mockImplementation(async (...args) => {
      const decision = await realReadDecision(...args);
      if (guardReturns > 0 && !pauseReached && args[0] === uid
        && args[1] === `recall_candidate:${f.candidate.id}` && args[2] === beforeCandidate.reviewDecisionId) {
        // Exact async seam: original required verifier has fully returned;
        // original decision was read, but assessSources has not received it.
        decisionAtPause = decision; pausedAfterGuardReturns = guardReturns; pauseReached = true;
        await resumeRead;
      }
      return decision;
    });
    // Attach both outcomes immediately so an early owner rejection cannot hide
    // as an unhandled rejection or be counted as the expected race failure.
    const pending = query.runOntologyTaskQuery(request).then(
      result => ({ result, error: undefined }),
      (error: unknown) => ({ result: undefined, error }),
    );
    try {
      await vi.waitFor(() => expect(pauseReached,
        'SETUP: must reach the real decision read AFTER a successful required verifier return').toBe(true));
      expect(pausedAfterGuardReturns).toBe(1);
      expect(returnedGuard, 'SETUP: original required verifier must return its actual current guard').toBeTypeOf('function');
      expect(() => returnedGuard!(), 'SETUP: actual guard must still be current at the async pause').not.toThrow();
      expect(decisionAtPause, 'SETUP: original independent user decision must really exist').toMatchObject({
        decision_id: beforeCandidate.reviewDecisionId, actor: 'user', decision: 'integrate_to_ontology',
        target_ref: `recall_candidate:${f.candidate.id}`, antecedent_ref: f.candidate.id,
      });
      await f.store.updateRecallJsonRecord(uid, 'capture-candidate-receipts', f.receiptId, raw => {
        if (!raw) throw new Error('INJECTION: original paired receipt missing');
        expect(raw).toEqual(beforeReceipt);
        const next = { ...raw }; delete next.sourceContract; return next;
      });
      const stripped = { ...beforeReceipt }; delete stripped.sourceContract;
      expect(await f.store.readRecallJsonRecord(uid, 'capture-candidate-receipts', f.receiptId)).toEqual(stripped);
      expect(() => returnedGuard!(), 'INJECTION: the real returned guard must detect this exact paired-input change')
        .toThrow('read proof input changed');
      releaseRead();
      const outcome = await pending;
      // Only the paired input changed. Canonical/scope/alias/candidate fences
      // must stay unchanged, so they cannot accidentally supply this denial.
      expect(f.ontology.readOntologyDocument(uid)).toEqual(beforeDocument);
      expect(f.bridge.cognitionCompatibility(uid)).toEqual(beforeCompatibility);
      expect(await f.owner.readRecallCandidate(uid, f.candidate.id)).toEqual(beforeCandidate);
      expect(await f.store.readRecallJsonRecord(uid, 'capture-candidate-receipts', f.receiptId)).toEqual(stripped);
      if (outcome.result) {
        expect(outcome.result.rules, 'SEMANTIC: stale required proof must not expose the approved rule body')
          .not.toEqual(expect.arrayContaining([expect.objectContaining({ source: expect.objectContaining({ recordId: ruleId }) })]));
        expect(outcome.result.records.some(row => row.id === ruleId)).toBe(false);
        expect(outcome.result.readRefs.some(ref => ref.recordId === ruleId)).toBe(false);
        expect(JSON.stringify(outcome.result)).not.toContain(f.closure.review.lesson!);
        expect(outcome.result.sourceCoverage.complete, 'SEMANTIC: held source cannot become complete empty coverage').toBe(false);
      } else {
        expect(outcome.error).toBeInstanceOf(Error);
        expect((outcome.error as Error).message).toMatch(/read proof input changed/);
      }
      expect(state.forbidden).toEqual([]);
    } finally {
      releaseRead();
      await pending;
      decisionReader.mockRestore(); verifier.mockRestore();
    }
  });

  it.each(['candidate binding', 'independent receipt'] as const)(
    'refuses final adoption after the required contract is stripped from the %s, without ontology writes', async location => {
      const f = await draftFixture();
      // Negative corruption only AFTER valid original source/save/final gate.
      // Keep origin, sourceRevision, payloadDigest, task/Run/review and policy.
      if (location === 'candidate binding') {
        await f.store.updateRecallJsonRecord(uid, 'candidates', f.candidate.id, raw => {
          if (!raw) throw new Error('INJECTION: original candidate missing');
          const bindings = structuredClone(raw.captureReceiptBindings) as Record<string, Record<string, unknown>>;
          delete bindings[f.key].sourceContract;
          return { ...raw, captureReceiptBindings: bindings };
        });
      } else {
        await f.store.updateRecallJsonRecord(uid, 'capture-candidate-receipts', f.receiptId, raw => {
          if (!raw) throw new Error('INJECTION: original independent receipt missing');
          const next = { ...raw }; delete next.sourceContract; return next;
        });
      }
      const candidate = await f.owner.readRecallCandidate(uid, f.candidate.id);
      const receipt = (await f.store.readRecallJsonRecord(uid, 'capture-candidate-receipts', f.receiptId))!;
      expect(candidate, 'INJECTION: corrupted draft must remain readable, with origin and scope intact').toMatchObject({
        status: 'pending_review', kstarProvenance: f.candidate.kstarProvenance, scopePolicy: f.candidate.scopePolicy,
      });
      expect(candidate.captureReceiptBindings?.[f.key]).toMatchObject({
        sourceRevision: f.source.provenance.sourceRevision, payloadDigest: f.api.kstarFormationPayloadDigest(f.input),
      });
      expect(receipt).toMatchObject({ captureKey: f.key, candidateId: f.candidate.id,
        sourceRevision: f.source.provenance.sourceRevision, payloadDigest: f.api.kstarFormationPayloadDigest(f.input) });
      expect(location === 'candidate binding' ? candidate.captureReceiptBindings?.[f.key]?.sourceContract : receipt.sourceContract).toBeUndefined();
      expect(location === 'candidate binding' ? receipt.sourceContract : candidate.captureReceiptBindings?.[f.key]?.sourceContract).toEqual(f.expectedContract);
      await drainMainRuntimeForTest(uid);
      const beforeDocument = structuredClone(f.ontology.readOntologyDocument(uid));
      const beforeAliases = structuredClone(f.bridge.cognitionCompatibility(uid)?.assetAliases ?? {});
      const cognitionDir = (await import('../../../../src/main/paths')).userCognitionDir(uid);
      const beforeDisk = treeSnapshot(cognitionDir);
      let error: unknown;
      try { await f.owner.confirmRecallOntologyCandidate(uid, f.candidate.id, { actor: 'user' }); }
      catch (caught) { error = caught; }
      // Check canonical side effects even when an erroneous success becomes RED.
      expect(f.ontology.readOntologyDocument(uid), 'SEMANTIC: stripped required contract must not change ontology/history/receipts').toEqual(beforeDocument);
      expect(f.bridge.cognitionCompatibility(uid)?.assetAliases ?? {}, 'SEMANTIC: no approved alias may be attached or changed').toEqual(beforeAliases);
      expect(treeSnapshot(cognitionDir), 'SEMANTIC: no canonical/candidate/paired receipt bytes or mtimes may change').toEqual(beforeDisk);
      expect(error, 'SEMANTIC: final user adoption accepted a stripped required source contract').toBeInstanceOf(Error);
      expect((error as Error).message).toMatch(/contract|source|receipt|provenance|binding/i);
      expect((await f.owner.readRecallCandidate(uid, f.candidate.id)).status).toBe('pending_review');
      expect(state.forbidden).toEqual([]);
    });
});
