export interface EvidenceAsset {
  assetId: string;
  assetVersion: string;
}

export interface TaskEvidence {
  pages: Array<{ url: string; at: string }>;
  snapshots: Array<{ at: string; kind: 'screenshot' | 'snapshot'; path?: string; exists?: boolean }>;
  publishes: Array<{ path: string; status: string; reason?: string }>;
  assets: EvidenceAsset[];
  unavailable?: string;
}

export interface ConfirmRuleInput extends EvidenceAsset {
  agentId: string;
  sourceTaskId: string;
  purpose: string;
}

export interface DelegationInput {
  parentTaskId: string;
  peerId: string;
  message: string;
  purpose: string;
}
