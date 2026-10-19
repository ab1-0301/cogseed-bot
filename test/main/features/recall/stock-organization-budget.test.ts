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
it('charges formation, checks, retries and concurrent dispatches against a persistent 20/200 window', async () => {
  const { withCaptureModelBudget: call, readCaptureModelBudget: read } = await import('../../../../src/main/features/recall/capture-model-budget');
  let attempts = 0;
  const context = { jobId: 'stock-job', stage: 'extraction' as const, source: 'stock_organization' as const };
  await call(user, context, 10, async before => { await before!(); attempts++; await before!(); attempts++; return {}; });
  await Promise.all(Array.from({ length: 18 }, (_, index) => call(user, { ...context, stage: index % 2 ? 'grounding' : 'extraction' }, 10, async () => { attempts++; return {}; })));
  expect(await read(user)).toMatchObject({ calls: 20, stock: { calls: 20, limit: 20 } });
  await expect(call(user, context, 10, async () => { attempts++; })).rejects.toMatchObject({ code: 'ABORT_ERR', reason: 'capture_budget_exhausted' });
  vi.resetModules();
  const reloaded = await import('../../../../src/main/features/recall/capture-model-budget');
  await expect(reloaded.withCaptureModelBudget(user, context, 10, async () => { attempts++; })).rejects.toMatchObject({ reason: 'capture_budget_exhausted' });
  expect(attempts).toBe(20);
  // A full stock allotment does not consume the separate conversation allowance.
  await reloaded.withCaptureModelBudget(user, { jobId: 'conversation-job', stage: 'summary' }, 10, async () => ({}));
  expect(await read(user)).toMatchObject({ calls: 21, stock: { calls: 20 } });
  vi.setSystemTime(new Date(2026, 9, 20, 3));
  await reloaded.withCaptureModelBudget(user, context, 10, async () => ({}));
  expect(await reloaded.readCaptureModelBudget(user)).toMatchObject({ calls: 1, stock: { calls: 1 } });
});
it('stops an internal retry before dispatch when the total window cap is reached', async () => {
  const { captureBudgetWindowKey, withCaptureModelBudget: call } = await import('../../../../src/main/features/recall/capture-model-budget');
  const id = 'night-' + captureBudgetWindowKey(new Date(), '02:00');
  await (await import('../../../../src/main/features/recall/store')).writeRecallJsonRecord(user, 'capture-model-budgets', id, {
    schemaVersion: 1, ownerId: user, id, calls: 199, stockCalls: 0, inputChars: 0, reportedTokens: 0, unknownUsageCalls: 199,
    stages: { summary: { calls: 70, inputChars: 0, reportedTokens: 0 }, value: { calls: 70, inputChars: 0, reportedTokens: 0 },
      extraction: { calls: 59, inputChars: 0, reportedTokens: 0 } }, updatedAt: new Date().toISOString(), billingStatus: 'unavailable',
  });
  let attempts = 0;
  await expect(call(user, { jobId: 'stock-job', source: 'stock_organization', stage: 'grounding' }, 10,
    async before => { await before!(); attempts++; await before!(); attempts++; })).rejects.toMatchObject({ reason: 'capture_budget_exhausted' });
  expect(attempts).toBe(1);
});
