import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

let tmpDir: string;
let previous: string | undefined;
const uid = 'knowledge-service-user';
const now = '2026-11-10T00:00:00Z';

beforeEach(() => {
  vi.resetModules();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-knowledge-service-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = tmpDir;
});

afterEach(() => {
  if (previous === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function seedStore() {
  const store = {
    schemaVersion: 1,
    objects: {},
    homes: [],
    appliedDeltas: {},
    appliedOrder: [],
    updatedAt: now,
    compatibility: {
      mode: 'unified', revision: 1, migratedAt: now, pendingProjection: false,
      records: { 'ability-assets': {}, candidates: {} },
      po: { groups: [], trash: [] },
      assetAliases: {
        'aa-rule-1': {
          schemaVersion: 2, ownerId: uid, id: 'aa-rule-1', type: 'rule', title: '旧标题', scope: 'general',
          status: 'active', version: '11', activeVersion: '11', createdAt: now, updatedAt: now,
          recordId: 'rule-1', candidateId: 'candidate-1', reviewDecisionId: 'rd_candidate-1', evidenceRefs: [],
          ontologyRefs: [{ groupId: 'mod-personal', moduleId: 'mod-personal', recordId: 'rule-1', versionPolicy: 'current' }],
        },
      },
    },
    ontology: {
      schemaVersion: 1, ownerId: uid, revision: 3,
      records: {
        'mod-personal': {
          id: 'mod-personal', kind: 'module', version: 1, status: 'active', access: 'task',
          createdAt: now, updatedAt: now, source: { kind: 'legacy', label: 'seed' },
          name: '个人', description: 'd', scope: { kind: 'personal' },
        },
        'rule-1': {
          id: 'rule-1', kind: 'rule', moduleId: 'mod-personal', version: 2, status: 'active', access: 'task',
          createdAt: now, updatedAt: now, source: { kind: 'legacy', label: 'seed' },
          name: '新规则', requirement: '本体正文', strength: 'required', condition: null,
          effect: { kind: 'note' }, exception: '',
        },
      },
      history: [], receipts: {},
    },
  };
  const dir = path.join(tmpDir, uid, 'cloud', 'cognition');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'cognition-store.json'), JSON.stringify(store, null, 2));
}

describe('knowledge service legacy identities', () => {
  it('does not list an alias when its ontology record is already listed', async () => {
    seedStore();
    const { listKnowledgeRecords } = await import('../../../../src/main/features/cognition/knowledge-service');
    const rows = await listKnowledgeRecords(uid, { includeSkills: false });
    expect(rows.map(row => row.id)).toEqual(['rule-1']);
  });

  it('keeps the alias version while reading its body from the ontology record', async () => {
    seedStore();
    const { readKnowledgeRecord } = await import('../../../../src/main/features/cognition/knowledge-service');
    const alias = await readKnowledgeRecord(uid, 'aa-rule-1');
    expect(alias).toMatchObject({
      id: 'aa-rule-1', version: '11', activeVersion: '11',
      recordId: 'rule-1', statement: '本体正文', status: 'active',
    });
    const canonical = await readKnowledgeRecord(uid, 'rule-1');
    expect(canonical).toMatchObject({ id: 'rule-1', version: '2', statement: '本体正文' });
  });
});