import { z } from 'zod';
import * as m from './ipc-models';
import { b, empty, id, n, o, ok, s } from './ipc-models';

function procedure<I extends z.ZodTypeAny, O extends z.ZodTypeAny>(input: I, output: O) {
  return { input, output };
}
const byId = o({ id });
const agentId = o({ agentId: id });
const requestId = o({ requestId: id });
const sessionId = o({ sessionId: id });
const permission = o({ request_id: id, allow: b, always: b });
const query = o({ query: s.min(1), limit: n.int().positive().max(200).optional() });
const setting = z.union([s, n, b, z.null(), m.peerBridge, m.allowedDomains]);
const conversation = o({ cid: id });
const direction = conversation.extend({ content: s.max(256_000).refine(value => value.trim().length > 0) });
const skillDoc = m.skill.extend({ content: s });
const library = o({ items: m.libraryFile.array() });
const connectorRef = { connector_id: id, connector_name: s };
const resource = z.object({ ...connectorRef, uri: s, name: s, description: s.optional(), mimeType: s.optional() }).passthrough();
const prompt = z.object({ ...connectorRef, name: s, description: s.optional(), arguments: z.object({
  name: s, description: s.optional(), required: b.optional()
}).passthrough().array().optional() }).passthrough();
const elicitContent = z.record(z.union([s, n, b, s.array()]));
const decision = z.enum(['allow_once', 'allow_always', 'deny']);
const instances = o({ instances: m.connector.array() });
const updateAction = o({ ok: z.literal(true), status: m.autoUpdate.optional() });
const transport = z.discriminatedUnion('kind', [
  o({ kind: z.literal('stdio'), command: id, args: s.array(), env: z.record(s).optional(), cwd: s.optional() }),
  o({ kind: z.literal('streamable-http'), url: s.url(), headers: z.record(s).optional() }),
  o({ kind: z.literal('sse'), url: s.url(), headers: z.record(s).optional() }),
]);
export const invokeChannels = {
  'system.ping': procedure(empty, o({ ok: z.literal(true), pong: z.literal(true), ts: n })),
  'system.env': procedure(empty, o({ isDev: b, version: s, platform: s, mainSourceStale: b.optional() })),
  'system.relaunch': procedure(empty, ok),
  'system.userActivity': procedure(empty, ok),
  'user.init': procedure(empty, o({ user_id: id, name: s.optional(), email: s.optional(), avatar: s.optional() })),
  'config.getLanguage': procedure(empty, o({ language: m.language })),
  'config.setLanguage': procedure(o({ language: m.language }), o({ language: m.language })),
  'config.getUiLanguage': procedure(empty, o({ language: m.language, uiLanguage: m.language })),
  'config.setUiLanguage': procedure(o({ uiLanguage: m.language }), o({ ok: z.literal(true), uiLanguage: m.language })),
  'config.getLocales': procedure(empty, o({ tables: m.tables })),
  'settings.get': procedure(o({ key: id }), o({ value: setting.optional() })),
  'settings.set': procedure(o({ key: id, value: setting }), ok),
  'log.record': procedure(o({ level: z.enum(['debug', 'info', 'warn', 'error']), module: id, message: s, data: z.record(z.unknown()).optional() }), ok),
  'personal_bot.list_bots': procedure(empty, o({ bots: m.bot.array(), hidden_agent_ids: id.array() })),
  'personal_bot.add_to_shelf': procedure(agentId, o({ bot: m.bot })),
  'personal_bot.set_shelf_visibility': procedure(agentId.extend({ hidden: b }), ok),
  'personal_bot.thread_page': procedure(m.page, o({ items: m.threadItem.array(), nextCursor: s.nullable() })),
  'personal_bot.thread_search': procedure(m.scope.partial({ spaceId: true }).extend({ query: s.min(1) }), o({ results: m.searchHit.array() })),
  'personal_bot.thread_pin': procedure(m.pin, m.receipt),
  'personal_bot.thread_status': procedure(requestId, o({ claim: m.claim })),
  'personal_bot.thread_tasks': procedure(m.page, o({ items: m.task.array(), nextCursor: s.nullable() })),
  'personal_bot.thread_draft_create': procedure(m.scope, m.binding),
  'personal_bot.thread_draft_pick': procedure(m.draft.extend({ kind: z.enum(['file', 'directory']) }), m.imported),
  'personal_bot.thread_draft_upload': procedure(m.draft.extend({ name: id, data: s.base64() }), o({ info: m.draftFile })),
  'personal_bot.thread_draft_import': procedure(m.draft.extend({ entries: o({ sourcePath: s.min(1), name: s }).array().min(1).max(50) }), m.imported),
  'personal_bot.list_rules': procedure(agentId, o({ rules: m.rule.array() })),
  'personal_bot.confirm_rule': procedure(m.asset.extend({ agentId: id, sourceTaskId: id, purpose: s.min(1) }), o({ rule: m.rule })),
  'personal_bot.revoke_rule': procedure(agentId.extend({ ruleId: id }), ok),
  'personal_bot.routines': procedure(agentId, o({ routines: m.routine.array() })),
  'personal_bot.replay_routine': procedure(o({ routineId: id, plannedAtUtc: s.datetime().optional() }), ok),
  'personal_bot.background': procedure(empty, o({ trayAvailable: b, closeToTrayEnabled: b, scheduling: b.optional(), code: s.optional() })),
  'personal_bot.delegation_peers': procedure(empty, o({ peers: o({ agentId: id, displayName: s, locality: s.optional(), capabilities: s.array() }).array() })),
  'personal_bot.delegate': procedure(o({ parentTaskId: id, peerId: id, message: s.min(1), purpose: s.min(1) }), o({ protocolTaskId: id })),
  'agents.list': procedure(o({ summary: b.optional() }), o({ agents: m.agent.array() })),
  'agents.create': procedure(m.botFields, o({ agent: m.agent })),
  'agents.update': procedure(o({ agent_id: id, updates: m.botFields.partial() }), o({ agent: m.agent })),
  'agents.delete': procedure(o({ agent_id: id }), ok),
  'spaces.list': procedure(empty, o({ spaces: m.space.array() })),
  'spaces.create': procedure(m.spaceFields, o({ space: m.space })),
  'spaces.update': procedure(m.spaceFields.partial().extend({ spaceId: id }), o({ space: m.space })),
  'spaces.delete': procedure(o({ spaceId: id }), ok),
  'skills.list': procedure(empty, o({ skills: m.skill.array() })),
  'skills.get': procedure(byId, o({ skill: skillDoc })),
  'skills.save': procedure(skillDoc.extend({ path: s.optional() }), o({ skill: m.skill, version: id })),
  'skills.readFile': procedure(byId.extend({ path: id }), o({ path: s, content: s })),
  'skills.export': procedure(byId, o({ files: o({ path: id, content: s }).array() })),
  'skills.import': procedure(byId.extend({ files: o({ path: id, content: s.max(4_000_000) }).array().min(1).max(256) }), o({ skill: m.skill, version: id })),
  'skills.files': procedure(byId, o({ files: o({ path: s, content: s }).array() })),
  'skills.set_enabled': procedure(byId.extend({ enabled: b }), o({ skill: m.skill })),
  'skills.delete': procedure(byId, ok),
  'skills.versions': procedure(byId, o({ versions: o({ digest: id, createdAt: s }).array() })),
  'skills.rollback': procedure(o({ id, version: id }), ok),
  'modelAuthorizations.list': procedure(empty, o({ authorizations: m.authorization.array() })),
  'models.providers.list': procedure(empty, o({ providers: m.provider.array() })),
  'models.providers.save': procedure(m.provider.extend({ apiKey: s.optional() }), ok),
  'models.providers.delete': procedure(o({ providerId: id }), ok),
  'models.oauth.start': procedure(o({ providerId:id,clientId:id,authorizationUrl:s.url(),tokenUrl:s.url(),scope:s.optional() }),o({authorizationUrl:s.url()})),
  'peers.configure': procedure(o({agentId:id,url:s.url(),token:s.min(1)}),ok),
  'models.test': procedure(o({ providerId: id, model: id }), o({ ok: z.literal(true), latencyMs: n })),
  'groupChat.send': procedure(m.send, o({ ok: z.literal(true), run_id: id.optional() })),
  'groupChat.abort': procedure(o({ cid: id }), ok),
  'conversations.steer': procedure(direction, z.discriminatedUnion('mode', [m.turnStarted,
    o({ mode: z.literal('steered'), runId: id, messageId: id })])),
  'conversations.followUp': procedure(direction, z.discriminatedUnion('mode', [m.turnStarted,
    o({ mode: z.literal('queued'), runId: id, id })])),
  'conversations.branches': procedure(conversation, o({ activeLeafId: id.nullable(),
    nodes: o({ id, parentId: id.nullable(), role: s, preview: s, createdAt: s.nullable() }).array() })),
  'conversations.checkout': procedure(conversation.extend({ messageId: id }), o({ activeLeafId: id })),
  'conversations.compact': procedure(conversation, z.discriminatedUnion('compacted', [o({ compacted: z.literal(false) }),
    o({ compacted: z.literal(true), anchorMessageId: id, tokenEstimate: n.int().nonnegative() })])),
  'conversations.attachments.importDropped': procedure(o({ cid: id, entries: m.fileEntry.array().min(1).max(50) }), m.imported),
  'checkpoints.list': procedure(conversation, o({ checkpoints: m.checkpoint.array() })),
  'checkpoints.diff': procedure(conversation.extend({ fromId: id, toId: id.optional() }), o({
    files: o({ path: s, status: z.enum(['added', 'modified', 'deleted']), additions: n.nullable(), deletions: n.nullable() }).array(),
    patch: s, truncated: b })),
  'checkpoints.revert': procedure(conversation.extend({ checkpointId: id }), o({ checkpoint: m.checkpoint, safety: m.checkpoint })),
  'autoTasks.list': procedure(empty, o({ tasks: m.autoTask.array() })),
  'autoTasks.create': procedure(m.autoTask.partial({ id: true, enabled: true }), o({ task: m.autoTask })),
  'autoTasks.update': procedure(o({ taskId: id, updates: m.autoTask.omit({ id: true }).partial() }), o({ task: m.autoTask })),
  'autoTasks.triggerNow': procedure(o({ taskId: id }), ok),
  'autoTasks.delete': procedure(o({ taskId: id }), ok),
  'cogseed.task.evidence': procedure(o({ taskId: id }), m.evidence),
  'workspace.openFile': procedure(o({ cid: id, path: s.min(1) }), ok),
  'knowledge.list': procedure(o({ spaceId: id.nullish() }), o({ items: m.knowledge.array() })),
  'knowledge.search': procedure(query.extend({ spaceId: id.nullish() }), o({ items: m.knowledge.array() })),
  'knowledge.upsert': procedure(m.knowledge, o({ item: m.knowledge })),
  'knowledge.delete': procedure(byId, ok),
  'knowledge.relate': procedure(o({source:id,target:id,kind:id}),ok),
  'knowledge.relations': procedure(byId,o({relations:o({targetId:id,kind:id}).array()})),
  'knowledge.versions': procedure(byId,o({versions:o({revision:n,createdAt:s,item:m.knowledge}).array()})),
  'knowledge.rollback': procedure(byId.extend({ revision: n.int().positive() }), o({ item: m.knowledge })),
  'knowledge.candidates.list': procedure(o({ status: z.enum(['pending','accepted','rejected']).optional(), spaceId: id.nullish(),
    limit: n.int().positive().max(200).optional(), offset: n.int().nonnegative().optional() }), o({ candidates: o({ id, kind: s, proposal: s, status: s, supersedesId: id.optional() }).array() })),
  'knowledge.candidates.resolve': procedure(o({ id, decision: z.enum(['accept', 'reject']) }), ok),
  'library.list': procedure(o({ path: s.optional() }), library),
  'library.read': procedure(o({ idOrPath: id, offset: n.int().nonnegative().optional(), limit: n.int().positive().max(200_000).optional() }),
    m.libraryFile.extend({ text: s, offset: n, total: n })),
  'library.search': procedure(m.libraryQuery, library),
  'library.import': procedure(o({ scope: z.enum(['contexts', 'project']), projectId: id.optional(),
    targetDir: s.optional(), entries: m.fileEntry.array().min(1).max(200) }), library),
  'library.delete': procedure(byId, ok),
  'connectors.list': procedure(empty, instances),
  'connectors.resources.list': procedure(empty, o({ resources: resource.array() })),
  'connectors.resources.read': procedure(byId.extend({ uri: s.min(1) }), z.object({
    contents: z.union([z.object({ uri: s, text: s }).passthrough(), z.object({ uri: s, blob: s }).passthrough()]).array()
  }).passthrough()),
  'connectors.prompts.list': procedure(empty, o({ prompts: prompt.array() })),
  'connectors.prompts.get': procedure(byId.extend({ name: id, arguments: z.record(s).optional() }), z.object({
    description: s.optional(), messages: z.object({ role: z.enum(['user', 'assistant']), content: z.object({ type: s }).passthrough() }).passthrough().array()
  }).passthrough()),
  'connectors.verify': procedure(empty, instances),
  'connectors.set_enabled': procedure(o({ id, enabled: b }), ok),
  'connectors.add': procedure(o({ display_name: id, transport }), o({ instance: m.connector })),
  'connectors.remove': procedure(byId, ok),
  'connectors.oauth.start': procedure(byId, o({ authorizationUrl: s.url() })),
  'permissions.getLocalExec': procedure(empty, m.mode),
  'permissions.setLocalExecMode': procedure(m.mode, m.mode),
  'permissions.rules.list': procedure(o({ scope: m.permissionScope.optional(), scopeId: id.nullish() }), o({ rules: m.permissionRule.array() })),
  'permissions.rules.upsert': procedure(m.permissionRuleFields.extend({ id: id.optional() }), o({ rule: m.permissionRule })),
  'permissions.rules.delete': procedure(byId, ok),
  'bash.permission_response': procedure(permission.partial({ allow: true, always: true }).extend({ decision: decision.optional() }).refine(p => p.allow !== undefined || p.decision !== undefined), ok),
  'bridge.permission_response': procedure(permission, ok),
  'actionApproval.respond': procedure(o({ request_id: id, approved: b.optional(), decision: decision.optional(), content: elicitContent.optional() })
    .refine(p => p.decision === undefined ? p.approved !== undefined : p.approved === undefined || p.approved === (p.decision !== 'deny')), ok),
  'delete_file.respond': procedure(o({ confirm_id: id, granted: b }), ok),
  'stt.start': procedure(empty, sessionId),
  'stt.pushAudio': procedure(sessionId.extend({ chunk: s.base64() }), ok),
  'stt.stop': procedure(sessionId, o({ text: s })),
  'stt.cancel': procedure(sessionId, ok),
  'updates.getState': procedure(empty, m.update),
  'updates.autoStatus': procedure(empty, o({ status: m.autoUpdate })),
  'updates.check': procedure(o({ manual: b.optional() }), updateAction),
  'updates.download': procedure(empty, updateAction),
  'updates.pauseDownload': procedure(empty,updateAction),
  'updates.resumeDownload': procedure(empty, updateAction),
  'updates.install': procedure(empty, updateAction),
  'updates.open': procedure(empty, updateAction),
  'updates.autoInstall': procedure(empty, updateAction),
} as const;

export const streamChannels = {
  'conversations.sendStream': procedure(m.send.extend({ execution_config: m.execution.optional(), personal_bot_thread_request_id: id.optional() }), m.sendEvent),
  'groupChat.events': procedure(o({ cid: id, untilIdle: b.optional() }), m.groupEvent),
  'cogseed.dashboard.watch': procedure(empty, o({ type: z.literal('change'), revision: n.optional() })),
  'stt.results': procedure(sessionId, m.speechEvent),
} as const;

const approval = o({ request_id: id, cid: id.optional(), agent_id: id.optional(), agent_name: s.optional() });
export const pushChannels = {
  'bash:permission': approval.extend({ operation: s.optional(), reason: s.optional(), cwd: s.optional(), command: s, persistable: b.optional() }),
  'bash:permission-closed': o({ request_id: id }),
  'bridge:permission': approval.extend({ tool_name: s, connector_id: id, connector_name: s.optional(), arguments: z.record(z.unknown()).optional() }),
  'action-approval:request': approval.extend({ title: s, summary: s.optional(), action: s.optional(), description: s.optional(),
    persistable: b.optional(), requestedSchema: z.object({ type: z.literal('object'), properties: z.record(z.record(z.unknown())), required: s.array().optional() }).optional() }),
  'delete_file.confirm_required': o({ confirm_id: id, cid: id.optional(), path: s, reason: s.optional() }),
  'oauth:completed': o({ ok: b, code: s.optional() }),
  'updates:available': o({ latest_version: s, notes: s.optional() }),
  'updates:progress': m.download.pick({ received: true, total: true, percent: true }),
  'updates:download': m.download,
  'updates:auto': m.autoUpdate,
  'hub-account:state-changed': o({ reason: s }),
  'hub-account:login-result': o({ result: s }),
  'conversations:updated': o({ cid: id }),
  'conversations:turn-control': z.discriminatedUnion('type', [
    m.queuedMessage.extend({ type: z.literal('turn.steered'), cid: id, runId: id }),
    o({ type: z.literal('turn.unconsumed'), cid: id, runId: id, steering: m.queuedMessage.array(), followUps: m.queuedMessage.array() }),
  ]),
  'connectors:changed': o({ id, kind: z.enum(['tools', 'resources', 'prompts']) }),
  'knowledge:changed': o({ id: id.optional(), spaceId: id.nullish() }),
  'library:changed': o({}),
} as const;

export type InvokeChannel = keyof typeof invokeChannels;
export type InvokeInput<C extends InvokeChannel> = z.input<(typeof invokeChannels)[C]['input']>;
export type InvokeOutput<C extends InvokeChannel> = z.output<(typeof invokeChannels)[C]['output']>;
export type StreamChannel = keyof typeof streamChannels;
export type StreamInput<C extends StreamChannel> = z.input<(typeof streamChannels)[C]['input']>;
export type StreamEvent<C extends StreamChannel> = z.output<(typeof streamChannels)[C]['output']>;
export type PushEvent<C extends keyof typeof pushChannels> = z.output<(typeof pushChannels)[C]>;

export function hasChannel<T extends object>(catalog: T, channel: string): channel is keyof T & string {
  return Object.hasOwn(catalog, channel);
}

export const fileChannels = ['library.import', 'conversations.attachments.importDropped', 'personal_bot.thread_draft_import'] as const;
export function isFileChannel(channel: string) {
  return fileChannels.some(name => name === channel);
}

export type WireReply<T> = { ok: true; value: T } | {
  ok: false; error: { code: string; message: string; retryable: boolean; details?: Readonly<Record<string, unknown>> };
};
