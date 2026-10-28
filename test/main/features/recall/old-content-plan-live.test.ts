/** Explicitly opt-in: one isolated nightly run with real model outputs.
 * Auth stays in a separate tool-free ephemeral process using its normal adapter.
 * Fixtures, plans and approvals below exist only under a new OS-temporary root. */
import { expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { drainMainRuntimeForTest } from '../../../helpers/drain-main-runtime';

const live = vi.hoisted(() => ({ calls: 0, tokens: 0, stages: [] as string[], errors: [] as string[] }));
vi.mock('../../../../src/main/features/auth', () => ({
  listEntriesForUser: async () => ({ entries: [{ provider: 'live', model: 'configured' }] }),
  hasConfiguredModelForUser: () => ({ configured: true }),
  hasConfiguredModel: () => ({ configured: true }),
  getConfiguredModelOAuthExpiredMessageForUser: () => null,
  getConfiguredModelOAuthExpiredMessage: () => null,
}));
vi.mock('../../../../src/main/model/core-agent/runner', () => ({ buildRunner: async (options: { sessionId: string; systemPrompt: string }) => ({ runner: {
  run: async (input: { message: string; signal?: AbortSignal }) => {
    live.stages.push(options.sessionId);
    const transcriptDir = path.join(process.env.COGSEED_WORKSPACE_ROOT!, 'live-model-transcripts');
    await fs.mkdir(transcriptDir, { recursive: true });
    const transcriptFile = path.join(transcriptDir, `${Date.now()}-${(await fs.readdir(transcriptDir)).length + 1}.json`);
    const request = { systemPrompt: options.systemPrompt, message: input.message };
    for (const name of await fs.readdir(transcriptDir)) {
      const previous = JSON.parse(await fs.readFile(path.join(transcriptDir, name), 'utf8'));
      if (previous.response && previous.request.systemPrompt === request.systemPrompt && previous.request.message === request.message) return previous.response;
    }
    if (++live.calls > 14) throw new Error('live acceptance call budget exceeded');
    await fs.writeFile(transcriptFile, JSON.stringify({ request }));
    const result = await new Promise<any>((resolve, reject) => {
      const child = spawn(process.execPath, [path.resolve('test/helpers/recall-live-model-proxy.cjs')], {
        cwd: process.cwd(), env: process.env, stdio: ['pipe', 'pipe', 'pipe'] });
      let output = '', error = '';
      child.stdout.on('data', data => { output += data; });
      child.stderr.on('data', data => { error += data; });
      child.on('error', reject);
      child.on('close', code => {
        const marker = output.lastIndexOf('@@RECALL_LIVE@@');
        if (code !== 0 || marker < 0) {
          live.errors.push(`model_adapter_failed: ${error.slice(-200) || `exit ${code}`}`);
          fs.writeFile(transcriptFile, JSON.stringify({ request, adapterError: error.slice(-4000), adapterOutput: output.slice(-4000) }))
            .finally(() => reject(new Error(`live model adapter failed (${code}): ${error.slice(-1200)}`)));
        } else try { resolve(JSON.parse(output.slice(marker + '@@RECALL_LIVE@@'.length).trim())); } catch (error) { reject(error); }
      });
      const abort = () => child.kill('SIGTERM');
      input.signal?.addEventListener('abort', abort, { once: true });
      child.once('close', () => input.signal?.removeEventListener('abort', abort));
      if (input.signal?.aborted) abort();
      child.stdin.end(JSON.stringify({ systemPrompt: options.systemPrompt, message: input.message }));
    });
    await fs.writeFile(transcriptFile, JSON.stringify({ request, response: result }));
    live.tokens += Number(result.meta?.usage?.totalTokens || 0);
    if (result.meta?.error) live.errors.push(String(result.meta.error.message || result.meta.error.code || 'model_error'));
    return result;
  },
} }) }));

it.skipIf(process.env.COGSEED_RECALL_LIVE !== '1')('real-model isolated old-content plan lifecycle', async () => {
  vi.resetModules();
  // Keep real timers: the background admission gate polls with setTimeout and
  // would never reach its user-deferral deadline under a frozen Date.
  const root = process.env.COGSEED_RECALL_LIVE_FIXTURE_ROOT || await fs.mkdtemp(path.join(os.tmpdir(), 'cogseed-old-content-live-'));
  if (!(await fs.realpath(root)).startsWith(await fs.realpath(os.tmpdir()))) throw new Error('live fixtures require OS-temporary isolation');
  vi.stubEnv('COGSEED_WORKSPACE_ROOT', root);
  const uid = 'old-content-live-user', cid = 'old-content-live-conversation';
  const report: Record<string, unknown> = { synthetic: true, planCount: 0, readyPlans: 0, unresolvedPlans: 0,
    executed: false, undone: false, stages: [] };
  const storage = await import('../../../../src/main/storage');
  const layout = await import('../../../../src/main/util/project-layout');
  const chats = await import('../../../../src/main/features/chats');
  const capture = await import('../../../../src/main/features/recall/capture-service');
  const settings = await import('../../../../src/main/features/recall/capture-settings');
  const candidates = await import('../../../../src/main/features/recall/candidate-service');
  const assets = await import('../../../../src/main/features/recall/asset-service');
  const service = await import('../../../../src/main/features/recall/old-content-plan-service');
  const undo = await import('../../../../src/main/features/recall/old-content-undo');
  const store = await import('../../../../src/main/features/recall/store');
  const bridge = await import('../../../../src/main/features/cognition_bridge');
  await bridge.replaceCognitionSources(uid, { mode: 'unified', revision: 1,
    records: { 'ability-assets': {}, candidates: {} }, po: { groups: [], trash: [] },
    pendingProjection: false, migratedAt: new Date().toISOString() });
  const seed = async (id: string, statement: string) => {
    const at = new Date().toISOString();
    const record = { schemaVersion: 2, ownerId: uid, id, candidateId: 'synthetic-seed', reviewDecisionId: 'rd_syntheticseed',
      type: 'rule', contentCategory: 'rule', title: id, statement, evidenceRefs: [], origin: 'manual', status: 'active',
      maturity: 'bud', lifecycleStatus: 'user_confirmed_unverified', scope: 'report', version: '1', activeVersion: '1',
      createdAt: at, updatedAt: at };
    await store.writeRecallJsonRecord(uid, 'ability-assets', id, record);
    await assets.initializeAbilityAsset(uid, record, { actor: 'user', reason: 'Synthetic old-content live seed' });
  };
  await seed('live-a', '提交报告前核对来源。');
  await seed('live-b', '提交报告前核对来源。');
  await seed('live-c', '提交报告前写结论。');
  if (!await chats.getConversation(uid, cid)) await chats.createConversation(uid, { conversationId: cid, title: '隔离验收：报告核对要求' });
  const { appendVisible } = await import('../../../../src/main/features/group_chat/visibility');
  const add = async (id: string, text: string) => {
    const message = { id, from: 'user' as const, to: ['commander'], text, ts: new Date().toISOString() };
    await storage.appendJsonlAtomic(layout.conversationMessageFile(uid, cid), message);
    await appendVisible(uid, cid, message, ['commander']);
    await chats.updateConversation(uid, cid, {});
  };
  await add('old-content-live-user-1',
    '以后提交报告前要核对来源，也要写结论。来源包括聊天记录和文档；结论要写清下一步和负责人。核对来源这条之前已经说过，不要重复建条，合并成一条完整的规则。');
  await settings.updateRecallCaptureSettings(uid, { enabled: true, autoApproval: false, executionPolicy: 'nightly',
    nightlyStart: '02:00', nightlyEnd: '06:00' });
  const beforeVersions = Object.fromEntries((await assets.listAbilityAssets(uid)).map(asset => [asset.id, asset.activeVersion || asset.version]));
  // Manual sweep runs the same discovery → stock → inspection chain without
  // waiting for the desktop idle gate that a headless test never satisfies.
  const sweep = await capture.runManualCaptureSweep(uid);
  const captureDir = path.dirname((await import('../../../../src/main/features/recall/paths')).recallJsonRecordPath(uid, 'captures', 'probe'));
  const captureIds = await fs.readdir(captureDir).then(names => names.filter(name => name.endsWith('.json')).map(name => name.slice(0, -5))).catch(() => []);
  for (const id of captureIds) {
    const row = await capture.readRecallCapture(uid, id);
    if (row?.status === 'queued') await capture.runRecallCapture(uid, id);
  }
  const captureRows = [];
  for (const id of captureIds) {
    const row = await capture.readRecallCapture(uid, id).catch(() => null);
    captureRows.push(row ? { id, status: row.status, errorCode: row.errorCode || '' } : { id, status: 'unreadable', errorCode: '' });
  }
  report.captureStatuses = captureRows;
  report.modelCalls = live.calls;
  report.modelErrors = [...new Set(live.errors)].slice(0, 3);
  const modelFailure = live.errors[0]
    || captureRows.find(row => row.status === 'failed' || row.errorCode)?.errorCode || '';
  const plans = await service.listActionableOldContentPlans(uid);
  report.planCount = plans.length;
  report.readyPlans = plans.filter(plan => plan.status === 'ready').length;
  report.unresolvedPlans = plans.filter(plan => plan.status === 'needs_review').length;
  report.sweep = { ran: sweep.ran, phase: sweep.phase };
  report.captures = captureIds.length;
  report.candidates = (await candidates.listRecallCandidates(uid)).map(row => ({ id: row.id, status: row.status,
    hasPlan: Boolean(row.oldContentPlan), planStatus: row.oldContentPlanState }));
  const afterSweep = Object.fromEntries((await assets.listAbilityAssets(uid)).map(asset => [asset.id, asset.activeVersion || asset.version]));
  report.noWriteBeforeApproval = JSON.stringify(beforeVersions) === JSON.stringify(afterSweep);
  const ready = plans.find(plan => plan.status === 'ready');
  if (ready) {
    const plan = await service.readOldContentPlan(uid, ready.id);
    const executed = await service.executeOldContentPlan(uid, plan.id);
    report.executed = executed.results.some(result => result.status === 'applied' || result.status === 'kept');
    report.unitResults = executed.results;
    const applied = await service.readOldContentPlan(uid, plan.id);
    report.appliedStatus = applied.status;
    const audits = await assets.listAbilityAssetAudit(uid, plan.assetIds[0]);
    report.auditWritten = audits.some(row => row.action === 'old_content_applied');
    const preview = await undo.previewOldContentUndo(uid, plan.id);
    report.undoBlockers = preview.blockers;
    if (!preview.blockers.length) {
      const result = await undo.undoOldContentPlan(uid, plan.id, preview.token);
      report.undone = result.undone;
      const restored = await service.readOldContentPlan(uid, plan.id);
      report.undoneStatus = restored.status;
    }
  }
  await fs.writeFile(path.join(root, 'old-content-live-report.json'), JSON.stringify(report, null, 2));
  process.stdout.write(`OLD_CONTENT_LIVE ${JSON.stringify(report)}\n`);
  await drainMainRuntimeForTest(uid);
  expect(report.noWriteBeforeApproval).toBe(true);
  expect(live.calls).toBeGreaterThan(0);
  // A broken model route must fail this live gate instead of reporting an
  // empty but "successful" run.
  expect(modelFailure || 'model_ok').toBe('model_ok');
}, 0);
