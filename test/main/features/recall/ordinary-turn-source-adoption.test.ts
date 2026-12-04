/** Ordinary single-source A path at the ORIGINAL adoption/read owners.
 * Isolated accepted pipeline fixture: genuine send/claim/Run/formal F/durable
 * none/source/capture -> original pipeline/newWrite/save/membership -> original
 * user approval/canonical alias -> actual committed source assessment/task query.
 * Only external business, summary/value/extraction/assessment outputs are fixed.
 * No source/admission/save/approval success, approved row or receipt is mocked
 * or seeded. No manual capture candidateIds/review_ready registration.
 * Parent owns execution; production source is untouched. Separate from K1/K2.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import childProcess from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { captureSummaryModelResponseWithEvidence } from '../../../helpers/capture-summary-model';
import { drainMainRuntimeForTest } from '../../../helpers/drain-main-runtime';

const state = vi.hoisted(() => ({
  forbidden: [] as string[], calls: [] as Array<{ stage: string; message: string; sessionId: string }>,
  businessCalls: 0, crossMidnight: false, userMessageId: '', assistantEvidence: false,
  afterExtraction: undefined as undefined | (() => Promise<void>),
}));
const USER_TEXT = 'For every future reconciliation, always sum the input rows and independently verify that the original total equals the allowed total plus the excluded total.';
const REPLY_TEXT = 'A reusable reconciliation check sums the input rows, then independently verifies original total equals allowed total plus excluded total.';
const LATER_ONLY = 'LATER_RUN_UNRELATED_SENTINEL_ordinary_pipeline';
const uid = 'ordinary-adoption-user', assistantId = 'ordinary-adoption-assistant';
const moduleId = 'ordinary-adoption-module', ruleId = 'ordinary-adoption-rule';
let root: string, previousRoot: string | undefined, cid: string, workspaceId: string;

vi.mock('../../../../src/main/logger', () => ({ createLogger: () => ({ debug() {}, info() {}, warn() {}, error() {} }) }));
vi.mock('../../../../src/main/features/auth', async original => ({
  ...await original<typeof import('../../../../src/main/features/auth')>(),
  listEntriesForUser: async () => ({ entries: [{ provider: 'fixture', model: 'fixed-output', modelAvailable: true }] }),
  hasConfiguredModelForUser: () => ({ configured: true }), hasConfiguredModel: () => ({ configured: true }),
  getConfiguredModelOAuthExpiredMessageForUser: () => null, getConfiguredModelOAuthExpiredMessage: () => null,
}));
vi.mock('../../../../src/main/features/recall/prompt-injection', async original => ({
  ...await original<typeof import('../../../../src/main/features/recall/prompt-injection')>(),
  buildRecallTurnPromptContext: async () => ({ promptBlock: '', citations: [] }),
}));
vi.mock('../../../../src/main/features/kb_embed', () => ({
  embedQuery: async () => { throw new Error('No fixture embedding'); }, closeEmbedder() {},
}));
vi.mock('../../../../src/main/model/client', () => ({
  async *streamChatWithModel() {
    state.businessCalls++;
    if (state.crossMidnight) { state.crossMidnight = false; vi.setSystemTime(Date.now() + 3_000); }
    yield { type: 'final', text: REPLY_TEXT + ' <agent-result status="success" />' };
    yield { type: 'done' };
  },
  async chatWithModel() { return { ok: true, text: '', error: '', aborted: false }; },
  abortActiveSessionsForConversation: () => 0, hasActiveSession: () => false,
}));
vi.mock('../../../../src/main/model/core-agent/runner', () => ({
  buildRunner: async (options: any) => ({ runner: { run: async (input: { message: string }) => {
    // Exercise the original routing owner's real physical-dispatch accounting
    // callback. Never replace runRecallCaptureModel, budget or canContinue.
    await options.onModelDispatch?.();
    const stage = /^memory-(summary|value|extract|formation)-recall-/.exec(options.sessionId)?.[1];
    if (!stage) { state.forbidden.push('unexpected model stage'); throw new Error('Unexpected fixed model stage: ' + options.sessionId); }
    state.calls.push({ stage, message: input.message, sessionId: options.sessionId });
    let text: string;
    if (stage === 'summary') {
      text = captureSummaryModelResponseWithEvidence(input, state.assistantEvidence ? [USER_TEXT, REPLY_TEXT] : [USER_TEXT]).text;
    } else if (stage === 'value') {
      const payload = JSON.parse(input.message);
      const user = payload.messages.find((message: any) => message.id === state.userMessageId
        && message.role === 'user' && message.excerpts?.includes(USER_TEXT));
      expect(user, 'Original value input must contain the actual user source quote').toBeDefined();
      const evidence = [{ messageId: user.id, quote: USER_TEXT }];
      if (state.assistantEvidence) {
        const assistant = payload.messages.find((message: any) => message.role === 'assistant'
          && message.excerpts?.includes(REPLY_TEXT));
        expect(assistant, 'Assistant evidence must come from the actual value-input source').toBeDefined();
        // The external response supplies identity/quote only. The host must
        // derive the role from its original source, not trust model-authored role.
        evidence.push({ messageId: assistant.id, quote: REPLY_TEXT });
      }
      text = JSON.stringify({ eligible: true,
        reason: state.assistantEvidence ? 'A user-requested check with an inferred assistant explanation, not independent user adoption.'
          : 'The original user supplies a bounded check for future reconciliations.', evidence });
    } else if (stage === 'extract') {
      // Canonical v2 external model response. No grounded=true, bypassed
      // assessment, injected candidate, scope authority or final-owner mock.
      const payload = JSON.parse(input.message);
      const hostWorkspaceId = payload.sourceScope?.workspaceId;
      expect(typeof hostWorkspaceId, 'Canonical extraction input must supply original host workspace').toBe('string');
      expect(hostWorkspaceId.length).toBeGreaterThan(0);
      const sourceLabels = payload.messages.filter((message: any) =>
        message.role === 'user' && message.id === state.userMessageId && message.text?.includes(USER_TEXT)
        || state.assistantEvidence && message.role === 'assistant' && message.text?.includes(REPLY_TEXT))
        .map((message: any) => message.label);
      expect(sourceLabels).toHaveLength(state.assistantEvidence ? 2 : 1);
      text = JSON.stringify({ proposalVersion: 2, proposals: [{ id: 'reconciliation-check', target: 'ontology',
        explanation: { description: state.assistantEvidence ? REPLY_TEXT : USER_TEXT,
          value: 'The independent total check makes later reconciliation discrepancies detectable.',
          summary: 'Reconciliation cross-check', suggestedScope: 'general', risk: 'low', evidence: sourceLabels },
        ontologyChanges: { reason: 'Retain the original source topic for manual review.', evidence: sourceLabels,
          actions: [{ intent: 'create', recordId: ruleId, sourceLabel: sourceLabels[0],
            // Existing module was configured through the real user command
            // before this source. It belongs to the exact host source workspace.
            record: { kind: 'rule', moduleId, name: 'Reconciliation cross-check',
              requirement: USER_TEXT, access: 'task', strength: 'suggestion',
              condition: null, effect: { kind: 'note' }, exception: '' } }] },
      }] });
      await state.afterExtraction?.();
    } else {
      const payload = JSON.parse(input.message);
      // A fixed external assessment of the literal original quote. Real host
      // grounding/comparison/rule validators still decide whether it is usable.
      text = JSON.stringify({ assessments: payload.candidates.map((item: any) => ({ index: item.index,
        checks: { supported: true, noUnsupportedClaims: true, scopePreserved: true,
          finalDecisionPreserved: true, priorContentPreserved: true,
          evidence: item.sources.flatMap((source: any) => (source.approvedQuotes || []).map((quote: string) => ({ label: source.label, quote }))) },
        uncertaintyDisposition: 'none', comparison: { relation: 'new', reason: 'The original temporary scope has no existing matching record.' },
        // Fixed independent external source meaning, not a successful host
        // verdict. New R proposals require this original source-conclusion
        // protocol; old preservation booleans alone are intentionally invalid.
        sourceRuleConclusions: (item.ruleSourceRequests || []).map((request: any) => {
          const user = item.sources.find((source: any) => source.text?.includes(USER_TEXT)
            && source.approvedQuotes?.includes(USER_TEXT));
          expect(user, 'SETUP: independent rule conclusion must cite the actual value-admitted user source').toBeDefined();
          expect(request.recordId, 'SETUP: original blind source request must name our actual proposed rule').toBe(ruleId);
          return { recordId: request.recordId, status: 'resolved',
            expectedContract: { strength: 'required', condition: null, effect: { kind: 'note' }, exception: '' },
            topicEvidence: [{ label: user.label, quote: USER_TEXT }],
            fieldEvidence: { strength: [{ label: user.label, quote: USER_TEXT }], condition: [], effect: [], exception: [] } };
        }),
      })) });
    }
    return { text, content: [], meta: { aborted: false, usage: { totalTokens: 7 } } };
  } } }),
}));
vi.mock('../../../../src/main/features/cogseed_runtime/worker-process', async original => {
  const actual = await original<typeof import('../../../../src/main/features/cogseed_runtime/worker-process')>();
  const blocked = { async *run() { state.forbidden.push('worker'); throw new Error('Worker forbidden'); }, async shutdown() {} };
  return { ...actual, createRuntimeWorkerService: () => blocked, defaultRuntimeWorkerService: blocked };
});

beforeEach(async () => {
  vi.resetModules();
  state.forbidden = []; state.calls = []; state.businessCalls = 0; state.crossMidnight = false;
  state.userMessageId = ''; state.assistantEvidence = false; state.afterExtraction = undefined; cid = '';
  previousRoot = process.env.COGSEED_WORKSPACE_ROOT;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ordinary-turn-adoption-'));
  process.env.COGSEED_WORKSPACE_ROOT = root;
  // Date only: real bus/boot/cleanup timers keep running. Noon also proves that
  // an admitted turn cannot accidentally rely on the nightly 02:00–06:00 gate.
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2027, 0, 2, 12));
  const block = (name: string) => (() => { state.forbidden.push(name); throw new Error('Forbidden ' + name); }) as any;
  vi.spyOn(childProcess, 'spawn').mockImplementation(block('spawn'));
  vi.spyOn(childProcess, 'execFile').mockImplementation(block('execFile'));
  vi.spyOn(http, 'request').mockImplementation(block('http'));
  vi.spyOn(https, 'request').mockImplementation(block('https'));
  vi.spyOn(globalThis, 'fetch').mockImplementation(block('fetch')); syncBuiltinESMExports();
  (await import('../../../../src/main/features/users')).activateUser(uid);
  const physicalWorkspace = path.join(root, 'original-source-workspace'); fs.mkdirSync(physicalWorkspace);
  (await import('../../../../src/main/features/user_workspace')).setWorkspacePath(uid, physicalWorkspace);
  const agentDir = path.join(root, uid, 'cloud', 'agents', assistantId);
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, 'agent.json'), JSON.stringify({ agent_id: assistantId,
    name: 'Source identity is the id', workflow: 'Explain the bounded reconciliation check.', skill_list: [] }));
  workspaceId = (await (await import('../../../../src/main/features/spaces')).createSpace(uid,
    { name: 'Temporary original source space', extra_agents: [assistantId] })).space.space_id;
  // Original user workspace configuration only. The rule, candidate,
  // approval, alias and paired receipt are created solely by their real owners.
  await (await import('../../../../src/main/features/cognition_bridge')).replaceCognitionSources(uid, {
    mode: 'unified', revision: 1, records: { 'ability-assets': {}, candidates: {} },
    po: { groups: [], trash: [] }, pendingProjection: false, migratedAt: new Date().toISOString(),
  });
  const ontology = await import('../../../../src/main/features/cognition/ontology/service');
  await ontology.commitOntologyCommand(uid, { commandId: 'original-ordinary-adoption-module',
    expectedRevision: ontology.readOntologyDocument(uid).revision,
    actions: [{ intent: 'create', recordId: moduleId, sourceLabel: 'Synthetic original user workspace configuration',
      record: { kind: 'module', name: 'Reconciliation workspace', description: '',
        scope: { kind: 'workspace', id: workspaceId }, access: 'task' } }],
  });
  cid = (await (await import('../../../../src/main/features/personal_bot')).openPersonalBotConversation(uid,
    { agentId: assistantId })).conversation_id;
  await (await import('../../../../src/main/features/chats')).updateConversation(uid, cid,
    { title: 'Original reconciliation source', title_manually_set: true, space_id: workspaceId });
  await (await import('../../../../src/main/features/recall/capture-settings')).updateRecallCaptureSettings(uid,
    { enabled: true, executionPolicy: 'nightly', reviewPolicy: 'manual' });
  const boot = await import('../../../../src/main/util/boot_init');
  boot._resetForTests(); boot.noteBootUserActivity(Date.now()); vi.setSystemTime(Date.now() + 2_001);
});
afterEach(async () => {
  try {
    if (cid) await (await import('../../../../src/main/features/group_chat/bus')).dropConv(uid, cid);
    await drainMainRuntimeForTest(uid);
    (await import('../../../../src/main/util/boot_init'))._resetForTests();
    expect(state.forbidden).toEqual([]);
  } finally {
    vi.restoreAllMocks(); syncBuiltinESMExports(); vi.useRealTimers();
    if (previousRoot === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
    else process.env.COGSEED_WORKSPACE_ROOT = previousRoot;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

async function delivered(requestId: string, text = USER_TEXT) {
  const api = await import('../../../../src/main/features/group_chat');
  const bus = await import('../../../../src/main/features/group_chat/bus');
  const sent = await api.send({ userId: uid, cid, text, submit_request_id: requestId });
  expect(sent.ok, sent.error).toBe(true);
  await vi.waitFor(() => expect(bus.isQuiescent(uid, cid)).toBe(true));
  const claim = await api._readSubmitClaimStrict(uid, cid, requestId);
  expect(claim).toMatchObject({ state: 'accepted', message_id: sent.msg!.id, run_id: sent.msg!.run_id });
  const runs = await import('../../../../src/main/features/group_chat/run_store');
  const run = await vi.waitFor(async () => {
    const current = await runs.readRun(uid, cid, sent.msg!.run_id!);
    expect(current).toMatchObject({ status: 'completed', input_snapshot: {
      personal_bot_root: true, personal_bot_owner_id: assistantId } });
    expect(current?.owner_final_delivery_step_id).toBeTruthy();
    return current!;
  }, { timeout: 5000, interval: 10 });
  const messages = await api.readMessages(uid, cid, 500);
  const matches = messages.filter(row => row.id === run.owner_final_delivery_step_id);
  expect(matches).toHaveLength(1);
  const terminal = matches[0];
  expect(terminal).toMatchObject({ from: assistantId, run_id: run.run_id, turn_end: true });
  const actor = run.actors.find(row => row.agent_id === assistantId);
  expect(actor?.terminal).toBe('done'); expect(actor?.dispatched).toContain(terminal.turn_id);
  expect(run.kstar_provenance_resolution, 'Genuine none producer prerequisite').toMatchObject({ version: 1,
    resolution: 'none', raw_state_read: 'succeeded', control_binding_attempted: false,
    run_id: run.run_id, conversation_id: cid, source_message_id: sent.msg!.id,
    actor_id: assistantId, turn_id: terminal.turn_id, owner_final_delivery_step_id: terminal.id });
  const backendRoots = (await (await import('../../../../src/main/features/cogseed_backend/task-store')).listCogSeedTasks(uid))
    .filter(task => task.groupChatRunId === run.run_id && task.executionKind === 'group-chat' && !task.parentTaskId);
  expect(backendRoots).toHaveLength(1);
  return { run, terminal, sourceMessage: sent.msg!, input: {
    userId: uid, conversationId: cid, runId: run.run_id, terminalMessageId: terminal.id } };
}
async function admitted() {
  const f = await delivered('pipeline-first'); state.userMessageId = f.sourceMessage.id;
  const admission = await import('../../../../src/main/features/recall/turn-capture');
  const source = await admission.readConversationTurnLearningSource(f.input);
  expect(source.sourceOrigin).toMatchObject({ assistantId, workspaceId, runId: f.run.run_id, terminalMessageId: f.terminal.id });
  const result = await admission.admitConversationTurnCapture(f.input);
  // Both original producer none and real source admission must succeed before
  // any policy-gate failure can be counted as pipeline business RED.
  expect(result.status, 'GENUINE_NONE_SOURCE_GAP: ' + JSON.stringify(result)).toBe('queued');
  if (result.status !== 'queued') throw new Error('GENUINE_NONE_SOURCE_GAP');
  const capture = await import('../../../../src/main/features/recall/capture-service');
  const queued = await capture.readRecallCapture(uid, result.captureId);
  expect(queued).toMatchObject({ status: 'queued', executionPolicy: 'turn', candidateIds: [], sourceOrigin: source.sourceOrigin });
  expect(queued.messageIds).toEqual(source.messages.map(row => row.id));
  expect(state.calls).toEqual([]);
  return { ...f, source, capture, queued };
}
async function candidateState() {
  return (await import('../../../../src/main/features/recall/candidate-service')).listRecallCandidates(uid);
}

async function assertScopedDraft(f: Awaited<ReturnType<typeof admitted>>) {
  const ontology = await import('../../../../src/main/features/cognition/ontology/service');
  const before = ontology.readOntologyDocument(uid).revision;
  // Original pipeline owns final candidate registration and review_ready.
  // No prepared-state seed, queued-policy rewrite, or owner-success stub.
  const extracted = await f.capture.runRecallCapture(uid, f.queued.id);
  const pipelineDiagnostic = JSON.stringify({ stage: 'PIPELINE_SETUP_BEFORE_PUBLICATION',
    captureId: extracted.id, status: extracted.status, errorCode: extracted.errorCode,
    reasonCode: extracted.reasonCode, captureStage: extracted.stage,
    modelStages: state.calls.map(call => call.stage),
    prepared: extracted.formationCheckpoint?.groups.map(group => ({ index: group.index,
      savedCandidateId: group.savedCandidateId, omitted: group.omitted,
      blockedReasons: group.input?.ontologyFormation?.blockedReasons,
      blockedDetails: group.input?.ontologyFormation?.blockedDetails })),
    supportUnavailableCount: extracted.candidateSupportUnavailableCount,
    supportUnavailable: extracted.candidateSupportUnavailable?.map(item => ({
      candidateIndex: item.candidateIndex, stage: item.stage, reason: item.reason })),
  });
  expect(extracted, pipelineDiagnostic).toMatchObject({ status: 'review_ready', candidateIds: [expect.any(String)] });
  const candidates = await candidateState(); expect(candidates).toHaveLength(1);
  const candidate = candidates[0];
  expect(candidate).toMatchObject({ id: extracted.candidateIds[0], status: 'pending_review', proposalTarget: 'ontology',
    scopePolicy: { agentIds: [assistantId], workspaceIds: [workspaceId] }, spaceId: workspaceId,
    captureProvenance: { pipeline: 'conversation_turn', sourceOrigin: f.source.sourceOrigin, messageIds: f.queued.messageIds } });
  expect(candidate.scopePolicy?.projectIds).toBeUndefined();
  // Inspect the actual source-bound input frozen by the original pipeline,
  // not an intercepted save mock or a fabricated successful receipt.
  const input = extracted.formationCheckpoint?.groups.find(group => group.savedCandidateId === candidate.id)?.input;
  expect(input).toMatchObject({ scopePolicy: { agentIds: [assistantId], workspaceIds: [workspaceId] },
    captureProvenance: { pipeline: 'conversation_turn', sourceOrigin: f.source.sourceOrigin, messageIds: f.queued.messageIds } });
  const owner = await import('../../../../src/main/features/recall/candidate-service');
  expect(candidate.captureKey).toBeTruthy();
  expect((await owner.findCaptureCandidateReceipt(uid, candidate.captureKey!))?.id).toBe(candidate.id);
  const store = await import('../../../../src/main/features/recall/store');
  expect(await store.readRecallJsonRecord(uid, 'capture-candidate-receipts', owner.candidateIdForCaptureKey(candidate.captureKey!)))
    .toMatchObject({ ownerId: uid, captureKey: candidate.captureKey, candidateId: candidate.id });
  expect(ontology.readOntologyDocument(uid).revision).toBe(before);
  const extractionInput = JSON.parse(state.calls.find(call => call.stage === 'extract')!.message);
  expect(extractionInput.sourceScope?.workspaceId).toBe(f.source.sourceOrigin.workspaceId);
  expect(candidate.ontologyFormation?.actions).toEqual(expect.arrayContaining([
    expect.objectContaining({ intent: 'create', recordId: ruleId,
      record: expect.objectContaining({ kind: 'rule', moduleId, requirement: USER_TEXT }) }),
  ]));
  expect(candidate.ontologyFormation?.blockedReasons.filter(reason => reason.startsWith('ontology_scope_exceeds_cognition:'))).toEqual([]);
  expect(state.calls.map(call => call.stage)).toEqual(expect.arrayContaining(['summary', 'value', 'extract']));
  const settings = await (await import('../../../../src/main/features/recall/capture-settings')).readRecallCaptureSettings(uid);
  const budget = await import('../../../../src/main/features/recall/capture-model-budget');
  const accounting = await store.readRecallJsonRecord(uid, 'capture-model-budgets', 'night-' + budget.captureBudgetWindowKey(new Date(), settings.nightlyStart));
  expect(accounting).toMatchObject({ stages: { summary: { calls: expect.any(Number) }, value: { calls: expect.any(Number) }, extraction: { calls: expect.any(Number) } } });
  return extracted;
}

describe('ordinary turn source at original ontology approval and committed read', () => {
  it('approves one genuinely saved ordinary turn and admits only its original assistant/workspace rule', async () => {
    state.assistantEvidence = true;
    const f = await admitted();
    const extracted = await assertScopedDraft(f);
    const owner = await import('../../../../src/main/features/recall/candidate-service');
    const provenance = await import('../../../../src/main/features/recall/capture-provenance');
    const store = await import('../../../../src/main/features/recall/store');
    const ontology = await import('../../../../src/main/features/cognition/ontology/service');
    const bridge = await import('../../../../src/main/features/cognition_bridge');
    const journal = await import('../../../../src/main/features/cognition/review-decision');
    const candidate = await owner.readRecallCandidate(uid, extracted.candidateIds[0]);
    const key = candidate.captureKey!;
    const receiptId = owner.candidateIdForCaptureKey(key);
    const paired = (await store.readRecallJsonRecord(uid, 'capture-candidate-receipts', receiptId))!;
    const contract = { version: 1, originRequired: true, sourceOrigin: f.source.sourceOrigin };
    expect(extracted, 'SETUP: membership must come from the real completed pipeline').toMatchObject({
      status: 'review_ready', candidateIds: [candidate.id],
    });
    expect(candidate.captureProvenance).toMatchObject({ pipeline: 'conversation_turn', sourceOrigin: f.source.sourceOrigin });
    expect(candidate.kstarProvenance).toBeUndefined();
    expect(candidate.reviewDecisionId).toBeUndefined();
    expect(candidate.ontologyHandoff).toBeUndefined();
    expect(candidate.ontologyFormation?.blockedReasons, 'SETUP: original parser/reducer must admit a complete rule plan').toEqual([]);
    expect(ontology.readOntologyDocument(uid).records[ruleId]).toBeUndefined();
    expect(paired).toMatchObject({ candidateId: candidate.id, captureKey: key, sourceContract: contract });
    expect(candidate.captureReceiptBindings?.[key]).toMatchObject({
      sourceRevision: paired.sourceRevision, payloadDigest: paired.payloadDigest, sourceContract: contract,
    });
    // Call the actual new publication seam BEFORE the adoption assertion.
    // A source/grant/membership failure here is SETUP, never adoption RED.
    const publicationSource = await provenance.verifyTurnCandidateSource(uid, candidate, { purpose: 'publication' });
    expect(publicationSource).toMatchObject({ provenance: candidate.captureProvenance,
      sourceRevision: paired.sourceRevision, sourceContract: contract,
      scopePolicy: candidate.scopePolicy, spaceId: workspaceId });
    expect(publicationSource.assertCurrent()).toBe(true);
    await expect(provenance.verifyCaptureProvenanceForPromotion(uid, candidate),
      'SETUP: original promotion owner must accept real capture membership').resolves.toEqual(candidate.captureProvenance);

    // Intended A-path business RED: the required-contract adoption owner must
    // consume the actual turn proof/guard, not require a fake KSTAR card.
    const approved = await owner.confirmRecallOntologyCandidate(uid, candidate.id, { actor: 'user' });
    const committed = approved.candidate;
    expect(committed).toMatchObject({ id: candidate.id, status: 'integrated',
      captureProvenance: candidate.captureProvenance, ontologyHandoff: { status: 'integrated', recordIds: [ruleId] } });
    expect(committed.kstarProvenance).toBeUndefined();
    const doc = ontology.readOntologyDocument(uid);
    expect(doc.records[ruleId]).toMatchObject({ kind: 'rule', moduleId, requirement: USER_TEXT,
      source: { kind: 'candidate', recordId: candidate.id } });
    expect(doc.receipts[committed.ontologyHandoff!.commandId]).toMatchObject({
      revision: committed.ontologyHandoff!.ontologyRevision, changedIds: [ruleId],
    });
    expect(await journal.readReviewDecision(uid, `recall_candidate:${candidate.id}`, committed.reviewDecisionId!))
      .toMatchObject({ actor: 'user', decision: 'integrate_to_ontology', antecedent_ref: candidate.id });
    const aliases = Object.values(bridge.cognitionCompatibility(uid)?.assetAliases ?? {})
      .filter(alias => alias.candidateId === candidate.id);
    expect(aliases).toHaveLength(1);
    expect(aliases[0]).toMatchObject({ reviewDecisionId: committed.reviewDecisionId,
      scopePolicy: candidate.scopePolicy, spaceId: workspaceId,
      captureReceiptBindings: { [key]: { sourceContract: contract, captureProvenance: candidate.captureProvenance } },
      ontologyRefs: [expect.objectContaining({ moduleId, recordId: ruleId })] });
    expect(Object.keys(aliases[0].captureReceiptBindings as object)).toEqual([key]);
    await expect(provenance.verifyCaptureProvenanceForCommittedCandidate(uid, committed),
      'actual committed-source owner must preserve the original turn proof').resolves.toEqual(candidate.captureProvenance);
    const guard = await owner.assertOntologyCandidateSourceContracts(uid, committed);
    expect(guard).toBeTypeOf('function');
    if (!guard) throw new Error('SEMANTIC: required ordinary source lost its current guard');
    guard();

    const admission = await import('../../../../src/main/features/cognition/ontology/source-admission');
    const queries = await import('../../../../src/main/features/cognition/ontology/task-query');
    const context = { agentId: assistantId, workspaceId, resolvedWorkspaceId: workspaceId };
    const before = structuredClone(bridge.cognitionCompatibility(uid));
    const receiptBeforeRead = await store.readRecallJsonRecord(uid, 'capture-candidate-receipts', receiptId);
    expect((await admission.assessOntologySources(uid, doc, context)).get(ruleId)).toBe('allowed');
    const visible = await queries.runOntologyTaskQuery({ userId: uid, context, query: ruleId, moduleId, at: '2027-01-02' });
    expect(visible.rules).toEqual(expect.arrayContaining([expect.objectContaining({ requirement: USER_TEXT,
      source: expect.objectContaining({ recordId: ruleId }) })]));
    expect(visible.readRefs.some(ref => ref.recordId === ruleId)).toBe(true);
    expect((await admission.assessOntologySources(uid, doc, { ...context, agentId: 'different-assistant' })).get(ruleId)).not.toBe('allowed');
    expect((await admission.assessOntologySources(uid, doc,
      { ...context, workspaceId: 'different-space', resolvedWorkspaceId: 'different-space' })).get(ruleId)).not.toBe('allowed');
    // The original publication owner must deny a NEW grant after Recall is
    // disabled, while this exact existing approval remains usable. No source,
    // candidate, receipt, alias or success verdict is rewritten to achieve it.
    await (await import('../../../../src/main/features/recall/capture-settings'))
      .updateRecallCaptureSettings(uid, { enabled: false });
    await expect(provenance.verifyTurnCandidateSource(uid, committed, { purpose: 'publication' }))
      .rejects.toThrow('ordinary capture source grant disabled');
    expect(() => guard(), 'SEMANTIC: committed-read fence must not acquire the new-extraction enabled grant').not.toThrow();
    const disabledReadGuard = await owner.assertOntologyCandidateSourceContracts(uid, committed);
    expect(disabledReadGuard).toBeTypeOf('function');
    if (!disabledReadGuard) throw new Error('SEMANTIC: approved ordinary source lost its committed-read guard');
    disabledReadGuard();
    expect((await admission.assessOntologySources(uid, doc, context)).get(ruleId)).toBe('allowed');
    const reused = await queries.runOntologyTaskQuery({ userId: uid, context, query: ruleId, moduleId, at: '2027-01-02' });
    expect(reused.rules).toEqual(expect.arrayContaining([expect.objectContaining({ requirement: USER_TEXT,
      source: expect.objectContaining({ recordId: ruleId }) })]));
    expect(reused.readRefs.some(ref => ref.recordId === ruleId)).toBe(true);
    const spaces = await import('../../../../src/main/features/spaces');
    expect(await spaces.removeSpaceResource(uid, workspaceId, 'agent', assistantId))
      .toMatchObject({ ok: true, resources: { extra_agents: [] } });
    // The durable approval stays intact. Even the exact original presentation
    // context cannot substitute for the current permission of its source.
    expect.soft(() => disabledReadGuard(), 'a retained source proof cannot outlive space membership').toThrow();
    const revoked = await queries.runOntologyTaskQuery({ userId: uid, context, query: ruleId, moduleId, at: '2027-01-02' });
    expect.soft(revoked.rules.some(rule => rule.source.recordId === ruleId),
      'the canonical query cannot offer the revoked original rule').toBe(false);
    expect.soft(revoked.readRefs.some(ref => ref.recordId === ruleId)).toBe(false);
    expect(bridge.cognitionCompatibility(uid), 'committed source reads must not mint or rewrite approval').toEqual(before);
    expect(ontology.readOntologyDocument(uid)).toEqual(doc);
    expect(await store.readRecallJsonRecord(uid, 'capture-candidate-receipts', receiptId)).toEqual(receiptBeforeRead);
    expect(await f.capture.readRecallCapture(uid, f.queued.id)).toEqual(extracted);
    expect(state.forbidden).toEqual([]);
  });
});
