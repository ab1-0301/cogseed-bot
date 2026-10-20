import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
let root: string, previous: string | undefined;
const user = 'stock-budget-user';
beforeEach(() => {
  vi.resetModules(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 9, 19, 3));
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'stock-budget-')); previous = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = root;
});
afterEach(() => {
  vi.useRealTimers(); if (previous === undefined) delete process.env.COGSEED_WORKSPACE_ROOT; else process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(root, { recursive: true, force: true });
});
it('records calls and provider retries beyond all former quotas without stopping successful work', async () => {
  const budget = await import('../../../../src/main/features/recall/capture-model-budget');
  const id = 'night-' + budget.captureBudgetWindowKey(new Date(), '02:00');
  await (await import('../../../../src/main/features/recall/store')).writeRecallJsonRecord(user, 'capture-model-budgets', id, {
    schemaVersion: 1, ownerId: user, id, calls: 200, stockCalls: 20, inputChars: 6_000_000, reportedTokens: 1_000_000, unknownUsageCalls: 200,
    stages: { extraction: { calls: 200, inputChars: 6_000_000, reportedTokens: 1_000_000 } }, updatedAt: new Date().toISOString(), billingStatus: 'unavailable',
  });
  let attempts = 0;
  const context = { jobId: 'stock-job', source: 'stock_organization' as const, stage: 'extraction' as const };
  await budget.withCaptureModelBudget(user, context, 10, async before => {
    await before!(); attempts++; await before!(); attempts++; return {};
  });
  await budget.recordCaptureModelOutcome(user, context);
  expect(await budget.readCaptureModelBudget(user)).toMatchObject({ calls: 202, inputChars: 6_000_020, stock: { calls: 22 }, failureGuard: { held: false } });
  expect(attempts).toBe(2);
});
it('keeps the accounting lock out of the model call so concurrent stages overlap', async () => {
  const budget = await import('../../../../src/main/features/recall/capture-model-budget');
  const context = { jobId: 'parallel-job', stage: 'summary' as const };
  const events: string[] = [];
  const call = (id: string) => budget.withCaptureModelBudget(user, context, 10, async () => {
    events.push(`start:${id}`);
    await new Promise((resolve) => setTimeout(resolve, 30));
    events.push(`end:${id}`);
    return {};
  });
  await Promise.all([call('a'), call('b')]);
  expect(events.slice(0, 2).sort()).toEqual(['start:a', 'start:b']);
  expect(await budget.readCaptureModelBudget(user)).toMatchObject({ calls: 2 });
});
it('holds after three exhausted model tasks across restart and explicit retry preserves usage', async () => {
  let budget = await import('../../../../src/main/features/recall/capture-model-budget');
  const context = { jobId: 'stock-job', stage: 'extraction' as const, source: 'stock_organization' as const };
  for (let i = 0; i < 2; i++) {
    await budget.withCaptureModelBudget(user, context, 10, async () => ({}));
    await budget.recordCaptureModelOutcome(user, context, 'connection');
  }
  vi.resetModules(); budget = await import('../../../../src/main/features/recall/capture-model-budget');
  await budget.withCaptureModelBudget(user, context, 10, async () => ({}));
  await expect(budget.recordCaptureModelOutcome(user, context, 'connection')).rejects.toMatchObject({ reason: 'capture_model_failure_hold' });
  const dispatch = vi.fn();
  await expect(budget.withCaptureModelBudget(user, context, 10, dispatch)).rejects.toMatchObject({ reason: 'capture_model_failure_hold' });
  // Late success does not clear a persisted hold; only a deliberate retry does.
  await expect(budget.recordCaptureModelOutcome(user, context)).rejects.toMatchObject({ reason: 'capture_model_failure_hold' });
  expect(dispatch).not.toHaveBeenCalled();
  expect(await budget.readCaptureModelBudget(user)).toMatchObject({ calls: 3, failureGuard: { held: true, consecutiveFailures: 3, reason: 'connection' } });
  await budget.resetCaptureModelFailureGuard(user);
  await budget.withCaptureModelBudget(user, context, 10, async () => ({}));
  expect(await budget.readCaptureModelBudget(user)).toMatchObject({ calls: 4, failureGuard: { held: false, consecutiveFailures: 0 } });
  vi.setSystemTime(new Date(2026, 9, 20, 3));
  expect(await budget.readCaptureModelBudget(user)).toMatchObject({ calls: 0, failureGuard: { held: false } });
});
it('counts completed no-change output as progress and does not combine isolated failures', async () => {
  const budget = await import('../../../../src/main/features/recall/capture-model-budget');
  const context = { jobId: 'stock-job', stage: 'extraction' as const };
  for (let i = 0; i < 5; i++) {
    await budget.recordCaptureModelOutcome(user, context, 'model_error');
    await budget.recordCaptureModelOutcome(user, context);
  }
  expect(await budget.readCaptureModelBudget(user)).toMatchObject({ failureGuard: { held: false, consecutiveFailures: 0 } });
});
