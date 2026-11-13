import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('../../../../src/main/logger', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

let tmp: string;
let previous: string | undefined;
const UID = 'user-evolution-skill';

beforeEach(async () => {
  vi.resetModules();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-kstar-evolution-skill-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = tmp;
  const users = await import('../../../../src/main/features/users');
  users.activateUser(UID);
});

afterEach(() => {
  if (previous === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const okScan = async () => ({ blocked: false, detail: 'pass' });
const okEval = async () => JSON.stringify({ passed: true, reason: 'ok' });

function seedSkillWithId(skillId: string): string {
  const dir = path.join(tmp, UID, 'cloud', 'skills', skillId);
  fs.mkdirSync(path.join(dir, 'references'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'evals'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: "${skillId}"\ndescription: "${skillId}"\n---\n\n# ${skillId}\n\n原始正文。\n`);
  fs.writeFileSync(path.join(dir, 'references', 'notes.md'), '# Notes\n');
  fs.writeFileSync(path.join(dir, 'evals', 'evals.json'), JSON.stringify({ cases: [{ input: 'a', expect: 'b' }] }));
  return dir;
}

function seedSkill(): string {
  return seedSkillWithId('alpha-skill');
}

async function seedRequirement(cid: string) {
  const requirements = await import('../../../../src/main/features/kstar/requirement-store');
  const episodes = await import('../../../../src/main/features/kstar/episode-store');
  const reviews = await import('../../../../src/main/features/kstar/review-service');
  const task = requirements.createKstarTaskRecord(UID, { conversationId: cid, title: `Skill task ${cid}` });
  const requirement = requirements.createKstarRequirementRecord(UID, {
    taskId: task.id, conversationId: cid, userMessageIds: [`msg-${cid}`],
    title: 'Skill requirement', goalText: 'Apply the skill correctly.',
  });
  const episodeId = `kse-${cid}`;
  const episode = await episodes.writeKstarEpisode(UID, {
    schemaVersion: 1, ownerId: UID, id: episodeId, sessionId: `gconv-${cid}`,
    taskId: task.id, requirementId: requirement.id, projectionId: `proj-${cid}`, forecastId: `fc-${cid}`,
    k: { memoryRefs: [], contextRefs: [], abilityAssetRefs: [] }, s: {},
    t: { userGoal: requirement.goalText, constraints: [] },
    a: { toolCalls: [{ name: 'skill_call', status: 'ok' }], agentActions: [] },
    r: { status: 'completed', finalText: 'Skill applied.', producedFiles: ['out.md'] },
    evidenceRefs: [{ kind: 'execution', id: `run-${cid}` }],
    createdAt: '2026-11-12T00:00:00.000Z', updatedAt: '2026-11-12T00:01:00.000Z',
  });
  const initial = reviews.createInitialKstarReview(episode);
  const review = await reviews.saveKstarReviewRecord(UID, {
    ...initial,
    outcome: 'worse_than_expected', attribution: 'skill_gap',
    reason: 'The skill skipped the rollback step.', confidence: 0.9,
    reviewState: 'confirmed', reviewStatus: 'confirmed',
    lesson: 'Add the rollback step to the skill.',
  });
  await requirements.replaceKstarRequirement(UID, {
    ...requirement, status: 'closed', episodeIds: [episodeId],
    projectionId: `proj-${cid}`, forecastId: `fc-${cid}`,
    closedAt: '2026-11-12T00:02:00.000Z',
  });
  return { requirement, episode, review };
}

describe('KSTAR skill evolution', () => {
  it('auto-promotes a bounded patch and rolls it back on regression', async () => {
    const live = seedSkill();
    const original = fs.readFileSync(path.join(live, 'SKILL.md'), 'utf8');
    const first = await seedRequirement('gconv-skill-1');
    const cards = await import('../../../../src/main/features/kstar/evolution-card');
    const evaluate = await import('../../../../src/main/features/kstar/evolution-evaluate');
    await cards.notifyRequirementSettled(UID, first.requirement.id, 'requirement_closed');

    const card = await evaluate.runKstarEvolutionForRequirement(UID, first.requirement.id, {
      trigger: 'manual',
      invokedSkillIds: ['alpha-skill'],
      scan: okScan,
      evalModel: okEval,
      runModel: async () => JSON.stringify({
        file: 'SKILL.md', find: '原始正文。', replace: '原始正文。\n\nKSTAR 补丁：先回滚再交付。',
        rationale: 'KSTAR review found a missing rollback step',
      }),
    });

    expect(card?.status).toBe('applied');
    expect(card?.targets[0]).toMatchObject({ kind: 'skill', skillId: 'alpha-skill', status: 'applied' });
    expect(fs.readFileSync(path.join(live, 'SKILL.md'), 'utf8')).toContain('先回滚再交付');

    const second = await seedRequirement('gconv-skill-2');
    const service = await import('../../../../src/main/features/skill_evolution/service');
    const promotedVersion = service.listSkillEvolutionProposals(UID, { skillId: 'alpha-skill' })
      .find((row) => row.status === 'promoted')?.promotedVersion;
    expect(promotedVersion).toBeTruthy();
    const reviews = await import('../../../../src/main/features/kstar/review-service');
    const secondReview = await reviews.readKstarReview(UID, second.episode.id);
    await reviews.saveKstarReviewRecord(UID, {
      ...secondReview!,
      skillUsage: {
        'alpha-skill': {
          skillId: 'alpha-skill', version: promotedVersion!, system: 'A.custom',
          invokedTurns: 1, lastInvokedAt: '2026-11-12T00:01:00.000Z', source: 'signal',
        },
      },
    });
    await cards.notifyRequirementSettled(UID, second.requirement.id, 'requirement_closed');
    const regression = await evaluate.runKstarEvolutionForRequirement(UID, second.requirement.id, {
      trigger: 'manual',
      invokedSkillIds: ['alpha-skill'],
      scan: okScan,
      runModel: async () => { throw new Error('regression should not draft a new patch'); },
    });
    expect(regression?.status).toBe('applied');
    expect(regression?.targets[0]).toMatchObject({ kind: 'skill', skillId: 'alpha-skill', status: 'rolled_back' });
    expect(fs.readFileSync(path.join(live, 'SKILL.md'), 'utf8')).toBe(original);
  });

  it('waits for the user review before evolving, then keeps the skill attribution on not_met', async () => {
    const live = seedSkill();
    const first = await seedRequirement('gconv-skill-wait');
    const reviews = await import('../../../../src/main/features/kstar/review-service');
    const cards = await import('../../../../src/main/features/kstar/evolution-card');
    const evaluate = await import('../../../../src/main/features/kstar/evolution-evaluate');

    const pending = await reviews.readKstarReview(UID, first.episode.id);
    expect(pending).not.toBeNull();
    await reviews.saveKstarReviewRecord(UID, {
      ...pending!,
      needsConfirmation: true,
      reviewState: 'needs_confirmation',
      reviewStatus: 'pending',
      skillVersionPins: { 'alpha-skill': '1' },
    });
    await cards.notifyRequirementSettled(UID, first.requirement.id, 'requirement_closed');

    const waiting = await evaluate.runKstarEvolutionForRequirement(UID, first.requirement.id, {
      trigger: 'manual',
      invokedSkillIds: ['alpha-skill'],
      scan: okScan,
      runModel: async () => { throw new Error('unconfirmed review must not draft a patch'); },
    });
    expect(waiting?.status).toBe('collecting');
    expect(waiting?.attempts).toHaveLength(0);
    expect(fs.readFileSync(path.join(live, 'SKILL.md'), 'utf8')).toContain('原始正文。');

    // 用户说没达到：保留复盘原来的技能归因，而不是改写成执行问题。
    const closure = await import('../../../../src/main/features/kstar/task-closure');
    await closure.confirmKstarReview(UID, first.episode.id, {
      verdict: 'not_met',
      reason: '技能漏了回滚这一步。',
    });
    const confirmed = await reviews.readKstarReview(UID, first.episode.id);
    expect(confirmed?.reviewState).toBe('confirmed');
    expect(confirmed?.outcome).toBe('worse_than_expected');
    expect(confirmed?.attribution).toBe('skill_gap');
    expect(confirmed?.skillVersionPins).toEqual({ 'alpha-skill': '1' });

    const applied = await evaluate.runKstarEvolutionForRequirement(UID, first.requirement.id, {
      trigger: 'review_confirmed',
      invokedSkillIds: ['alpha-skill'],
      scan: okScan,
      evalModel: okEval,
      runModel: async () => JSON.stringify({
        file: 'SKILL.md', find: '原始正文。', replace: '原始正文。\n\n补上回滚步骤。',
        rationale: '用户确认没达到：漏了回滚步骤',
      }),
    });
    expect(applied?.status).toBe('applied');
    expect(fs.readFileSync(path.join(live, 'SKILL.md'), 'utf8')).toContain('补上回滚步骤。');
  });

  it('drafts a new skill from a reusable method and waits for confirmation', async () => {
    const first = await seedRequirement('gconv-skill-create');
    const reviews = await import('../../../../src/main/features/kstar/review-service');
    const cards = await import('../../../../src/main/features/kstar/evolution-card');
    const evaluate = await import('../../../../src/main/features/kstar/evolution-evaluate');
    const current = await reviews.readKstarReview(UID, first.episode.id);
    await reviews.saveKstarReviewRecord(UID, {
      ...current!,
      outcome: 'met_expected',
      attribution: 'template_gap',
      skillTarget: { mode: 'new', suggestedSkillId: 'ppt-visual-design', reason: 'PPT procedure' },
    });
    await cards.notifyRequirementSettled(UID, first.requirement.id, 'requirement_closed');
    const card = await evaluate.runKstarEvolutionForRequirement(UID, first.requirement.id, {
      trigger: 'manual',
      scan: okScan,
    });
    expect(card?.status).toBe('awaiting_confirmation');
    expect(card?.targets[0]).toMatchObject({ kind: 'skill', skillId: 'ppt-visual-design', mode: 'create', status: 'awaiting_confirmation' });
  });

  it('edits only the skills recorded in the review usage', async () => {
    const alpha = seedSkillWithId('alpha-skill');
    const beta = seedSkillWithId('beta-skill');
    const skills = await import('../../../../src/main/features/skills');
    skills.setSkillCognitionMetaForUser(UID, 'alpha-skill', { cognitionOwned: true, cognitionSource: 'formed' });
    skills.setSkillCognitionMetaForUser(UID, 'beta-skill', { cognitionOwned: true, cognitionSource: 'formed' });
    const betaBefore = fs.readFileSync(path.join(beta, 'SKILL.md'), 'utf8');
    const first = await seedRequirement('gconv-skill-pins');
    const reviews = await import('../../../../src/main/features/kstar/review-service');
    const cards = await import('../../../../src/main/features/kstar/evolution-card');
    const evaluate = await import('../../../../src/main/features/kstar/evolution-evaluate');

    const current = await reviews.readKstarReview(UID, first.episode.id);
    await reviews.saveKstarReviewRecord(UID, {
      ...current!,
      skillUsage: {
        'alpha-skill': {
          skillId: 'alpha-skill', version: '1', system: 'A.custom',
          invokedTurns: 1, lastInvokedAt: '2026-11-12T00:01:00.000Z', source: 'signal',
        },
      },
    });
    await cards.notifyRequirementSettled(UID, first.requirement.id, 'requirement_closed');

    const card = await evaluate.runKstarEvolutionForRequirement(UID, first.requirement.id, {
      trigger: 'manual',
      scan: okScan,
      evalModel: okEval,
      runModel: async () => JSON.stringify({
        file: 'SKILL.md', find: '原始正文。', replace: '原始正文。\n\n按复盘补丁。',
        rationale: 'review usage only names alpha',
      }),
    });
    expect(card?.status).toBe('applied');
    expect(fs.readFileSync(path.join(alpha, 'SKILL.md'), 'utf8')).toContain('按复盘补丁。');
    expect(fs.readFileSync(path.join(beta, 'SKILL.md'), 'utf8')).toBe(betaBefore);
  });

  it('does not auto-edit when the review names more than one cognition skill', async () => {
    const alpha = seedSkillWithId('alpha-skill');
    const beta = seedSkillWithId('beta-skill');
    const skills = await import('../../../../src/main/features/skills');
    skills.setSkillCognitionMetaForUser(UID, 'alpha-skill', { cognitionOwned: true, cognitionSource: 'formed' });
    skills.setSkillCognitionMetaForUser(UID, 'beta-skill', { cognitionOwned: true, cognitionSource: 'formed' });
    const before = [alpha, beta].map((dir) => fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'));
    const first = await seedRequirement('gconv-skill-ambiguous');
    const reviews = await import('../../../../src/main/features/kstar/review-service');
    const cards = await import('../../../../src/main/features/kstar/evolution-card');
    const evaluate = await import('../../../../src/main/features/kstar/evolution-evaluate');

    const current = await reviews.readKstarReview(UID, first.episode.id);
    await reviews.saveKstarReviewRecord(UID, {
      ...current!,
      skillUsage: {
        'alpha-skill': {
          skillId: 'alpha-skill', version: '1', system: 'A.custom',
          invokedTurns: 1, lastInvokedAt: '2026-11-12T00:01:00.000Z', source: 'signal',
        },
        'beta-skill': {
          skillId: 'beta-skill', version: '1', system: 'A.custom',
          invokedTurns: 1, lastInvokedAt: '2026-11-12T00:01:00.000Z', source: 'signal',
        },
      },
    });
    await cards.notifyRequirementSettled(UID, first.requirement.id, 'requirement_closed');

    const card = await evaluate.runKstarEvolutionForRequirement(UID, first.requirement.id, {
      trigger: 'manual',
      scan: okScan,
      runModel: async () => { throw new Error('ambiguous usage must not draft a patch'); },
    });
    expect(card?.status).toBe('no_change');
    expect([alpha, beta].map((dir) => fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'))).toEqual(before);
  });

  it('does not auto-edit any skill when the review has no skill pins', async () => {
    const alpha = seedSkillWithId('alpha-skill');
    const skills = await import('../../../../src/main/features/skills');
    skills.setSkillCognitionMetaForUser(UID, 'alpha-skill', { cognitionOwned: true, cognitionSource: 'formed' });
    const before = fs.readFileSync(path.join(alpha, 'SKILL.md'), 'utf8');
    const first = await seedRequirement('gconv-skill-nopins');
    const cards = await import('../../../../src/main/features/kstar/evolution-card');
    const evaluate = await import('../../../../src/main/features/kstar/evolution-evaluate');

    await cards.notifyRequirementSettled(UID, first.requirement.id, 'requirement_closed');
    const card = await evaluate.runKstarEvolutionForRequirement(UID, first.requirement.id, {
      trigger: 'manual',
      scan: okScan,
      runModel: async () => { throw new Error('missing pins must not draft a patch'); },
    });
    expect(card?.status).toBe('no_change');
    expect(fs.readFileSync(path.join(alpha, 'SKILL.md'), 'utf8')).toBe(before);
  });
});
