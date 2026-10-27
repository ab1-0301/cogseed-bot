/** Opt-in acceptance using real models and disposable synthetic business data. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { GroupMessage } from '../../src/main/features/group_chat/types';
import { createNightlyCandidateFixture } from '../helpers/nightly-formation-fixture';
import { drainMainRuntimeForTest } from '../helpers/drain-main-runtime';

const live = process.env.COGSEED_LIVE_MANUAL_DISCOVERY === '1' ? describe : describe.skip;
let root = '', uid = '', previousRoot: string | undefined, previousTz: string | undefined;
let stop: (() => void) | undefined;

live('真实立即处理：新增、更新、重复及无新对话巡检', () => {
  beforeAll(async () => {
    const source = process.env.COGSEED_LIVE_SOURCE_CONFIG_DIR;
    uid = process.env.COGSEED_LIVE_SOURCE_UID || '';
    if (!source || !uid || path.basename(uid) !== uid || uid === '.' || uid === '..') throw new Error('explicit auth config and owner required');
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-live-manual-discovery-'));
    previousRoot = process.env.COGSEED_WORKSPACE_ROOT; previousTz = process.env.TZ;
    process.env.COGSEED_WORKSPACE_ROOT = root; process.env.TZ = 'Asia/Shanghai';
    vi.resetModules(); vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-10T09:00:00+08:00'));
    const target = path.join(root, uid, 'local', 'config');
    fs.mkdirSync(target, { recursive: true, mode: 0o700 });
    for (const name of ['auth-profiles.json', 'account.json']) {
      const file = path.join(source, name);
      if (fs.existsSync(file)) fs.copyFileSync(file, path.join(target, name));
    }
    const { activateUser } = await import('../../src/main/features/users'); activateUser(uid);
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
    stop?.(); vi.restoreAllMocks(); vi.useRealTimers();
    if (root && uid) await drainMainRuntimeForTest(uid);
    if (previousRoot === undefined) delete process.env.COGSEED_WORKSPACE_ROOT; else process.env.COGSEED_WORKSPACE_ROOT = previousRoot;
    if (previousTz === undefined) delete process.env.TZ; else process.env.TZ = previousTz;
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  it('同一轮识别新增、关联更新和重复内容；无新对话的下一轮仍检查旧内容', async () => {
    const candidates = await import('../../src/main/features/recall/candidate-service');
    const assets = await import('../../src/main/features/recall/asset-service');
    const capture = await import('../../src/main/features/recall/capture-service');
    const chats = await import('../../src/main/features/chats');
    const { appendVisible } = await import('../../src/main/features/group_chat/visibility');
    const { appendJsonlAtomic } = await import('../../src/main/storage');
    const { conversationMessageFile } = await import('../../src/main/util/project-layout');
    const statement = '项目会议准备应列出会议目标、待决问题和负责人。';
    const fixture = await createNightlyCandidateFixture(uid, { rawStatement: true, judgment: statement,
      value: '让项目会议准备可复用。', summary: '项目会议准备', suggestedType: 'rule',
      suggestedScope: 'general', suggestedAction: 'create', risk: 'low', sourceRefs: [] });
    const prior = (await candidates.promoteRecallCandidate(uid, fixture.id, { actor: 'user' })).asset;
    const related = [];
    for (const [judgment, summary] of [
      ['研究资料留存应记录资料标题。', '研究资料标题'],
      ['研究资料留存应记录资料出处。', '研究资料出处'],
    ]) {
      const row = await createNightlyCandidateFixture(uid, { rawStatement: true, judgment,
        value: '方便核对研究资料。', summary, suggestedType: 'rule', suggestedScope: 'general',
        suggestedAction: 'create', risk: 'low', sourceRefs: [] });
      // The fixture represents two pre-existing similar assets explicitly
      // retained by their owner, not a bypass in the scan under test.
      related.push((await candidates.promoteRecallCandidate(uid, row.id, { actor: 'user', forceCreateSimilar: true })).asset);
    }
    vi.setSystemTime(new Date('2026-10-11T10:00:00+08:00'));
    const conversation = await chats.createConversation(uid, { conversationId: 'synthetic-manual-discovery', title: '隔离验收' });
    const message: GroupMessage = { id: 'synthetic-manual-user', ts: new Date().toISOString(), from: 'user', to: ['commander'],
      text: '我确认以后项目会议准备继续列出会议目标、待决问题和负责人；这和原有规则重复，不需要新增同样的规则。补充：如果会议涉及部署风险，还要列出部署风险和回退条件，其他会议继续沿用原有规则。对于研究资料留存，将原有的记录资料标题和资料出处两条要求一起核对，补充记录访问日期，保留原有内容，不要制造重复规则。另外，以后答复客户之前，先核对问题、责任人和答复时限；这条客户答复要求与会议、资料留存无关。以上要求适用于之后的工作，保留各自的条件。' };
    await appendJsonlAtomic(conversationMessageFile(uid, conversation.conversation_id), message);
    await appendVisible(uid, conversation.conversation_id, message, ['commander']);
    await chats.updateConversation(uid, conversation.conversation_id, {});
    const first = await capture.runManualCaptureSweep(uid);
    expect(first.ran).toBe(true);
    if (!first.ran) throw new Error(first.reason);
    expect(first.error).toBeUndefined();
    const rows = (await capture.listRecallCaptures(uid, 100)).filter(row => row.conversationId === conversation.conversation_id);
    expect(rows).toHaveLength(1);
    const scan = await capture.readRecallCapture(uid, rows[0].id);
    expect(scan.status).toBe('review_ready');
    const saved = await Promise.all(scan.candidateIds.map(id => candidates.readRecallCandidate(uid, id)));
    const update = saved.filter(row => row.targetAssetId === prior.id);
    expect(update).toHaveLength(1);
    expect(update[0].targetVersionUsed).toBe(prior.version);
    expect(update[0].judgment).toContain('回退');
    expect(saved.some(row => !row.targetAssetId && /客户/.test(row.judgment))).toBe(true);
    const combined = saved.find(row => related.every(asset => row.formationComparison?.relatedAssets?.some(item => item.assetId === asset.id)));
    expect(combined?.formationComparison?.relation).toBe('ambiguous');
    expect(combined?.status).toBe('pending_review');
    expect(saved.filter(row => !row.targetAssetId && /会议/.test(row.judgment))).toHaveLength(0);
    expect((await assets.readAbilityAsset(uid, prior.id)).version).toBe(prior.version);
    vi.setSystemTime(new Date('2026-10-11T11:00:00+08:00'));
    const second = await capture.runManualCaptureSweep(uid);
    expect(second.ran).toBe(true);
    if (!second.ran) throw new Error(second.reason);
    expect(second.error).toBeUndefined();
    expect(second.queued).toBe(0);
    expect(second.inspection).toBeDefined();
    const final = await capture.readRecallCapture(uid, scan.id);
    expect(final.candidateIds).toEqual(scan.candidateIds);
  }, 900_000);
});
