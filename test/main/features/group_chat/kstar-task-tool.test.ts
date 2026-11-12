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
    const openedResult = await tool.execute({ action: 'open', goal: '写一份周报' });
    const opened = JSON.parse(openedResult.content);
    expect(opened.ok).toBe(true);
    expect(openedResult.workPhase).toBe(true);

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
    expect(finished.workPhase).toBe(false);

    const requirement = await store.readKstarRequirement('user-a', opened.requirement_id);
    expect(requirement?.status).toBe('waiting_review');
    expect(requirement?.completionEvidence).toMatchObject({
      finalStatus: 'completed',
      acceptanceEvidence: ['cloud/artifacts/weekly.md 已生成', '用户确认：收到'],
    });
  });

  it('marks a write goal waiting_confirmation when the evidence only proves investigation', async () => {
    const store = await import('../../../../src/main/features/kstar/requirement-store');
    const tool = await buildTool('msg-1');
    const opened = JSON.parse((await tool.execute({
      action: 'open',
      goal: '删除或改写「公开演示PPT须有高设计感」这条规则',
    })).content);

    const finished = await tool.execute({
      action: 'finish',
      reason: '已定位记录，未修改，等用户确认',
      evidence: [
        '已查到记录 rule-cognition-ppt-visual-design，revision 72',
        '未产生任何资产写入：本轮未调用 create_cognition/edit_cognition',
      ],
    });
    const payload = JSON.parse(finished.content);
    expect(payload).toMatchObject({ ok: true, acceptance: 'waiting_confirmation' });
    expect(payload.note).toContain('waits for the user');
    expect(finished.finalizeWithPrompt).toContain('waiting for the user');
    expect(finished.finalizeWithPrompt).toContain('do not claim the change was made');

    const requirement = await store.readKstarRequirement('user-a', opened.requirement_id);
    expect(requirement?.status).toBe('waiting_review');
    expect(requirement?.completionEvidence?.finalStatus).toBe('waiting_confirmation');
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

  it('abandons the open task without claiming completion', async () => {
    const store = await import('../../../../src/main/features/kstar/requirement-store');
    const tool = await buildTool('msg-1');
    const opened = JSON.parse((await tool.execute({ action: 'open', goal: '整理上周数据' })).content);

    const abandoned = await tool.execute({ action: 'abandon', reason: '用户改主意，不再需要这份整理' });
    const payload = JSON.parse(abandoned.content);
    expect(payload).toMatchObject({ ok: true, action: 'abandon' });
    expect(abandoned.workPhase).toBe(false);
    expect(abandoned.finalizeWithPrompt).toContain('abandoned');
    expect(abandoned.finalizeWithPrompt).toMatch(/do not claim it was completed/i);

    const requirement = await store.readKstarRequirement('user-a', opened.requirement_id);
    expect(requirement?.status).toBe('abandoned');
    expect(requirement?.completionEvidence?.closeReason).toContain('用户改主意');
  });

  it('requires a reason to abandon', async () => {
    const tool = await buildTool('msg-1');
    await tool.execute({ action: 'open', goal: '整理上周数据' });
    const rejected = await tool.execute({ action: 'abandon' });
    expect(rejected.isError).toBe(true);
    expect(rejected.content).toContain('requires a short reason');
  });

  it('reports an already-closed task without claiming this call closed it', async () => {
    const tool = await buildTool('msg-1');
    const finished = await tool.execute({ action: 'finish', reason: '没有任务' });
    expect(finished.isError).toBe(false);
    expect(finished.workPhase).toBe(false);
    expect(JSON.parse(finished.content)).toMatchObject({ ok: true, action: 'finish', already_closed: true });
    expect(finished.finalizeWithPrompt).toContain('already closed');
    expect(finished.finalizeWithPrompt).toContain('did not close it');
  });

  it('starts in the work phase when a task is already open', async () => {
    const { buildKstarTaskTool } = await import('../../../../src/main/features/group_chat/kstar-task-tool');
    const tool = buildKstarTaskTool({ uid: 'user-a', cid: 'cid-a', taskOpen: true });
    expect(tool.workPhase).toBe(true);
  });

  it('retries a failed finish and reports the task as still open', async () => {
    const control = await import('../../../../src/main/features/kstar/control-service');
    const openTool = await buildTool('msg-1');
    const opened = JSON.parse((await openTool.execute({ action: 'open', goal: '写一份周报' })).content);
    expect(opened.ok).toBe(true);

    let finishCalls = 0;
    const { buildKstarTaskTool } = await import('../../../../src/main/features/group_chat/kstar-task-tool');
    const tool = buildKstarTaskTool({
      uid: 'user-a', cid: 'cid-a', sourceMessageId: 'msg-2',
      executeControl: async (ctx, raw) => {
        if ((raw as { operation?: string }).operation === 'finish') {
          finishCalls += 1;
          return { ok: false, code: 'kstar_persistence_failed' as const, message: 'disk full' };
        }
        return control.executeKstarControl(ctx, raw);
      },
    });

    const finished = await tool.execute({ action: 'finish', reason: '完成' });
    expect(finishCalls).toBe(2);
    expect(finished.isError).toBe(false);
    expect(finished.workPhase).toBe(false);
    expect(JSON.parse(finished.content)).toMatchObject({ ok: false, code: 'finish_failed', task_state: 'open' });
    expect(finished.finalizeWithPrompt).toContain('still open');
    expect(finished.finalizeWithPrompt).toContain('Do not claim it is closed');
  });
});