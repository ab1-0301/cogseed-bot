/** Read-only work cards for the original personal conversation sources. */
import { existsSync } from 'node:fs';
import * as path from 'node:path';
import { safeId } from '../storage';
import { userPersonalBotDelegationFile, userPersonalBotRoutineRunsFile } from '../paths';
import { createReadInputProof, ReadInputChangedError } from '../util/read-input-proof';
import { conversationMessageReadFile } from '../util/project-layout';
import { captureSessionAccountGuard } from '../model/core-agent/session-store';
import { getConversationSourceSnapshot, getMessagesPage, listPersonalBotConversationSources } from './chats';
import { readCogSeedCoordination } from './cogseed_backend/coordinator';
import { cogseedCollaborationStore } from './cogseed_backend/collaboration-store-adapter';
import { findCogSeedTaskEvent } from './cogseed_backend/event-store';
import {
  cogseedCoordinationControlContextFile, cogseedCoordinationControlRunFile, cogseedCoordinationFile,
  cogseedTaskEventsFile,
} from './cogseed_backend/paths';
import { readCogSeedTaskProjectionRows } from './cogseed_backend/task-store';
import type { CogSeedTaskExecutionKind, CogSeedTaskRecord, CogSeedTaskStatus } from './cogseed_backend/types';
import type { SharedTaskContext, WorkflowRun } from './collaboration_control/types';
import {
  collaborationPaths, readSharedTaskContext as readGroupChatWorkflowContext,
  readWorkflowRun as readGroupChatWorkflowRun,
} from './group_chat/collaboration';
import { readRun, runFileOf, type RunRecord } from './group_chat/run_store';
import { resolvePersonalBotAgent, validatePersonalBotSpace } from './personal_bot';
import { readDelegationByParent, type PersonalBotDelegationState } from './personal_bot_delegation';
import type { PersonalBotThreadFilter } from './personal_bot_thread';
import { readRoutineLedger, type RoutineRunV2 } from './personal_bot_routine_runs';
import { deriveDeliveryState, deriveSnapshotPresentation, deriveWaitingFor } from './task-presentation';
import type { SnapshotWorkflowHints, TaskDeliveryState, TaskPresentedExecutionState, TaskWaitingFor } from './task-presentation';

export interface PersonalBotThreadTasksRequest {
  assistantId: string;
  filter: PersonalBotThreadFilter;
  includeConversationRuns?: boolean;
  limit?: number;
}

export interface PersonalBotThreadTaskStep {
  id: string;
  title: string;
  status: string;
  actorId?: string;
}

export interface PersonalBotThreadTaskCollaborator {
  agentId: string;
  status: string;
  artifacts: number;
}

export interface PersonalBotThreadTaskDelegation {
  peerId: string;
  protocolTaskId: string;
  state: PersonalBotDelegationState;
  errorCode?: string;
}

export interface PersonalBotThreadTaskItem {
  id: string;
  title: string;
  status: CogSeedTaskStatus | 'unknown';
  presentedState: TaskPresentedExecutionState | 'unknown';
  executionKind?: CogSeedTaskExecutionKind;
  blockedBy?: 'gate' | 'step' | 'conflict';
  cid: string;
  runId?: string;
  parentTaskId?: string;
  routineRun?: { routineId: string; runKey: string };
  spaceId: string | null;
  projectId?: string;
  createdAt: string;
  updatedAt: string;
  waitingFor?: TaskWaitingFor;
  resultDeliveryState: TaskDeliveryState;
  collaborators?: PersonalBotThreadTaskCollaborator[];
  steps?: PersonalBotThreadTaskStep[];
  artifacts?: string[];
  conversationRun?: true;
  delegation?: PersonalBotThreadTaskDelegation;
}

function isUnreadableSpace(error: unknown) {
  const code = (error as { code?: string })?.code;
  return code === 'space_unavailable' || code === 'agent_outside_space';
}

export async function readPersonalBotThreadTasks(
  userId: string, request: PersonalBotThreadTasksRequest,
): Promise<{ items: PersonalBotThreadTaskItem[] }> {
  const account = captureSessionAccountGuard(userId);
  try {
    return await readPersonalBotThreadTaskSnapshot(userId, request, account);
  } catch (error) {
    if (!(error instanceof ReadInputChangedError)) throw error;
    // One fresh snapshot can absorb the final writes of a group turn. Keep
    // the original account generation and recheck all source permissions.
    account();
    return readPersonalBotThreadTaskSnapshot(userId, request, account);
  }
}

async function readPersonalBotThreadTaskSnapshot(
  userId: string, request: PersonalBotThreadTasksRequest, account: () => void,
): Promise<{ items: PersonalBotThreadTaskItem[] }> {
  const proof = createReadInputProof();
  const limit = request?.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('personal thread task limit must be 1..100');
  const filter = request?.filter;
  if (filter?.kind !== 'all-readable-spaces'
    && (filter?.kind !== 'current-space' || filter.spaceId !== null && !safeId(filter.spaceId))) {
    throw new Error('invalid personal thread task filter');
  }

  const assistant = await resolvePersonalBotAgent(userId, request.assistantId, { proof });
  const assistantId = assistant.agent_id;
  const readableSpaces = new Set<string | null>();
  const unreadableSpaces = new Set<string | null>();
  if (filter.kind === 'current-space') {
    await validatePersonalBotSpace(userId, filter.spaceId, assistantId, proof, 'read');
    readableSpaces.add(filter.spaceId);
  }
  const directory = await listPersonalBotConversationSources(userId, assistantId);
  const conversations = new Map(directory.conversations.filter(row => row.kind === 'normal'
    && (filter.kind === 'all-readable-spaces' || (row.space_id || null) === filter.spaceId))
    .map(row => [row.conversation_id, row]));
  const rows = await readCogSeedTaskProjectionRows(userId, new Set(conversations.keys()), proof);

  const sourceGuards = new Map<string, (() => void) | null>();
  const runs = new Map<string, RunRecord | null>();
  const candidates: Array<{ item: PersonalBotThreadTaskItem; groupRun?: string; showConversationRun: boolean }> = [];
  const groupEvidence = new Set<string>();
  const rowsById = new Map(rows.map(row => [row.task.taskId, row.task]));
  let routineReceipts: Map<string, RoutineRunV2> | undefined;
  for (const { task, status } of rows) {
    account();
    const cid = task.conversationId!;
    const conversation = conversations.get(cid)!;
    const spaceId = conversation.space_id || null;
    const projectId = conversation.project_id || null;
    if (!readableSpaces.has(spaceId) && !unreadableSpaces.has(spaceId)) {
      try {
        await validatePersonalBotSpace(userId, spaceId, assistantId, proof, 'read');
        readableSpaces.add(spaceId);
      } catch (error) {
        if (!isUnreadableSpace(error)) throw error;
        unreadableSpaces.add(spaceId);
      }
    }
    if (!readableSpaces.has(spaceId) || task.spaceId !== undefined && task.spaceId !== spaceId) continue;
    if (!sourceGuards.has(cid)) {
      const source = await getConversationSourceSnapshot(userId, cid, projectId);
      const current = source?.conversation;
      sourceGuards.set(cid, current?.kind === 'normal' && current.personal_bot_agent_id === assistantId
        && (current.space_id || null) === spaceId && (current.project_id || null) === projectId ? source!.assertCurrent : null);
    }
    if (!sourceGuards.get(cid)) continue;

    const runId = task.groupChatRunId;
    const runKey = runId ? JSON.stringify([cid, runId]) : undefined;
    let run: RunRecord | null = null;
    if (runKey && runId) {
      if (!runs.has(runKey)) {
        proof.file(runFileOf(userId, cid, runId, projectId));
        runs.set(runKey, await readRun(userId, cid, runId, projectId));
      }
      run = runs.get(runKey) ?? null;
      if (!run) continue;
      const frozen = run.input_snapshot;
      if (frozen.personal_bot_owner_id && frozen.personal_bot_owner_id !== assistantId
        || frozen.routine_submission && (frozen.routine_submission.agentId !== assistantId
          || (frozen.routine_submission.spaceId ?? null) !== spaceId || (frozen.routine_submission.projectId ?? null) !== projectId)) continue;
    }
    const group = task.executionKind === 'group-chat';
    if (!group && task.agentId !== assistantId
      || group && (!run || !run.input_snapshot.member_agent_ids.includes(assistantId)
        || task.agentId && !run.input_snapshot.member_agent_ids.includes(task.agentId))) continue;
    const parent = task.parentTaskId ? rowsById.get(task.parentTaskId) : undefined;
    const parentTaskId = parent && parent.ownerId === userId && parent.conversationId === cid && parent.groupChatRunId === runId
      && (!group || parent.executionKind === 'group-chat' && !parent.parentTaskId && !parent.groupChatTurnId
        && (parent.spaceId === undefined || parent.spaceId === spaceId)) ? parent.taskId : undefined;
    if (task.parentTaskId && !parentTaskId) continue;

    let waitingFor = status === 'unknown' ? undefined : deriveWaitingFor(task);
    if (group && parentTaskId && task.groupChatActorKind === 'agent' && status === 'waiting_user'
      && task.groupChatMessageId && task.groupChatTurnId && task.agentId) {
      proof.file(conversationMessageReadFile(userId, cid, projectId));
      const { history } = await getMessagesPage(userId, cid, 100_000, undefined, projectId, { strict: true, includeDeleted: true });
      const originals = history.filter(message => message.id === task.groupChatMessageId);
      const source = originals[0];
      if (originals.length === 1 && source.form && !source.native_form_owner && !source.deleted_at && !source.dispatch && source.turn_end
        && source.from === task.agentId && source.form.agent_id === task.agentId && source.run_id === runId
        && source.turn_id === task.groupChatTurnId) {
        waitingFor = { who: 'user', what: 'form', entry: 'task-detail', taskId: task.taskId,
          formId: source.form.form_id, messageId: source.id };
      }
    }
    const workflowDetails = task.coordinationId || task.groupChatWorkflowRunId
      ? await readTaskWorkflowHints(userId, cid, projectId, task, proof)
      : { hints: {} as SnapshotWorkflowHints, steps: [] as PersonalBotThreadTaskStep[] };
    const workflow = workflowDetails.hints;
    const presentation = status === 'unknown' ? null : deriveSnapshotPresentation(task, [], workflow);
    if (!waitingFor || (waitingFor.entry !== 'native-form' && waitingFor.what !== 'form' && presentation?.waitingFor?.entry === 'review-gate')) {
      waitingFor = presentation?.waitingFor;
    }
    let delegation: PersonalBotThreadTaskDelegation | undefined;
    if (!parentTaskId) {
      const delegationFile = userPersonalBotDelegationFile(userId, task.taskId);
      proof.file(delegationFile);
      if (existsSync(delegationFile)) {
        const stored = await readDelegationByParent(userId, task.taskId);
        if (stored && stored.parentTaskId === task.taskId
          && (!stored.conversationId || stored.conversationId === cid)
          && (!stored.ownerAgentId || stored.ownerAgentId === assistantId)) {
          delegation = {
            peerId: stored.peerId,
            protocolTaskId: stored.protocolTaskId,
            state: stored.state,
            ...(stored.errorCode ? { errorCode: stored.errorCode } : {}),
          };
        }
      }
    }
    const collaborators = collectTaskCollaborators(assistantId, run, workflowDetails.steps);
    const steps = collectTaskSteps(workflowDetails.steps, run);
    const artifacts = collectTaskArtifacts(task, run);
    // Work cards retain the original task-evidence threshold. The assistant
    // inspector can also request the single original root of its own text runs.
    if (group && runKey && (run!.input_snapshot.routine_submission || run!.execution_ledger?.executions.length
      || run!.actors.some(actor => actor.produced?.artifacts?.length) || task.kstarTaskId
      || task.groupChatWorkflowRunId || status === 'waiting_user' || status === 'unknown'
      || workflow.pendingGate || workflow.blockedBy || delegation
      || task.parentTaskId && await hasObservedWait(userId, task, proof))) groupEvidence.add(runKey);

    const routine = run?.input_snapshot.routine_submission;
    let routineRun: PersonalBotThreadTaskItem['routineRun'];
    if (routine && !task.parentTaskId) {
      if (!routineReceipts) {
        proof.file(userPersonalBotRoutineRunsFile(userId));
        const ledger = await readRoutineLedger(userId);
        routineReceipts = new Map(ledger.issues.length ? [] : ledger.runs.flatMap(row => row.schemaVersion === 2
          ? [[JSON.stringify([row.routineId, row.runKey]), row] as const] : []));
      }
      const receipt = routineReceipts.get(JSON.stringify([routine.routineId, routine.runKey]));
      if (receipt && receipt.generation === routine.generation && receipt.configFingerprint === routine.configFingerprint
        && receipt.intendedConversationId === cid && receipt.conversationId === cid && receipt.acceptedRunId === runId
        && receipt.rootTaskId === task.taskId && receipt.rootRequestId === task.requestId
        && (group ? !receipt.acceptedMessageId : !!receipt.acceptedMessageId && receipt.acceptedMessageId === task.groupChatSourceMessageId)) {
        routineRun = { routineId: routine.routineId, runKey: routine.runKey };
      }
    }
    const showConversationRun = request.includeConversationRuns === true && group
      && !task.parentTaskId && !task.groupChatTurnId && run?.input_snapshot.personal_bot_owner_id === assistantId;
    candidates.push({ showConversationRun, ...(group && runKey ? { groupRun: runKey } : {}), item: {
      id: task.taskId, title: conversation.title || 'CogSeed task', cid, spaceId,
      ...(projectId ? { projectId } : {}), ...(runId ? { runId } : {}), ...(parentTaskId ? { parentTaskId } : {}),
      ...(task.executionKind ? { executionKind: task.executionKind } : {}),
      ...(routineRun ? { routineRun } : {}),
      status, createdAt: task.createdAt, updatedAt: task.updatedAt,
      presentedState: presentation ? presentation.presentedState : 'unknown',
      ...(presentation?.blockedBy ? { blockedBy: presentation.blockedBy } : {}),
      ...(waitingFor ? { waitingFor } : {}),
      ...(collaborators.length ? { collaborators } : {}),
      ...(steps.length ? { steps } : {}),
      ...(artifacts.length ? { artifacts } : {}),
      ...(delegation ? { delegation } : {}),
      resultDeliveryState: status === 'unknown' ? 'unknown' : deriveDeliveryState(task),
    } });
  }
  directory.assertCurrent();
  for (const guard of sourceGuards.values()) guard?.();
  proof.assertCurrent();
  account();
  const items = candidates.flatMap(({ item, groupRun, showConversationRun }): PersonalBotThreadTaskItem[] => {
    if (!groupRun || groupEvidence.has(groupRun)) return [item];
    return showConversationRun ? [{ ...item, conversationRun: true }] : [];
  })
    .sort((left, right) => Number(Boolean(left.conversationRun)) - Number(Boolean(right.conversationRun))
      || right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id));
  // The page counts cards. Child records supply the original form and receipt
  // controls, so keep them only alongside their admitted parent card.
  const roots = items.filter(item => !item.parentTaskId);
  // An inspector that includes ordinary runs must always receive the newest
  // request, even when older evidence-bearing tasks fill the card budget.
  const newest = request.includeConversationRuns ? roots.slice().sort((left, right) =>
    (Date.parse(right.createdAt) || Date.parse(right.updatedAt) || 0) - (Date.parse(left.createdAt) || Date.parse(left.updatedAt) || 0)
    || right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id))[0] : undefined;
  const admittedRoots = newest ? [newest, ...roots.filter(item => item.id !== newest.id)] : roots;
  const admittedIds = new Set(admittedRoots.slice(0, limit).map(item => item.id));
  return { items: items.filter(item => admittedIds.has(item.parentTaskId ?? item.id)) };
}

async function readTaskWorkflowHints(
  userId: string, cid: string, projectId: string | null, task: CogSeedTaskRecord,
  proof: ReturnType<typeof createReadInputProof>,
) {
  let workflowRun: WorkflowRun | null = null;
  let workflowContext: SharedTaskContext | null = null;
  if (task.coordinationId && safeId(task.coordinationId) && task.coordinationId.startsWith('cogseed-coord-')) {
    proof.file(cogseedCoordinationFile(userId, task.coordinationId));
    const coordination = await readCogSeedCoordination(userId, task.coordinationId);
    if (coordination?.workflowRunId) {
      const scope = { ownerId: userId, domain: 'cogseed' as const, scopeId: task.coordinationId };
      proof.file(cogseedCoordinationControlRunFile(userId, task.coordinationId));
      workflowRun = await cogseedCollaborationStore.readRun(scope, coordination.workflowRunId);
      if (workflowRun?.context_id) {
        proof.file(cogseedCoordinationControlContextFile(userId, task.coordinationId));
        workflowContext = await cogseedCollaborationStore.readContext(scope, workflowRun.context_id);
      }
    }
  }
  if (!workflowRun && task.groupChatWorkflowRunId && safeId(task.groupChatWorkflowRunId)) {
    const paths = collaborationPaths(userId, cid, projectId);
    proof.file(paths.runFile(task.groupChatWorkflowRunId));
    workflowRun = await readGroupChatWorkflowRun(userId, cid, task.groupChatWorkflowRunId, projectId);
    if (workflowRun?.context_id && safeId(workflowRun.context_id)) {
      proof.file(paths.contextFile(workflowRun.context_id));
      workflowContext = await readGroupChatWorkflowContext(userId, cid, workflowRun.context_id, projectId);
    }
  }
  const pendingGate = workflowContext?.gates.find((gate) => gate.blocks_workflow !== false
    && (gate.status === 'needs_review' || gate.status === 'failed'));
  const waitingCollaborator = (workflowRun?.steps ?? []).some((step) => step.status === 'running'
    && !!step.actor_id && step.actor_id !== task.agentId);
  const blockedBy = pendingGate ? 'gate' as const
    : (workflowContext?.conflicts ?? []).some((conflict) => conflict.status !== 'resolved' && conflict.status !== 'dismissed') ? 'conflict' as const
      : (workflowRun?.steps ?? []).some((step) => step.status === 'failed') ? 'step' as const : undefined;
  const steps: PersonalBotThreadTaskStep[] = (workflowRun?.steps ?? []).slice(0, 12).map((step) => ({
    id: step.id,
    title: step.title || step.id,
    status: step.status,
    ...(step.actor_id ? { actorId: step.actor_id } : {}),
  }));
  return {
    hints: {
      waitingCollaborator,
      ...(blockedBy ? { blockedBy } : {}),
      ...(pendingGate ? { pendingGate: { gateId: pendingGate.id } } : {}),
    },
    steps,
  };
}

function safeArtifactLabel(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  return path.basename(trimmed.replace(/\\/g, '/'));
}

function collectTaskCollaborators(
  ownerId: string,
  run: RunRecord | null,
  workflowSteps: readonly PersonalBotThreadTaskStep[],
): PersonalBotThreadTaskCollaborator[] {
  const byActor = new Map<string, PersonalBotThreadTaskCollaborator>();
  for (const actor of run?.actors ?? []) {
    if (!actor.agent_id || actor.agent_id === ownerId) continue;
    byActor.set(actor.agent_id, {
      agentId: actor.agent_id,
      status: actor.terminal,
      artifacts: actor.produced?.artifacts?.length ?? 0,
    });
  }
  for (const step of workflowSteps) {
    if (!step.actorId || step.actorId === ownerId || byActor.has(step.actorId)) continue;
    byActor.set(step.actorId, {
      agentId: step.actorId,
      status: step.status,
      artifacts: 0,
    });
  }
  return Array.from(byActor.values()).slice(0, 8);
}

function collectTaskSteps(
  workflowSteps: readonly PersonalBotThreadTaskStep[],
  run: RunRecord | null,
): PersonalBotThreadTaskStep[] {
  if (workflowSteps.length) return [...workflowSteps];
  if (run && run.actors.length > 1) {
    return run.actors.slice(0, 12).map((actor) => ({
      id: actor.agent_id,
      title: actor.agent_id,
      status: actor.terminal,
      actorId: actor.agent_id,
    }));
  }
  return [];
}

function collectTaskArtifacts(task: CogSeedTaskRecord, run: RunRecord | null): string[] {
  const names = new Set<string>();
  for (const milestone of task.milestones ?? []) {
    for (const receipt of milestone.receipts ?? []) {
      if (receipt.kind !== 'file') continue;
      const label = safeArtifactLabel(receipt.evidenceId);
      if (label) names.add(label);
    }
  }
  for (const actor of run?.actors ?? []) {
    for (const artifact of actor.produced?.artifacts ?? []) {
      const label = safeArtifactLabel(artifact);
      if (label) names.add(label);
    }
  }
  return Array.from(names).slice(0, 12);
}

async function hasObservedWait(userId: string, task: CogSeedTaskRecord, proof: ReturnType<typeof createReadInputProof>) {
  proof.file(cogseedTaskEventsFile(userId, task.taskId));
  return !!await findCogSeedTaskEvent(userId, task.taskId, event => event.type === 'task.waiting_user'
    && event.sessionId === task.sessionId && event.conversationId === task.conversationId
    && event.agentId === task.agentId && event.runId === task.groupChatRunId, { readOnly: true });
}
