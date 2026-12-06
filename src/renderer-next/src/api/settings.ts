import type { InvokeInput, InvokeOutput } from '../../../shared/ipc-contract';
import { hasElectronBridge, invokeContract, ipcInvoke } from './bridge';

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

export type PermissionRuleItem = InvokeInput<'permissions.rules.upsert'> & {
  id: string;
  createdAt?: string;
};
export type ConnectorPrompt = InvokeOutput<'connectors.prompts.list'>['prompts'][number];
export type ConnectorResource = InvokeOutput<'connectors.resources.list'>['resources'][number];

export function connectorPromptText(prompt: InvokeOutput<'connectors.prompts.get'>) {
  return prompt.messages.flatMap(({ content }) => {
    if (content.type === 'text' && typeof content.text === 'string') return [content.text];
    if (content.type === 'resource' && content.resource && typeof content.resource === 'object'
      && 'text' in content.resource && typeof content.resource.text === 'string') return [content.resource.text];
    return [];
  }).join('\n\n');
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
let previewDomains: string[] = [];
const domainKey = 'sandbox.allowedDomains';
const previewResource = { uri: 'docs://handbook/reviews', name: 'Review handbook', mimeType: 'text/plain' };
const previewPrompt = { name: 'review-notes', description: 'Summarize review notes and action items.',
  arguments: [{ name: 'topic', description: 'Focus of the review', required: false }] };
const previewDocs = () => previewConnectors.filter(c => c.id === 'preview-docs' && c.enabled);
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
  async listConnectorResources(): Promise<ConnectorResource[]> {
    if (!hasElectronBridge()) return previewDocs().map(c => ({ ...previewResource, connector_id: c.id, connector_name: c.display_name }));
    return (await invokeContract('connectors.resources.list', {})).resources;
  },
  async readConnectorResource(id: string, uri: string): Promise<InvokeOutput<'connectors.resources.read'>> {
    if (!hasElectronBridge()) return { contents: [{ uri, text: 'Review notes should record the decision, owner and next action.' }] };
    return invokeContract('connectors.resources.read', { id, uri });
  },
  async listConnectorPrompts(): Promise<ConnectorPrompt[]> {
    if (!hasElectronBridge()) return previewDocs().map(c => ({ ...previewPrompt, connector_id: c.id, connector_name: c.display_name }));
    return (await invokeContract('connectors.prompts.list', {})).prompts;
  },
  async getConnectorPrompt(id: string, name: string, args?: Record<string, string>): Promise<InvokeOutput<'connectors.prompts.get'>> {
    if (!hasElectronBridge()) return { messages: [{ role: 'user', content: { type: 'text',
      text: 'Summarize decisions and next steps for ' + (args?.topic || 'the current review') + '.' } }] };
    return invokeContract('connectors.prompts.get', { id, name, ...(args && { arguments: args }) });
  },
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

  async listPermissionRules(scope?: PermissionRuleItem['scope'], scopeId?: string | null): Promise<PermissionRuleItem[]> {
    if (!hasElectronBridge()) return previewPermRules.filter(r =>
      (!scope || r.scope === scope) && (scopeId === undefined || (r.scopeId ?? null) === scopeId));
    return (await invokeContract('permissions.rules.list', { ...(scope && { scope }), ...(scopeId !== undefined && { scopeId }) })).rules;
  },

  async upsertPermissionRule(rule: InvokeInput<'permissions.rules.upsert'>): Promise<PermissionRuleItem> {
    if (!hasElectronBridge()) {
      const id = rule.id ?? crypto.randomUUID();
      const next = { ...rule, id, createdAt: new Date().toISOString() };
      previewPermRules = [next, ...previewPermRules.filter(r => r.id !== id)];
      return next;
    }
    return (await invokeContract('permissions.rules.upsert', rule)).rule;
  },

  async getAllowedDomains(): Promise<string[]> {
    if (!hasElectronBridge()) return previewDomains;
    const { value } = await ipcInvoke<{ value?: string[] }>('settings.get', { key: domainKey });
    return value ?? [];
  },
  async setAllowedDomains(domains: string[]): Promise<string[]> {
    const normalized = domains.map(domain => domain.trim().toLowerCase());
    if (hasElectronBridge()) await invokeContract('settings.set', { key: domainKey, value: domains });
    else previewDomains = normalized;
    return normalized;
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
