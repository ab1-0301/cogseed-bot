import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('../../../../src/main/logger', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

let root: string;
let previous: string | undefined;
const UID = 'kstar-skill-promotion';

beforeEach(() => {
  vi.resetModules();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-kstar-skill-promotion-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = root;
});

afterEach(() => {
  if (previous === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(root, { recursive: true, force: true });
});

function seedSkill(): string {
  const dir = path.join(root, UID, 'cloud', 'skills', 'alpha-skill');
  fs.mkdirSync(path.join(dir, 'references'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'evals'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: "alpha-skill"\ndescription: "alpha"\n---\n\n# Alpha\n\n原始正文。\n');
  fs.writeFileSync(path.join(dir, 'references', 'notes.md'), '# Notes\n');
  fs.writeFileSync(path.join(dir, 'evals', 'evals.json'), JSON.stringify({ cases: [{ input: 'a', expect: 'b' }] }));
  return dir;
}

const okScan = async () => ({ blocked: false, detail: 'pass' });

describe('KSTAR SKILL evolution promotion', () => {
  it('promotes a staged patch into a versioned live skill and rolls it back', async () => {
    const live = seedSkill();
    const original = fs.readFileSync(path.join(live, 'SKILL.md'), 'utf8');
    const users = await import('../../../../src/main/features/users');
    users.activateUser(UID);
    const service = await import('../../../../src/main/features/skill_evolution/service');
    const staged = await service.proposeSkillEvolution(UID, {
      skillId: 'alpha-skill', rationale: 'KSTAR review found a missing rollback step',
      patch: { file: 'SKILL.md', find: '原始正文。', replace: '原始正文。\n\nKSTAR 晋升正文。' },
    }, { scan: okScan });
    expect(staged.status).toBe('staged');

    const promoted = await service.promoteSkillEvolutionForKstar(UID, 'alpha-skill', staged.proposalId, {
      cardId: 'kev-test', reviewIds: ['ksr-test'],
    }, {
      scan: okScan,
      evalModel: async () => JSON.stringify({ passed: true, reason: 'ok' }),
    });
    expect(promoted.promoted, JSON.stringify(promoted)).toBe(true);
    expect(fs.readFileSync(path.join(live, 'SKILL.md'), 'utf8')).toContain('KSTAR 晋升正文。');
    const proposal = service.readSkillEvolutionProposal(UID, 'alpha-skill', staged.proposalId);
    expect(proposal).toMatchObject({ status: 'promoted', promotionMode: 'kstar' });
    expect(proposal?.eval?.status).toBe('passed');
    const versions = await import('../../../../src/main/features/skills/version-store');
    const records = await versions.listSkillVersions(UID, 'alpha-skill');
    expect(records.some((record) => record.operation === 'evolution')).toBe(true);
    expect(records.some((record) => record.operation === 'manual_edit')).toBe(true);

    const rolledBack = await service.rollbackSkillEvolutionForKstar(UID, 'alpha-skill', staged.proposalId, 'regression');
    expect(rolledBack).toMatchObject({ rolledBack: true });
    expect(fs.readFileSync(path.join(live, 'SKILL.md'), 'utf8')).toBe(original);
    expect(service.readSkillEvolutionProposal(UID, 'alpha-skill', staged.proposalId)).toMatchObject({
      status: 'rolled_back',
    });
  });
});
