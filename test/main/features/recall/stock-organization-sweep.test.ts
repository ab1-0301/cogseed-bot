import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
const mocks = vi.hoisted(() => ({ stock: vi.fn(), scheduled: vi.fn() }));
vi.mock('../../../../src/main/features/recall/stock-organization', () => ({ runStockOrganization: mocks.stock, readStockOrganizationSavedCount: async () => 0 }));
vi.mock('../../../../src/main/features/chats', () => ({ listConversations: async () => [], getMessagesPage: async () => ({ history: [], nextCursor: null }) }));
vi.mock('../../../../src/main/features/group_chat/bus', () => ({ isQuiescent: () => true, subscribeTaskTerminals: () => () => {}, subscribe: () => () => {} }));
vi.mock('../../../../src/main/util/boot_init', () => ({ scheduleBootBackground: mocks.scheduled, registerDeferred: () => {} }));
let root: string, previous: string | undefined;
const user = 'stock-sweep-user';
beforeEach(() => {
  vi.resetModules(); vi.clearAllMocks(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 9, 19, 3));
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'stock-sweep-')); previous = process.env.COGSEED_WORKSPACE_ROOT; process.env.COGSEED_WORKSPACE_ROOT = root;
  mocks.scheduled.mockImplementation((name, fn) => {
    if (name !== 'recall:stock-organization') return { cancel: vi.fn(), promise: new Promise(() => {}) };
    const controller = new AbortController(); let finish!: () => void;
    const promise = new Promise<void>(resolve => { finish = resolve; });
    queueMicrotask(() => { if (!controller.signal.aborted) Promise.resolve(fn(controller.signal)).finally(finish).catch(() => {}); });
    return { promise, cancel: () => { controller.abort(); finish(); } };
  });
});
afterEach(async () => {
  (await import('../../../../src/main/features/recall/capture-service')).startRecallCaptureOrchestrator()();
  vi.useRealTimers(); if (previous === undefined) delete process.env.COGSEED_WORKSPACE_ROOT; else process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(root, { recursive: true, force: true });
});
it.each(['manual', 'nightly'])('%s scanning includes saved content without a separate opt-in and respects the main switch', async (trigger) => {
  const settings = await import('../../../../src/main/features/recall/capture-settings');
  const store = await import('../../../../src/main/features/recall/store');
  const defaults = await settings.readRecallCaptureSettings(user);
  // Reproduce an existing installation that had not enabled the retired scope.
  await store.writeRecallJsonRecord(user, 'capture-settings', 'settings', { ...defaults, stockOrganizationEnabled: false });
  const service = await import('../../../../src/main/features/recall/capture-service');
  service.startRecallCaptureOrchestrator();
  mocks.stock.mockResolvedValue(undefined);
  const run = async () => trigger === 'manual' ? service.runManualCaptureSweep(user)
    : service.runNightlyCaptureSweep(user, new Date().toISOString(), await settings.readRecallCaptureSettings(user));
  expect(await run()).toMatchObject({ ran: true, scanned: 0 });
  expect(mocks.stock).toHaveBeenCalledTimes(1);
  await settings.updateRecallCaptureSettings(user, { enabled: false });
  expect(await run()).toMatchObject({ ran: false, reason: 'disabled' });
  expect(mocks.stock).toHaveBeenCalledTimes(1);
});

it('keeps no-conversation scans running through model cancellation, blocks same-window self-resume, and permits explicit resumption', async () => {
  const settings = await import('../../../../src/main/features/recall/capture-settings');
  await settings.updateRecallCaptureSettings(user, { autoApproval: true });
  let started!: () => void, release!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const unwound = new Promise<void>(resolve => { release = resolve; });
  let signal: AbortSignal;
  mocks.stock.mockImplementation(async (_uid, _settings, abort, report) => {
    signal = abort;
    await report({ phase: 'organizing', total: 1, checked: 0, proposed: 0, saved: 0, remaining: 1, noChange: 0, insufficient: 0, failed: 0, candidateIds: [] });
    started(); await unwound;
    await report({ phase: 'stopped', total: 1, checked: 0, proposed: 0, saved: 0, remaining: 1, noChange: 0, insufficient: 0, failed: 0, candidateIds: [] });
  });
  const service = await import('../../../../src/main/features/recall/capture-service');
  service.startRecallCaptureOrchestrator();
  const running = service.runManualCaptureSweep(user); await ready;
  expect(service.readRecallNightlySweepRuntime(user).running).toBe(true);
  expect(await service.runManualCaptureSweep(user)).toMatchObject({ ran: false, reason: 'sweep_in_flight' });
  expect(await service.stopRecallCaptureSweep(user)).toEqual({ stopped: true });
  expect(signal!.aborted).toBe(true);
  expect(service.readRecallNightlySweepRuntime(user).running).toBe(true);
  release(); await running;
  expect(service.readRecallNightlySweepRuntime(user).running).toBe(false);
  expect(await settings.readRecallCaptureSettings(user)).toMatchObject({ enabled: true, autoApproval: true });
  expect(await service.runNightlyCaptureSweep(user, new Date().toISOString(), await settings.readRecallCaptureSettings(user)))
    .toMatchObject({ ran: false, reason: 'stopped_for_window' });
  // Restart discards runtime maps, but not the persisted stop for this window.
  vi.resetModules();
  const restarted = await import('../../../../src/main/features/recall/capture-service');
  expect(await restarted.runNightlyCaptureSweep(user, new Date().toISOString(), await settings.readRecallCaptureSettings(user)))
    .toMatchObject({ ran: false, reason: 'stopped_for_window' });
  mocks.stock.mockResolvedValue(undefined);
  expect(await restarted.runManualCaptureSweep(user)).toMatchObject({ ran: true });
  expect(mocks.stock).toHaveBeenCalledTimes(2);
});
it('exposes an interrupted stock task as a failed run, rather than a completed scan', async () => {
  mocks.stock.mockRejectedValue(new Error('Synthetic inventory read error'));
  const service = await import('../../../../src/main/features/recall/capture-service');
  service.startRecallCaptureOrchestrator();
  expect(await service.runManualCaptureSweep(user)).toMatchObject({ ran: true, error: 'scan_task_failed' });
  expect(await service.readRecallNightlySweep(user)).toMatchObject({ phase: 'failed' });
});
it('persists a model failure pause without self-resuming, and explicit retry clears only the failure guard', async () => {
  const budget = await import('../../../../src/main/features/recall/capture-model-budget');
  const settings = await import('../../../../src/main/features/recall/capture-settings');
  const service = await import('../../../../src/main/features/recall/capture-service');
  service.startRecallCaptureOrchestrator();
  const context = { jobId: 'synthetic-failed-job', stage: 'extraction' as const };
  mocks.stock.mockImplementationOnce(async () => {
    for (let i = 0; i < 3; i++) {
      await budget.withCaptureModelBudget(user, context, 10, async () => ({}));
      await budget.recordCaptureModelOutcome(user, context, 'connection');
    }
  });
  await service.runManualCaptureSweep(user);
  expect(await service.readRecallNightlySweep(user)).toMatchObject({ phase: 'failure_held' });
  expect(await service.runNightlyCaptureSweep(user, new Date().toISOString(), await settings.readRecallCaptureSettings(user)))
    .toMatchObject({ ran: false, reason: 'model_failure_held' });
  expect(mocks.stock).toHaveBeenCalledTimes(1);
  mocks.stock.mockImplementationOnce(async (_user, _settings, _signal, _report, _continue, options) => {
    expect(options.retryFailed).toBe(true);
    expect(await budget.readCaptureModelBudget(user)).toMatchObject({ calls: 3, failureGuard: { held: false } });
  });
  expect(await service.runManualCaptureSweep(user)).toMatchObject({ ran: true });
  expect(await service.readRecallNightlySweep(user)).toMatchObject({ phase: 'complete' });
});
