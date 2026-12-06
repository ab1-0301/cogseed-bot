import { hasElectronBridge, ipcInvoke } from './bridge';

export interface Connector {
  id: string;
  display_name: string;
  enabled: boolean;
  status: { kind: 'connected' | 'connecting' | 'disconnected' | 'degraded' | 'error'; message?: string };
  transport?: { kind: 'stdio' | 'streamable-http' | 'sse'; summary: string };
}

export type AddConnectorInput =
  | { display_name: string; transport: { kind: 'stdio'; command: string; args: string[] } }
  | { display_name: string; transport: { kind: 'streamable-http' | 'sse'; url: string } };

export const localExecModes = ['workspace_approval', 'all_files_approval', 'all_files_auto'] as const;
export type LocalExecMode = (typeof localExecModes)[number];

export interface PermissionRuleItem {
  id: string;
  tool: string;
  pattern: string;
  effect: 'allow' | 'deny';
  scope?: string;
}

export interface DownloadState {
  phase: 'idle' | 'downloading' | 'verifying' | 'paused' | 'failed';
  received: number;
  total: number;
  percent: number;
  error?: string;
}

export interface UpdateState {
  current_version: string;
  has_update: boolean;
  install_ready: boolean;
  state: { latest_info?: { latest_version: string; notes?: string }; last_check_at?: number };
  download: DownloadState;
  boot_guard: { unstable: boolean } | null;
}

export interface AutoUpdateStatus {
  state: 'disabled' | 'idle' | 'checking' | 'downloading' | 'downloaded' | 'error';
  percent?: number;
  version?: string;
  message?: string;
}

let previewConnectors: Connector[] = [
  {
    id: 'preview-docs',
    display_name: 'Docs MCP',
    enabled: true,
    status: { kind: 'connected' },
    transport: { kind: 'stdio', summary: 'npx @cogseed/docs-mcp' },
  },
];
let previewMode: LocalExecMode = 'workspace_approval';
let previewPermRules: PermissionRuleItem[] = [
  { id: 'pr-git-ro', tool: 'bash', pattern: 'git status / git diff / git log', effect: 'allow', scope: 'global' },
  { id: 'pr-rm-rf', tool: 'bash', pattern: 'rm -rf /*', effect: 'deny', scope: 'global' },
];
let previewDisplayName = '';

const previewUpdate: UpdateState = {
  current_version: '1.5.0-next',
  has_update: false,
  install_ready: false,
  state: {},
  download: { phase: 'idle', received: 0, total: 0, percent: 0 },
  boot_guard: null,
};

export function getPreviewUserName(): string | undefined {
  return previewDisplayName || undefined;
}

export const settingsApi = {
  async listConnectors(verify = false): Promise<Connector[]> {
    if (!hasElectronBridge()) return previewConnectors;
    return (await ipcInvoke<{ instances: Connector[] }>(verify ? 'connectors.verify' : 'connectors.list')).instances;
  },

  async setConnectorEnabled(id: string, enabled: boolean) {
    if (hasElectronBridge()) return ipcInvoke('connectors.set_enabled', { id, enabled });
    previewConnectors = previewConnectors.map(row => row.id === id ? { ...row, enabled } : row);
  },

  async addConnector(input: AddConnectorInput): Promise<Connector> {
    if (!hasElectronBridge()) {
      const summary = input.transport.kind === 'stdio'
        ? [input.transport.command, ...input.transport.args].join(' ')
        : input.transport.url;
      const next: Connector = {
        id: `conn-${Date.now().toString(36)}`,
        display_name: input.display_name,
        enabled: true,
        status: { kind: 'connected' },
        transport: { kind: input.transport.kind, summary },
      };
      previewConnectors = [...previewConnectors, next];
      return next;
    }
    const res = await ipcInvoke<{ instance: Connector }>('connectors.add', input);
    return res.instance;
  },

  async removeConnector(id: string): Promise<void> {
    if (!hasElectronBridge()) {
      previewConnectors = previewConnectors.filter(row => row.id !== id);
      return;
    }
    await ipcInvoke('connectors.remove', { id });
  },

  async getLocalExec(): Promise<{ mode: LocalExecMode }> {
    return hasElectronBridge() ? ipcInvoke('permissions.getLocalExec') : { mode: previewMode };
  },

  async setLocalExecMode(mode: LocalExecMode): Promise<{ mode: LocalExecMode }> {
    if (hasElectronBridge()) return ipcInvoke('permissions.setLocalExecMode', { mode });
    previewMode = mode;
    return { mode };
  },

  async listPermissionRules(): Promise<PermissionRuleItem[]> {
    if (!hasElectronBridge()) return previewPermRules;
    try {
      const res = await ipcInvoke<{ rules: PermissionRuleItem[] }>('permissions.rules.list', { scope: 'global' });
      return res.rules ?? [];
    } catch {
      return [];
    }
  },

  async upsertPermissionRule(rule: Omit<PermissionRuleItem, 'id'> & { id?: string }): Promise<PermissionRuleItem> {
    const id = rule.id || `pr-${Date.now().toString(36)}`;
    if (!hasElectronBridge()) {
      const next: PermissionRuleItem = { ...rule, id, scope: rule.scope ?? 'global' };
      previewPermRules = [next, ...previewPermRules.filter(r => r.id !== id)];
      return next;
    }
    const res = await ipcInvoke<{ rule: PermissionRuleItem }>('permissions.rules.upsert', {
      ...rule,
      id,
      scope: rule.scope ?? 'global',
    });
    return res.rule;
  },

  async deletePermissionRule(id: string): Promise<void> {
    if (!hasElectronBridge()) {
      previewPermRules = previewPermRules.filter(r => r.id !== id);
      return;
    }
    await ipcInvoke('permissions.rules.delete', { id });
  },

  async saveUserName(name: string): Promise<void> {
    const trimmed = name.trim();
    if (!hasElectronBridge()) {
      previewDisplayName = trimmed;
      return;
    }
    await ipcInvoke('settings.set', { key: 'user.name', value: trimmed });
  },

  async getUpdateState(): Promise<UpdateState> {
    return hasElectronBridge() ? ipcInvoke('updates.getState') : previewUpdate;
  },

  async getAutoStatus(): Promise<AutoUpdateStatus> {
    if (!hasElectronBridge()) return { state: 'disabled' };
    return (await ipcInvoke<{ status: AutoUpdateStatus }>('updates.autoStatus')).status;
  },

  async runUpdate(action: 'check' | 'download' | 'resumeDownload' | 'install' | 'open' | 'autoInstall') {
    if (!hasElectronBridge()) {
      previewUpdate.state = { last_check_at: Date.now() };
      return;
    }
    const result = await ipcInvoke<{ error?: string; status?: AutoUpdateStatus }>(
      `updates.${action}`, action === 'check' ? { manual: true } : {},
    );
    if (result.error) throw new Error(result.error);
    if (result.status?.state === 'error') throw new Error(result.status.message);
  },
};
