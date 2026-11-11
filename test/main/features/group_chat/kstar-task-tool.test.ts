import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

let tmpDir: string;
let previousWorkspaceRoot: string | undefined;

beforeEach(() => {
  vi.resetModules();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-kstar-task-tool-'));
  previousWorkspaceRoot = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = tmpDir;
});

afterEach(() => {
  if (previousWorkspaceRoot === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previousWorkspaceRoot;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function buildTool(sourceMessageId: string) {
  const { buildKstarTaskTool } = await import('../../../../src/main/features/group_chat/kstar-task-tool');
  return buildKstarTaskTool({ uid: 'user-a', cid: 'cid-a', sourceMessageId });
}

describe('kstar_task finish acceptance evidence', () => {
  it('records a completed claim when finish carries acceptance evidence', async () => {
    const store = await import('../../../../src/main/features/kstar/requirement-store');
    const tool = await buildTool('msg-1');
    const opened = JSON.parse((await tool.execute({ action: 'open', goal: '写一份周报' })).content);
    expect(opened.ok).toBe(true);

    const finished = await tool.execute({
      action: 'finish',
      reason: '周报已完成',
      evidence: ['cloud/artifacts/weekly.md 已生成', '用户确认：收到'],
    });
    const payload = JSON.parse(finished.content);
    expect(payload.ok).toBe(true);
    expect(payload.acceptance).toBe('evidence_recorded');
    expect(finished.finalizeWithPrompt).toContain('KSTAR loop closed');
    expect(finished.finalizeWithPrompt).toContain('self-contained');

    const requirement = await store.readKstarRequirement('user-a', opened.requirement_id);
    expect(requirement?.status).toBe('waiting_review');
    expect(requirement?.completionEvidence).toMatchObject({
      finalStatus: 'completed',
      acceptanceEvidence: ['cloud/artifacts/weekly.md 已生成', '用户确认：收到'],
    });
  });

  it('closes unverified without a completed claim when finish has no evidence', async () => {
    const store = await import('../../../../src/main/features/kstar/requirement-store');
    const tool = await buildTool('msg-1');
    const opened = JSON.parse((await tool.execute({ action: 'open', goal: '写一份周报' })).content);

    const finished = await tool.execute({ action: 'finish', reason: '应该做完了' });
    const payload = JSON.parse(finished.content);
    expect(payload.ok).toBe(true);
    expect(payload.acceptance).toBe('unverified_pending_review');

    const requirement = await store.readKstarRequirement('user-a', opened.requirement_id);
    expect(requirement?.status).toBe('waiting_review');
    expect(requirement?.completionEvidence?.finalStatus).toBeUndefined();
    expect(requirement?.completionEvidence?.acceptanceEvidence).toEqual([]);
  });

  it('superseding an open task cancels it instead of claiming completion', async () => {
    const store = await import('../../../../src/main/features/kstar/requirement-store');
    const first = await buildTool('msg-1');
    const openedFirst = JSON.parse((await first.execute({ action: 'open', goal: '整理上周数据' })).content);

    const second = await buildTool('msg-2');
    const openedSecond = JSON.parse((await second.execute({ action: 'open', goal: '写本周周报' })).content);
    expect(openedSecond.ok).toBe(true);
    expect(openedSecond.requirement_id).not.toBe(openedFirst.requirement_id);

    const superseded = await store.readKstarRequirement('user-a', openedFirst.requirement_id);
    expect(superseded?.completionEvidence?.finalStatus).toBe('cancelled');
  });

  it('does not open a delivery round when there is no open task to finish', async () => {
    const tool = await buildTool('msg-1');
    const finished = await tool.execute({ action: 'finish', reason: '没有任务' });
    expect(finished.isError).toBe(true);
    expect(finished.finalizeWithPrompt).toBeUndefined();
  });
});