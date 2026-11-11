import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('../../../../src/main/logger', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

let root: string;
let previous: string | undefined;
const uid = 'legacy-asset-alias-user';
const AT = '2026-11-01T00:00:00.000Z';

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-legacy-asset-alias-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = root;
  vi.resetModules();
});
afterEach(() => {
  process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(root, { recursive: true, force: true });
});

function objectRecord(id: string, title: string, statement: string, extra: Record<string, unknown> = {}) {
  return {
    schemaVersion: 2, ownerId: uid, id, candidateId: '', reviewDecisionId: '',
    kind: 'rule', home: 'ontology',
    type: 'rule', title, statement, scope: 'general', status: 'active', version: '1',
    lifecycleStatus: 'user_confirmed_unverified', maturity: 'bud', evidenceRefs: [],
    createdAt: AT, updatedAt: AT, assetType: 'rule', ...extra,
  };
}

function seedStore(): void {
  const objects = {
    'aa-rule': objectRecord('aa-rule', 'PPT 规则', '本体 PPT 正文', {
      applicableWhen: ['制作公开 PPT'],
      ontologyRefs: [{ groupId: 'mod-ppt', moduleId: 'mod-ppt', recordId: 'rule-ppt', versionPolicy: 'current', sharedBody: true }],
    }),
    'aa-assert': objectRecord('aa-assert', '主攻方向', '兼容断言正文', {
      kind: 'assertion', type: 'cognition', assetType: 'cognition',
      ontologyRefs: [{ groupId: 'mod-personal', moduleId: 'mod-personal', recordId: 'assert-focus', versionPolicy: 'current' }],
    }),
  };
  const records = {
    'mod-ppt': {
      id: 'mod-ppt', kind: 'module', version: 1, status: 'active', access: 'task',
      createdAt: AT, updatedAt: AT, source: { kind: 'legacy', label: 'seed' },
      name: '演示', description: '演示', scope: { kind: 'personal' },
    },
    'rule-ppt': {
      id: 'rule-ppt', kind: 'rule', moduleId: 'mod-ppt', version: 1, status: 'active', access: 'task',
      createdAt: AT, updatedAt: AT, source: { kind: 'legacy', label: 'seed', refs: [{ kind: 'asset', id: 'aa-rule' }] },
      name: 'PPT 规则', requirement: '本体 PPT 正文', strength: 'default', condition: null,
      effect: { kind: 'note' }, exception: '',
    },
    'mod-personal': {
      id: 'mod-personal', kind: 'module', version: 1, status: 'active', access: 'task',
      createdAt: AT, updatedAt: AT, source: { kind: 'legacy', label: 'seed' },
      name: '个人', description: '个人', scope: { kind: 'personal' },
    },
    'type-person': {
      id: 'type-person', kind: 'definition', moduleId: 'mod-personal', version: 1, status: 'active', access: 'task',
      createdAt: AT, updatedAt: AT, source: { kind: 'legacy', label: 'seed' },
      name: '人物', description: '人物', definitionKind: 'type', subjectTypes: [], objectTypes: [],
      valueType: 'text', cardinality: 'many', cardinalityAnchor: 'subject',
    },
    'ent-user': {
      id: 'ent-user', kind: 'entity', moduleId: 'mod-personal', typeId: 'type-person', version: 1,
      status: 'active', access: 'task', createdAt: AT, updatedAt: AT,
      source: { kind: 'legacy', label: 'seed' }, name: '用户', description: '用户',
      aliases: [], identityStatus: 'confirmed',
    },
    'def-focus': {
      id: 'def-focus', kind: 'definition', moduleId: 'mod-personal', version: 1, status: 'active', access: 'task',
      createdAt: AT, updatedAt: AT, source: { kind: 'legacy', label: 'seed' },
      name: '当前主攻方向', description: '方向', definitionKind: 'attribute', subjectTypes: ['type-person'],
      objectTypes: [], valueType: 'text', cardinality: 'one', cardinalityAnchor: 'subject',
    },
    'assert-focus': {
      id: 'assert-focus', kind: 'assertion', moduleId: 'mod-personal', version: 1, status: 'active', access: 'task',
      createdAt: AT, updatedAt: AT, source: { kind: 'legacy', label: 'seed', refs: [{ kind: 'asset', id: 'aa-assert' }] },
      subjectId: 'ent-user', definitionId: 'def-focus',
      object: { kind: 'literal', valueType: 'text', value: '记忆体系' },
      validity: { from: null, until: null, precision: 'day', timezone: 'Asia/Shanghai' },
    },
  };
  const store = {
    schemaVersion: 1,
    objects,
    appliedDeltas: {},
    appliedOrder: [],
    updatedAt: AT,
    ontology: { schemaVersion: 1, ownerId: uid, revision: 2, records, history: [], receipts: {} },
    compatibility: {
      mode: 'unified', revision: 1, records: { candidates: {} }, po: { groups: [], trash: [] },
      pendingProjection: false, migratedAt: AT,
      assetRetirement: { version: 1, at: AT, retiredIds: Object.keys(objects) },
    },
  };
  const dir = path.join(root, uid, 'cloud', 'cognition');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'cognition-store.json'), JSON.stringify(store, null, 2));
}

describe('旧资产壳退役为别名', () => {
  it('正文、条件、状态从本体合成，旧对象不再存在', async () => {
    seedStore();
    const store = await import('../../../../src/main/features/cognition_kernel/store');
    const compat = await import('../../../../src/main/features/cognition/object-compat');
    const standing = await import('../../../../src/main/features/recall/standing-preference-authority');
    const beforeHash = standing.standingGuidanceHash(
      compat.objectToAssetRecord(uid, store.loadCognitionStoreSync(uid).objects['aa-rule']),
    );
    const retirement = await import('../../../../src/main/features/cognition/legacy-asset-shell-retirement');
    const report = await retirement.retireLegacyAssetShells(uid, { dryRun: false });
    expect(report.errors).toEqual([]);
    expect(report.aliasIds.sort()).toEqual(['aa-assert', 'aa-rule']);
    expect(report.conditionRecordIds).toEqual(['rule-ppt']);

    const doc = store.loadCognitionStoreSync(uid);
    expect(doc.objects).toEqual({});
    expect(doc.compatibility?.assetShellRetirement?.aliasIds.slice().sort()).toEqual(['aa-assert', 'aa-rule']);

    const assets = await import('../../../../src/main/features/recall/asset-service');
    const guidance = await import('../../../../src/main/features/recall/standing-preference-guidance');
    expect(guidance.hasLegacyAssetShellRetirement(uid)).toBe(true);
    await expect(assets.listAbilityAssets(uid)).resolves.toEqual([]);
    const list = await assets.listAbilityAssets(uid, { includeLegacyAliases: true });
    expect(list).toHaveLength(2);
    expect(list.find((asset) => asset.id === 'aa-rule')).toMatchObject({
      statement: '本体 PPT 正文',
      applicableWhen: ['制作公开 PPT'],
      legacyAlias: true,
    });
    expect(standing.standingGuidanceHash(list.find((asset) => asset.id === 'aa-rule')!)).toBe(beforeHash);
    expect(list.find((asset) => asset.id === 'aa-assert')).toMatchObject({
      statement: '当前主攻方向：记忆体系',
      legacyAlias: true,
    });

    await expect(assets.readAbilityAsset(uid, 'aa-rule')).resolves.toMatchObject({ statement: '本体 PPT 正文' });
  });

  it('正式资产页隐藏旧壳，citation 仍落到本体记录', async () => {
    seedStore();
    const retirement = await import('../../../../src/main/features/cognition/legacy-asset-shell-retirement');
    await retirement.retireLegacyAssetShells(uid, { dryRun: false });

    const formal = await import('../../../../src/main/features/recall/formal-assets/repository');
    await expect(formal.listFormalAssets(uid)).resolves.toEqual([]);

    const citations = await import('../../../../src/main/features/cognition/citation-homes');
    expect(citations.resolveCitationHome(uid, 'aa-rule')).toMatchObject({
      home: 'ontology',
      homeKind: 'rule',
      recordId: 'rule-ppt',
      title: 'PPT 规则',
    });
    expect(citations.resolveCitationHome(uid, 'aa-assert')).toMatchObject({
      home: 'ontology',
      homeKind: 'assertion',
      recordId: 'assert-focus',
    });
  });

  it('verify 通过，rollback 恢复旧对象', async () => {
    seedStore();
    const retirement = await import('../../../../src/main/features/cognition/legacy-asset-shell-retirement');
    const applied = await retirement.retireLegacyAssetShells(uid, { dryRun: false });
    await expect(retirement.verifyLegacyAssetShellRetirement(uid)).resolves.toMatchObject({ ok: true, checked: 2 });

    const rolled = await retirement.rollbackLegacyAssetShellRetirement(uid, applied.backupDir!);
    expect(rolled.ok).toBe(true);
    const store = await import('../../../../src/main/features/cognition_kernel/store');
    expect(Object.keys(store.loadCognitionStoreSync(uid).objects).sort()).toEqual(['aa-assert', 'aa-rule']);
  });
});
