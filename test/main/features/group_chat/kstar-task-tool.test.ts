import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

let tmpDir: string;
let previousWorkspaceRoot: string | undefined;

beforeEach(async () => {
  vi.resetModules();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-kstar-task-tool-'));
  previousWorkspaceRoot = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = tmpDir;
  const { conversationLayout } = await import('../../../../src/main/util/project-layout');
  const file = conversationLayout('user-a', 'cid-a').messageFile;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const sourceMessageIds = [
    'msg-1', 'msg-2', 'msg-check-missing', 'msg-check-partial',
    'msg-check-met', 'msg-check-not-met', 'msg-check-unknown',
  ];
  fs.writeFileSync(file, sourceMessageIds.map(id => JSON.stringify({
    id, ts: '2026-11-13T00:00:00Z', from: 'user', to: ['commander'], text: `用户请求 ${id}`,
  })).join('\n') + '\n');
});

afterEach(() => {
  if (previousWorkspaceRoot === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previousWorkspaceRoot;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function buildTool(sourceMessageId: string) {
  const { buildKstarTaskTool } = await import('../../../../src/main/features/group_chat/kstar-task-tool');
  return buildKstarTaskTool({ uid: 'user-a', cid: 'cid-a', actorId: 'commander', turnId: 'task-turn', sourceMessageId });
}

async function buildToolWithRun(sourceMessageId: string, runId: string) {
  const { buildKstarTaskTool } = await import('../../../../src/main/features/group_chat/kstar-task-tool');
  return buildKstarTaskTool({
    uid: 'user-a', cid: 'cid-a', actorId: 'commander', turnId: `task-turn-${runId}`,
    sourceMessageId, runId,
  });
}

async function freezeForecast(runId: string, acceptanceSignals: string[]) {
  const { appendActionSnapshots } = await import('../../../../src/main/features/kstar/action-snapshot');
  const { groupRunSessionId } = await import('../../../../src/main/features/kstar/episode-builder');
  await appendActionSnapshots('user-a', {
    runtimeSessionId: groupRunSessionId(runId), requestId: `cid-a:${runId}`, turnId: `task-turn-${runId}`,
  }, {
    schemaVersion: 1,
    actions: [{
      sequence: 0, action: '交付周报', expectedTools: ['write_file'], expectedActors: [],
      expectedResult: '周报文件已生成', acceptanceSignals,
    }],
    knowledge: { basis: 'not_applicable', refs: [] },
  });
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
      uid: 'user-a', cid: 'cid-a', actorId: 'commander', turnId: 'task-turn', sourceMessageId: 'msg-2',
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
describe('kstar_task closing calibration', () => {
  it('rejects finish without a forecast check when a forecast was frozen', async () => {
    const runId = 'run-check-missing';
    await freezeForecast(runId, ['周报文件存在', '用户确认收到']);
    const tool = await buildToolWithRun('msg-check-missing', runId);
    await tool.execute({ action: 'open', goal: '写一份周报' });
    const rejected = await tool.execute({ action: 'finish', reason: '写完了', evidence: ['artifact: cloud/artifacts/weekly.md'] });
    expect(rejected.isError).toBe(true);
    expect(rejected.content).toContain('forecast_check');
    expect(rejected.content).toContain('周报文件存在');
    expect(rejected.content).toContain('用户确认收到');
    const store = await import('../../../../src/main/features/kstar/requirement-store');
    const state = await store.readConversationTaskState('user-a', 'cid-a');
    const requirement = state?.currentRequirementId ? await store.readKstarRequirement('user-a', state.currentRequirementId) : null;
    expect(requirement?.status).toBe('open');
  });

  it('rejects a forecast check that misses or invents a signal', async () => {
    const runId = 'run-check-partial';
    await freezeForecast(runId, ['周报文件存在', '用户确认收到']);
    const tool = await buildToolWithRun('msg-check-partial', runId);
    await tool.execute({ action: 'open', goal: '写一份周报' });
    const missing = await tool.execute({ action: 'finish', reason: '写完了', evidence: ['artifact: weekly.md'],
      forecast_check: [{ signal: '周报文件存在', verdict: 'met' }] });
    expect(missing.isError).toBe(true);
    expect(missing.content).toContain('用户确认收到');
    const invented = await tool.execute({ action: 'finish', reason: '写完了', evidence: ['artifact: weekly.md'],
      forecast_check: [{ signal: '周报文件存在', verdict: 'met' }, { signal: '用户确认收到', verdict: 'met' }, { signal: '不存在的信号', verdict: 'met' }] });
    expect(invented.isError).toBe(true);
  });

  it('records met verdicts and artifact/reply_excerpt evidence kinds', async () => {
    const runId = 'run-check-met';
    await freezeForecast(runId, ['周报文件存在', '用户确认收到']);
    const tool = await buildToolWithRun('msg-check-met', runId);
    const opened = JSON.parse((await tool.execute({ action: 'open', goal: '写一份周报' })).content);
    const finished = await tool.execute({ action: 'finish', reason: '写完了',
      evidence: ['artifact: cloud/artifacts/weekly.md', 'reply_excerpt: 「本周进展」周报已按三段写']
        .concat(['用户确认收到']),
      forecast_check: [
        { signal: '周报文件存在', verdict: 'met', evidence: 'cloud/artifacts/weekly.md' },
        { signal: '用户确认收到', verdict: 'met', evidence: '用户回复：收到' },
      ] });
    const payload = JSON.parse(finished.content);
    expect(payload).toMatchObject({ ok: true, acceptance: 'evidence_recorded', forecast_check: { verdict: 'met' } });
    const store = await import('../../../../src/main/features/kstar/requirement-store');
    const requirement = await store.readKstarRequirement('user-a', opened.requirement_id);
    expect(requirement?.completionEvidence?.forecastCheck).toMatchObject({
      verdict: 'met',
      items: [
        { signal: '周报文件存在', verdict: 'met' },
        { signal: '用户确认收到', verdict: 'met' },
      ],
    });
    expect(requirement?.completionEvidence?.evidenceItems).toEqual(expect.arrayContaining([
      { kind: 'artifact', text: 'cloud/artifacts/weekly.md' },
      { kind: 'reply_excerpt', text: '「本周进展」周报已按三段写' },
    ]));
    expect(finished.finalizeWithPrompt).toMatch(/forecast/i);
  });

  it('does not claim completed when the model marks a forecast signal not met', async () => {
    const runId = 'run-check-not-met';
    await freezeForecast(runId, ['周报文件存在', '用户确认收到']);
    const tool = await buildToolWithRun('msg-check-not-met', runId);
    const opened = JSON.parse((await tool.execute({ action: 'open', goal: '写一份周报' })).content);
    const finished = await tool.execute({ action: 'finish', reason: '文件已写，用户尚未回复',
      evidence: ['artifact: cloud/artifacts/weekly.md'],
      forecast_check: [
        { signal: '周报文件存在', verdict: 'met', evidence: 'cloud/artifacts/weekly.md' },
        { signal: '用户确认收到', verdict: 'not_met', evidence: '用户还没有回复' },
      ] });
    const payload = JSON.parse(finished.content);
    expect(payload).toMatchObject({ ok: true, acceptance: 'waiting_confirmation', forecast_check: { verdict: 'not_met' } });
    expect(finished.finalizeWithPrompt).toMatch(/not met/i);
    const store = await import('../../../../src/main/features/kstar/requirement-store');
    const requirement = await store.readKstarRequirement('user-a', opened.requirement_id);
    expect(requirement?.completionEvidence).toMatchObject({ finalStatus: 'waiting_confirmation', forecastCheck: { verdict: 'not_met' } });
  });

  it('treats an all-unknown forecast check as unverified rather than complete', async () => {
    const runId = 'run-check-unknown';
    await freezeForecast(runId, ['周报文件存在']);
    const tool = await buildToolWithRun('msg-check-unknown', runId);
    const opened = JSON.parse((await tool.execute({ action: 'open', goal: '写一份周报' })).content);
    const finished = await tool.execute({ action: 'finish', reason: '写了但无法核对',
      evidence: ['artifact: cloud/artifacts/weekly.md'],
      forecast_check: [{ signal: '周报文件存在', verdict: 'unknown' }] });
    const payload = JSON.parse(finished.content);
    expect(payload).toMatchObject({ ok: true, acceptance: 'waiting_confirmation', forecast_check: { verdict: 'unknown' } });
    expect(finished.finalizeWithPrompt).toMatch(/unverified|unknown/i);
    const store = await import('../../../../src/main/features/kstar/requirement-store');
    const requirement = await store.readKstarRequirement('user-a', opened.requirement_id);
    expect(requirement?.completionEvidence?.finalStatus).toBe('waiting_confirmation');
  });
});
