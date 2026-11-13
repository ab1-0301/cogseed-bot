import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('../../../../src/main/logger', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

let root: string;
let previous: string | undefined;
const uid = 'skill-formation-user';

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-skill-formation-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = root;
  vi.resetModules();
});
afterEach(() => {
  process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(root, { recursive: true, force: true });
});

function candidate(extra: Record<string, unknown> = {}) {
  return {
    id: 'cand-skill-1', status: 'pending_review', judgment: '整理材料时先分类，再合并，最后复核。', summary: '材料整理三步法',
    value: '适用于会议材料整理。', suggestedType: 'skill_method', suggestedScope: 'general', suggestedAction: 'create',
    risk: 'low', sourceRefs: [], evidenceRefs: [], createdAt: '2026-11-10T00:00:00Z', updatedAt: '2026-11-10T00:00:00Z',
    ...extra,
  } as never;
}

describe('cognition/skill-formation — 候选结晶进 SKILL', () => {
  it('正文写技能包、本体只写 reference 指针；重复执行幂等', async () => {
    const { activateUser } = await import('../../../../src/main/features/users');
    activateUser(uid);
    const { writeSkillFromCandidate } = await import('../../../../src/main/features/cognition/skill-formation');
    const first = await writeSkillFromCandidate(uid, candidate());
    expect(first.created).toBe(true);
    expect(first.reference).toBe('created');
    const skillFile = path.join(root, uid, 'cloud', 'skills', first.skillId, 'SKILL.md');
    expect(fs.existsSync(skillFile)).toBe(true);
    const body = fs.readFileSync(skillFile, 'utf8');
    expect(body).toContain('材料整理三步法');
    expect(body).toContain('先分类，再合并，最后复核');

    const store = JSON.parse(fs.readFileSync(path.join(root, uid, 'cloud', 'cognition', 'cognition-store.json'), 'utf8'));
    const reference = store.ontology.records[`ref-skill-${first.skillId}`];
    expect(reference).toMatchObject({ kind: 'reference', targetRecordId: first.skillId, versionPolicy: 'current' });

    const again = await writeSkillFromCandidate(uid, candidate());
    expect(again.created).toBe(false);
    expect(again.reference).toBe('unchanged');
    expect(fs.readFileSync(skillFile, 'utf8')).toBe(body);
  });
});
