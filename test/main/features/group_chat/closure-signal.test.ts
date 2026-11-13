import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

let tmpDir: string;
let prev: string | undefined;
beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'closure-signal-'));
  prev = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = tmpDir;
});
afterEach(() => {
  if (prev === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = prev;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('kstar_task supersede (user moved to a new request)', () => {
  it('open finishes the old open task and opens a fresh governed one', async () => {
    const store = await import('../../../../src/main/features/kstar/requirement-store');
    const task = store.createKstarTaskRecord('closure-user', { conversationId: 'cid-judge', title: 'Report task' });
    const requirement = store.createKstarRequirementRecord('closure-user', {
      taskId: task.id, conversationId: 'cid-judge', userMessageIds: ['m1'],
      title: 'Report task', goalText: '写一份架构报告',
    });
    task.requirementIds = [requirement.id];
    task.currentRequirementId = requirement.id;
    await store.replaceKstarTask('closure-user', task);
    await store.replaceKstarRequirement('closure-user', requirement);
    await store.writeConversationTaskState('closure-user', {
      ...store.createInitialConversationTaskState('closure-user', 'cid-judge'),
      currentTaskId: task.id,
      currentRequirementId: requirement.id,
    });

    const { buildKstarTaskTool } = await import('../../../../src/main/features/group_chat/kstar-task-tool');
    const tool = buildKstarTaskTool({
      uid: 'closure-user',
      cid: 'cid-judge',
      sourceMessageId: 'm2',
      sourceMessageText: '帮我写个 Python 脚本处理 CSV',
    });
    const result = await tool.execute({ action: 'open', goal: '写个 Python 脚本处理 CSV' });
    const payload = JSON.parse(String((result as { content: string }).content));
    expect(payload.ok).toBe(true);
    expect(payload.task_id).toMatch(/^kst-/);
    expect(payload.requirement_id).not.toBe(requirement.id);

    // 旧任务经 finish 关闭（取代语义），新需求成为当前态。
    const old = await store.readKstarRequirement('closure-user', requirement.id);
    expect(old?.status).not.toBe('open');
    const state = await store.readConversationTaskState('closure-user', 'cid-judge');
    expect(state?.currentRequirementId).toBe(payload.requirement_id);
    expect(state?.routingDecisions?.some(
      (decision) => decision.kind === 'model_tool_open' && decision.sourceMessageId === 'm2',
    )).toBe(true);
  });

  it('finish without an open task is a visible error, and a closing-intent message never opens', async () => {
    const { buildKstarTaskTool } = await import('../../../../src/main/features/group_chat/kstar-task-tool');
    const store = await import('../../../../src/main/features/kstar/requirement-store');
    const tool = buildKstarTaskTool({ uid: 'closure-user', cid: 'cid-fresh', sourceMessageId: 'm1' });

    const finish = await tool.execute({ action: 'finish', reason: '完成' });
    const finishContent = JSON.parse(String((finish as { content: string }).content));
    expect((finish as { isError?: boolean }).isError).not.toBe(true);
    expect(finishContent).toMatchObject({ ok: true, action: 'finish', already_closed: true });
    expect(finishContent.note).toContain('No open tracked task');

    // 结束语消息已被确定性层记为 closing_intent：工具必须拒绝从中开新任务。
    await store.recordKstarRoutingDecision('closure-user', 'cid-fresh', {
      at: new Date().toISOString(), kind: 'closing_intent', isTask: true,
      continuation: true, reason: 'closing intent', sourceMessageId: 'm1',
    });
    const open = await tool.execute({ action: 'open', goal: '新任务' });
    expect((open as { isError?: boolean }).isError).toBe(true);
    expect(String((open as { content: string }).content)).toContain('closing intent');
  });
});
