import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

let tmpDir: string;
let previous: string | undefined;
const uid = 'nightly-learning-user';

beforeEach(() => {
  vi.resetModules();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-nightly-learning-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = tmpDir;
});

afterEach(() => {
  if (previous === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function episode(id: string) {
  return {
    schemaVersion: 1 as const,
    ownerId: uid,
    id,
    sessionId: 'mruntime-session-a',
    taskRunId: 'run-a',
    k: { memoryRefs: [], contextRefs: [], abilityAssetRefs: [] },
    s: {},
    t: { userGoal: '完成任务。', constraints: [] },
    a: { toolCalls: [], agentActions: [] },
    r: { status: 'completed' as const, finalText: 'Done.', producedFiles: [] },
    evidenceRefs: [{ kind: 'execution' as const, id: 'run-a' }],
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
  };
}

async function seedClosedRequirement(closedAt: string, episodeIds: string[]): Promise<string> {
  const store = await import('../../../../src/main/features/kstar/requirement-store');
  const task = store.createKstarTaskRecord(uid, { conversationId: 'cid-a', title: '任务' });
  const requirement = store.createKstarRequirementRecord(uid, {
    taskId: task.id,
    conversationId: 'cid-a',
    userMessageIds: ['msg-a'],
    title: '任务',
    goalText: '完成任务。',
  });
  await store.replaceKstarRequirement(uid, {
    ...requirement,
    status: 'closed',
    closedAt,
    episodeIds,
  } as never);
  return requirement.id;
}

const range = () => ({
  start: new Date('2026-11-11T00:00:00.000Z'),
  end: new Date('2026-11-12T00:00:00.000Z'),
});

describe('nightly learning record scan (REC → SCAN)', () => {
  it('precipitates a requirement with no extraction runs, then marks it and never rescans', async () => {
    const episodes = await import('../../../../src/main/features/kstar/episode-store');
    await episodes.writeKstarEpisode(uid, episode('kse-a'));
    await episodes.writeKstarEpisode(uid, episode('kse-b'));
    await seedClosedRequirement('2026-11-11T03:00:00.000Z', ['kse-a', 'kse-b']);
    const precipitate = vi.fn(async () => ({}));
    const evolution = vi.fn(async () => ({ staged: [{ skillId: 'alpha', proposalId: 'sev-1' }] }));
    const { scanNightlyLearningRecords } = await import('../../../../src/main/features/kstar/nightly-learning-scan');

    const first = await scanNightlyLearningRecords(uid, range(), { precipitate, evolution });
    expect(first).toMatchObject({ scanned: 1, precipitated: 1, evolutionStaged: 1, skipped: 0 });
    expect(precipitate).toHaveBeenCalledTimes(1);
    expect(evolution).toHaveBeenCalledTimes(1);

    const second = await scanNightlyLearningRecords(uid, range(), { precipitate, evolution });
    expect(second).toMatchObject({ scanned: 1, skipped: 1 });
    expect(precipitate).toHaveBeenCalledTimes(1);
    expect(evolution).toHaveBeenCalledTimes(1);
  });

  it('does not re-precipitate a partially processed requirement', async () => {
    const episodes = await import('../../../../src/main/features/kstar/episode-store');
    await episodes.writeKstarEpisode(uid, episode('kse-a'));
    await episodes.writeKstarEpisode(uid, episode('kse-b'));
    await episodes.writeKstarJsonRecord(uid, 'extraction-runs', { schemaVersion: 1, ownerId: uid, id: 'ksx-kse-a' });
    await seedClosedRequirement('2026-11-11T03:00:00.000Z', ['kse-a', 'kse-b']);
    const precipitate = vi.fn(async () => ({}));
    const evolution = vi.fn(async () => ({ staged: [] }));
    const { scanNightlyLearningRecords } = await import('../../../../src/main/features/kstar/nightly-learning-scan');

    const result = await scanNightlyLearningRecords(uid, range(), { precipitate, evolution });

    expect(result).toMatchObject({ scanned: 1, precipitated: 0 });
    expect(precipitate).not.toHaveBeenCalled();
    expect(evolution).toHaveBeenCalledTimes(1);
  });

  it('ignores requirements closed outside the reviewed day', async () => {
    await seedClosedRequirement('2026-11-09T03:00:00.000Z', []);
    const { scanNightlyLearningRecords } = await import('../../../../src/main/features/kstar/nightly-learning-scan');

    const result = await scanNightlyLearningRecords(uid, range(), { precipitate: vi.fn(), evolution: vi.fn() });

    expect(result.scanned).toBe(0);
  });
});