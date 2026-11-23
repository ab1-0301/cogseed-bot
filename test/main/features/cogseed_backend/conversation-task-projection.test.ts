// SPDX-FileCopyrightText: 2026 CogSeed contributors
// SPDX-License-Identifier: MIT

import { afterEach, describe, expect, it } from 'vitest';

import { createCogSeedIpcService } from '../../../../src/main/features/cogseed_backend/ipc-service';
import type { CogSeedSessionRecord, CogSeedTaskRecord } from '../../../../src/main/features/cogseed_backend/types';
import { drainMainRuntimeForTest } from '../../../helpers/drain-main-runtime';

// The global test setup already pins COGSEED_WORKSPACE_ROOT to a throwaway
// directory, so this file shares one module graph: the service and the test
// must read the same device identity file, not two copies of `paths.ts`.
const TEST_UID = 'user-a';

afterEach(async () => {
  await drainMainRuntimeForTest();
});

const session: CogSeedSessionRecord = {
  schemaVersion: 1,
  sessionId: 'cogseed-session-gconv-conv-a',
  runtimeSessionId: 'mruntime-conv-a',
  ownerId: TEST_UID,
  createdAt: '2026-11-23T00:00:00.000Z',
  updatedAt: '2026-11-23T00:00:00.000Z',
  sessionKind: 'member_agent',
  actorRole: 'member_agent',
  actorId: 'dev-progress',
  conversationId: 'conv-a',
  displayName: 'Release audit',
  lifecycleState: 'active',
  roster: [],
};

function task(over: Partial<CogSeedTaskRecord> = {}): CogSeedTaskRecord {
  return {
    schemaVersion: 1,
    taskId: 'cogseed-task-a',
    sessionId: session.sessionId,
    runtimeSessionId: session.runtimeSessionId,
    requestId: 'req-a',
    ownerId: TEST_UID,
    status: 'completed',
    task: 'Release audit',
    conversationId: 'conv-a',
    agentId: 'dev-progress',
    executionKind: 'cogseed-native',
    createdAt: '2026-11-23T00:00:00.000Z',
    updatedAt: '2026-11-23T00:01:00.000Z',
    ...over,
  };
}

function milestone(kind: 'file' | 'join', name: string, version = 'v1', evidenceId = `ev-${name}`) {
  return {
    id: `ms-${name}`,
    goal: 'deliver',
    status: 'met' as const,
    receipts: [{
      evidenceId,
      taskId: 'cogseed-task-a',
      runtimeSessionId: session.runtimeSessionId,
      workingDir: '/work',
      kind,
      version,
      ...(kind === 'file' ? { realPath: `/work/out/${name}` } : {}),
    }],
  };
}

async function serviceFor(tasks: CogSeedTaskRecord[]) {
  const service = createCogSeedIpcService({
    controller: {} as never,
    readTask: (async (uid: string, taskId: string) => tasks.find((item) => item.taskId === taskId) ?? null) as never,
    listTasks: (async () => tasks) as never,
    listSessions: (async () => [session]) as never,
    readSession: (async () => session) as never,
    readEvents: (async () => []) as never,
    readCoordination: (async () => null) as never,
    readWorkflowRun: async () => null,
    readWorkflowContext: async () => null,
    readWorkflowEvents: async () => [],
  });
  return service;
}

describe('conversation task projection', () => {
  it('returns only this conversation, newest first, without archived rows', async () => {
    const service = await serviceFor([
      task({ taskId: 'cogseed-task-old', updatedAt: '2026-11-23T00:01:00.000Z' }),
      task({ taskId: 'cogseed-task-new', updatedAt: '2026-11-23T00:05:00.000Z' }),
      task({ taskId: 'cogseed-task-other', conversationId: 'conv-b' }),
      task({ taskId: 'cogseed-task-archived', archivedAt: '2026-11-23T00:06:00.000Z' }),
    ]);

    const projection = await service.conversation(TEST_UID, { conversationId: 'conv-a' });
    expect(projection.conversationId).toBe('conv-a');
    expect(projection.tasks.map((item) => item.taskId)).toEqual(['cogseed-task-new', 'cogseed-task-old']);
  });

  it('projects only host-verified file receipts as deliverables', async () => {
    const service = await serviceFor([
      task({
        milestones: [
          milestone('file', 'release-audit.md', 'v2', 'ev-md'),
          milestone('file', 'release-audit.json', 'v1', 'ev-json'),
          milestone('join', 'ignored.txt'),
        ],
      }),
    ]);
    const [row] = (await service.conversation(TEST_UID, { conversationId: 'conv-a' })).tasks;
    expect(row.outputs).toEqual([
      expect.objectContaining({ name: 'release-audit.md', version: 'v2', receiptRef: 'ev-md' }),
      expect.objectContaining({ name: 'release-audit.json', version: 'v1', receiptRef: 'ev-json' }),
    ]);
  });

  it('reports the accepting device and flags it as current only on a match', async () => {
    const { getOrCreateDeviceId } = await import('../../../../src/main/util/device_identity');
    const current = getOrCreateDeviceId(TEST_UID);
    const service = await serviceFor([
      task({ taskId: 'cogseed-task-local', deviceId: current }),
      task({ taskId: 'cogseed-task-remote', deviceId: 'other-device' }),
      task({ taskId: 'cogseed-task-legacy' }),
    ]);

    const rows = (await service.conversation(TEST_UID, { conversationId: 'conv-a' })).tasks;
    const byId = new Map(rows.map((row) => [row.taskId, row]));
    expect(byId.get('cogseed-task-local')).toMatchObject({ deviceId: current, deviceIsCurrent: true });
    expect(byId.get('cogseed-task-remote')).toMatchObject({ deviceId: 'other-device', deviceIsCurrent: false });
    // A record written before the field existed must not claim today's machine.
    expect(byId.get('cogseed-task-legacy')?.deviceId).toBeUndefined();
    expect(byId.get('cogseed-task-legacy')?.deviceIsCurrent).toBeUndefined();
  });

  it('rejects a missing or malformed conversation id', async () => {
    const service = await serviceFor([task()]);
    await expect(service.conversation(TEST_UID, {})).rejects.toThrow();
    await expect(service.conversation(TEST_UID, { conversationId: '../escape' })).rejects.toThrow();
  });
});
