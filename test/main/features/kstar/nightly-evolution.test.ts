import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('../../../../src/main/logger', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock('../../../../src/main/features/auth', () => ({ hasConfiguredModel: () => ({ configured: true }) }));
vi.mock('../../../../src/main/features/kstar/evolution-evaluate', () => ({
  runKstarEvolutionForRequirement: vi.fn(async () => ({ status: 'applied' })),
}));
const extractionMock = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('../../../../src/main/features/kstar/nightly-extraction', () => ({
  runNightlyExtractionStage: extractionMock.run,
}));
const bootCapture = vi.hoisted(() => ({ tick: null as null | (() => Promise<void>) }));
vi.mock('../../../../src/main/util/boot_init', () => ({
  registerDeferred: () => {},
  scheduleBootBackground: (_name: string, fn: () => Promise<void>) => {
    bootCapture.tick = fn;
    return { promise: new Promise(() => {}), cancel: () => {} };
  },
}));

let tmp: string;
let previous: string | undefined;
const UID = 'user-nightly-evolution';

const emptyExtraction = () => ({
  ran: false, reason: 'disabled', items: [],
  counts: { conversations: 0, candidates: 0, inspected: 0, findings: 0, pendingBefore: 0, superseded: 0 },
  candidateIds: [], findingKeys: [],
});

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  extractionMock.run.mockReset().mockImplementation(async () => emptyExtraction());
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

  it('merges conversation and inspection receipts into staged items and counts', async () => {
    const now = new Date().toISOString();
    await seedRequirement('gconv-nightly-extract', now);
    extractionMock.run.mockResolvedValueOnce({
      ran: true,
      reviewDay: '2026-11-12',
      items: [
        { stage: 'conversation', title: '会议讨论', outcome: 'awaiting_confirmation', reasons: [], at: now,
          conversationId: 'conv-a', captureId: 'capture-a', candidateIds: ['cand-a', 'cand-b'] },
        { stage: 'conversation', title: '日常闲聊', outcome: 'no_change', reasons: [], at: now,
          conversationId: 'conv-b', captureId: 'capture-b' },
        { stage: 'inspection', title: '两份规则重复', outcome: 'awaiting_confirmation', reasons: [], at: now,
          findingKey: 'duplicate:a+b', findingCategory: 'duplicate', assetIds: ['a', 'b'] },
      ],
      counts: { conversations: 2, candidates: 2, inspected: 5, findings: 1, pendingBefore: 3, superseded: 1 },
      candidateIds: ['cand-a', 'cand-b'],
      findingKeys: ['duplicate:a+b'],
    });

    const nightly = await import('../../../../src/main/features/kstar/nightly-evolution');
    const episodes = await import('../../../../src/main/features/kstar/episode-store');
    const summary = await nightly.runNightlyEvolution(UID, 'manual');

    const lastRun = await episodes.readKstarJsonRecord(UID, 'evolution-nightly', 'last-run');
    expect(lastRun).toMatchObject({
      scanned: 4, awaiting: 2, candidates: 2, conversations: 2,
      findings: 1, inspected: 5, pendingBefore: 3, superseded: 1,
      evaluated: 1, skipped: 0, failed: 0,
    });
    const receipt = await episodes.readKstarJsonRecord(UID, 'evolution-nightly', summary.runId);
    expect(receipt.items.map((item: { stage?: string }) => item.stage)).toEqual([
      'conversation', 'conversation', 'inspection', 'evolution',
    ]);
    expect(receipt.sweep).toMatchObject({ ran: true, reviewDay: '2026-11-12' });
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

  it('writes a live runtime and a per-item receipt that the console can read', async () => {
    const now = new Date().toISOString();
    await seedRequirement('gconv-nightly-receipt', now);
    const nightly = await import('../../../../src/main/features/kstar/nightly-evolution');
    const episodes = await import('../../../../src/main/features/kstar/episode-store');
    const summary = await nightly.runNightlyEvolution(UID, 'manual');
    const runtime = await episodes.readKstarJsonRecord(UID, 'evolution-nightly', 'runtime');
    expect(runtime).toMatchObject({ running: false, done: 1, total: 1 });
    const receipt = await episodes.readKstarJsonRecord(UID, 'evolution-nightly', summary.runId);
    expect(receipt.items).toHaveLength(1);
    expect(receipt.items[0]).toMatchObject({ outcome: 'applied' });
    const status = await nightly.readNightlyStatus(UID);
    expect(status.lastRun?.items).toHaveLength(1);
    expect(status.recentRuns.length).toBeGreaterThan(0);
    expect(status.window.state).toBe('completed');
  });

  it('rejects a second concurrent run (single flight)', async () => {
    const now = new Date().toISOString();
    await seedRequirement('gconv-nightly-single', now);
    const nightly = await import('../../../../src/main/features/kstar/nightly-evolution');
    const evaluate = await import('../../../../src/main/features/kstar/evolution-evaluate');
    vi.mocked(evaluate.runKstarEvolutionForRequirement).mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(() => resolve({ status: 'applied' }), 200)),
    );
    const first = await nightly.startNightlyEvolution(UID, 'manual');
    expect(first.accepted).toBe(true);
    const second = await nightly.startNightlyEvolution(UID, 'manual');
    expect(second.accepted).toBe(false);
    expect(second.reason).toBe('already_running');
    expect(second.runId).toBe(first.runId);
    await first.pass;
  });

  it('recovers an interrupted run left by a restart', async () => {
    const now = new Date().toISOString();
    await seedRequirement('gconv-nightly-interrupt', now);
    const nightly = await import('../../../../src/main/features/kstar/nightly-evolution');
    const episodes = await import('../../../../src/main/features/kstar/episode-store');
    const runId = 'run-interrupted-test';
    await episodes.replaceKstarJsonRecord(UID, 'evolution-nightly', {
      schemaVersion: 1, ownerId: UID, id: runId, runId, trigger: 'nightly', windowKey: 'k', startedAt: now,
      items: [], counts: { scanned: 0, evaluated: 0, awaiting: 0, skipped: 0, blocked: 0, failed: 0, declined: 0 },
    });
    await episodes.replaceKstarJsonRecord(UID, 'evolution-nightly', {
      schemaVersion: 1, ownerId: UID, id: 'runtime', running: true, runId, trigger: 'nightly',
      startedAt: now, total: 1, done: 0, stopRequested: false, updatedAt: now,
    });
    const recovered = await nightly.recoverInterruptedNightlyRun(UID);
    expect(recovered).toBe(true);
    const receipt = await episodes.readKstarJsonRecord(UID, 'evolution-nightly', runId);
    expect(receipt.interrupted).toBe(true);
    const runtime = await episodes.readKstarJsonRecord(UID, 'evolution-nightly', 'runtime');
    expect(runtime.running).toBe(false);
  });

  it('recomputes interrupted-run counts from staged items instead of the partial sweep', async () => {
    const now = new Date().toISOString();
    const runId = 'run-interrupted-counts';
    const episodes = await import('../../../../src/main/features/kstar/episode-store');
    await episodes.replaceKstarJsonRecord(UID, 'evolution-nightly', {
      schemaVersion: 1, ownerId: UID, id: runId, runId, trigger: 'manual', windowKey: 'k', startedAt: now,
      items: [
        { stage: 'conversation', conversationId: 'c1', title: '会话一', outcome: 'skipped', reasons: ['candidate_unparsable'], targets: [], at: now },
        { stage: 'conversation', conversationId: 'c2', title: '会话二', outcome: 'skipped', reasons: ['candidate_unparsable'], targets: [], at: now },
        { stage: 'conversation', conversationId: 'c3', title: '会话三', outcome: 'failed', reasons: ['summary_budget_exhausted'], targets: [], at: now },
        { stage: 'inspection', title: '整理已有内容（2 条建议）', outcome: 'awaiting_confirmation', reasons: [], targets: [], at: now,
          candidateIds: ['cand-a', 'cand-b'] },
      ],
      counts: { scanned: 4, evaluated: 0, awaiting: 1, skipped: 2, blocked: 0, failed: 1, declined: 0,
        conversations: 1, candidates: 0, inspected: 0, findings: 0, pending: 0, pendingBefore: 4, superseded: 0 },
      sweep: { ran: true, conversations: 1, pendingBefore: 4 },
    });
    await episodes.replaceKstarJsonRecord(UID, 'evolution-nightly', {
      schemaVersion: 1, ownerId: UID, id: 'runtime', running: true, runId, trigger: 'manual',
      startedAt: now, total: 147, done: 4, stopRequested: false, updatedAt: now,
    });
    const nightly = await import('../../../../src/main/features/kstar/nightly-evolution');
    expect(await nightly.recoverInterruptedNightlyRun(UID)).toBe(true);
    const receipt = await episodes.readKstarJsonRecord(UID, 'evolution-nightly', runId);
    expect(receipt.counts).toMatchObject({
      scanned: 4, conversations: 3, candidates: 2, findings: 0, pending: 2,
      awaiting: 1, skipped: 2, failed: 1,
    });
  });

  it('broadcasts cognition changes for the nightly collection', async () => {
    const now = new Date().toISOString();
    await seedRequirement('gconv-nightly-broadcast', now);
    const nightly = await import('../../../../src/main/features/kstar/nightly-evolution');
    const events = await import('../../../../src/main/features/recall/store-events');
    const seen: Array<{ collection: string }> = [];
    events.setCognitionChangeBroadcaster((notice) => { seen.push(notice); });
    await nightly.runNightlyEvolution(UID, 'manual');
    await new Promise((resolve) => setTimeout(resolve, 80));
    events.setCognitionChangeBroadcaster(null);
    expect(seen.some((notice) => notice.collection === 'evolution-nightly')).toBe(true);
  });

  it('reads a legacy last-run without items and does not double count declined', async () => {
    const episodes = await import('../../../../src/main/features/kstar/episode-store');
    await episodes.replaceKstarJsonRecord(UID, 'evolution-nightly', {
      schemaVersion: 1, ownerId: UID, id: 'last-run', lastRunAt: '2026-11-13T01:39:14.183Z',
      windowKey: '2026-11-13:night', trigger: 'manual',
      scanned: 15, evaluated: 0, skipped: 15, failed: 0, blocked: 6, declined: 1,
    });
    const nightly = await import('../../../../src/main/features/kstar/nightly-evolution');
    const status = await nightly.readNightlyStatus(UID);
    expect(status.lastRun?.items).toEqual([]);
    expect(status.lastRun?.counts).toMatchObject({ scanned: 15, skipped: 15, blocked: 6, declined: 0 });
  });

  it('does not run the scheduled tick when automatic runs are disabled', async () => {
    const now = new Date().toISOString();
    await seedRequirement('gconv-nightly-disabled', now);
    const settingsModule = await import('../../../../src/main/features/recall/capture-settings');
    await settingsModule.updateRecallCaptureSettings(UID, { enabled: false });
    const nightly = await import('../../../../src/main/features/kstar/nightly-evolution');
    const handle = nightly.startKstarNightlyEvolutionLoop(UID);
    await new Promise((resolve) => setTimeout(resolve, 30));
    const tick = bootCapture.tick;
    expect(tick).toBeTypeOf('function');
    await tick!();
    const episodes = await import('../../../../src/main/features/kstar/episode-store');
    expect(await episodes.readKstarJsonRecord(UID, 'evolution-nightly', 'runtime')).toBeNull();
    expect(await episodes.readKstarJsonRecord(UID, 'evolution-nightly', 'last-run')).toBeNull();
    handle.stop();
  });
});
