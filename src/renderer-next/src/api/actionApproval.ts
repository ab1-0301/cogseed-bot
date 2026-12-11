import type { z } from 'zod';
import { actionApprovalRespondContract } from '../../../shared/personal-bot-actions-contract';
import { invokeContract } from './bridge';

export type ApprovalDecision = 'approve' | 'deny';
export type ApprovalResponse = z.output<typeof actionApprovalRespondContract.result>;

export async function respondActionApproval(requestId: string, decision: ApprovalDecision): Promise<ApprovalResponse> {
  return invokeContract(actionApprovalRespondContract, { request_id: requestId, decision });
}
