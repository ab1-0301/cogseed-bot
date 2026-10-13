/** Tencent mutations always require one human decision, including in auto-approve sessions.
 * The adapter retains immutable argv behind a random, single-use token. Neither the token
 * nor the host-only prepare/commit/discard actions are exposed to model callers.
 */
import * as crypto from 'node:crypto';
import { requestActionApproval, recordActionApprovalExecution } from '../action_approval';
import { getLanguageForUser } from '../config';
import { t } from '../../i18n';

const { WRITE_NAMES, INTERNAL_NAMES, normalizeAction } = require('../../../../bin/tencent-meeting-actions.cjs');
export const isTencentMeetingWrite = (name: string): boolean => WRITE_NAMES.has(name);
export const isTencentMeetingInternal = (name: string): boolean => INTERNAL_NAMES.has(name);

interface Connection {
  callTool(name: string, args: Record<string, unknown>, opts?: { signal?: AbortSignal }): Promise<unknown>;
}

/** Readable preview of a recording-permission application, as returned by the adapter's
 *  `prepare_meeting_change` when the action is `apply_record_permission`. Every field is
 *  display-only: the receipt that actually executes was frozen from `args` beforehand. */
interface RecordPermissionPreview {
  meeting_record_id?: string;
  approval_name?: string;
  subject?: string;
  file_owner?: string;
  apply_note?: string;
  applicant?: string;
  expires_in?: unknown;
  unavailable?: string;
}

function unwrap(raw: unknown): { token?: string; preview?: RecordPermissionPreview } {
  const result = raw as { isError?: boolean; content?: Array<{ type: string; text?: string }> };
  const text = result.content?.filter((item) => item.type === 'text').map((item) => item.text || '').join('\n') || '';
  if (result.isError) throw new Error(text || 'Meeting preparation failed');
  return JSON.parse(text);
}

/** Subject line for the approval dialog. The generic `key: value` summary is right for meeting
 *  mutations, but a permission application is about a specific meeting owned by a specific person,
 *  and approving it blind is exactly the failure this gate exists to prevent. */
function _permissionApprovalTarget(
  label: (key: string) => string,
  args: Record<string, unknown>,
  preview: RecordPermissionPreview | undefined,
): string {
  const lines = [label('apply_record_permission')];
  if (preview?.subject) lines.push(`${label('subject')}: ${preview.subject}`);
  if (preview?.file_owner) lines.push(`${label('file_owner')}: ${preview.file_owner}`);
  if (preview?.approval_name) lines.push(`${label('approval_name')}: ${preview.approval_name}`);
  if (preview?.apply_note) lines.push(`${label('apply_note')}: ${preview.apply_note}`);
  if (preview?.applicant) lines.push(`${label('applicant')}: ${preview.applicant}`);
  // Fall back to the identifiers we do have rather than showing an empty dialog.
  if (!preview?.subject) {
    for (const [key, value] of Object.entries(args)) lines.push(`${label(key)}: ${value}`);
  }
  if (preview?.unavailable) lines.push(`${label('preview_unavailable')}: ${preview.unavailable}`);
  return lines.join('\n');
}

export async function callApprovedTencentMeetingChange(
  userId: string, connection: Connection, name: string, input: Record<string, unknown>, signal?: AbortSignal,
): Promise<unknown> {
  const { args } = normalizeAction(name, input);
  if (signal?.aborted) throw new Error('E_ACTION_APPROVAL_CANCELLED');
  const prepared = unwrap(await connection.callTool('prepare_meeting_change', { tool_name: name, arguments: args }, { signal }));
  if (!prepared.token || !/^[a-f0-9]{64}$/.test(prepared.token)) throw new Error('Invalid meeting preparation receipt');
  const request = crypto.randomUUID();
  const context = { userId, runtimeSessionId: 'connector-tencent-meeting', runtimeRequestId: request };
  const record = async (requestId: string, phase: 'started' | 'succeeded' | 'failed') => {
    return recordActionApprovalExecution({ ...context, requestId, phase });
  };
  let approvalId: string | undefined;
  try {
    const lang = getLanguageForUser(userId);
    const label = (key: string) => t(`connectors.tencent.approval.${key}`, undefined, lang);
    const summary = Object.entries(args).map(([key, value]) => `${label(key)}: ${value}`).join('\n');
    const isPermissionApply = name === 'apply_record_permission';
    const intent = {
      ...context, actor: 'Tencent Meeting', action: 'connector_call',
      target: isPermissionApply
        ? _permissionApprovalTarget(label, args, prepared.preview)
        : `${label(name)}\n${summary}`,
      scope: label(isPermissionApply ? 'apply_scope' : name === 'cancel_meeting' ? 'cancel_scope' : 'scope'),
      auditTarget: `tencent-meeting/${name}`, auditScope: `fields: ${Object.keys(args).sort().join(',')}`,
      risk: name === 'cancel_meeting' ? 'critical' : 'high', reasons: ['meeting_change'],
      fingerprint: crypto.createHash('sha256').update(JSON.stringify({ name, args })).digest('hex'), signal,
    } as const;
    const approval = await requestActionApproval({ ...intent, reasons: ['meeting_change'] });
    if ('code' in approval) throw new Error(approval.code);
    approvalId = approval.requestId;
    if (signal?.aborted) throw new Error('E_ACTION_APPROVAL_CANCELLED');
    const started = await record(approvalId, 'started');
    if (!started.handled) throw new Error('E_ACTION_APPROVAL_NOT_ACTIVE');
    const result = await connection.callTool('commit_meeting_change', { token: prepared.token }, { signal });
    await record(approvalId, (result as { isError?: boolean })?.isError ? 'failed' : 'succeeded');
    // Returned verbatim: for a permission application this carries `unique_id`, `status`,
    // `approval_url` and `share_text`. The link is only ever the provider's own — it is never
    // synthesised here, so a caller cannot be sent to a URL this code invented.
    return result;
  } catch (error) {
    if (approvalId) await record(approvalId, 'failed');
    throw error;
  } finally {
    // No user data or confirmation receipt survives cancellation, failure, or completion.
    try { await connection.callTool('discard_meeting_change', { token: prepared.token }); } catch { /* closed connection */ }
  }
}
