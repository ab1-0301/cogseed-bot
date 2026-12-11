/** Per-key proof retention at the ORIGINAL task-source save owner.
 * Isolated copy of the accepted genuine group fixture; existing tests untouched.
 * Real personal send/claim/Run/formal F/backend root/task/review/card/source and
 * original newWrite/submit. Only external business/review/proposal outputs fixed.
 * No approved row, receipt, Run, sourceOrigin or successful owner verdict seeded.
 *
 * Parent-approved existing binding schema:
 * original RecallCaptureReceiptBinding and paired receipt retain optional
 * kstarProvenance: KstarFormationProvenance or captureProvenance:
 * RecallCaptureProvenance, using the existing types, owner-verified and exclusive.
 * No new source-origin union, scope copy, store or hash-derived reconstruction.
 * Schema and multi-key behavior have separate cases and SETUP diagnostics.
 * Original source/plan/save success always precedes behavioral assertions.
 * Parent owns all test/typecheck runs. No production changes authorized here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import childProcess from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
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

const uid = 'task-per-key-proof-user';
let assistantId = 'per-key-source-assistant', moduleId = 'module-task-per-key-proof', ruleId = 'rule-task-per-key-proof';
let root: string, previous: string | undefined, cid: string, workspaceId: string;
const conversationIds = new Set<string>();
beforeEach(async () => {
  vi.resetModules(); state.forbidden = []; state.businessCalls = 0; state.trackTask = false; state.opened = null; cid = '';
  assistantId = 'per-key-source-assistant'; moduleId = 'module-task-per-key-proof'; ruleId = 'rule-task-per-key-proof';
  conversationIds.clear();
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'task-per-key-proof-'));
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
  const otherDir = path.join(root, uid, 'cloud', 'agents', 'per-key-other-assistant');
  fs.mkdirSync(otherDir, { recursive: true });
  fs.writeFileSync(path.join(otherDir, 'agent.json'), JSON.stringify({ agent_id: 'per-key-other-assistant',
    name: 'Other real source assistant', workflow: 'Explain the bounded reconciliation method.', skill_list: [] }));
  const spaces = await import('../../../../src/main/features/spaces');
  const made = await spaces.createSpace(uid, { name: 'Synthetic source space', extra_agents: [assistantId, 'per-key-other-assistant'] });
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
  conversationIds.add(cid);
  await (await import('../../../../src/main/features/chats')).updateConversation(uid, cid, {
    title: 'Synthetic ordinary explanation', title_manually_set: true, space_id: workspaceId,
  });
});
afterEach(async () => {
  const bus = await import('../../../../src/main/features/group_chat/bus');
  for (const conversationId of conversationIds) await bus.dropConv(uid, conversationId);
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

type SourceOptions = { requestId?: string; originalPlan?: import('../../../../src/main/features/recall/ontology-formation').OntologyFormationPlan };
async function taskSourceFixture(options: SourceOptions = {}) {
  state.trackTask = true; state.opened = null;
  const f = await delivered(options.requestId || 'source-contract-root');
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
  // A second genuine source may independently propose the SAME saved command.
  // Retain that exact original candidate/command/baseline for the real reducer's
  // idempotent preview; do not rebind it to K2 and bypass a create conflict.
  const plan = options.originalPlan ? { ...structuredClone(options.originalPlan),
    reason: 'Second actual task review independently supports the original proposal.',
    evidence: [`kstar-review:${closure.review.id}`, `kstar-episode:${closure.episode.id}`],
  } : formation.parseOntologyFormationProposal(ontology.readOntologyDocument(uid), owner.candidateIdForCaptureKey(captureKey), {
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
  return { f, source, closure, expectedOrigin, input, api,
    context: { conversationId: cid, assistantId, workspaceId, moduleId, ruleId } };
}


/** The valid source/save/approval gates are diagnosed before any adverse edit.
 * An absent source/card/grant/plan/bundle is SETUP failure, not adoption RED. */
async function draftFixture(options: SourceOptions = {}) {
  const f = await taskSourceFixture(options);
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

async function anotherSource(f: Draft, boundary: 'same' | 'assistant' | 'space' = 'same') {
  assistantId = boundary === 'assistant' ? 'per-key-other-assistant' : f.context.assistantId;
  workspaceId = f.context.workspaceId; moduleId = f.context.moduleId; ruleId = f.context.ruleId;
  if (boundary === 'space') {
    workspaceId = (await (await import('../../../../src/main/features/spaces')).createSpace(uid,
      { name: 'Other genuine source space', extra_agents: [assistantId] })).space.space_id;
    moduleId = 'module-other-source-space'; ruleId = 'rule-other-source-space';
    await f.ontology.commitOntologyCommand(uid, { commandId: 'other-source-space-module',
      expectedRevision: f.ontology.readOntologyDocument(uid).revision,
      actions: [{ intent: 'create', recordId: moduleId, sourceLabel: 'Original other-space user configuration',
        record: { kind: 'module', name: 'Other original workspace', description: '',
          scope: { kind: 'workspace', id: workspaceId }, access: 'task' } }],
    });
  }
  cid = (await (await import('../../../../src/main/features/personal_bot')).openPersonalBotConversation(uid,
    { agentId: assistantId, mode: 'new', spaceId: workspaceId })).conversation_id;
  conversationIds.add(cid);
  expect(cid, 'SETUP: K2 must be an independent actual conversation').not.toBe(f.context.conversationId);
  const source = await taskSourceFixture({ requestId: 'second-source-' + boundary,
    ...(boundary === 'space' ? {} : { originalPlan: f.candidate.ontologyFormation! }) });
  expect(source.input.captureKey).not.toBe(f.key);
  expect(source.source.provenance.cardId).not.toBe(f.source.provenance.cardId);
  expect(source.f.run.run_id).not.toBe(f.f.run.run_id);
  await expect(source.api.verifyKstarFormationCandidate(uid, source.input, { newWrite: true }),
    'SETUP: K2 original source owner must admit its own real proof').resolves.toEqual(source.source.provenance);
  await expect(source.api.verifyFreshKstarFormationPlan(uid, source.input, source.source.provenance),
    'SETUP: original reducer must accept K2 plan/replay before dedup/subset assertions').resolves.toBeUndefined();
  return source;
}

async function saveSecond(f: Draft, source: Awaited<ReturnType<typeof anotherSource>>) {
  const saved = await (await import('../../../../src/main/features/cognition/candidate-submission'))
    .submitCognitionCandidate(uid, source.input);
  const key = source.input.captureKey!;
  const receiptId = f.owner.candidateIdForCaptureKey(key);
  const receipt = await f.store.readRecallJsonRecord(uid, 'capture-candidate-receipts', receiptId);
  expect(receipt, 'SETUP: second real save must have its actual independent receipt').toMatchObject({
    captureKey: key, candidateId: saved.id, sourceRevision: source.source.provenance.sourceRevision,
    payloadDigest: source.api.kstarFormationPayloadDigest(source.input),
    sourceContract: { version: 1, originRequired: true, sourceOrigin: source.expectedOrigin },
  });
  await drainMainRuntimeForTest(uid);
  return { saved, key, receiptId, receipt: receipt! };
}

function aliasesFor(f: Draft) {
  return Object.values(f.bridge.cognitionCompatibility(uid)?.assetAliases ?? {})
    .filter(alias => alias.candidateId === f.candidate.id);
}

async function approveFirst(f: Draft) {
  const result = await f.owner.confirmRecallOntologyCandidate(uid, f.candidate.id, { actor: 'user' });
  expect(result.candidate, 'SETUP: original user must really approve K1').toMatchObject({
    id: f.candidate.id, status: 'integrated', ontologyHandoff: { recordIds: [f.context.ruleId] },
  });
  const doc = f.ontology.readOntologyDocument(uid);
  expect(doc.records[f.context.ruleId]).toMatchObject({ kind: 'rule', requirement: f.closure.review.lesson,
    source: { kind: 'candidate', recordId: f.candidate.id } });
  const aliases = aliasesFor(f);
  expect(aliases).toHaveLength(1);
  expect(aliases[0]).toMatchObject({ reviewDecisionId: result.candidate.reviewDecisionId,
    scopePolicy: f.candidate.scopePolicy, spaceId: f.context.workspaceId });
  expect(Object.keys(aliases[0].captureReceiptBindings as object)).toEqual([f.key]);
  const decision = await (await import('../../../../src/main/features/cognition/review-decision'))
    .readReviewDecision(uid, `recall_candidate:${f.candidate.id}`, result.candidate.reviewDecisionId!);
  expect(decision).toMatchObject({ actor: 'user', decision: 'integrate_to_ontology', antecedent_ref: f.candidate.id });
  return { result, doc: structuredClone(doc), aliases: structuredClone(aliases), decision };
}

async function assertFirstVisible(f: Draft) {
  const context = { agentId: f.context.assistantId, workspaceId: f.context.workspaceId,
    resolvedWorkspaceId: f.context.workspaceId };
  const admission = await import('../../../../src/main/features/cognition/ontology/source-admission');
  expect((await admission.assessOntologySources(uid, f.ontology.readOntologyDocument(uid), context))
    .get(f.context.ruleId), 'SEMANTIC: original approved K1 must retain source admission').toBe('allowed');
  const query = await (await import('../../../../src/main/features/cognition/ontology/task-query')).runOntologyTaskQuery({
    userId: uid, context, query: f.context.ruleId, moduleId: f.context.moduleId, at: '2026-12-03',
  });
  expect(query.rules).toEqual(expect.arrayContaining([expect.objectContaining({ requirement: f.closure.review.lesson,
    source: expect.objectContaining({ recordId: f.context.ruleId }) })]));
  expect(query.readRefs.some(ref => ref.recordId === f.context.ruleId)).toBe(true);
}

describe('required per-key original proof retention', () => {
  it('retains the complete owner-verified KSTAR proof in the original save binding and independent receipt', async () => {
    const f = await draftFixture();
    // SETUP above proves real newWrite admission, original submit and independent
    // receipt. Do not seed a future binding or manufacture an approved baseline.
    expect(f.candidate.status).toBe('pending_review');
    expect(f.candidate.reviewDecisionId).toBeUndefined();
    expect(f.candidate.ontologyHandoff).toBeUndefined();
    const bindings = f.raw.captureReceiptBindings as Record<string, Record<string, unknown>>;
    expect(Object.keys(bindings)).toEqual([f.key]);
    expect(f.receipt).toMatchObject({ ownerId: uid, captureKey: f.key, candidateId: f.candidate.id });
    // Exact whole normalized proof, not selected locating IDs, current primary
    // inference, a hash, verified:true or a duplicated scope grant. Soft asserts
    // expose both original writer omissions in this one schema-only case.
    expect.soft(bindings[f.key].kstarProvenance,
      'SCHEMA: candidate per-key binding must retain its complete original owner-verified KSTAR proof')
      .toEqual(f.source.provenance);
    expect.soft(f.receipt.kstarProvenance,
      'SCHEMA: independently persisted paired receipt must retain the same complete original proof')
      .toEqual(f.source.provenance);
    const reread = await f.owner.readRecallCandidate(uid, f.candidate.id);
    expect.soft(reread.captureReceiptBindings?.[f.key],
      'SCHEMA: normal candidate reader must preserve the original per-key proof without backfill')
      .toMatchObject({ kstarProvenance: f.source.provenance });
    expect(bindings[f.key].captureProvenance).toBeUndefined();
    expect(f.receipt.captureProvenance).toBeUndefined();
    expect(f.ontology.readOntologyDocument(uid).records[ruleId]).toBeUndefined();
    expect(Object.values(f.bridge.cognitionCompatibility(uid)?.assetAliases ?? {})
      .filter(alias => alias.candidateId === f.candidate.id)).toEqual([]);
    expect(state.forbidden).toEqual([]);
  });


  it('keeps approved K1 readable when the real owner saves same-scope K2 without new approval', async () => {
    const f = await draftFixture();
    const approved = await approveFirst(f);
    await assertFirstVisible(f); // Establish actual approved source/query control before K2 exists.
    const primary = structuredClone(approved.result.candidate.kstarProvenance);
    const originalReceipt = await f.store.readRecallJsonRecord(uid, 'capture-candidate-receipts', f.receiptId);
    const source = await anotherSource(f);
    const second = await saveSecond(f, source);
    // Original owner may split K2 into a pending candidate or append only its
    // receipt to K1. Neither choice is permission to approve K2 or revoke K1.
    if (second.saved.id !== f.candidate.id) {
      expect(second.saved.status).toBe('pending_review');
      expect(second.saved.reviewDecisionId).toBeUndefined();
      expect(second.saved.ontologyHandoff).toBeUndefined();
      expect(Object.values(f.bridge.cognitionCompatibility(uid)?.assetAliases ?? {})
        .filter(alias => alias.candidateId === second.saved.id)).toEqual([]);
    }
    const merged = await f.owner.readRecallCandidate(uid, f.candidate.id);
    expect(merged.captureReceiptKeys).toContain(f.key);
    if (second.saved.id === f.candidate.id) expect(merged.captureReceiptKeys).toContain(second.key);
    else expect(merged.captureReceiptKeys).not.toContain(second.key);
    expect(merged.kstarProvenance, 'incoming proof cannot replace historical primary').toEqual(primary);
    expect(merged.sourceRefs).toEqual(approved.result.candidate.sourceRefs);
    expect(merged.reviewDecisionId).toBe(approved.result.candidate.reviewDecisionId);
    expect(merged.ontologyHandoff).toEqual(approved.result.candidate.ontologyHandoff);
    expect(f.ontology.readOntologyDocument(uid)).toEqual(approved.doc);
    expect(aliasesFor(f), 'K2 receipt/draft admission cannot mutate or expand the original approval subset').toEqual(approved.aliases);
    expect(Object.keys(aliasesFor(f)[0].captureReceiptBindings as object)).toEqual([f.key]);
    expect(aliasesFor(f)[0].captureReceiptBindings).not.toHaveProperty(second.key);
    expect(await f.store.readRecallJsonRecord(uid, 'capture-candidate-receipts', f.receiptId)).toEqual(originalReceipt);
    const decisions = await (await import('../../../../src/main/features/cognition/review-decision'))
      .listReviewDecisions(uid, `recall_candidate:${f.candidate.id}`);
    expect(decisions).toEqual([approved.decision]);
    await assertFirstVisible(f); // K2's owner-selected identity cannot revoke K1.
    // Damage only UNAPPROVED K2 receipt. It cannot grant K2 or revoke K1.
    // Approved K1 still has its immutable alias + independent original receipt.
    await f.store.updateRecallJsonRecord(uid, 'capture-candidate-receipts', second.receiptId, raw => {
      if (!raw) throw new Error('INJECTION: K2 independent receipt missing');
      const next = { ...raw }; delete next.sourceContract; return next;
    });
    await assertFirstVisible(f);
    expect(aliasesFor(f)).toEqual(approved.aliases);
    expect(f.ontology.readOntologyDocument(uid)).toEqual(approved.doc);
    expect(state.forbidden).toEqual([]);
  });

  it('splits genuine different-assistant and different-space sources rather than merging their fingerprints', async () => {
    const f = await draftFixture();
    const original = structuredClone(await f.owner.readRecallCandidate(uid, f.candidate.id));
    for (const boundary of ['assistant', 'space'] as const) {
      const source = await anotherSource(f, boundary);
      // Same explanation/body/action. Assistant variant also keeps EXACT
      // original ontology actions/refs; only the real assistant boundary differs.
      expect(source.input.judgment).toBe(f.input.judgment);
      expect(source.input.value).toBe(f.input.value);
      if (boundary === 'assistant') {
        expect(source.input.ontologyFormation!.actions).toEqual(f.candidate.ontologyFormation!.actions);
        expect(source.input.scopePolicy?.workspaceIds).toEqual(f.input.scopePolicy?.workspaceIds);
        expect(source.input.scopePolicy?.agentIds).not.toEqual(f.input.scopePolicy?.agentIds);
      } else expect(source.input.scopePolicy?.workspaceIds).not.toEqual(f.input.scopePolicy?.workspaceIds);
      const second = await saveSecond(f, source);
      expect(second.saved.id, 'SEMANTIC: original scope boundary must split ' + boundary).not.toBe(f.candidate.id);
      expect(second.saved.scopePolicy).toEqual(source.source.scopePolicy);
      expect((await f.owner.findCaptureCandidateReceipt(uid, second.key))?.id).toBe(second.saved.id);
      expect(await f.owner.readRecallCandidate(uid, f.candidate.id)).toEqual(original);
      expect(aliasesFor(f)).toEqual([]);
    }
    expect(state.forbidden).toEqual([]);
  });

  it('approves genuinely deduplicated pending K1/K2 only after both original per-key payloads and sources validate', async () => {
    const f = await draftFixture();
    const source = await anotherSource(f);
    const second = await saveSecond(f, source);
    expect(second.saved.id, 'SETUP: real pending dedup owner must join identical same-scope drafts').toBe(f.candidate.id);
    const merged = await f.owner.readRecallCandidate(uid, f.candidate.id);
    expect(merged.captureReceiptKeys).toEqual(expect.arrayContaining([f.key, second.key]));
    expect(merged.status).toBe('pending_review');
    const primaryReceipt = await f.store.readRecallJsonRecord(uid, 'capture-candidate-receipts', f.receiptId);
    // Original writer retains the original semantic input; do not invent a
    // secondary sourceRefs list from the merged candidate or a digest.
    expect(primaryReceipt?.sourcePayload).toMatchObject({ sourceRefs: f.input.sourceRefs,
      evidenceRefs: f.input.evidenceRefs, judgment: f.input.judgment });
    expect(second.receipt.sourcePayload).toMatchObject({ sourceRefs: source.input.sourceRefs,
      evidenceRefs: source.input.evidenceRefs, judgment: source.input.judgment });
    const guard = await f.owner.assertOntologyCandidateSourceContracts(uid, merged);
    expect(guard, 'SEMANTIC: genuine complete all-key baseline must pass, not the old blanket one-key hold').toBeTypeOf('function');
    if (!guard) throw new Error('SEMANTIC: required all-key guard unavailable');
    guard();
    const approved = await f.owner.confirmRecallOntologyCandidate(uid, merged.id, { actor: 'user' });
    expect(approved.candidate.status).toBe('integrated');
    const aliases = aliasesFor(f);
    expect(aliases).toHaveLength(1);
    expect(aliases[0].captureReceiptBindings).toEqual(merged.captureReceiptBindings);
    expect(Object.keys(aliases[0].captureReceiptBindings as object).sort()).toEqual([f.key, second.key].sort());
    await assertFirstVisible(f);
    expect(await f.store.readRecallJsonRecord(uid, 'capture-candidate-receipts', f.receiptId)).toEqual(primaryReceipt);
    expect(await f.store.readRecallJsonRecord(uid, 'capture-candidate-receipts', second.receiptId)).toEqual(second.receipt);
    expect(state.forbidden).toEqual([]);
  });

  it('refuses fresh multi-key adoption after secondary paired full proof is stripped before any approval or ontology write', async () => {
    const f = await draftFixture();
    const source = await anotherSource(f);
    const second = await saveSecond(f, source);
    expect(second.saved.id, 'SETUP: real pending same-scope save must dedup').toBe(f.candidate.id);
    const merged = await f.owner.readRecallCandidate(uid, f.candidate.id);
    expect(merged.captureReceiptKeys).toEqual(expect.arrayContaining([f.key, second.key]));
    expect(merged.status).toBe('pending_review');
    // Full-proof producer readiness is separate from the negative contract.
    // A deletion of a field that the original writer never stored is not RED.
    expect(merged.captureReceiptBindings?.[f.key]).toMatchObject({ kstarProvenance: f.source.provenance });
    expect(merged.captureReceiptBindings?.[second.key]).toMatchObject({ kstarProvenance: source.source.provenance });
    expect(second.receipt.kstarProvenance, 'SETUP: independently written K2 full proof is required before stripping')
      .toEqual(source.source.provenance);
    // Actual owner must accept the all-key baseline before corruption. Current
    // one-key hold here is an explicit positive multi-key dependency, not proof
    // that stripping K2 was detected. Never mock this guard into success.
    const validGuard = await f.owner.assertOntologyCandidateSourceContracts(uid, merged);
    expect(validGuard, 'SETUP: actual all-key verifier must accept complete originals before the negative').toBeTypeOf('function');
    if (!validGuard) throw new Error('SETUP: complete original multi-key guard unavailable');
    validGuard();
    await f.store.updateRecallJsonRecord(uid, 'capture-candidate-receipts', second.receiptId, raw => {
      if (!raw) throw new Error('INJECTION: secondary independent receipt missing');
      expect(raw.kstarProvenance).toEqual(source.source.provenance);
      const next = { ...raw }; delete next.kstarProvenance; return next;
    });
    const stripped = await f.store.readRecallJsonRecord(uid, 'capture-candidate-receipts', second.receiptId);
    expect(stripped?.kstarProvenance).toBeUndefined();
    expect(stripped).toMatchObject({ captureKey: second.key, sourceRevision: source.source.provenance.sourceRevision,
      sourceContract: { version: 1, originRequired: true, sourceOrigin: source.expectedOrigin } });
    const before = structuredClone(f.bridge.cognitionCompatibility(uid));
    const beforeDoc = structuredClone(f.ontology.readOntologyDocument(uid));
    const journal = await import('../../../../src/main/features/cognition/review-decision');
    const decisionsBefore = await journal.listReviewDecisions(uid, `recall_candidate:${f.candidate.id}`);
    expect(decisionsBefore).toEqual([]);
    let error: unknown;
    try { await f.owner.confirmRecallOntologyCandidate(uid, f.candidate.id, { actor: 'user' }); }
    catch (caught) { error = caught; }
    expect(f.ontology.readOntologyDocument(uid), 'SEMANTIC: no canonical/history/receipt write').toEqual(beforeDoc);
    expect(f.bridge.cognitionCompatibility(uid), 'SEMANTIC: no candidate/alias write').toEqual(before);
    expect(await journal.listReviewDecisions(uid, `recall_candidate:${f.candidate.id}`)).toEqual(decisionsBefore);
    expect(await f.store.readRecallJsonRecord(uid, 'capture-candidate-receipts', second.receiptId)).toEqual(stripped);
    expect(error, 'SEMANTIC: secondary full-proof absence must reject new adoption').toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/source|proof|receipt|contract|binding/i);
    expect(state.forbidden).toEqual([]);
  });
});
