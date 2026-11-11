import { createNightlyCandidateFixture } from '../helpers/nightly-formation-fixture';
/** 审批与经验合并的半提交恢复：根据版本流补齐审批终态，拒绝已撤回
 * 资产的提议；经验合并中断可幂等续接，已完成 entry 不重复追加。
 * 持久化中间态由夹具构造，不提供绕开产品确认的写入口。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('../../src/main/features/kb_indexer', () => ({
  enqueue: () => {},
  kbEvents: { on: () => {}, off: () => {}, emit: () => {} },
}));
vi.mock('../../src/main/features/search', () => ({
  upsertContext: () => {},
  dropContext: () => {},
}));

let tmpDir: string;
let previousRoot: string | undefined;
const RULE_BOUNDARY = { applicableWhen: ['performing governed work'], forbiddenWhen: ['outside the governed scope'] };

beforeEach(() => {
  vi.resetModules();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-reg-b3-'));
  previousRoot = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = tmpDir;
});
afterEach(() => {
  if (previousRoot === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previousRoot;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function approvalModules() {
  const [candidates, assets, approval] = await Promise.all([
    import('../../src/main/features/recall/candidate-service'),
    import('../../src/main/features/recall/asset-service'),
    import('../../src/main/features/recall/asset-approval-service'),
  ]);
  return { candidates, assets, approval };
}

async function seedAsset(uid: string) {
  const { candidates } = await approvalModules();
  const candidate = await createNightlyCandidateFixture(uid, {
    judgment: '回归基线：发布前必须核对回滚方案。',
    summary: 'merge 非原子回归样本',
    suggestedType: 'rule', ...RULE_BOUNDARY, suggestedScope: 'architecture',
    sourceRefs: [{ kind: 'execution', id: `exec-reg-${uid}` }],
  });
  return (await candidates.promoteRecallCandidate(uid, candidate.id, { actor: 'user' })).asset;
}

describe('审批域', () => {
  const UID = 'reg-b3-approval';

  it('confirm 半提交（资产已改、提议卡 pending）→ 重试按版本流对账补 confirmed，不再死循环', async () => {
    const { assets, approval } = await approvalModules();
    const asset = await seedAsset(UID);
    const { recallJsonRecordPath } = await import('../../src/main/features/recall/paths');
    const { proposal } = await approval.createAssetChangeProposal(UID, {
      assetId: asset.id,
      baselineVersion: asset.version,
      fields: ['statement'],
      payload: { statement: '生效过一次的正文。' },
      before: 'x', after: 'y', reason: '对账回归',
    });
    // 第一次确认完整成功（资产 v2 + 提议 confirmed）。
    const first = await approval.decideAssetChangeProposal(UID, proposal.id, 'confirm');
    expect(first.ok).toBe(true);
    expect(first.appliedVersion).toBe('2');

    // 模拟半提交：直改盘把提议打回 pending（=「资产已写、状态段没跑」的崩溃残留）。
    const proposalPath = recallJsonRecordPath(UID, 'asset-approvals', proposal.id);
    const raw = JSON.parse(fs.readFileSync(proposalPath, 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(proposalPath, JSON.stringify({ ...raw, state: 'pending' }));

    // 重试确认：对账补 confirmed——不再撞版本冲突死循环，也不重复写资产。
    const retry = await approval.decideAssetChangeProposal(UID, proposal.id, 'confirm');
    expect(retry.ok).toBe(true);
    expect(retry.state).toBe('confirmed');
    expect(retry.appliedVersion).toBe('2');
    const after = await assets.readAbilityAsset(UID, asset.id);
    expect(after.version).toBe('2');
    expect(after.statement).toBe('生效过一次的正文。');
    expect((await approval.readAssetChangeProposal(UID, proposal.id))!.state).toBe('confirmed');
  });

  it('对账不误伤同 id 重提：上一轮确认的旧行 ≤ 本次 baseline，不算半提交残留', async () => {
    const { assets, approval } = await approvalModules();
    const asset = await seedAsset(UID);
    const { recallJsonRecordPath } = await import('../../src/main/features/recall/paths');
    const { proposal } = await approval.createAssetChangeProposal(UID, {
      assetId: asset.id,
      baselineVersion: asset.version,
      fields: ['statement'],
      payload: { statement: '第一轮提议正文。' },
      before: 'x', after: 'y', reason: '重提对账回归',
    });
    await approval.decideAssetChangeProposal(UID, proposal.id, 'confirm'); // v2
    // 资产又被他处推进到 v3（baseline 随之抬高）。
    await assets.updateAbilityAsset(UID, asset.id, { statement: '他处改过的正文。', reason: 'edit', actor: 'user' });

    // 同一变更重提（dedupe 键相同 → 复用同一提议 id，baseline=v3）。
    const repropose = await approval.createAssetChangeProposal(UID, {
      assetId: asset.id,
      baselineVersion: '3',
      fields: ['statement'],
      payload: { statement: '第一轮提议正文。' },
      before: 'x', after: 'y', reason: '重提对账回归',
    });
    expect(repropose.created).toBe(true);
    // 对账不得把上一轮（v2 行，≤ baseline v3）误判成本次半提交而空跳确认：
    // 这次的确认是真正的新写入（v3 → v4）。
    const result = await approval.decideAssetChangeProposal(UID, repropose.proposal.id, 'confirm');
    expect(result.ok).toBe(true);
    expect(result.appliedVersion).toBe('4');
    expect((await assets.readAbilityAsset(UID, asset.id)).statement).toBe('第一轮提议正文。');
  });

  it('后半边：资产被撤回后 confirm 撞终态 → 提议作废（superseded），不再永远 pending', async () => {
    const { assets, approval } = await approvalModules();
    const asset = await seedAsset(UID);
    const { recallJsonRecordPath } = await import('../../src/main/features/recall/paths');
    const { proposal } = await approval.createAssetChangeProposal(UID, {
      assetId: asset.id,
      baselineVersion: asset.version,
      fields: ['statement'],
      payload: { statement: '撤回后的正文。' },
      before: 'x', after: 'y', reason: '撤回作废回归',
    });
    // 窗口期内资产被撤回（直改盘构造，撤回通道同样落这个终态）。
    const assetPath = recallJsonRecordPath(UID, 'ability-assets', asset.id);
    const raw = JSON.parse(fs.readFileSync(assetPath, 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(assetPath, JSON.stringify({ ...raw, status: 'revoked' }));

    const result = await approval.decideAssetChangeProposal(UID, proposal.id, 'confirm');
    expect(result.ok).toBe(false);
    expect(result.state).toBe('superseded');
    expect(String(result.message || '')).toContain('撤回');
    expect((await approval.readAssetChangeProposal(UID, proposal.id))!.state).toBe('superseded');
    const rows = await assets.listAbilityAssetAudit(UID, asset.id);
    expect(rows.some((row) => row.action === 'approval_superseded')).toBe(true);
  });
});
