import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('../../../../src/main/logger', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

let root: string;
let previous: string | undefined;
const uid = 'knowledge-audit-user';

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-knowledge-audit-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = root;
  vi.resetModules();
});
afterEach(() => {
  process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(root, { recursive: true, force: true });
});

async function seedReceipt(recordId: string, version: number, taskRunId = 'run-a'): Promise<void> {
  const { recordOntologyQueryReadReceipt } = await import('../../../../src/main/features/cognition/ontology/query-receipt');
  await recordOntologyQueryReadReceipt(uid, taskRunId, [{
    moduleId: 'mod-a', recordId, recordVersion: version, kind: 'rule', sourceKind: 'user',
  }]);
}

describe('KSTAR 知识声明核对', () => {
  it('声明了本体记录且读取回执存在 → complete', async () => {
    await seedReceipt('rule-a', 3);
    const { auditKstarKnowledge } = await import('../../../../src/main/features/kstar/knowledge-audit');
    const audit = await auditKstarKnowledge(uid, ['run-a'], {
      none: false, refs: [{ kind: 'ontology', id: 'rule-a', version: '3' }],
    });
    expect(audit).toMatchObject({
      status: 'complete',
      ontologyRead: ['rule-a'],
      ontologyMissing: [],
    });
  });

  it('声明了没读过的记录 → partial 并列出缺失', async () => {
    await seedReceipt('rule-a', 3);
    const { auditKstarKnowledge } = await import('../../../../src/main/features/kstar/knowledge-audit');
    const audit = await auditKstarKnowledge(uid, ['run-a'], {
      none: false, refs: [
        { kind: 'ontology', id: 'rule-a' },
        { kind: 'ontology', id: 'rule-missing' },
      ],
    });
    expect(audit).toMatchObject({ status: 'partial', ontologyRead: ['rule-a'] });
    expect(audit?.ontologyMissing).toEqual([{ id: 'rule-missing' }]);
  });

  it('声明的版本与回执不一致也算没读过', async () => {
    await seedReceipt('rule-a', 2);
    const { auditKstarKnowledge } = await import('../../../../src/main/features/kstar/knowledge-audit');
    const audit = await auditKstarKnowledge(uid, ['run-a'], {
      none: false, refs: [{ kind: 'ontology', id: 'rule-a', version: '3' }],
    });
    expect(audit?.status).toBe('partial');
    expect(audit?.ontologyMissing).toEqual([{ id: 'rule-a', version: '3' }]);
  });

  it('显式 none 不产生缺口；技能引用标为未校验', async () => {
    const { auditKstarKnowledge } = await import('../../../../src/main/features/kstar/knowledge-audit');
    await expect(auditKstarKnowledge(uid, ['run-a'], { none: true, refs: [] }))
      .resolves.toMatchObject({ status: 'none', ontologyMissing: [] });
    const audit = await auditKstarKnowledge(uid, ['run-a'], {
      none: false, refs: [{ kind: 'skill', id: 'ppt-visual-design', version: '4' }],
    });
    expect(audit).toMatchObject({ status: 'complete', skillsUnverified: ['ppt-visual-design'] });
  });

  it('旧预测没有知识声明 → 不造审计', async () => {
    const { auditKstarKnowledge } = await import('../../../../src/main/features/kstar/knowledge-audit');
    await expect(auditKstarKnowledge(uid, ['run-a'], undefined)).resolves.toBeUndefined();
  });
});
