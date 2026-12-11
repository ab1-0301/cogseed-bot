import { beforeEach, describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({
  installed: true,
  enabled: true,
  role: 'student',
  personId: 'student-1',
  generation: 1,
  run: vi.fn(),
}));

vi.mock('../../../src/main/model/core-agent/session-store', () => ({
  captureSessionAccountGuard: () => {
    const generation = fixture.generation;
    return () => { if (generation !== fixture.generation) throw new Error('account changed'); };
  },
}));
vi.mock('../../../src/main/features/packages', () => ({
  readPackagesRegistry: () => ({
    packages: fixture.installed ? [{ name: 'eduseed-course-client', enabled: fixture.enabled }] : [],
  }),
}));
vi.mock('../../../src/main/features/plugin_ui', () => ({
  readPluginRuntimeConfig: () => ({ course_id: 'synthetic-course' }),
  invokePluginRuntime: fixture.run,
}));
vi.mock('../../../src/main/features/plugin_oauth_flow', () => ({
  getPluginAuthStatus: () => ({
    state: fixture.role ? 'C' : 'A', method: fixture.role ? 'oauth' : 'none', authorized: Boolean(fixture.role),
    role: fixture.role, personId: fixture.personId, serverUrl: 'https://edu.example.test/edu', hubSignedIn: true,
  }),
}));

import { readEduSeedBot, runEduSeedBot, prepareEduSeedWrite, confirmEduSeedWrite } from '../../../src/main/features/eduseed_bot';

const uid = 'test-eduseed-account';
const submission = {
  action: 'submit-project', challengeId: 'challenge-1', githubRepoUrl: 'https://github.com/student/fixture',
  projectTitle: 'A verification project', aarText: 'Verified fixture files.', selfEvaluationText: 'Complete.',
} as const;

beforeEach(() => {
  fixture.installed = true;
  fixture.enabled = true;
  fixture.role = 'student';
  fixture.personId = 'student-1';
  fixture.generation++;
  fixture.run.mockReset().mockResolvedValue({ ok: true, result: { ok: true, submissionId: 'submission-1' } });
});

describe('EduSeed BOT command boundary', () => {
  it('requires OAuth authorization for course reads', async () => {
    fixture.role = '';
    expect(readEduSeedBot(uid)).toMatchObject({ state: 'A', role: null });
    await expect(runEduSeedBot(uid, { action: 'list-challenges' })).rejects.toThrow();
    expect(fixture.run).not.toHaveBeenCalled();
  });

  it('routes a student challenge read only to the bundled client and strips unrelated output fields', async () => {
    fixture.run.mockResolvedValue({ ok: true, result: {
      ok: true, unrelated: 'remove', challenges: [{ challenge_id: 'challenge-1', title: 'Proof exercise', private_field: 'remove' }],
    } });
    expect(await runEduSeedBot(uid, { action: 'list-challenges' })).toEqual({
      action: 'list-challenges', challenges: [{ challenge_id: 'challenge-1', title: 'Proof exercise' }],
    });
    expect(fixture.run).toHaveBeenCalledWith(uid, 'eduseed-course-client', 'runtime', {
      skill: 'eduseed-student-submit', command: 'list-challenges', args: {},
    }, expect.anything());
    await expect(runEduSeedBot(uid, { action: 'list-challenges', name: 'other-package' })).rejects.toThrow();
  });

  it('binds the student write to the exact preview and consumes confirmation once', async () => {
    const prepared = prepareEduSeedWrite(uid, submission);
    expect(prepared).toMatchObject({ action: 'submit-project', input: { challengeId: 'challenge-1', isPublic: false } });
    expect(fixture.run).not.toHaveBeenCalled();
    await expect(confirmEduSeedWrite('different-user', prepared.token)).rejects.toThrow();
    expect(await confirmEduSeedWrite(uid, prepared.token)).toEqual({ action: 'submit-project', submissionId: 'submission-1' });
    await expect(confirmEduSeedWrite(uid, prepared.token)).rejects.toThrow();
    expect(fixture.run).toHaveBeenCalledTimes(1);
  });

  it('rejects teacher-only actions for a student and invalidates pending writes on role or account changes', async () => {
    await expect(runEduSeedBot(uid, { action: 'get-dashboard' })).rejects.toThrow();
    const first = prepareEduSeedWrite(uid, submission);
    fixture.role = 'teacher';
    await expect(confirmEduSeedWrite(uid, first.token)).rejects.toThrow();
    fixture.role = 'student';
    const second = prepareEduSeedWrite(uid, submission);
    fixture.generation++;
    await expect(confirmEduSeedWrite(uid, second.token)).rejects.toThrow();
    expect(fixture.run).not.toHaveBeenCalled();
  });
});
