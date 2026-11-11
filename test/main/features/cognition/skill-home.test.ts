import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

let tmpDir: string;
let previous: string | undefined;
const uid = 'skill-home-user';

beforeEach(() => {
  vi.resetModules();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-skill-home-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = tmpDir;
});

afterEach(() => {
  if (previous === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function seedSkill(skillId: string, description: string): string {
  const dir = path.join(tmpDir, uid, 'cloud', 'skills', skillId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: "${skillId}"\ndescription: "${description}"\n---\n\n# ${skillId}\n`);
  return dir;
}

describe('skill-home — 本体侧指针带「何时用一句」', () => {
  it('creates a reference with the frontmatter description and keeps it idempotent', async () => {
    seedSkill('alpha-skill', '在材料齐全时整理出可追溯的清单');
    const home = await import('../../../../src/main/features/cognition/skill-home');

    const first = await home.upsertSkillReference(uid, { skillId: 'alpha-skill' });
    const second = await home.upsertSkillReference(uid, { skillId: 'alpha-skill' });

    expect(first).toBe('created');
    expect(second).toBe('unchanged');
    const refs = home.readSkillReferences(uid);
    expect(refs).toHaveLength(1);
    expect(refs[0].record).toMatchObject({
      kind: 'reference',
      description: '在材料齐全时整理出可追溯的清单',
      versionPolicy: 'current',
      targetRecordId: 'alpha-skill',
    });
  });

  it('updates the description when the skill package changes', async () => {
    seedSkill('alpha-skill', '旧的一句话');
    const home = await import('../../../../src/main/features/cognition/skill-home');
    await home.upsertSkillReference(uid, { skillId: 'alpha-skill' });

    seedSkill('alpha-skill', '新的一句话');
    const outcome = await home.upsertSkillReference(uid, { skillId: 'alpha-skill' });

    expect(outcome).toBe('updated');
    expect(home.readSkillReferences(uid)[0].record).toMatchObject({ description: '新的一句话' });
  });

  it('reconciles every self-built skill package on boot', async () => {
    seedSkill('alpha-skill', '甲');
    seedSkill('beta-skill', '乙');
    const home = await import('../../../../src/main/features/cognition/skill-home');

    const changed = await home.reconcileSkillReferencesForUser(uid);
    const again = await home.reconcileSkillReferencesForUser(uid);

    expect(changed).toBe(2);
    expect(again).toBe(0);
    expect(home.readSkillReferences(uid).map((entry) => entry.skillId).sort()).toEqual(['alpha-skill', 'beta-skill']);
  });

  it('boot reconcile keeps the migrated asset pointer and pinned version', async () => {
    seedSkill('alpha-skill', '在材料齐全时整理出可追溯的清单');
    const home = await import('../../../../src/main/features/cognition/skill-home');
    await home.upsertSkillReference(uid, { skillId: 'alpha-skill', assetId: 'aa-legacy-template', assetVersion: 8 });

    const outcome = await home.upsertSkillReference(uid, { skillId: 'alpha-skill' });

    expect(outcome).toBe('unchanged');
    expect(home.readSkillReferences(uid)[0].record).toMatchObject({
      versionPolicy: 'pinned',
      targetVersion: 8,
      source: { refs: [{ kind: 'asset', id: 'aa-legacy-template' }] },
    });
  });
});