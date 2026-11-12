import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('../../../../src/main/logger', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock('../../../../src/main/features/auth', () => ({ hasConfiguredModel: () => ({ configured: true }) }));
vi.mock('../../../../src/main/features/kstar/evolution-evaluate', () => ({
  runKstarEvolutionForRequirement: vi.fn(async () => ({ status: 'applied' })),
}));

let tmp: string;
let previous: string | undefined;
const UID = 'user-nightly-evolution';

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-kstar-nightly-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = tmp;
});

afterEach(() => {
  if (previous === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function seedRequirement(cid: string, closedAt: string) {
  const requirements = await import('../../../../src/main/features/kstar/requirement-store');
  const task = requirements.createKstarTaskRecord(UID, { conversationId: cid, title: `Nightly ${cid}` });
  const requirement = requirements.createKstarRequirementRecord(UID, {
    taskId: task.id, conversationId: cid, userMessageIds: [`msg-${cid}`],
    title: `Nightly requirement ${cid}`, goalText: 'Complete the nightly task.',
  });
  await requirements.replaceKstarRequirement(UID, {
    ...requirement, status: 'closed', closedAt, updatedAt: closedAt,
  });
  return requirement;
}

describe('KSTAR nightly evolution chain', () => {
  it('scans recent settled requirements, skips applied cards, and writes a run record', async () => {
    const now = new Date().toISOString();
    const applied = await seedRequirement('gconv-nightly-applied', now);
    await seedRequirement('gconv-nightly-pending', now);
    await seedRequirement('gconv-nightly-old', '2026-01-01T00:00:00.000Z');

    const cards = await import('../../../../src/main/features/kstar/evolution-card');
    const card = await cards.notifyRequirementSettled(UID, applied.id, 'manual');
    await cards.replaceEvolutionCard(UID, { ...card!, status: 'applied', updatedAt: now });

    const nightly = await import('../../../../src/main/features/kstar/nightly-evolution');
    const episodes = await import('../../../../src/main/features/kstar/episode-store');
    await nightly.runNightlyEvolution(UID, 'nightly');

    const run = await episodes.readKstarJsonRecord(UID, 'evolution-nightly', 'last-run');
    expect(run).toMatchObject({ scanned: 2, evaluated: 1, skipped: 1, failed: 0, trigger: 'nightly', blocked: 0, declined: 0 });
  });

  it('stops retrying a blocked card after the attempt ceiling and reports it', async () => {
    const now = new Date().toISOString();
    const requirement = await seedRequirement('gconv-nightly-blocked', now);
    const cards = await import('../../../../src/main/features/kstar/evolution-card');
    const card = await cards.notifyRequirementSettled(UID, requirement.id, 'manual');
    const attempts = [1, 2, 3].map((attempt) => ({
      attempt, trigger: 'nightly_catchup' as const, at: now, fingerprint: card!.fingerprint || '',
      reviewIds: [], episodeIds: [], outcome: 'blocked' as const,
      reasons: ['invalid_ontology_proposal'], targets: [],
    }));
    await cards.replaceEvolutionCard(UID, { ...card!, status: 'blocked', attempts, updatedAt: now });

    const nightly = await import('../../../../src/main/features/kstar/nightly-evolution');
    const evaluate = await import('../../../../src/main/features/kstar/evolution-evaluate');
    const runEvaluate = vi.mocked(evaluate.runKstarEvolutionForRequirement);
    runEvaluate.mockClear();
    const episodes = await import('../../../../src/main/features/kstar/episode-store');
    await nightly.runNightlyEvolution(UID, 'nightly');

    const run = await episodes.readKstarJsonRecord(UID, 'evolution-nightly', 'last-run');
    expect(run).toMatchObject({ scanned: 1, evaluated: 0, skipped: 1, blocked: 1, declined: 0 });
    expect(runEvaluate).not.toHaveBeenCalled();
  });

  it('records declined model outcomes separately from skipped cards', async () => {
    const now = new Date().toISOString();
    const requirement = await seedRequirement('gconv-nightly-declined', now);
    const cards = await import('../../../../src/main/features/kstar/evolution-card');
    const card = await cards.notifyRequirementSettled(UID, requirement.id, 'manual');
    await cards.replaceEvolutionCard(UID, {
      ...card!, status: 'no_change', updatedAt: now,
      attempts: [{
        attempt: 1, trigger: 'nightly_catchup', at: now, fingerprint: card!.fingerprint || '',
        reviewIds: [], episodeIds: [], outcome: 'no_change', reasons: ['model_declined'], targets: [],
      }],
    });

    const nightly = await import('../../../../src/main/features/kstar/nightly-evolution');
    const episodes = await import('../../../../src/main/features/kstar/episode-store');
    await nightly.runNightlyEvolution(UID, 'nightly');
    const run = await episodes.readKstarJsonRecord(UID, 'evolution-nightly', 'last-run');
    expect(run).toMatchObject({ scanned: 1, evaluated: 0, skipped: 1, blocked: 0, declined: 1 });
  });

  it('labels a manual run and stops after the current requirement', async () => {
    const now = new Date().toISOString();
    await seedRequirement('gconv-nightly-stop-1', now);
    await seedRequirement('gconv-nightly-stop-2', now);

    const nightly = await import('../../../../src/main/features/kstar/nightly-evolution');
    const evaluate = await import('../../../../src/main/features/kstar/evolution-evaluate');
    const runEvaluate = vi.mocked(evaluate.runKstarEvolutionForRequirement);
    runEvaluate.mockClear();
    runEvaluate.mockImplementationOnce(async () => {
      nightly.stopKstarNightlyEvolution();
      return { status: 'applied' } as never;
    });

    const episodes = await import('../../../../src/main/features/kstar/episode-store');
    await nightly.runNightlyEvolution(UID, 'manual');
    const run = await episodes.readKstarJsonRecord(UID, 'evolution-nightly', 'last-run');
    expect(run).toMatchObject({ trigger: 'manual', scanned: 1, evaluated: 1, aborted: true });
    expect(runEvaluate).toHaveBeenCalledTimes(1);
  });
});
