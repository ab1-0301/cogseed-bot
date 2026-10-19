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
it('keeps no-conversation scans running through model cancellation, blocks same-window self-resume, and permits explicit resumption', async () => {
  const settings = await import('../../../../src/main/features/recall/capture-settings');
  await settings.updateRecallCaptureSettings(user, { stockOrganizationEnabled: true, autoApproval: true });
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
  expect(await settings.readRecallCaptureSettings(user)).toMatchObject({ enabled: true, autoApproval: true, stockOrganizationEnabled: true });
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
  const settings = await import('../../../../src/main/features/recall/capture-settings');
  await settings.updateRecallCaptureSettings(user, { stockOrganizationEnabled: true });
  mocks.stock.mockRejectedValue(new Error('Synthetic inventory read error'));
  const service = await import('../../../../src/main/features/recall/capture-service');
  service.startRecallCaptureOrchestrator();
  expect(await service.runManualCaptureSweep(user)).toMatchObject({ ran: true, error: 'scan_task_failed' });
  expect(await service.readRecallNightlySweep(user)).toMatchObject({ phase: 'failed' });
});
