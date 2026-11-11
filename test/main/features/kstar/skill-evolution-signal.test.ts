import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const reviewState = vi.hoisted(() => ({ current: null as any }));
const episodeState = vi.hoisted(() => ({ current: null as any }));
const skillsState = vi.hoisted(() => ({ selfBuilt: true }));

vi.mock('../../../../src/main/logger', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock('../../../../src/main/features/kstar/episode-store', () => ({
  readKstarEpisode: async () => episodeState.current,
}));
vi.mock('../../../../src/main/features/kstar/review-service', () => ({
  readKstarReview: async () => reviewState.current,
}));
vi.mock('../../../../src/main/features/skills', () => ({
  isSelfBuiltSkillForUser: () => skillsState.selfBuilt,
}));

let root: string;
const uid = 'evolution-signal-user';

beforeEach(() => {
  vi.resetModules();
  skillsState.selfBuilt = true;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-kstar-evolution-signal-'));
  process.env.COGSEED_WORKSPACE_ROOT = root;
  episodeState.current = { id: 'kse-1', ownerId: uid };
  reviewState.current = { outcome: 'worse_than_expected', reason: '报告漏了结论段', evidenceRefs: [] };
  const skillDir = path.join(root, uid, 'cloud', 'skills', 'alpha-skill');
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '# Alpha\n\n步骤一。\n');
});

afterEach(() => {
  delete process.env.COGSEED_WORKSPACE_ROOT;
  fs.rmSync(root, { recursive: true, force: true });
});

const requirement = {
  id: 'req-1', ownerId: uid, episodeIds: ['kse-1'], conversationId: 'cid-1',
  goalText: '写周报', createdAt: '2026-11-01T00:00:00.000Z',
} as any;

describe('skill evolution signal', () => {
  it('drafts a bounded patch from a worse-than-expected review and stages it', async () => {
    const propose = vi.fn(async () => ({ proposalId: 'sev-1', status: 'staged' as const, reasons: [], stagedDir: '/tmp/staged' }));
    const runModel = vi.fn(async () => JSON.stringify({
      file: 'SKILL.md', find: '步骤一。', replace: '步骤一。\n补充：先给结论。', rationale: '复盘：漏结论',
    }));
    const { proposeSkillEvolutionFromRetrospective } = await import('../../../../src/main/features/kstar/skill-evolution-signal');

    const result = await proposeSkillEvolutionFromRetrospective(uid, requirement, {
      propose: propose as any, runModel, invokedSkillIds: ['alpha-skill'],
    });

    expect(result.staged).toEqual([{ skillId: 'alpha-skill', proposalId: 'sev-1' }]);
    expect(propose).toHaveBeenCalledWith(uid, expect.objectContaining({
      skillId: 'alpha-skill',
      patch: { file: 'SKILL.md', find: '步骤一。', replace: '步骤一。\n补充：先给结论。' },
      evidenceRefs: ['execution:kse-1'],
    }));
    expect(String(propose.mock.calls[0][1].rationale)).toContain('复盘：漏结论');
  });

  it('skips when the review has no learning signal', async () => {
    reviewState.current = { outcome: 'met_expected', reason: '' };
    const propose = vi.fn();
    const { proposeSkillEvolutionFromRetrospective } = await import('../../../../src/main/features/kstar/skill-evolution-signal');

    const result = await proposeSkillEvolutionFromRetrospective(uid, requirement, {
      propose: propose as any, runModel: vi.fn(), invokedSkillIds: ['alpha-skill'],
    });

    expect(result.skipped).toContain('no_learning_signal');
    expect(propose).not.toHaveBeenCalled();
  });

  it('only targets self-built skills (E1 by lineage)', async () => {
    skillsState.selfBuilt = false;
    const propose = vi.fn();
    const { proposeSkillEvolutionFromRetrospective } = await import('../../../../src/main/features/kstar/skill-evolution-signal');

    const result = await proposeSkillEvolutionFromRetrospective(uid, requirement, {
      propose: propose as any, runModel: vi.fn(), invokedSkillIds: ['alpha-skill'],
    });

    expect(result.skipped).toContain('no_self_built_skill_invoked');
    expect(propose).not.toHaveBeenCalled();
  });

  it('rejects invalid draft shapes without calling the engine', async () => {
    const propose = vi.fn();
    const runModel = vi.fn(async () => 'not json');
    const { proposeSkillEvolutionFromRetrospective } = await import('../../../../src/main/features/kstar/skill-evolution-signal');

    const result = await proposeSkillEvolutionFromRetrospective(uid, requirement, {
      propose: propose as any, runModel, invokedSkillIds: ['alpha-skill'],
    });

    expect(result.skipped).toContain('patch_draft_invalid:alpha-skill');
    expect(propose).not.toHaveBeenCalled();
  });

  it('rejects drafts outside the bounded patch surface', async () => {
    const propose = vi.fn();
    const runModel = vi.fn(async () => JSON.stringify({ file: 'scripts/run.sh', find: 'a', replace: 'b' }));
    const { proposeSkillEvolutionFromRetrospective } = await import('../../../../src/main/features/kstar/skill-evolution-signal');

    const result = await proposeSkillEvolutionFromRetrospective(uid, requirement, {
      propose: propose as any, runModel, invokedSkillIds: ['alpha-skill'],
    });

    expect(result.skipped).toContain('patch_draft_invalid:alpha-skill');
    expect(propose).not.toHaveBeenCalled();
  });

  it('records engine rejections', async () => {
    const propose = vi.fn(async () => ({ proposalId: 'sev-2', status: 'rejected' as const, reasons: ['eval-cases gate failed'] }));
    const runModel = vi.fn(async () => JSON.stringify({ file: 'SKILL.md', find: '步骤一。', replace: '步骤一改。' }));
    const { proposeSkillEvolutionFromRetrospective } = await import('../../../../src/main/features/kstar/skill-evolution-signal');

    const result = await proposeSkillEvolutionFromRetrospective(uid, requirement, {
      propose: propose as any, runModel, invokedSkillIds: ['alpha-skill'],
    });

    expect(result.rejected).toEqual([{ skillId: 'alpha-skill', reasons: ['eval-cases gate failed'] }]);
  });
});