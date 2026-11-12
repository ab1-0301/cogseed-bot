import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../../src/main/logger', () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

const UID = 'create-proposal-user';
let root: string;
let previousRoot: string | undefined;

beforeEach(async () => {
  vi.resetModules();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-create-proposal-'));
  previousRoot = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = root;
  const users = await import('../../../../src/main/features/users');
  users.activateUser(UID);
});

afterEach(() => {
  if (previousRoot === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previousRoot;
  fs.rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('skill creation proposal', () => {
  it('stages, promotes a versioned install, and retires on rollback', async () => {
    const builder = await import('../../../../src/main/features/skills/package-builder');
    const service = await import('../../../../src/main/features/skill_evolution/service');
    const skills = await import('../../../../src/main/features/skills');
    const versions = await import('../../../../src/main/features/skills/version-store');
    const files = builder.buildSkillPackageFiles({
      skillId: 'ppt-visual-design',
      title: 'PPT visual design',
      description: 'Build a light high-design presentation deck.',
      body: '## Workflow\n\n1. Plan the narrative.\n2. Build.\n3. Verify and deliver PDF/PNG.',
      evalCases: [{ id: 'smoke', kind: 'prompt', input: 'Make a PPT', expected: 'A designed deck' }],
    });
    const created = await service.proposeSkillCreation(UID, {
      skillId: 'ppt-visual-design',
      title: 'PPT visual design',
      rationale: 'PPT task produced a reusable pipeline',
      files,
    }, { scan: async () => ({ blocked: false }) });
    expect(created.status).toBe('staged');

    const confirmed = await service.confirmSkillEvolution(UID, 'ppt-visual-design', created.proposalId,
      { userId: UID }, { rendererAcknowledgement: { acknowledgedAt: '2026-11-12T12:00:00.000Z' } });
    expect(confirmed.confirmed).toBe(true);

    const promoted = await service.promoteConfirmedSkillEvolution(
      UID, 'ppt-visual-design', created.proposalId, { acknowledgedAt: '2026-11-12T12:00:01.000Z' },
      { scan: async () => ({ blocked: false }), evalModel: async () => JSON.stringify({ passed: true }) });
    expect(promoted.promoted).toBe(true);
    expect((await versions.readSkillVersionEnvelope(UID, 'ppt-visual-design')).records[0]?.version).toBe('1');
    expect(fs.existsSync(path.join(root, UID, 'cloud', 'skills', 'ppt-visual-design', 'SKILL.md'))).toBe(true);
    expect(skills.readSkillCognitionMetaForUser(UID, 'ppt-visual-design').cognitionOwned).toBe(true);
    expect((await versions.readSkillVersionEnvelope(UID, 'ppt-visual-design')).records[0]?.version).toBe('1');

    const rolledBack = await service.rollbackSkillEvolutionForKstar(
      UID, 'ppt-visual-design', created.proposalId, 'test retirement',
    );
    expect(rolledBack.rolledBack).toBe(true);
    expect(fs.existsSync(path.join(root, UID, 'cloud', 'skills', 'ppt-visual-design'))).toBe(false);
    expect((await versions.readSkillVersionEnvelope(UID, 'ppt-visual-design')).retirement?.reason).toContain('test retirement');
  });
});
