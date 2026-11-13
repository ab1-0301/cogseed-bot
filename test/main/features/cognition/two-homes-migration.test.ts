import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('../../../../src/main/logger', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

let root: string;
let previous: string | undefined;
const uid = 'two-homes-user';

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-two-homes-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = root;
  vi.resetModules();
});
afterEach(() => {
  process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(root, { recursive: true, force: true });
});

const OLD_HOMES = [
  { home: 'cognition', label: '认知', definition: '认知', examples: [], pool: 'recall', store: { kind: 'assertion' }, builtin: true },
  { home: 'personal_fact', label: '关于我', definition: '关于我', examples: [], pool: 'ontology', store: { kind: 'assertion' }, builtin: true },
  { home: 'rule', label: '规则', definition: '规则', examples: [], pool: 'recall', store: { kind: 'rule' }, builtin: true },
  { home: 'template', label: '模板', definition: '模板', examples: [], pool: 'recall', store: { kind: 'bundle', bundleKind: 'template' }, builtin: true },
  { home: 'method', label: '方法', definition: '方法', examples: [], pool: 'recall', store: { kind: 'bundle', bundleKind: 'method' }, builtin: true },
  { home: 'task_local', label: '任务事实', definition: '任务事实', examples: [], pool: 'task_local', builtin: true },
  { home: 'experience', label: '经验', definition: '经验', examples: [], pool: 'experience', builtin: true },
];

function asset(id: string, type: string, title: string, statement: string, version: number, extra: Record<string, unknown> = {}) {
  return {
    schemaVersion: 2, ownerId: uid, id, candidateId: `cand-${id}`, reviewDecisionId: `rd-${id}`, type, title, statement,
    origin: 'import', evidenceRefs: [], scope: 'general', status: 'active', lifecycleStatus: 'user_confirmed_unverified',
    maturity: 'transfer_validated', version: String(version), activeVersion: String(version),
    createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z', ...extra,
  };
}

function candidate(id: string, status: string, extra: Record<string, unknown> = {}) {
  return {
    schemaVersion: 2, ownerId: uid, id, contentFormatVersion: 1, taxonomyVersion: 2, status,
    judgment: `judgment ${id}`, summary: `summary ${id}`, suggestedType: 'cognition', suggestedScope: 'general',
    sourceRefs: [], evidenceRefs: [], suggestedAction: 'create', risk: 'low',
    createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z', ...extra,
  };
}

function seedStore(): void {
  const assets: Record<string, ReturnType<typeof asset>> = {
    'aa-cog1': asset('aa-cog1', 'cognition', '公开演示PPT须有高设计感', '公开演示 PPT 必须有插画、背景与配图。', 1),
    'aa-cog2': asset('aa-cog2', 'cognition', '解释问题须从最底层概念讲起', '解释问题时从最底层概念逐层推导。', 1),
    'aa-rule': asset('aa-rule', 'rule', '技术表达与解释规范', '首次出现的标识符补一句白话解释。', 10),
    'aa-personal': asset('aa-personal', 'personal', '用户负责本体与认知资产模块', '用户参与 CogSeed 开发。', 11),
    'aa-dd8f9351d80857eb466c969a': asset('aa-dd8f9351d80857eb466c969a', 'template', '认知资产内容模板', '标题：{{独立可读的名称}}\n类型：{{分类}}\n内容：{{可复用结论}}', 8, {
      applicableWhen: ['新增或整理认知资产'], forbiddenWhen: ['把一次性任务状态包装为长期知识'], value: '在新增或整理认知时核对内容、适用边界和来源是否齐全。',
    }),
    'aa-cog3': asset('aa-cog3', 'cognition', '本体与认知资产底层一体', '存储层一体，接口两张皮。', 1),
    'aa-cog4': asset('aa-cog4', 'cognition', '用户当前主攻记忆体系', '截至 2026-11-05 用户主攻记忆体系。', 1),
  };
  const candidates: Record<string, ReturnType<typeof candidate>> = {
    'cand-1': candidate('cand-1', 'confirmed', { promotedAssetId: 'aa-cog1', suggestedAction: 'create' }),
    'cand-2': candidate('cand-2', 'confirmed', { promotedAssetId: 'aa-cog2', suggestedAction: 'create' }),
    'cand-3': candidate('cand-3', 'integrated', { proposalTarget: 'ontology' }),
    'cand-e72': candidate('cand-e72', 'ignored', { mergedInto: 'cand-9a6', targetAssetId: 'aa-personal', targetVersionUsed: '10', decisionNote: '被本轮更新建议取代' }),
    'cand-4': candidate('cand-4', 'confirmed', { promotedAssetId: 'aa-cog4', suggestedAction: 'create' }),
    'cand-5': candidate('cand-5', 'confirmed', { promotedAssetId: 'aa-cog3', suggestedAction: 'create' }),
    'cand-9a6': candidate('cand-9a6', 'ignored', { mergedInto: 'cand-1df', targetAssetId: 'aa-personal', targetVersionUsed: '10', decisionNote: '被本轮更新建议取代' }),
    'cand-6': candidate('cand-6', 'integrated', { proposalTarget: 'ontology' }),
    'cand-1df': candidate('cand-1df', 'confirmed', { promotedAssetId: 'aa-personal', suggestedAction: 'update', proposalTarget: 'joint', targetAssetId: 'aa-personal', targetVersionUsed: '10' }),
  };
  const objects: Record<string, unknown> = {};
  for (const [id, value] of Object.entries(assets)) {
    const type = String(value.type);
    const home = type === 'template' ? 'template' : type === 'rule' ? 'rule' : type === 'personal' ? 'personal_fact' : 'cognition';
    objects[id] = {
      id, kind: type === 'rule' ? 'rule' : type === 'template' ? 'bundle' : 'assertion', home, title: value.title,
      statement: value.statement, origin: 'import', status: 'active', version: Number(value.activeVersion),
      createdAt: value.createdAt, updatedAt: value.updatedAt, managedSource: `recall:${id}`,
      ...(type === 'template' ? { bundleKind: 'template' } : {}),
      ...(type === 'personal' ? { fieldName: value.title, groupId: 'mod-personal' } : {}),
      scope: 'general',
    };
  }
  const modules = ['csmodel-product-module', 'csmodel-work-module', 'csmodel-cognition-module', 'mod-personal'].map((id) => ({
    id, kind: 'module', version: 1, status: 'active', access: 'task', createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z',
    source: { kind: 'legacy', label: 'seed' }, name: id, description: id, scope: { kind: 'personal' },
  }));
  const store = {
    schemaVersion: 1,
    objects,
    homes: OLD_HOMES,
    appliedDeltas: {},
    appliedOrder: [],
    updatedAt: '2026-10-01T00:00:00Z',
    ontology: {
      schemaVersion: 1, ownerId: uid, revision: 71,
      records: Object.fromEntries(modules.map((record) => [record.id, record])),
      history: [], receipts: {},
    },
    compatibility: {
      mode: 'unified', revision: 929, records: { 'ability-assets': assets, candidates },
      po: { groups: [], trash: [] }, ontologyCandidates: [], pendingProjection: false, migratedAt: '2026-10-03T12:00:00Z',
    },
  };
  const dir = path.join(root, uid, 'cloud', 'cognition');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'cognition-store.json'), JSON.stringify(store, null, 2));
  const skillDir = path.join(root, uid, 'cloud', 'skills', 'rmb-uppercase');
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: "rmb-uppercase"\ndescription: ""\n---\n\n把金额转成中文大写。\n');
}

async function modules() {
  return Promise.all([
    import('../../../../src/main/features/cognition/two-homes-migration'),
    import('../../../../src/main/features/cognition/two-homes-shadow'),
    import('../../../../src/main/features/cognition_kernel/store'),
  ]).then(([migration, shadow, store]) => ({ migration, shadow, store }));
}

describe('two-homes migration — 只搬不改义', () => {
  it('apply → verify 零差异 → 再 apply 幂等；template 正文与候选血缘完整', async () => {
    seedStore();
    const { migration, shadow, store } = await modules();
    const report = await migration.migrateCognitionTwoHomes(uid, { dryRun: false });
    expect(report.errors).toEqual([]);
    expect(report.skillPackages.created).toEqual(['cognition-asset-template']);
    expect(report.references.created.sort()).toEqual(['cognition-asset-template']);

    const doc = store.loadCognitionStoreSync(uid);
    expect(doc.homes.map((home) => home.home)).toEqual(['ontology', 'skill']);
    expect(doc.compatibility?.twoHomes?.migratedAssetIds).toEqual(['aa-dd8f9351d80857eb466c969a']);
    expect(Object.keys(doc.objects).sort()).toEqual(['aa-cog1', 'aa-cog2', 'aa-cog3', 'aa-cog4', 'aa-personal', 'aa-rule']);
    expect(doc.ontology?.records['mod-skills']?.kind).toBe('module');
    expect(doc.ontology?.records['ref-skill-cognition-asset-template']).toMatchObject({ kind: 'reference', targetRecordId: 'cognition-asset-template', targetVersion: 8 });
    // 既有工具技能不再自动获得认知指针；它留在技能库，等用户手动纳入。
    expect(doc.ontology?.records['ref-skill-rmb-uppercase']).toBeUndefined();

    const skillDir = path.join(root, uid, 'cloud', 'skills', 'cognition-asset-template');
    const skillText = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8');
    expect(skillText).toContain('标题：{{独立可读的名称}}');
    expect(skillText).toContain('name: "cognition-asset-template"');
    expect(skillText).toContain('在新增或整理认知时核对内容、适用边界和来源是否齐全。');
    expect(skillText).toContain('# 认知资产内容模板');
    expect(fs.existsSync(path.join(skillDir, 'evals', 'evals.json'))).toBe(true);
    expect(fs.existsSync(path.join(skillDir, 'references', 'input-contract.md'))).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(skillDir, '_meta.json'), 'utf8'))).toMatchObject({
      cognition_owned: true,
      cognition_source: 'migrated',
    });

    const baselineFile = shadow.findLatestTwoHomesBaseline(uid);
    expect(baselineFile).toBeTruthy();
    const baseline = shadow.readTwoHomesBaseline(baselineFile!);
    const verify = shadow.shadowCompareTwoHomes(uid, baseline!);
    expect(verify.errors).toEqual([]);
    expect(verify.differences).toMatchObject({ added: 0, updated: 0, removed: 0 });
    expect(verify.differences.unchanged).toBeGreaterThanOrEqual(16);
    expect(verify.zeroDiff).toBe(true);

    const storeFile = path.join(root, uid, 'cloud', 'cognition', 'cognition-store.json');
    const before = fs.readFileSync(storeFile, 'utf8');
    const again = await migration.migrateCognitionTwoHomes(uid, { dryRun: false });
    expect(again.alreadyMigrated).toBe(true);
    expect(fs.readFileSync(storeFile, 'utf8')).toBe(before);
  });

  it('dry-run 零写盘', async () => {
    seedStore();
    const { migration } = await modules();
    const storeFile = path.join(root, uid, 'cloud', 'cognition', 'cognition-store.json');
    const before = fs.readFileSync(storeFile, 'utf8');
    const report = await migration.migrateCognitionTwoHomes(uid, { dryRun: true });
    expect(report.assets.toSkill).toEqual(['aa-dd8f9351d80857eb466c969a']);
    expect(report.assets.toOntology).toHaveLength(6);
    expect(fs.readFileSync(storeFile, 'utf8')).toBe(before);
    expect(fs.existsSync(path.join(root, uid, 'cloud', 'skills', 'cognition-asset-template'))).toBe(false);
  });

  it('rollback 恢复旧主档与技能目录', async () => {
    seedStore();
    const { migration } = await modules();
    const storeFile = path.join(root, uid, 'cloud', 'cognition', 'cognition-store.json');
    const before = fs.readFileSync(storeFile, 'utf8');
    const report = await migration.migrateCognitionTwoHomes(uid, { dryRun: false });
    expect(report.backupDir).toBeTruthy();
    expect(fs.existsSync(path.join(root, uid, 'cloud', 'skills', 'cognition-asset-template'))).toBe(true);
    const rollback = await migration.rollbackCognitionTwoHomes(uid, report.backupDir!);
    expect(rollback.ok).toBe(true);
    expect(fs.readFileSync(storeFile, 'utf8')).toBe(before);
    expect(fs.existsSync(path.join(root, uid, 'cloud', 'skills', 'cognition-asset-template'))).toBe(false);
    expect(fs.existsSync(migration.twoHomesMigrationMarkerPath(uid))).toBe(false);
  });
});
