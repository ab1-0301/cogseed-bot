import { z } from 'zod';
import { invokeContract, streamChannel } from './bridge';

const taskSummary = z.object({
  taskId: z.string(),
  status: z.string(),
  title: z.string(),
  updatedAt: z.string(),
  createdAt: z.string().optional(),
  sourceKind: z.string(),
  runtimeKind: z.string().optional(),
  actions: z.object({
    abort: z.boolean().optional(),
    start: z.boolean().optional(),
    retry: z.boolean().optional(),
    resume: z.boolean().optional(),
    recoverResult: z.boolean().optional(),
    archive: z.boolean().optional(),
  }).optional(),
  sessionTitle: z.string().optional(),
  executionState: z.string().optional(),
  executionId: z.string().optional(),
  coordinationId: z.string().optional(),
  errorCode: z.string().optional(),
  agentId: z.string().optional(),
  conversationId: z.string().optional(),
  spaceId: z.string().optional(),
  parentTaskId: z.string().optional(),
  groupId: z.string().optional(),
  sessionId: z.string().optional(),
  executionKind: z.string().optional(),
  conversationMode: z.string().optional(),
  participantCount: z.number().optional(),
  resultDeliveryState: z.string().optional(),
  titleKey: z.string().optional(),
}).passthrough();

const boardTask = taskSummary.extend({
  column: z.enum(['pending', 'running', 'attention', 'completed', 'archived']),
});

const boardGroup = z.object({
  groupId: z.string(),
  parentTaskId: z.string(),
  coordinationId: z.string().optional(),
}).passthrough();

const boardContract = {
  channel: 'cogseed.task.list',
  result: z.object({
    tasks: z.array(boardTask),
    groups: z.array(boardGroup).optional(),
    counts: z.record(z.number()).optional(),
    updatedAt: z.string().optional(),
  }).passthrough(),
} as const;

const readContract = {
  channel: 'cogseed.task.read',
  result: taskSummary,
} as const;

const runtimeContract = {
  channel: 'cogseed.runtime.status',
  result: z.object({
    backend: z.string(),
    activeTaskCount: z.number(),
    activeTaskIds: z.array(z.string()),
  }).passthrough(),
} as const;

const taskActionContract = {
  channel: 'cogseed.task.action',
  result: z.object({ task: taskSummary }),
} as const;

export type BoardTask = z.output<typeof boardTask>;
export type BoardGroup = z.output<typeof boardGroup>;
export type RunCenterTask = z.output<typeof taskSummary>;
export type RuntimeStatus = z.output<typeof runtimeContract.result>;

export function runCenterTaskTitle(task: RunCenterTask, translate: (key: string, fallback: string) => string) {
  return task.titleKey ? translate(task.titleKey, task.title) : task.title;
}


export async function readRunCenterBoard() {
  return invokeContract(boardContract, {});
}

export function watchRunCenterBoard(onChange: () => void) {
  if (!window.cogseed?.stream) return null;
  return streamChannel<{ type?: string }>('cogseed.dashboard.watch', {}, event => {
    if (event?.type === 'change') onChange();
  });
}

export async function readRunCenterTask(taskId: string) {
  const task = await invokeContract(readContract, { taskId });
  if (task.taskId !== taskId) throw new Error('Run Center task ID mismatch');
  return task;
}

export async function readRunCenterRuntime() {
  return invokeContract(runtimeContract, {});
}

export type RunCenterTaskAction = 'abort' | 'start' | 'retry' | 'resume' | 'recover-result' | 'archive';

export async function actOnRunCenterTask(taskId: string, action: RunCenterTaskAction) {
  const requestId = action === 'start' || action === 'retry' || action === 'resume'
    ? `req-run-center-${crypto.randomUUID()}`
    : undefined;
  const { task } = await invokeContract(taskActionContract, { taskId, action, ...(requestId ? { requestId } : {}) });
  if (task.taskId !== taskId) throw new Error('Run Center task ID mismatch');
  return task;
}

const statistics = z.object({ active: z.number(), completed: z.number(), failed: z.number() });

const executor = z.object({
  displayName: z.string(),
  sourceKind: z.string(),
  runtimeKind: z.string(),
  installed: z.boolean(),
  dispatchable: z.boolean(),
  health: z.string(),
  lastActiveAt: z.string().optional(),
});

const agentRegistryContract = {
  channel: 'cogseed.agent.list',
  result: z.object({
    agents: z.array(executor.extend({
      agentId: z.string(), definitionSource: z.string().optional(), currentTaskId: z.string().optional(), stats: statistics,
    })),
    runtimes: z.array(executor.extend({
      runtimeId: z.string(), gatewayRunning: z.boolean().optional(), gatewayControllable: z.boolean().optional(),
    })),
    channels: z.array(z.object({
      channelId: z.string(), displayName: z.string(), platform: z.string(), health: z.string(), lastActiveAt: z.string().optional(),
    })),
  }),
} as const;

const collaboration = z.object({
  sessionId: z.string(),
  task: taskSummary.nullable(),
  session: z.object({ participantCount: z.number() }),
  actors: z.array(z.object({ actorId: z.string(), displayName: z.string().optional(), role: z.string(), status: z.string() })),
  workflow: z.object({
    steps: z.array(z.object({
      stepId: z.string(), title: z.string(), titleKey: z.string().optional(), status: z.string(),
      attemptCount: z.number(), dependsOn: z.array(z.string()), actionable: z.boolean(),
    })),
  }),
  reviews: z.array(z.object({
    gateId: z.string(), name: z.string(), status: z.string(), reviewDecision: z.string().optional(),
  })),
  conflicts: z.array(z.object({
    conflictId: z.string(), type: z.string(), status: z.string(), affectedStepIds: z.array(z.string()),
  })),
  activity: z.array(z.object({ eventId: z.string(), type: z.string(), actorId: z.string().optional(), createdAt: z.string() })),
});

const collaborationReadContract = {
  channel: 'cogseed.session.read',
  result: z.object({ collaboration: collaboration.nullable() }),
} as const;

const collaborationActionContract = {
  channel: 'cogseed.collaboration.action',
  result: collaboration,
} as const;

export type RunCenterAgentRegistry = z.output<typeof agentRegistryContract.result>;
export type RunCenterCollaboration = z.output<typeof collaboration>;
export type RunCenterCollaborationAction = 'retry-step' | 'skip-step' | 'approve-gate' | 'reject-gate' | 'dismiss-conflict';

export function readRunCenterAgents() {
  return invokeContract(agentRegistryContract, {});
}

export async function readRunCenterCollaboration(taskId: string) {
  const { collaboration: snapshot } = await invokeContract(collaborationReadContract, { taskId });
  if (snapshot?.task && snapshot.task.taskId !== taskId) throw new Error('Run Center collaboration task ID mismatch');
  return snapshot;
}

export async function actOnRunCenterCollaboration(taskId: string, action: RunCenterCollaborationAction, targetId: string) {
  const snapshot = await invokeContract(collaborationActionContract, { taskId, action, targetId });
  if (snapshot.task?.taskId !== taskId) throw new Error('Run Center collaboration task ID mismatch');
  return snapshot;
}

export function createRunCenterTask(mode: 'save' | 'start', requestId: string, task: string, agentId?: string) {
  return invokeContract({ channel: mode === 'save' ? 'cogseed.task.create' : 'cogseed.task.start', result: taskSummary }, {
    requestId, task, ...(agentId ? { agentId } : {}),
  });
}
