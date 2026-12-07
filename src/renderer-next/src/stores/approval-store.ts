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
  title?: string;
  detail?: string;
  command?: string;
  persistable?: boolean;
  requestedSchema?: ElicitRequestFormParams['requestedSchema'];
  arguments?: Record<string, unknown>;
  submitting?: boolean;
  error?: string;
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
    const pending = { ...item, submitting: true, error: undefined };
    set(s => ({ items: s.items.map(x => x === item ? pending : x) }));
    try {
      if (item.kind === 'bash') {
        await cogseedApi.respondBashPermission(id, decision);
      } else if (item.kind === 'bridge') {
        await cogseedApi.respondBridgePermission(id, decision);
      } else if (item.kind === 'action') {
        await cogseedApi.respondActionApproval(id, decision !== 'deny', decision, content);
      } else {
        await cogseedApi.respondDeleteFile(id, decision !== 'deny');
      }
      set(s => ({ items: s.items.filter(x => x !== pending) }));
    } catch (error) {
      set(s => ({ items: s.items.map(x => x === pending ? { ...item, error: (error as Error).message } : x) }));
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
      useApprovalStore.getState().addApproval({
        id: info.request_id,
        kind: 'bash',
        persistable: info.persistable !== false,
        botId: info.agent_id,
        cid: info.cid,
        agentName: info.agent_name || info.agent_id,
        title: info.operation,
        detail: info.reason || info.cwd,
        command: info.command,
      });
    }),
  );

  unsubs.push(
    ipcOnPush('bash:permission-closed', (info) => {
      useApprovalStore.getState().dismissApproval(info.request_id);
    }),
  );

  unsubs.push(
    ipcOnPush('bridge:permission', (info) => {
      useApprovalStore.getState().addApproval({
        id: info.request_id,
        kind: 'bridge',
        cid: info.cid,
        arguments: info.arguments,
        botId: info.agent_id,
        agentName: info.agent_name || info.agent_id,
        title: info.tool_name,
        detail: info.connector_name || info.connector_id,
      });
    }),
  );

  unsubs.push(
    ipcOnPush('action-approval:request', (info) => {
      useApprovalStore.getState().addApproval({
        id: info.request_id,
        kind: 'action',
        persistable: info.persistable === true,
        requestedSchema: info.requestedSchema as PendingApproval['requestedSchema'],
        botId: info.agent_id,
        cid: info.cid,
        agentName: info.agent_name,
        title: info.title,
        detail: info.summary || info.description,
      });
    }),
  );

  unsubs.push(
    ipcOnPush('delete_file.confirm_required', (info) => {
      useApprovalStore.getState().addApproval({
        id: info.confirm_id,
        kind: 'delete_file',
        cid: info.cid,
        title: info.path,
        detail: info.reason,
      });
    }),
  );

  return () => {
    for (const fn of unsubs) fn();
  };
}
