import type { InvokeOutput } from '../../../shared/ipc-contract';
import { hasElectronBridge, invokeContract } from './bridge';

type Checkpoint = InvokeOutput<'checkpoints.list'>['checkpoints'][number];
export type BranchNode = InvokeOutput<'conversations.branches'>['nodes'][number];

const previewTrees = [
  { hash: 'b2730e66098a94202f7fa1f8d7680700ab11cf00', line: 'Status: draft' },
  { hash: 'e70a38f9014d67a749798021b6fcb1d108d239df', line: 'Status: reviewed' },
] as const;

function previewHistory(cid: string) {
  const existing = histories.get(cid);
  if (existing) return existing;
  const started = '2026-10-12T09:00:00Z';
  const finished = '2026-10-12T09:12:00Z';
  const checkpoints: Checkpoint[] = previewTrees.map(({ hash }, index) => ({
    checkpointId: 'snapshot-' + index, cid, runId: 'review', workspace: 'project-notes', treeHash: hash,
    label: index ? 'post-turn' : 'pre-turn', changedFiles: 1, createdAt: index ? finished : started,
  })).reverse();
  const nodes: BranchNode[] = [
    { id: 'request', parentId: null, role: 'user', preview: 'Review the project notes.', createdAt: started },
    { id: 'draft', parentId: 'request', role: 'assistant', preview: 'First draft of the review.', createdAt: started },
    { id: 'review', parentId: 'request', role: 'assistant', preview: 'Reviewed notes with next steps.', createdAt: finished },
  ];
  const history = { checkpoints, nodes, activeLeafId: 'review', treeHash: checkpoints[0]!.treeHash, compacted: false };
  histories.set(cid, history);
  return history;
}
const histories = new Map<string, { checkpoints: Checkpoint[]; nodes: BranchNode[]; activeLeafId: string; treeHash: string; compacted: boolean }>();

export const historyApi = {
  async listCheckpoints(cid: string) {
    if (!hasElectronBridge()) return previewHistory(cid).checkpoints;
    return (await invokeContract('checkpoints.list', { cid })).checkpoints;
  },
  async diffCheckpoint(cid: string, fromId: string, toId?: string): Promise<InvokeOutput<'checkpoints.diff'>> {
    if (hasElectronBridge()) return invokeContract('checkpoints.diff', { cid, fromId, ...(toId && { toId }) });
    const history = previewHistory(cid);
    const hash = (id: string) => history.checkpoints.find(c => c.checkpointId === id)!.treeHash;
    const from = hash(fromId), to = toId ? hash(toId) : history.treeHash;
    if (from === to) return { files: [], patch: '', truncated: false };
    const line = (tree: string) => previewTrees.find(t => t.hash === tree)!.line;
    return { files: [{ path: 'notes.md', status: 'modified', additions: 1, deletions: 1 }],
      patch: ['--- a/notes.md', '+++ b/notes.md', '@@ -1 +1 @@', '-' + line(from), '+' + line(to)].join('\n'), truncated: false };
  },
  async revertCheckpoint(cid: string, checkpointId: string) {
    if (hasElectronBridge()) return invokeContract('checkpoints.revert', { cid, checkpointId });
    const history = previewHistory(cid);
    const checkpoint = history.checkpoints.find(c => c.checkpointId === checkpointId)!;
    const safety = { ...checkpoint, checkpointId: crypto.randomUUID(), runId: null, treeHash: history.treeHash,
      label: 'pre-revert', changedFiles: Number(history.checkpoints[0]!.treeHash !== history.treeHash), createdAt: new Date().toISOString() };
    history.checkpoints = [safety, ...history.checkpoints];
    history.treeHash = checkpoint.treeHash;
    return { checkpoint, safety };
  },
  async listBranches(cid: string) {
    if (hasElectronBridge()) return invokeContract('conversations.branches', { cid });
    const { activeLeafId, nodes } = previewHistory(cid);
    return { activeLeafId, nodes };
  },
  async checkoutBranch(cid: string, messageId: string) {
    if (hasElectronBridge()) return invokeContract('conversations.checkout', { cid, messageId });
    previewHistory(cid).activeLeafId = messageId;
    return { activeLeafId: messageId };
  },
  async compactConversation(cid: string): Promise<InvokeOutput<'conversations.compact'>> {
    if (hasElectronBridge()) return invokeContract('conversations.compact', { cid });
    const history = previewHistory(cid);
    if (history.compacted) return { compacted: false };
    history.compacted = true;
    return { compacted: true, anchorMessageId: history.activeLeafId, tokenEstimate: 164 };
  },
};
