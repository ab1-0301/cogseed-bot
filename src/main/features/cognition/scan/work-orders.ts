import { createHash } from 'node:crypto';

import type { CognitionAssetSnapshotEntry } from './snapshot';
import type {
  CognitionAssetRef,
  CognitionProposal,
  CognitionScanEvidence,
  CognitionWorkOrder,
} from './types';

export interface CognitionConversationInput {
  id: string;
  title: string;
  messages: string[];
}

export interface BuildCognitionWorkOrdersInput {
  userId: string;
  runId: string;
  at: string;
  assets: CognitionAssetSnapshotEntry[];
  conversations: CognitionConversationInput[];
  previousProposals: CognitionProposal[];
}

export interface CognitionWorkOrderPlan {
  workOrders: CognitionWorkOrder[];
  /** Only proposals created by this run; already open proposals are reused. */
  proposals: CognitionProposal[];
}

function digest(parts: readonly string[]): string {
  return createHash('sha256').update(parts.join('\u0000')).digest('hex');
}

function emptyEvidence(): CognitionScanEvidence {
  return { conversationIds: [], reviewIds: [], usageReceiptIds: [], structuralIssueKeys: [] };
}

function assetKey(asset: CognitionAssetRef): string {
  return `${asset.kind}:${asset.id}`;
}

function workOrderId(runId: string, asset: CognitionAssetRef | null, conversationId?: string): string {
  return `cwo-${digest([runId, asset ? assetKey(asset) : 'new', conversationId || '']).slice(0, 16)}`;
}

function proposalId(userId: string, action: string, asset: CognitionAssetRef, target: CognitionAssetRef): string {
  return `csp-${digest([userId, action, assetKey(asset), assetKey(target)]).slice(0, 20)}`;
}

/**
 * Build one work order per in-use asset. Conversation signals never create a
 * second work order for the same asset; unmatched conversation material becomes
 * a separate new-item work order that is explicitly marked as awaiting semantic
 * extraction. This slice deliberately produces no free-form adjustments.
 */
export function buildCognitionWorkOrders(input: BuildCognitionWorkOrdersInput): CognitionWorkOrderPlan {
  const orders = new Map<string, CognitionWorkOrder>();
  const previous = new Map(input.previousProposals.map((proposal) => [proposal.id, proposal]));
  const proposals: CognitionProposal[] = [];
  for (const entry of input.assets) {
    orders.set(assetKey(entry.ref), {
      id: workOrderId(input.runId, entry.ref),
      asset: entry.ref,
      conclusion: 'no_change',
      reason: 'no_adjustment_signal',
      evidence: {
        conversationIds: [],
        reviewIds: [...entry.reviewIds],
        usageReceiptIds: [...entry.usageReceiptIds],
        structuralIssueKeys: [...entry.structuralIssueKeys],
      },
      at: input.at,
    });
  }

  const firstByDuplicate = new Map<string, CognitionAssetSnapshotEntry>();
  for (const entry of input.assets) {
    if (!entry.duplicateKey) continue;
    const first = firstByDuplicate.get(entry.duplicateKey);
    if (!first) { firstByDuplicate.set(entry.duplicateKey, entry); continue; }
    const order = orders.get(assetKey(entry.ref));
    if (!order) continue;
    const action = entry.duplicateMode || 'archive_delete';
    const id = proposalId(input.userId, action, entry.ref, first.ref);
    const existing = previous.get(id);
    if (existing) {
      order.reason = `proposal_${existing.status}`;
      if (existing.status === 'pending_review') {
        order.conclusion = action === 'merge' ? 'merge' : 'archive_delete';
        order.proposalId = id;
        order.evidence.structuralIssueKeys.push(`${action === 'merge' ? 'duplicate_entity' : 'duplicate_rule'}:${first.ref.id}`);
      }
      continue;
    }
    order.conclusion = action === 'merge' ? 'merge' : 'archive_delete';
    order.reason = action === 'merge' ? 'duplicate_entity' : 'duplicate_rule';
    order.proposalId = id;
    order.evidence.structuralIssueKeys.push(`${action === 'merge' ? 'duplicate_entity' : 'duplicate_rule'}:${first.ref.id}`);
    proposals.push({
      id,
      workOrderId: order.id,
      action,
      target: entry.ref,
      ...(entry.ref.version !== undefined ? { targetVersion: entry.ref.version } : {}),
      ...(action === 'merge' ? {
        mergeInto: first.ref,
        ...(first.ref.version !== undefined ? { mergeIntoVersion: first.ref.version } : {}),
      } : {}),
      summary: action === 'merge'
        ? `「${entry.ref.title}」与「${first.ref.title}」是同一实体，建议合并到后者。`
        : `「${entry.ref.title}」与「${first.ref.title}」内容重复，建议归档这一条。`,
      evidence: order.evidence,
      status: 'pending_review',
      createdAt: input.at,
    });
  }

  const matchedConversations = new Set<string>();
  for (const conversation of input.conversations) {
    const body = [conversation.title, ...conversation.messages].join('\n').toLowerCase();
    for (const entry of input.assets) {
      const title = entry.ref.title.trim().toLowerCase();
      if (title.length < 2 || !body.includes(title)) continue;
      matchedConversations.add(conversation.id);
      const order = orders.get(assetKey(entry.ref));
      if (!order) continue;
      if (!order.evidence.conversationIds.includes(conversation.id)) order.evidence.conversationIds.push(conversation.id);
      if (order.conclusion === 'no_change' && order.reason === 'no_adjustment_signal') {
        order.reason = 'conversation_evidence_only';
      }
    }
  }

  for (const conversation of input.conversations) {
    if (matchedConversations.has(conversation.id)) continue;
    const id = workOrderId(input.runId, null, conversation.id);
    orders.set(`new:${conversation.id}`, {
      id,
      asset: null,
      conclusion: 'no_change',
      reason: 'conversation_pending_semantic_extraction',
      evidence: { ...emptyEvidence(), conversationIds: [conversation.id] },
      at: input.at,
    });
  }

  return { workOrders: [...orders.values()], proposals };
}
