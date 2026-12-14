import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('../../../../src/main/logger', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock('../../../../src/main/features/cognition/candidate-submission', () => ({
  submitCognitionCandidate: vi.fn(async (_userId: string, input: Record<string, unknown>) => ({
    id: 'cand-two-homes', status: 'pending_review', ...input,
  })),
}));

let root: string;
let previous: string | undefined;
const uid = 'two-homes-read-user';

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-two-homes-read-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = root;
  vi.resetModules();
});
afterEach(() => {
  process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(root, { recursive: true, force: true });
});

function seed(): void {
  const now = '2026-11-10T00:00:00Z';
  const store = {
    schemaVersion: 1,
    objects: {
      'co-note': { id: 'co-note', kind: 'assertion', home: 'ontology', title: '解释偏好', statement: '从最底层概念讲起。', origin: 'import', status: 'active', version: 2, createdAt: now, updatedAt: now },
      'co-rule': { id: 'co-rule', kind: 'rule', home: 'ontology', title: '报价规则', statement: '对外报价不承诺交期。', origin: 'import', status: 'active', version: 1, createdAt: now, updatedAt: now },
    },
    homes: [
      { home: 'ontology', label: '本体', definition: '陈述性知识', examples: [], pool: 'ontology', store: { kind: 'assertion' }, stores: [{ kind: 'assertion' }, { kind: 'rule' }], builtin: true },
      { home: 'skill', label: 'SKILL', definition: '程序性知识', examples: [], pool: 'recall', builtin: true },
    ],
    appliedDeltas: {},
    appliedOrder: [],
    updatedAt: now,
    ontology: {
      schemaVersion: 1, ownerId: uid, revision: 3,
      records: {
        'mod-skills': { id: 'mod-skills', kind: 'module', version: 1, status: 'active', access: 'task', createdAt: now, updatedAt: now, source: { kind: 'legacy', label: 'seed' }, name: '技能', description: '技能模块', scope: { kind: 'personal' } },
        'rule-report': { id: 'rule-report', kind: 'rule', moduleId: 'mod-skills', version: 1, status: 'active', access: 'task', createdAt: now, updatedAt: now, source: { kind: 'legacy', label: 'seed' }, name: '周报规则', requirement: '周报按进展/风险/下周计划三段写。', strength: 'required', condition: null, effect: { kind: 'note' }, exception: '' },
        'ref-skill-rmb': { id: 'ref-skill-rmb', kind: 'reference', moduleId: 'mod-skills', targetModuleId: 'mod-skills', targetRecordId: 'rmb-uppercase', version: 1, status: 'active', access: 'task', createdAt: now, updatedAt: now, source: { kind: 'legacy', label: 'seed' }, versionPolicy: 'current' },
        'ref-skill-missing': { id: 'ref-skill-missing', kind: 'reference', moduleId: 'mod-skills', targetModuleId: 'mod-skills', targetRecordId: 'missing-skill', version: 1, status: 'active', access: 'task', createdAt: now, updatedAt: now, source: { kind: 'legacy', label: 'seed' }, versionPolicy: 'current' },
      },
      history: [], receipts: {},
    },
  };
  const dir = path.join(root, uid, 'cloud', 'cognition');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'cognition-store.json'), JSON.stringify(store, null, 2));
  const skillDir = path.join(root, uid, 'cloud', 'skills', 'rmb-uppercase');
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: "人民币大写"\ndescription: "把金额转成中文大写。"\n---\n\n正文。\n');
  fs.writeFileSync(path.join(skillDir, '_meta.json'), JSON.stringify({ cognition_owned: true, cognition_source: 'manual' }));
  const utilityDir = path.join(root, uid, 'cloud', 'skills', 'utility-skill');
  fs.mkdirSync(utilityDir, { recursive: true });
  fs.writeFileSync(path.join(utilityDir, 'SKILL.md'), '---\nname: "utility-skill"\ndescription: "工具技能，不在认知资产。"\n---\n\n正文。\n');
}

describe('cognition/two-homes — 两家读 + 候选写', () => {
  it('读两家：本体对象/记录与 SKILL 包；引用悬空如实报告', async () => {
    seed();
    const { readTwoHomes } = await import('../../../../src/main/features/cognition/two-homes');
    const result = await readTwoHomes(uid);
    expect(result.counts.ontology).toBe(3); // 2 objects + 1 rule record
    expect(result.counts.skill).toBe(1); // 只有已纳入认知的自建技能
    expect(result.items.find((item) => item.id === 'rmb-uppercase')).toMatchObject({
      home: 'skill',
      title: '人民币大写',
      version: '',
      status: 'active',
      source: 'manual',
      reference: { id: 'ref-skill-rmb', versionPolicy: 'current' },
    });
    expect(result.items.some((item) => item.id === 'utility-skill')).toBe(false);
    expect(result.items.find((item) => item.id === 'co-rule')).toMatchObject({ home: 'ontology', kind: 'rule' });
    expect(result.issues).toEqual(['skill reference points to missing package: missing-skill']);
  });

  it('按家/kind/查询过滤', async () => {
    seed();
    const { readTwoHomes } = await import('../../../../src/main/features/cognition/two-homes');
    const ontology = await readTwoHomes(uid, { home: 'ontology' });
    expect(ontology.items.every((item) => item.home === 'ontology')).toBe(true);
    expect(ontology.counts.skill).toBe(0);
    const rules = await readTwoHomes(uid, { kinds: ['rule'] });
    expect(rules.items.map((item) => item.id).sort()).toEqual(['co-rule', 'rule-report']);
    const queried = await readTwoHomes(uid, { query: '大写' });
    expect(queried.items.map((item) => item.id)).toEqual(['rmb-uppercase']);
  });

  it('候选写按家校验类型并委托统一候选入口', async () => {
    seed();
    const { submitTwoHomesCandidate } = await import('../../../../src/main/features/cognition/two-homes');
    const submission = await import('../../../../src/main/features/cognition/candidate-submission');
    const result = await submitTwoHomesCandidate(uid, {
      home: 'skill',
      candidate: { suggestedType: 'template', summary: '周报模板', judgment: '按三段写', suggestedScope: 'general', suggestedAction: 'create', risk: 'low' } as never,
    });
    expect(result).toMatchObject({ home: 'skill', pool: 'recall', status: 'pending_review' });
    expect(submission.submitCognitionCandidate).toHaveBeenCalledOnce();

    await expect(submitTwoHomesCandidate(uid, {
      home: 'skill',
      candidate: { suggestedType: 'rule' } as never,
    })).rejects.toThrow('template/skill_method');
    await expect(submitTwoHomesCandidate(uid, {
      home: 'ontology',
      candidate: { suggestedType: 'template' } as never,
    })).rejects.toThrow('template/skill_method');
  });

  it('readTwoHomes reads ONTOLOGY.md rules, entities, and concepts when ONTOLOGY.md is active', async () => {
    seed();
    const { createOntologyMd, mutateOntologyMd } = await import('../../../../src/main/features/cognition/ontology-md/store');
    await createOntologyMd(uid, { id: 'personal', title: '个人本体', scope: 'personal', access: 'task' });
    await mutateOntologyMd(uid, 'personal', {
      kind: 'upsertRule',
      title: 'Markdown原生规则',
      body: '统一通过 ONTOLOGY.md 维护规则。',
    });
    await mutateOntologyMd(uid, 'personal', {
      kind: 'upsertEntity',
      name: '核心架构师',
      entityType: '人物',
      summary: '负责本体重构',
    });

    const { readTwoHomes } = await import('../../../../src/main/features/cognition/two-homes');
    const result = await readTwoHomes(uid);
    expect(result.items.some((item) => item.id === 'md-rule:personal:Markdown原生规则' && item.home === 'ontology')).toBe(true);
    expect(result.items.some((item) => item.id === 'md-entity:personal:核心架构师' && item.home === 'ontology')).toBe(true);
    expect(result.counts.skill).toBe(1);
  });
});
