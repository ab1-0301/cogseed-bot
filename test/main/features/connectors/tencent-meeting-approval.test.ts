import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
const requireCjs = createRequire(import.meta.url);
const gate = vi.hoisted(() => ({ request: vi.fn(), record: vi.fn() }));
vi.mock('../../../../src/main/features/action_approval', () => ({
  requestActionApproval: gate.request, recordActionApprovalExecution: gate.record,
}));
vi.mock('../../../../src/main/features/config', () => ({ getLanguageForUser: () => 'zh' }));
import { callApprovedTencentMeetingChange } from '../../../../src/main/features/connectors/tencent-meeting-approval';

const adapter = requireCjs('../../../../bin/tencent-meeting-mcp-server.cjs');
const execute = vi.fn();
const connection = {
  callTool: vi.fn(async (name: string, args: Record<string, unknown>) => ({
    content: [{ type: 'text', text: JSON.stringify(await adapter.callTool(name, args)) }],
  })),
};
beforeEach(() => {
  vi.clearAllMocks();
  gate.record.mockResolvedValue({ handled: true });
  execute.mockResolvedValue({ data: { meeting_id: '123' } });
  adapter._setExecForTest(execute);
});
afterEach(() => adapter._setExecForTest(null));

describe('Tencent Meeting human approval boundary', () => {
  it('waits for a human, shows the exact proposal and executes once', async () => {
    let answer!: (value: unknown) => void;
    gate.request.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    const args = { subject: '项目评审', start: '2026-10-10T10:00+08:00', end: '2026-10-10T11:00+08:00' };
    const pending = callApprovedTencentMeetingChange('user', connection, 'create_meeting', args);
    await vi.waitFor(() => expect(gate.request).toHaveBeenCalledOnce());
    expect(execute).not.toHaveBeenCalled();
    const request = gate.request.mock.calls[0][0];
    expect(request.target).toContain('项目评审');
    expect(request.target).toContain(args.start);
    expect(request.auditTarget).not.toContain('项目评审');
    args.subject = 'changed while waiting';
    answer({ approved: true, requestId: 'approval-1' });
    await pending;
    expect(execute).toHaveBeenCalledOnce();
    expect(execute.mock.calls[0][0]).toContain('--subject=项目评审');
    expect(gate.record.mock.calls.map(([input]) => input.phase)).toEqual(['started', 'succeeded']);
    expect(connection.callTool.mock.calls.at(-1)?.[0]).toBe('discard_meeting_change');
  });

  it.each(['E_ACTION_APPROVAL_DENIED', 'E_ACTION_APPROVAL_EXPIRED', 'E_ACTION_APPROVAL_UNAVAILABLE', 'E_ACTION_APPROVAL_CANCELLED'])('never writes after %s', async (code) => {
    gate.request.mockResolvedValue({ approved: false, code });
    await expect(callApprovedTencentMeetingChange('user', connection, 'cancel_meeting', { meeting_id: '123' })).rejects.toThrow(code);
    expect(execute).not.toHaveBeenCalled();
    expect(connection.callTool.mock.calls.map(([name]) => name)).toEqual(['prepare_meeting_change', 'discard_meeting_change']);
  });

  it('does not execute an approval that is no longer active', async () => {
    gate.request.mockResolvedValue({ approved: true, requestId: 'expired' });
    gate.record.mockResolvedValue({ handled: false });
    await expect(callApprovedTencentMeetingChange('user', connection, 'update_meeting', { meeting_id: '123', subject: 'New name' })).rejects.toThrow('NOT_ACTIVE');
    expect(execute).not.toHaveBeenCalled();
  });

  it('honours a task abort even if an approval arrives concurrently', async () => {
    const abort = new AbortController();
    gate.request.mockImplementation(async () => { abort.abort(); return { approved: true, requestId: 'late' }; });
    await expect(callApprovedTencentMeetingChange('user', connection, 'cancel_meeting', { meeting_id: '123' }, abort.signal)).rejects.toThrow('CANCELLED');
    expect(execute).not.toHaveBeenCalled();
  });

  it('does not retry a meeting write after an uncertain transport failure', async () => {
    gate.request.mockResolvedValue({ approved: true, requestId: 'approval-2' });
    execute.mockRejectedValue(new Error('response lost'));
    await expect(callApprovedTencentMeetingChange('user', connection, 'cancel_meeting', { meeting_id: '123' })).rejects.toThrow('response lost');
    expect(execute).toHaveBeenCalledOnce();
    expect(gate.record.mock.calls.map(([input]) => input.phase)).toEqual(['started', 'failed']);
  });
});

describe('recording-permission application shares the same human boundary', () => {
  const RECORD_ID = '7001';
  const APPLIED = {
    unique_id: 'apply-42',
    status: 1,
    message: '待审批',
    approval_url: 'https://meeting.tencent.com/approve/apply-42',
    share_text: '请批准我对「项目评审」的录制查看申请',
  };

  it('shows the meeting and its owner, and submits only after the human agrees', async () => {
    let answer!: (value: unknown) => void;
    gate.request.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    execute.mockImplementation(async (args: string[]) => {
      if (args[1] === 'permission-apply-prepare') {
        return {
          preview: {
            meeting_record_id: RECORD_ID,
            approval_name: '录制查看申请',
            subject: '项目评审',
            file_owner: '樊中扬',
            apply_note: '用于整理会议纪要',
            applicant: '张浩',
          },
          expires_in: 600,
        };
      }
      return APPLIED;
    });

    const pending = callApprovedTencentMeetingChange('user', connection, 'apply_record_permission', { meeting_record_id: RECORD_ID });
    await vi.waitFor(() => expect(gate.request).toHaveBeenCalledOnce());
    // Nothing may reach the CLI's commit command while the human is still deciding.
    expect(execute.mock.calls.some(([args]) => args[1] === 'permission-apply-commit')).toBe(false);

    const request = gate.request.mock.calls[0][0];
    // Approving blind is the failure this gate exists to prevent: the dialog must name the meeting
    // and the person who has to approve it.
    expect(request.target).toContain('项目评审');
    expect(request.target).toContain('樊中扬');
    expect(request.target).toContain('用于整理会议纪要');
    expect(request.auditTarget).toBe('tencent-meeting/apply_record_permission');

    answer({ approved: true, requestId: 'approval-apply' });
    const result = await pending;
    const commit = execute.mock.calls.find(([args]) => args[1] === 'permission-apply-commit');
    expect(commit?.[0]).toEqual(['record', 'permission-apply-commit', `--meeting-record-id=${RECORD_ID}`]);
    // The link is the provider's own and must survive to the caller unmodified.
    expect(JSON.stringify(result)).toContain('https://meeting.tencent.com/approve/apply-42');
    expect(gate.record.mock.calls.map(([input]) => input.phase)).toEqual(['started', 'succeeded']);
  });

  it('never submits when the human declines', async () => {
    gate.request.mockResolvedValue({ approved: false, code: 'E_ACTION_APPROVAL_DENIED' });
    execute.mockResolvedValue({ preview: { subject: '项目评审', file_owner: '樊中扬' } });
    await expect(
      callApprovedTencentMeetingChange('user', connection, 'apply_record_permission', { meeting_record_id: RECORD_ID }),
    ).rejects.toThrow('E_ACTION_APPROVAL_DENIED');
    expect(execute.mock.calls.some(([args]) => args[1] === 'permission-apply-commit')).toBe(false);
    expect(gate.record).not.toHaveBeenCalled();
  });

  it('still names the record when the CLI preview is unavailable', async () => {
    gate.request.mockResolvedValue({ approved: false, code: 'E_ACTION_APPROVAL_DENIED' });
    execute.mockRejectedValue(new Error('preview endpoint unavailable'));
    await expect(
      callApprovedTencentMeetingChange('user', connection, 'apply_record_permission', { meeting_record_id: RECORD_ID }),
    ).rejects.toThrow('E_ACTION_APPROVAL_DENIED');
    // A missing preview must degrade to an identifier-bearing dialog, never to an empty one.
    const request = gate.request.mock.calls[0][0];
    expect(request.target).toContain(RECORD_ID);
    // The real label, not a leaked i18n key.
    expect(request.target).toContain('会议录制 ID');
    expect(request.target).not.toContain('connectors.tencent.approval.');
    expect(request.target).toContain('预览不可用');
  });

  it('does not replay an application whose approval is no longer active', async () => {
    gate.request.mockResolvedValue({ approved: true, requestId: 'stale' });
    gate.record.mockResolvedValue({ handled: false });
    execute.mockResolvedValue({ preview: { subject: '项目评审', file_owner: '樊中扬' } });
    await expect(
      callApprovedTencentMeetingChange('user', connection, 'apply_record_permission', { meeting_record_id: RECORD_ID }),
    ).rejects.toThrow('NOT_ACTIVE');
    expect(execute.mock.calls.some(([args]) => args[1] === 'permission-apply-commit')).toBe(false);
  });

  it('does not submit a second application for the same record', async () => {
    gate.request.mockResolvedValue({ approved: true, requestId: 'approval-once' });
    execute.mockImplementation(async (args: string[]) =>
      args[1] === 'permission-apply-prepare' ? { preview: { subject: '项目评审', file_owner: '樊中扬' } } : APPLIED);
    await callApprovedTencentMeetingChange('user', connection, 'apply_record_permission', { meeting_record_id: RECORD_ID });
    expect(execute.mock.calls.filter(([args]) => args[1] === 'permission-apply-commit')).toHaveLength(1);
    // The single-use receipt is consumed on commit, so replaying it cannot reach the CLI again.
    const token = connection.callTool.mock.calls.find(([name]) => name === 'commit_meeting_change')?.[1]?.token;
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    await expect(adapter.callTool('commit_meeting_change', { token })).rejects.toThrow(/expired or already used/);
  });

  it('rejects a record id that is not a numeric id from a meeting query', async () => {
    await expect(
      callApprovedTencentMeetingChange('user', connection, 'apply_record_permission', { meeting_record_id: 'not-an-id' }),
    ).rejects.toThrow(/meeting_record_id must be a numeric string/);
    expect(gate.request).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });
});
