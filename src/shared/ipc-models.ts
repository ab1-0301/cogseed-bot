import { z } from 'zod';

export const o = z.strictObject;
export const s = z.string();
export const id = s.min(1).max(256);
export const b = z.boolean();
export const n = z.number().finite();
export const empty = o({});
export const ok = o({ ok: z.literal(true) });
export const language = z.enum(['zh', 'en', 'ja', 'pt']);
export const tables = z.record(z.record(s));
export const scope = o({ assistantId: id, spaceId: id.nullable() });
export const filter = z.discriminatedUnion('kind', [
  o({ kind: z.literal('all-readable-spaces') }), o({ kind: z.literal('current-space'), spaceId: id.nullable() }),
]);
export const page = o({ assistantId: id, filter, limit: n.int().positive().max(200).optional(), cursor: s.optional() });
export const binding = o({ draftCid: id, bindingToken: id });
export const draft = scope.merge(binding);
export const draftFile = o({ name: id, attachmentId: id, revision: id });
export const imported = o({ items: draftFile.array(), errors: o({ name: s, error: s }).array() });
export const fileEntry = o({ path: s.min(1), name: s, size: n.nonnegative().optional() });
export const execution = o({ provider: s.optional(), model: s.optional(), effort: z.enum(['off', 'low', 'high']).optional() });
export const pin = o({
  requestId: id, target: scope.extend({ kind: z.literal('new-work') }), content: s,
  recipientAgentId: id.optional(), recipientOrigin: z.literal('user_selection').optional(), attachments: s.array().optional(),
  draftAttachments: binding.extend({ selected: draftFile.array() }).optional(), executionConfig: execution.optional(),
});
export const claim = o({ state: s, runId: id.optional(), messageId: id.optional() }).nullish();
export const receipt = o({ requestId: id, cid: id, fingerprint: id, created: b, attachments: s.array(), claim });
export const send = o({ cid: id, content: s, attachments: s.array().optional(), submit_request_id: id.optional(),
  recipient_agent_id: id.optional(), recipient_origin: z.literal('user_selection').optional() });
export const botFields = o({ name: s.min(1), description: s.optional(), description_zh: s.optional(), description_en: s.optional(),
  runtime: o({ kind: z.enum(['native','claude','codex','opencode','hermes','peer']) }).optional(), skill_list: id.array().optional(),
  system_prompt: s.optional(), color: s.optional(), icon: s.optional(), enabled: b.optional() });
export const agent = botFields.extend({ agent_id: id, source: s.optional(), interaction_mode: s.optional(),
  runtime: o({ kind: s }).optional() });
export const bot = o({ agent_id: id, name: s, description: s, enabled: b, is_default: b.optional(), icon: s.optional(), color: s.optional() });
export const spaceFields = o({ name: s.min(1), description: s.optional(), path: s.optional(), color: s.optional() });
export const space = spaceFields.extend({ space_id: id });
const message = o({ id: id.optional(), ts: s.optional(), from: s.optional(), to: s.optional(),
  role: z.enum(['user', 'assistant', 'system']).optional(), text: s.optional(), content: s.optional(), thinking: s.optional(),
  attachments: z.union([s, o({ name: s, attachmentId: id.optional(), path: s.optional(), size: n.optional() })]).array().optional(),
  usage: o({ input_tokens: n.optional(), output_tokens: n.optional(), total_tokens: n.optional() }).optional() });
export const threadItem = o({ key: id, kind: z.enum(['message', 'unavailable']), timestamp: s.nullable(),
  origin: scope.extend({ conversationId: id, spaceScope: z.enum(['explicit', 'legacy-unscoped']),
    projectId: id.optional(), sourceId: id, messageId: id.optional() }), message: message.optional() });
export const searchHit = o({ cid: id, msg_index: n.int(), conv_title: s, snippet: s, time: s.optional(), space_name: s.optional() });
export const peerBridge = o({ bot: id, root: id, port: n.int().min(0).max(65535).optional() });
export const task = o({ id, title: s, status: s, presentedState: s, cid: id, spaceId: id.nullable(), updatedAt: s,
  executionKind: s.optional(), blockedBy: z.enum(['gate', 'step', 'conflict']).optional(), runId: id.optional(),
  parentTaskId: id.optional(), projectId: id.optional(), routineRun: o({ routineId: id, runKey: id }).optional(),
  waitingFor: o({ who: s.optional(), summary: s.optional(), taskId: id.optional() }).optional(), resultDeliveryState: s.optional(),
  collaborators: o({ agentId: id, status: s, artifacts: n }).array().optional(),
  steps: o({ id, title: s, status: s, actorId: id.optional() }).array().optional(), artifacts: s.array().optional(),
  published_files: o({ path: s, status: s }).array().optional(),
  delegation: o({ peerId: id, protocolTaskId: id, state: s, errorCode: s.optional() }).optional() });
export const asset = o({ assetId: id, assetVersion: id });
export const rule = asset.extend({ ruleId: id, purpose: s, sourceTaskId: id.optional(), confirmedAt: s, revokedAt: s.optional() });
export const routine = o({ routineId: id, title: s, enabled: b, scheduleType: s, lastRunAt: s.optional(), pausedReason: s.optional(),
  decision: o({ plannedAtUtc: s }).optional() });
export const evidence = o({ pages: o({ url: s, at: s }).array(), assets: asset.array(), unavailable: s.optional(),
  snapshots: o({ at: s, kind: z.enum(['screenshot', 'snapshot']), path: s.optional(), exists: b.optional() }).array(),
  publishes: o({ path: s, status: s, reason: s.optional() }).array() });
const schedule = z.object({ type: id }).catchall(z.union([s, n, b, s.array(), n.array()]));
export const autoTask = o({ id, title: s.optional(), content: s, schedule, enabled: b, last_run_at: s.optional(),
  next_run_at: s.optional(), personal_bot: o({ agentId: id }).optional(), space_id: id.nullish(),
  pausedReason: s.optional(), missed_policy: z.enum(['pause', 'skip', 'catch_up']).optional() });
export const skill = o({ id, name: s, description: s.optional(), enabled: b.optional(), source: s.optional() });
export const provider = o({ providerId: id, label: s, baseUrl: s.url(), models: s.array() });
export const authorization = o({ authorizationId: id, providerId: id, label: s, models: o({ entryId: id, model: s }).array(),
  enabledModels: s.array(), oauthExpired: b.optional() });
export const knowledge = o({ id, kind: z.enum(['fact', 'rule', 'entity', 'profile', 'note']), title: s, body: s, spaceId: id.nullish() });
export const libraryFile = o({ id, path: s, name: s, size: n.nonnegative(), excerpt: s.optional(),
  chunks: o({ offset: n.nonnegative(), text: s }).array().optional() });
export const libraryQuery = o({ query: s.min(1), limit: n.int().positive().max(200).optional(), scope: z.enum(['contexts', 'project']).optional(), projectId: id.optional(), path: s.optional() });
export const connector = o({ id, display_name: s, enabled: b,
  status: o({ kind: z.enum(['connected', 'connecting', 'disconnected', 'degraded', 'error']), message: s.optional() }),
  transport: o({ kind: z.enum(['stdio', 'streamable-http', 'sse']), summary: s }).optional() });
export const mode = o({ mode: z.enum(['workspace_approval', 'all_files_approval', 'all_files_auto']) });
export const allowedDomains = z.array(s.trim().toLowerCase().regex(
  /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.?$/
).max(254)).max(256);
export const permissionScope = z.enum(['global', 'space', 'session']);
export const permissionRuleFields = o({
  scope: permissionScope, scopeId: id.nullish(), tool: z.enum(['bash', 'file', 'delete_file', 'bridge', 'skill']),
  pattern: s.min(1).max(32768), effect: z.enum(['allow', 'ask', 'deny']), priority: n.int().safe().optional()
});
export const permissionRule = permissionRuleFields.extend({ id, scopeId: id.nullable(), priority: n.int().safe(), createdAt: s.datetime() });
export const checkpoint = o({ checkpointId: id, cid: id, runId: id.nullable(), workspace: s, treeHash: s.regex(/^[0-9a-f]{40}$/),
  label: s, changedFiles: n.int().nonnegative(), createdAt: s.datetime() });
export const queuedMessage = o({ id, content: s });
export const turnStarted = o({ mode: z.literal('started'), runId: id });
export const download = o({ phase: z.enum(['idle', 'downloading', 'verifying', 'paused', 'failed']),
  received: n, total: n, percent: n, error: s.optional() });
export const update = o({ current_version: s, has_update: b, install_ready: b, download,
  state: o({ latest_info: o({ latest_version: s, notes: s.optional() }).optional(), last_check_at: n.optional() }),
  boot_guard: o({ unstable: b }).nullable() });
export const autoUpdate = o({ state: z.enum(['disabled', 'idle', 'checking', 'downloading', 'downloaded', 'error']),
  percent: n.optional(), version: s.optional(), message: s.optional() });
const streamError = o({ type: z.literal('error'), text: s });
const tool = o({ id, actorId: id.optional(), name: s, phase: s, isError: b.optional() });
const toolOutput = o({ type: z.literal('tool.output'), id, actorId: id.optional(), name: s, stream: z.enum(['stdout', 'stderr']), text: s });
export const groupEvent = z.discriminatedUnion('type', [streamError, toolOutput,
  o({ type: z.literal('process'), data: o({ type: s, text: s.optional(), event: o({ stream: z.literal('tool'), data: tool }).optional() }) }),
  o({ type: z.literal('message'), turn_end: b.optional(), msg: o({ text: s }) })]);
export const sendEvent = z.discriminatedUnion('type', [streamError, toolOutput, o({ type: z.literal('accepted') }),
  o({ type: z.literal('event'), event: z.discriminatedUnion('stream', [
    o({ stream: z.literal('group'), data: groupEvent }), o({ stream: z.literal('chat') }),
  ]) })]);
export const speechEvent = z.discriminatedUnion('type', [streamError,
  o({ type: z.literal('event'), event: z.union([o({ partial: s }), o({ final: s })]) })]);
