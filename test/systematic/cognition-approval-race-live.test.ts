/** Opt-in live approval-race acceptance. Uses synthetic data in a disposable
 * workspace and copies only explicitly selected encrypted authentication files. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createNightlyCandidateFixture } from '../helpers/nightly-formation-fixture';
import { drainMainRuntimeForTest } from '../helpers/drain-main-runtime';
import type { GroupMessage } from '../../src/main/features/group_chat/types';

const live = process.env.COGSEED_LIVE_APPROVAL_RACE === '1' ? describe : describe.skip;
let root = '', uid = '', priorRoot: string | undefined, priorTimezone: string | undefined;
let stop: (() => void) | undefined;
live('真实夜间扫描：审批与形成并发', () => {
  beforeAll(async () => {
    const source = process.env.COGSEED_LIVE_SOURCE_CONFIG_DIR;
    uid = process.env.COGSEED_LIVE_SOURCE_UID || '';
    if (!source || !uid) throw new Error('explicit encrypted config source and owner uid required');
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-live-approval-race-'));
    priorRoot = process.env.COGSEED_WORKSPACE_ROOT;
    priorTimezone = process.env.TZ;
    process.env.COGSEED_WORKSPACE_ROOT = root;
    process.env.TZ = 'Asia/Shanghai';
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-11T09:00:00+08:00'));
    const target = path.join(root, uid, 'local', 'config');
    fs.mkdirSync(target, { recursive: true, mode: 0o700 });
    for (const name of ['auth-profiles.json', 'account.json']) {
      const sourceFile = path.join(source, name);
      if (fs.existsSync(sourceFile)) fs.copyFileSync(sourceFile, path.join(target, name));
    }
    const { activateUser } = await import('../../src/main/features/users');
    activateUser(uid);
    const { migrateLegacyCognition } = await import('../../src/main/features/cognition_migration');
    expect((await migrateLegacyCognition(uid, { activate: true })).errors).toEqual([]);
    const capture = await import('../../src/main/features/recall/capture-service');
    stop = capture.startRecallCaptureOrchestrator();
    const settings = await import('../../src/main/features/recall/capture-settings');
    await settings.updateRecallCaptureSettings(uid, { enabled: true, autoApproval: false,
      executionPolicy: 'nightly', nightlyStart: '02:00', nightlyEnd: '06:00' });
  });

  afterAll(async () => {
    if (root && uid) {
      const capture = await import('../../src/main/features/recall/capture-service');
      await capture.stopRecallCaptureSweep(uid);
    }
    stop?.();
    vi.restoreAllMocks();
    vi.useRealTimers();
    if (root && uid) await drainMainRuntimeForTest(uid);
    if (priorRoot === undefined) delete process.env.COGSEED_WORKSPACE_ROOT; else process.env.COGSEED_WORKSPACE_ROOT = priorRoot;
    if (priorTimezone === undefined) delete process.env.TZ; else process.env.TZ = priorTimezone;
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  it('同一次 sweep 内审批 v6→v7，形成更新并排除已声明目标', async () => {
    const candidates = await import('../../src/main/features/recall/candidate-service');
    const assets = await import('../../src/main/features/recall/asset-service');
    const capture = await import('../../src/main/features/recall/capture-service');
    const settings = await import('../../src/main/features/recall/capture-settings');
    const stock = await import('../../src/main/features/recall/stock-organization');
    const inspection = await import('../../src/main/features/recall/asset-inspection-service');
    const chats = await import('../../src/main/features/chats');
    const routing = await import('../../src/main/features/recall/capture-model-routing');
    const { appendVisible } = await import('../../src/main/features/group_chat/visibility');
    const { appendJsonlAtomic } = await import('../../src/main/storage');
    const { conversationMessageFile } = await import('../../src/main/util/project-layout');
    const original = '项目会议准备模板：会议目标、背景事实、待决策问题和负责人。';
    const initial = await createNightlyCandidateFixture(uid, { rawStatement: true, judgment: original,
      value: '供后续项目会议复用，减少准备遗漏。', summary: '项目会议准备模板', suggestedType: 'template',
      suggestedScope: 'general', suggestedAction: 'create', risk: 'low', sourceRefs: [] });
    const created = (await candidates.promoteRecallCandidate(uid, initial.id, { actor: 'user' })).asset;
    let v6 = created;
    for (let version = 2; version <= 6; version++) v6 = await assets.updateAbilityAsset(uid, created.id, {
      statement: `${original}会议准备过程保留第${version}版记录。`, actor: 'user', reason: '完善会议准备模板', expectedVersion: String(version - 1),
    });
    expect(v6.version).toBe('6');
    const v7Text = `${v6.statement}会前核对背景事实的证据来源。`;
    const approval = await createNightlyCandidateFixture(uid, { rawStatement: true, judgment: v7Text,
      value: '核对证据来源，方便复核会议事实。', summary: '会议背景证据核对', suggestedType: 'template',
      suggestedScope: 'general', suggestedAction: 'update', targetAssetId: v6.id, targetVersionUsed: '6', risk: 'low', sourceRefs: [] });
    const older = await createNightlyCandidateFixture(uid, { rawStatement: true,
      judgment: `${v6.statement}会前列出参会角色。`, value: '让参会职责清晰。', summary: '会议参会角色',
      suggestedType: 'template', suggestedScope: 'general', suggestedAction: 'update', targetAssetId: v6.id,
      targetVersionUsed: '6', risk: 'low', sourceRefs: [] });
    expect((await stock.inventoryStockOrganization(uid)).some(unit => unit.asset?.id === v6.id)).toBe(true);

    vi.setSystemTime(new Date('2026-10-11T10:00:00+08:00'));
    const conversation = await chats.createConversation(uid, { conversationId: 'synthetic-approval-race', title: '隔离验收：会议准备' });
    const cid = conversation.conversation_id;
    const message: GroupMessage = { id: 'synthetic-race-user', ts: new Date().toISOString(), from: 'user', to: ['commander'],
      text: '会议准备的通用模板继续适用。以后会前要核对背景事实的证据来源；这条与我已经确认的同一条内容重复，不需要新增。另补充一个适用例外：项目存在部署风险时，还要在会议准备中列出部署风险与回退条件；不存在部署风险时，继续沿用原有模板。请保留其他已确认的模板内容。' };
    await appendJsonlAtomic(conversationMessageFile(uid, cid), message);
    await appendVisible(uid, cid, message, ['commander']);
    await chats.updateConversation(uid, cid, {});
    const actualRun = routing.runRecallCaptureModel;
    let release: (() => void) | undefined;
    let begin!: () => void;
    const firstBatch = new Promise<void>(resolve => { begin = resolve; });
    const formationInputs: Array<Array<{ id: string; version: string; statement: string }>> = [];
    const modelCalls: string[] = [];
    vi.spyOn(routing, 'runRecallCaptureModel').mockImplementation(async (owner, input) => {
      modelCalls.push(input.sessionId);
      if (input.sessionId.startsWith('memory-formation-recall-')) {
        const request = JSON.parse(input.message);
        formationInputs.push(request.existingAssets);
        if (formationInputs.length === 1) {
          expect(request.existingAssets).toContainEqual(expect.objectContaining({ id: v6.id, version: '6', statement: v6.statement }));
          begin();
          await new Promise<void>(resolve => { release = resolve; });
        }
      }
      return actualRun(owner, input);
    });
    const manual = process.env.COGSEED_LIVE_MANUAL_RACE === '1';
    vi.setSystemTime(new Date(manual ? '2026-10-11T11:00:00+08:00' : '2026-10-12T03:00:00+08:00'));
    const sweepPromise = manual ? capture.runManualCaptureSweep(uid)
      : capture.runNightlyCaptureSweep(uid, new Date().toISOString(), await settings.readRecallCaptureSettings(uid));
    try {
      await Promise.race([firstBatch, sweepPromise.then(result => { throw new Error(`sweep settled before formation gate: ${JSON.stringify(result)}`); })]);
      const promoted = await candidates.promoteRecallCandidate(uid, approval.id, { actor: 'user' });
      expect(promoted.asset).toMatchObject({ id: v6.id, version: '7', statement: v7Text });
      release!();
      const result = await sweepPromise;
      expect(result.ran).toBe(true);
      if (!result.ran) throw new Error(result.reason);
      const diagnostic = await capture.readRecallNightlySweep(uid);
      const items = await Promise.all((diagnostic?.receipt?.items || []).filter(item => item.captureId).map(async item => {
        const row = await capture.readRecallCapture(uid, item.captureId);
        return { status: row.status, errorCode: row.errorCode, support: row.candidateSupportUnavailable?.map(failure => ({ stage: failure.stage, reason: failure.reason })),
          refreshes: row.formationCheckpoint?.assetBaselineRefreshes };
      }));
      expect(result.error, JSON.stringify({ discovery: result.discovery, inspection: result.inspection,
        reconcile: result.reconcile, stock: diagnostic?.stock && { phase: diagnostic.stock.phase, failed: diagnostic.stock.failed,
          items: Object.values(diagnostic.stock.items || {}).map(item => ({ status: item.status, errorCode: item.errorCode })) }, items })).toBeUndefined();
      expect(result.discovery).toMatchObject({ queued: 1, failed: 0 });
      expect(result.inspection).toMatchObject({ skippedClaimed: expect.any(Number) });
      expect(result.inspection?.error).toBeUndefined();
      expect(result.inspection!.skippedClaimed).toBeGreaterThan(0);
      expect(result.reconcile!.superseded).toBeGreaterThan(0);
      expect(formationInputs.length).toBeGreaterThanOrEqual(2);
      expect(formationInputs[1]).toContainEqual(expect.objectContaining({ id: v6.id, version: '7', statement: v7Text }));
      expect(modelCalls.filter(id => id.startsWith('memory-summary-'))).toHaveLength(1);
      expect(modelCalls.filter(id => id.startsWith('memory-extract-recall-'))).toHaveLength(1);
      const state = await capture.readRecallNightlySweep(uid);
      expect(state).toMatchObject({ phase: state?.inspection?.coverage?.remaining ? 'partial_complete' : 'complete', stock: { skippedClaimed: expect.any(Number), failed: 0 },
        claims: { assets: { [v6.id]: { candidateId: expect.any(String), captureId: expect.any(String) } } } });
      expect(state!.stock!.skippedClaimed).toBeGreaterThan(0);
      const claim = state!.claims!.assets[v6.id];
      const savedCapture = await capture.readRecallCapture(uid, claim.captureId);
      expect(savedCapture).toMatchObject({ conversationId: cid, status: 'review_ready', formationCheckpoint: { assetBaselineRefreshes: 1 } });
      expect(savedCapture.candidateIds).toEqual([claim.candidateId]);
      const saved = await candidates.readRecallCandidate(uid, claim.candidateId);
      expect(saved).toMatchObject({ targetAssetId: v6.id, targetVersionUsed: '7', status: 'pending_review' });
      expect(['update', 'limit_scope']).toContain(saved.suggestedAction);
      expect(saved.judgment).toContain('回退');
      expect(saved.judgment).toContain('证据来源');
      expect((await candidates.listRecallCandidates(uid)).filter(row => row.captureProvenance?.captureId === savedCapture.id)).toHaveLength(1);
      expect(await candidates.readRecallCandidate(uid, older.id)).toMatchObject({ status: 'ignored', mergedInto: claim.candidateId });
      const inspectionRun = (await inspection.listInspectionRuns(uid)).find(row => row.trigger === 'nightly');
      expect(inspectionRun?.skippedAssetIds).toContain(v6.id);
      expect(inspectionRun?.evaluatedAssetIds).not.toContain(v6.id);
      expect(await assets.readAbilityAssetVersionSnapshot(uid, v6.id, '6')).toMatchObject({ statement: v6.statement });
      expect(await assets.readAbilityAsset(uid, v6.id)).toMatchObject({ version: '7', statement: v7Text });
      expect((await settings.readRecallCaptureSettings(uid)).autoApproval).toBe(false);
    } finally { release?.(); }
  }, 900_000);
});
