import type { ElicitRequestFormParams, ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { create } from 'zustand';
import { cogseedApi, ipcOnPush } from '@/api/client';

type ApprovalKind = 'bash' | 'bridge' | 'action' | 'delete_file';

export interface PendingApproval {
  id: string;
  kind: ApprovalKind;
  botId?: string;
  cid?: string;
  agentName?: string;
  title: string;
  detail: string;
  command?: string;
  persistable?: boolean;
  requestedSchema?: ElicitRequestFormParams['requestedSchema'];
  arguments?: Record<string, unknown>;
  createdAt: number;
  submitting?: boolean;
}

interface ApprovalState {
  items: PendingApproval[];
  addApproval: (item: PendingApproval) => void;
  dismissApproval: (id: string) => void;
  resolveApproval: (id: string, decision: 'allow_once' | 'allow_always' | 'deny', content?: ElicitResult['content']) => Promise<void>;
  clearAll: () => void;
}

export const useApprovalStore = create<ApprovalState>((set, get) => ({
  items: [],

  addApproval: (item) =>
    set((s) => {
      if (s.items.some((x) => x.id === item.id)) return s;
      return { items: [...s.items, item] };
    }),

  dismissApproval: (id) =>
    set((s) => ({ items: s.items.filter((x) => x.id !== id) })),

  resolveApproval: async (id, decision, content) => {
    const item = get().items.find((x) => x.id === id);
    if (!item || item.submitting) return;
    set((s) => ({
      items: s.items.map((x) => (x.id === id ? { ...x, submitting: true } : x)),
    }));
    try {
      if (item.kind === 'bash') {
        await cogseedApi.respondBashPermission(id, decision);
      } else if (item.kind === 'bridge') {
        await cogseedApi.respondBridgePermission(id, decision);
      } else if (item.kind === 'action') {
        await cogseedApi.respondActionApproval(id, decision !== 'deny', decision, content);
      } else if (item.kind === 'delete_file') {
        await cogseedApi.respondDeleteFile(id, decision !== 'deny');
      }
      set((s) => ({ items: s.items.filter((x) => x.id !== id) }));
    } catch {
      set((s) => ({
        items: s.items.map((x) => (x.id === id ? { ...x, submitting: false } : x)),
      }));
    }
  },

  clearAll: () => set({ items: [] }),
}));

/**
 * Mount once at app root: subscribes cleanly to all main-process approval push
 * channels and returns an unsubscribe cleanup function (zero listener leaks).
 */
export function subscribeApprovalPushEvents(): () => void {
  const unsubs: Array<() => void> = [];

  unsubs.push(
    ipcOnPush('bash:permission', (info) => {
      const id = String(info.request_id || '');
      if (!id) return;
      useApprovalStore.getState().addApproval({
        id,
        kind: 'bash',
        persistable: info.persistable !== false,
        botId: typeof info.agent_id === 'string' ? info.agent_id : undefined,
        cid: typeof info.cid === 'string' ? info.cid : undefined,
        agentName: String(info.agent_name || info.agent_id || ''),
        title: String(info.operation || 'Run local shell command'),
        detail: String(info.reason || info.cwd || ''),
        command: typeof info.command === 'string' ? info.command : undefined,
        createdAt: Date.now(),
      });
    }),
  );

  unsubs.push(
    ipcOnPush('bash:permission-closed', (info) => {
      const id = String(info.request_id || '');
      if (id) useApprovalStore.getState().dismissApproval(id);
    }),
  );

  unsubs.push(
    ipcOnPush('bridge:permission', (info) => {
      const id = String(info.request_id || '');
      if (!id) return;
      useApprovalStore.getState().addApproval({
        id,
        kind: 'bridge',
        cid: typeof info.cid === 'string' ? info.cid : undefined,
        arguments: info.arguments && typeof info.arguments === 'object' && !Array.isArray(info.arguments) ? info.arguments as Record<string, unknown> : undefined,
        botId: typeof info.agent_id === 'string' ? info.agent_id : undefined,
        agentName: String(info.agent_name || info.agent_id || ''),
        title: String(info.tool_name || 'External service call'),
        detail: String(info.connector_name || info.connector_id || ''),
        createdAt: Date.now(),
      });
    }),
  );

  unsubs.push(
    ipcOnPush('action-approval:request', (info) => {
      const id = String(info.request_id || info.id || '');
      if (!id) return;
      useApprovalStore.getState().addApproval({
        id,
        kind: 'action',
        persistable: info.persistable === true,
        requestedSchema: info.requestedSchema as PendingApproval['requestedSchema'],
        botId: typeof info.agent_id === 'string' ? info.agent_id : undefined,
        cid: typeof info.cid === 'string' ? info.cid : undefined,
        agentName: String(info.agent_name || ''),
        title: String(info.title || info.action || 'Action approval'),
        detail: String(info.summary || info.description || ''),
        createdAt: Date.now(),
      });
    }),
  );

  unsubs.push(
    ipcOnPush('delete_file.confirm_required', (info) => {
      const id = String(info.confirm_id || '');
      if (!id) return;
      useApprovalStore.getState().addApproval({
        id,
        kind: 'delete_file',
        cid: typeof info.cid === 'string' ? info.cid : undefined,
        title: String(info.path || info.target || 'Delete file'),
        detail: String(info.reason || ''),
        createdAt: Date.now(),
      });
    }),
  );

  return () => {
    for (const fn of unsubs) fn();
  };
}
