import { z } from 'zod';
import { invokeContract } from './bridge';

export const thinkingLevel = z.enum(['auto', 'off', 'low', 'high']);
export const localExecMode = z.enum(['workspace_approval', 'all_files_approval', 'all_files_auto']);

export function desktopSetting<S extends z.ZodTypeAny>(channel: string, result: S, payload: unknown = {}) {
  return invokeContract({ channel, result }, payload);
}

const enabled = z.object({ enabled: z.boolean() });
const level = z.object({ level: thinkingLevel });
const localExec = z.object({ mode: localExecMode });
const a2a = z.object({ discoverable: z.boolean(), assistantQuestions: z.boolean() });
export const generalSettings = {
  load: () => Promise.all([
    desktopSetting('prefs.getThinkingLevel', level),
    desktopSetting('prefs.getTaskNotifications', enabled),
    desktopSetting('prefs.getCloseToTray', enabled),
    desktopSetting('prefs.getMetacognition', enabled.extend({ envForcedOff: z.boolean().optional() })),
    desktopSetting('permissions.getLocalExec', localExec),
  ]).then(([thinking, notifications, close, meta, tools]) => ({
    level: thinking.level,
    notifications: notifications.enabled,
    closeToTray: close.enabled,
    metacognition: meta.enabled,
    metacognitionDisabled: meta.envForcedOff === true,
    mode: tools.mode,
  })),
  level: (value: z.infer<typeof thinkingLevel>) =>
    desktopSetting('prefs.setThinkingLevel', level, { level: value }).then(result => result.level),
  notifications: (value: boolean) =>
    desktopSetting('prefs.setTaskNotifications', enabled, { enabled: value }).then(result => result.enabled),
  closeToTray: (value: boolean) =>
    desktopSetting('prefs.setCloseToTray', enabled, { enabled: value }).then(result => result.enabled),
  metacognition: (value: boolean) =>
    desktopSetting('prefs.setMetacognition', enabled, { enabled: value }).then(result => result.enabled),
  getCommunication: () => desktopSetting('prefs.getA2A', a2a),
  communication: (key: 'discoverable' | 'assistantQuestions', value: boolean) =>
    desktopSetting('prefs.setA2A', enabled, { key, enabled: value }).then(result => result.enabled),
  mode: (value: z.infer<typeof localExecMode>) =>
    desktopSetting('permissions.setLocalExecMode', localExec, { mode: value }).then(result => result.mode),
};

const recycleBatch = z.object({
  id: z.string(),
  label: z.string().optional(),
  display_title: z.string().optional(),
  created_at_ms: z.number(),
  paths_preview: z.array(z.string()).optional(),
  items: z.array(z.object({ path: z.string() })).optional(),
});
export type RecycleBatch = z.infer<typeof recycleBatch>;
export const dataSettings = {
  root: () => desktopSetting('app.dataRootPath', z.object({ path: z.string() })),
  openRoot: () => desktopSetting('app.openDataRoot', z.object({ ok: z.literal(true) })),
  list: () => desktopSetting('recycle.list', z.object({ batches: z.array(recycleBatch) })).then(result => result.batches),
  restore: (id: string) => desktopSetting('recycle.restore', z.object({
    restored: z.number(), failed_paths: z.array(z.string()),
  }), { id }),
  remove: (id: string) => desktopSetting('recycle.delete', z.object({ deleted: z.boolean() }), { id }),
};

const entry = z.object({
  entryId: z.string(),
  providerLabel: z.string(),
  model: z.string(),
  modelName: z.string().optional(),
  profileLabel: z.string(),
  profileMasked: z.string().optional(),
  oauthExpired: z.boolean().optional(),
  modelAvailable: z.boolean().optional(),
});
const modelProvider = z.object({
  id: z.string(),
  label: z.string(),
  providerKind: z.enum(['builtin', 'custom']),
  supportsApiKey: z.boolean(),
  manualModel: z.boolean().optional(),
});
const modelAuthorization = z.object({
  authorizationId: z.string(),
  label: z.string(),
  masked: z.string().optional(),
  unbound: z.boolean(),
  models: z.array(z.object({ entryId: z.string() })),
});
export type DesktopModelEntry = z.infer<typeof entry>;
export type DesktopModelAuthorization = z.infer<typeof modelAuthorization>;
export const modelSettings = {
  entries: () => desktopSetting('auth.listEntries', z.object({ entries: z.array(entry) }), {
    includeUnavailable: true,
  }).then(result => result.entries),
  authorizations: () => desktopSetting('modelAuthorizations.list', z.object({ authorizations: z.array(modelAuthorization) }))
    .then(result => result.authorizations),
  providers: () => desktopSetting('auth.listProviders', z.object({ providers: z.array(modelProvider) }))
    .then(result => result.providers.filter(provider => provider.providerKind === 'builtin' && provider.supportsApiKey)),
  models: (provider: string) => desktopSetting('auth.listModels', z.object({
    models: z.array(z.object({ id: z.string(), name: z.string() })),
  }), { provider }).then(result => result.models),
  complete: (providerId: string, model: string, apiKey: string, requestId: string) =>
    desktopSetting('modelAuthorizations.complete', z.object({ ok: z.literal(true) }), {
      providerId, apiKey, requestId, defaultModel: model, selectedModels: [model],
      source: 'manual', authType: 'api_key', providerKind: 'builtin',
    }),
  remove: (entryId: string) => desktopSetting('auth.removeEntry', z.object({ removed: z.boolean() }), { entryId }),
  removeAuthorization: (authorizationId: string) =>
    desktopSetting('modelAuthorizations.remove', z.object({ removed: z.boolean() }), { authorizationId }),
  reorder: (orderedIds: string[]) =>
    desktopSetting('auth.reorderEntries', z.object({ entries: z.array(entry) }), { orderedIds }),
  hasConfigured: () => desktopSetting('model.hasConfigured', z.object({ configured: z.boolean() }))
    .then(result => result.configured),
};

const accountStatus = z.object({
  signed_in: z.boolean(),
  release_enabled: z.boolean(),
  hub_reachable: z.boolean(),
});
export const accountSettings = {
  status: () => desktopSetting('hub-account.status', z.object({ status: accountStatus })).then(result => result.status),
  me: () => desktopSetting('hub-account.me', z.object({ me: z.object({ account: z.object({
    community_profile: z.object({ display_name: z.string().nullable() }).optional(),
    login_id: z.string().nullish(),
    phone: z.object({ masked: z.string() }).nullish(),
  }) }) })).then(result => result.me.account),
  login: () => desktopSetting('hub-account.start_login', z.object({ started: z.literal(true) })),
  logout: () => desktopSetting('hub-account.logout', z.object({ signed_out: z.literal(true) })),
  desktopAccess: () => desktopSetting('hub-account.desktopAccess', z.object({
    state: z.enum(['ready', 'signed_out', 'unavailable']),
  })).then(result => result.state),
  openLegal: (document: 'terms' | 'privacy') => desktopSetting('hub-account.openLegal',
    z.object({ opened: z.literal(true) }), { document }),
};

const onboardingStatus = z.object({ completed: z.boolean() });
export const onboardingSettings = {
  status: () => desktopSetting('prefs.getOnboarding', onboardingStatus).then(result => result.completed),
  complete: () => desktopSetting('prefs.setOnboarding', z.object({ completed: z.literal(true) }), { completed: true }),
};

const guardrailStatus = z.object({
  scanner: z.enum(['present', 'absent_by_build', 'broken']),
  scannerIntegrity: z.enum(['verified', 'tampered', 'unpinned', 'unreadable']),
  sentryEngineVersion: z.string(),
  sentryRulesetVersion: z.string(),
});
const trustReceipt = z.object({
  skillId: z.string(),
  decision: z.string(),
  securityNotable: z.boolean().optional(),
});
export const securitySettings = {
  status: () => desktopSetting('skills.security.status', z.object({ status: guardrailStatus })).then(result => result.status),
  receipts: () => desktopSetting('skills.trust.list', z.object({ receipts: z.array(trustReceipt) })).then(result => result.receipts),
};

const updateInfo = z.object({ latest_version: z.string() });
export const updateSettings = {
  get: () => desktopSetting('updates.getState', z.object({
    current_version: z.string(),
    has_update: z.boolean(),
    install_ready: z.boolean(),
    state: z.object({ latest_info: updateInfo.optional() }),
  })),
  check: () => desktopSetting('updates.check', z.object({
    checked: z.boolean(), has_update: z.boolean(), current_version: z.string(), info: updateInfo.optional(),
  }), { manual: true }),
  download: () => desktopSetting('updates.download', z.object({ ok: z.literal(true) })),
  open: () => desktopSetting('updates.open', z.object({ opened: z.literal(true) })),
};
