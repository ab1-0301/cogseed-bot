export type Effect = 'allow' | 'ask' | 'deny';
type ActionTarget = { kind: 'file'; action: 'read' | 'write'; path: string } | { kind: 'skill'; skillId: string; script: string };
export type Approval = (
  | { kind: 'bash'; command: string; cwd: string; reason: string }
  | { kind: 'bridge'; connector_id: string; tool_name: string; connector_name?: string; arguments?: Record<string, unknown> }
  | { kind: 'action'; title: string; summary: string; target?: ActionTarget }
  | { kind: 'delete_file'; path: string; reason: string }) & { interactive?: boolean };
export type ApprovalScope = { runId: string; cid: string; botId: string; botName: string; spaceId?: string | null };
export type Ask = (request: Approval, signal: AbortSignal, fallback?: 'allow' | 'ask') => Promise<'approved' | 'policy' | void>;
