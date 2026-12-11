/**
 * Governed in-loop Markdown-first Ontology writer for Commander / Agent tools.
 * Enforces real-user authorization, secret/sensitivity guards, optimistic versioning,
 * atomic writes with `history/vN.md` snapshots, and 1-call rollback — without requiring
 * the LLM to synthesize 6-table T/R/A JSON commands.
 */
import { ontologyMdTaskAssignmentMatches } from './task-scope';
import { assertNotForbiddenToPersist } from '../../../util/cognition-sensitivity';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { t } from '../../../i18n';
import { captureSessionAccountGuard } from '../../../model/core-agent/session-store';
import { captureConversationSourceScopeGuard, getConversationSourceSnapshot } from '../../chats';
import { createReadInputProof } from '../../../util/read-input-proof';
import { withCognitionCommitLifetime } from '../../cognition_kernel/store';
import { validatePersonalBotSpace } from '../../personal_bot';
import { assertHostTaskAction, captureHostTaskAction } from '../../recall/task-learning-boundary';
import { assertCognitionManagementTarget, editInstructionNegated, type CognitionEditHost } from '../edit-service';
import { confirmCognitionManagement } from '../management-confirmation';
import { extractSourceTags, parseOntologyMd, type OntologyMdAccess, type OntologyMdDocument, type OntologyMdScope } from './model';
import {
  createOntologyMd,
  OntologyMdError,
  prepareOntologyMdMutation,
  readOntologyMd,
  readOntologyMdVersion,
  saveOntologyMd,
  type OntologyMdMutation,
} from './store';

export type OntologyMdLoopOperation =
  | 'upsert_rule'
  | 'delete_rule'
  | 'upsert_entity'
  | 'upsert_concept'
  | 'toggle_issue'
  | 'edit_markdown'
  | 'create_ontology'
  | 'rollback';

export interface OntologyMdLoopEditInput {
  operation: OntologyMdLoopOperation;
  ontologyId?: string;
  expectedVersion?: number;
  mode?: 'apply_if_authorized' | 'propose';
  reason: string;
  // Rule fields
  title?: string;
  previousTitle?: string;
  body?: string;
  condition?: string;
  exception?: string;
  sources?: string[];
  // Entity fields
  entityName?: string;
  previousEntityName?: string;
  entityType?: string;
  summary?: string;
  relations?: Array<{
    predicate: string;
    target: string;
    targetKind?: 'entity' | 'ontology' | 'skill';
    status?: string;
    note?: string;
    sources?: string[];
  }>;
  facts?: Array<{
    key: string;
    value: string;
    status?: string;
    sources?: string[];
  }>;
  // Concept fields
  conceptName?: string;
  description?: string;
  boundary?: string;
  // Issue fields
  issueText?: string;
  resolved?: boolean;
  // Markdown patch / rewrite fields
  find?: string;
  replace?: string;
  markdown?: string;
  // Create ontology fields
  scope?: OntologyMdScope;
  scopeId?: string;
  access?: OntologyMdAccess;
  // Rollback field
  targetVersion?: number;
}

export interface OntologyMdLoopEditResult {
  status: 'applied' | 'preview' | 'blocked';
  ontologyId?: string;
  version?: number;
  previousVersion?: number;
  summary?: string;
  preview?: string;
  reason?: string;
  rollbackHint?: { ontologyId: string; targetVersion: number };
}

function assertAuthorizedUserTurn(host: CognitionEditHost): void {
  if (!host.cid || !host.turnId || !host.sourceMessageId || host.sourceMessageFromUser !== true
    || !String(host.taskText || '').trim() || editInstructionNegated(host)
    || /(?:不要|禁止|请勿|do not|don't|never)\s*[^。；;]{0,16}(?:创[建作]|记录|删除|回退|保存|记住|create|delete|save|rollback|remember)/i.test(host.taskText || '')) {
    throw new OntologyMdError('not_authorized', '需要当前用户的明确指令才能修改本体');
  }
}

function assertCleanPersistableContent(input: OntologyMdLoopEditInput): void {
  const fragments = [
    input.title,
    input.condition,
    input.body,
    input.exception,
    input.entityName,
    input.summary,
    input.conceptName,
    input.description,
    input.boundary,
    input.issueText,
    input.replace,
    input.markdown,
    ...(input.relations || []).map((r) => `${r.predicate} ${r.target} ${r.note || ''}`),
    ...(input.facts || []).map((f) => `${f.key} ${f.value}`),
  ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
  if (fragments.length) {
    assertNotForbiddenToPersist(fragments);
  }
}

function normalizeOntologyId(raw: string | undefined): string {
  const clean = String(raw || '').trim();
  return clean === 'mod-personal' ? 'personal' : clean.replace(/^md:/, '');
}

async function sourceScope(userId: string, cid: string) {
  const snapshot = await getConversationSourceSnapshot(userId, cid);
  const conversation = snapshot?.conversation;
  if (!conversation || conversation.deleted_at || conversation.a2a || conversation.channel_platform)
    throw new OntologyMdError('not_authorized', t('cognition.create.source_unavailable'));
  const assertConversation = captureConversationSourceScopeGuard(userId, conversation);
  const proof = createReadInputProof();
  if (conversation.personal_bot_agent_id) {
    await validatePersonalBotSpace(userId, conversation.space_id || null, conversation.personal_bot_agent_id, proof);
  }
  const assertCurrent = () => {
    assertConversation();
    proof.assertCurrent();
  };
  assertCurrent();
  const taskContext = {
    agentId: conversation.personal_bot_agent_id,
    workspaceId: conversation.space_id || undefined,
    resolvedWorkspaceId: conversation.space_id || null,
    projectId: conversation.project_id || undefined,
  };
  if (conversation.space_id) return { scope: 'workspace' as const, scopeId: conversation.space_id, assertCurrent, taskContext };
  if (conversation.project_id) return { scope: 'project' as const, scopeId: conversation.project_id, assertCurrent, taskContext };
  return { scope: 'personal' as const, assertCurrent, taskContext };
}

function assertTargetScope(scope: Awaited<ReturnType<typeof sourceScope>>, meta: { scope: string; scopeId?: string }) {
  if (meta.scope !== scope.scope || meta.scopeId !== scope.scopeId) {
    throw new OntologyMdError('not_authorized', t('cognition.create.scope_exceeded'));
  }
}

function requireCompletePreview(preview: string) {
  if (Buffer.byteLength(preview, 'utf8') > 24_000) {
    throw new OntologyMdError('too_large', 'The full preview exceeds the dialog limit. Edit this document on the ontology page.');
  }
  return preview;
}

function previewMarkdownChange(current: OntologyMdDocument, next: string, heading: string, restoring = false): string {
  if (next === current.raw) throw new OntologyMdError('invalid_input', '没有实际的本体变更');
  const parsed = parseOntologyMd(next, current.id);
  const { scope, scopeId, access, status } = current.parsed.meta;
  if (!isDeepStrictEqual({ scope, scopeId, access, status }, {
    scope: parsed.meta.scope, scopeId: parsed.meta.scopeId, access: parsed.meta.access, status: parsed.meta.status,
  })) throw new OntologyMdError('scope_changed', t('cognition.create.scope_exceeded'));
  if (!isDeepStrictEqual(parsed.sources, current.parsed.sources)) {
    throw new OntologyMdError('invalid_input', '请在本体页管理来源登记');
  }
  const before = current.raw.split('\n');
  const after = next.split('\n');
  let first = 0;
  while (first < before.length && first < after.length && before[first] === after[first]) first++;
  let endBefore = before.length;
  let endAfter = after.length;
  while (endBefore > first && endAfter > first && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore--;
    endAfter--;
  }
  const changedBefore = before.slice(first, endBefore).join('\n');
  const changedAfter = after.slice(first, endAfter).join('\n');
  if (!restoring && extractSourceTags(changedAfter).some(tag => !extractSourceTags(changedBefore).includes(tag))) {
    throw new OntologyMdError('invalid_input', '请在本体页管理来源引用');
  }
  assertNotForbiddenToPersist([next]);
  return requireCompletePreview(`${heading}\n${t('cognition.edit.before')}\n${changedBefore}\n${t('cognition.edit.after')}\n${changedAfter}`);
}

export async function editOntologyMdInLoop(
  userId: string,
  host: CognitionEditHost,
  input: OntologyMdLoopEditInput,
  createOnly = false,
): Promise<OntologyMdLoopEditResult> {
  try {
    assertAuthorizedUserTurn(host);
    assertCleanPersistableContent(input);
    const assertAccount = captureSessionAccountGuard(userId);
    const cid = host.cid!;
    const scope = await sourceScope(userId, cid);

    if (input.mode !== undefined && input.mode !== 'propose' && input.mode !== 'apply_if_authorized')
      throw new OntologyMdError('invalid_input', t('cognition.create.invalid_input'));
    const mode = input.mode === 'propose' ? 'propose' : 'apply_if_authorized';
    const reason = String(input.reason || '').trim();
    if (!reason || reason.length > 1_000) throw new OntologyMdError('invalid_input', t('cognition.create.invalid_input'));
    assertNotForbiddenToPersist([reason]);

    async function authorize(id: string, title: string) {
      const proof = await captureHostTaskAction(userId, host, { id, name: title, home: 'ontology' });
      return async () => {
        assertAccount();
        host.signal?.throwIfAborted();
        await assertHostTaskAction(userId, proof);
        scope.assertCurrent();
        assertAccount();
        host.signal?.throwIfAborted();
      };
    }

    async function confirm(preview: string, assertCurrent: () => Promise<void>) {
      await assertCurrent();
      const allowed = await confirmCognitionManagement(host, requireCompletePreview(preview));
      if (!allowed) throw new OntologyMdError('not_authorized', t('cognition.edit.not_saved'));
      await assertCurrent();
    }

    const commit = <T>(work: () => Promise<T>) =>
      withCognitionCommitLifetime(userId, host.signal, work, host.onCommitStarted);

    if (input.operation === 'create_ontology') {
      const title = String(input.title || '').trim();
      if (!title) return { status: 'blocked', reason: '创建本体需要提供 title' };
      const id = normalizeOntologyId(input.ontologyId) || 'ont-' + createHash('sha256')
        .update(JSON.stringify([cid, host.sourceMessageId, title])).digest('hex').slice(0, 24);
      if (!ontologyMdTaskAssignmentMatches(id, scope.taskContext)) throw new OntologyMdError('not_authorized', t('cognition.create.scope_exceeded'));
      assertCognitionManagementTarget(host, { id, title });
      const access = input.access || 'task';
      if (access !== 'task' && access !== 'owner_only') throw new OntologyMdError('invalid_input', t('cognition.create.invalid_input'));
      const requestedScope = { scope: input.scope ?? scope.scope, scopeId: input.scopeId ?? scope.scopeId };
      assertTargetScope(scope, requestedScope);
      const description = String(input.description || '').trim();
      const assertCurrent = await authorize(id, title);
      const preview = requireCompletePreview(`将创建新本体「${title}」 (${id})\n${description}\n${requestedScope.scope} ${requestedScope.scopeId ?? ''} · ${access}`);
      if (mode === 'propose') {
        await assertCurrent();
        return { status: 'preview', summary: preview, preview };
      }
      await confirm(preview, assertCurrent);
      const created = await commit(() => createOntologyMd(userId, {
        id,
        title,
        description,
        ...requestedScope,
        access,
        actor: 'user',
        summary: reason,
        assertCurrent,
      }));
      return {
        status: 'applied',
        ontologyId: created.id,
        version: created.parsed.meta.version,
        summary: `已创建本体「${created.parsed.meta.title}」`,
      };
    }

    const ontologyId = normalizeOntologyId(input.ontologyId);
    if (ontologyId && !ontologyMdTaskAssignmentMatches(ontologyId, scope.taskContext))
      throw new OntologyMdError('not_authorized', t('cognition.create.scope_exceeded'));
    if (!ontologyId) throw new OntologyMdError('invalid_input', '请先读取目标本体，提供文档 ID 和版本');
    const current = readOntologyMd(userId, ontologyId);
    if (!current) {
      return { status: 'blocked', ontologyId, reason: `未找到本体「${ontologyId}」，请先查询确认 ontologyId 或使用 create_ontology 创建` };
    }
    if (current.parsed.meta.status === 'archived') {
      return { status: 'blocked', ontologyId, reason: `本体「${current.parsed.meta.title}」已停用，请先在本体页恢复启用` };
    }
    if (current.parsed.meta.access === 'owner_only') {
      return { status: 'blocked', ontologyId, reason: '仅本人可见的本体请在本体页编辑' };
    }
    assertTargetScope(scope, current.parsed.meta);
    const title = current.parsed.meta.title;
    const assertCurrent = await authorize(ontologyId, title);
    const prevVersion = current.parsed.meta.version;
    if (input.expectedVersion !== prevVersion) {
      return {
        status: 'blocked',
        ontologyId,
        version: prevVersion,
        reason: `版本基线已变化（期望 v${input.expectedVersion}，当前为 v${prevVersion}），请先重读后再提交`,
      };
    }
    const writeOptions = { expectedVersion: prevVersion, expectedRaw: current.raw, preserveAuthority: true, assertCurrent,
      actor: 'user' as const, summary: reason, sourceRef: cid };
    const previewHeading = `${title} (${ontologyId}, v${prevVersion})\n${scope.scope} ${scope.scopeId ?? ''} · ${current.parsed.meta.access}\n${reason}`;

    if (input.operation === 'rollback') {
      assertCognitionManagementTarget({ ...host, allowDeicticTarget: false }, { id: ontologyId, title });
      const targetVersion = Number(input.targetVersion);
      if (!Number.isInteger(targetVersion) || targetVersion < 1) {
        return { status: 'blocked', ontologyId, reason: 'rollback 需要有效的整数 targetVersion' };
      }
      const target = readOntologyMdVersion(userId, ontologyId, targetVersion);
      if (target === null) return { status: 'blocked', ontologyId, reason: `Version v${targetVersion} not found` };
      const preview = previewMarkdownChange(current, target, `${previewHeading}\n恢复版本 v${targetVersion}`, true);
      if (mode === 'propose') {
        await assertCurrent();
        return { status: 'preview', ontologyId, version: prevVersion, summary: `将把「${current.parsed.meta.title}」回退到 v${targetVersion}`, preview };
      }
      await confirm(preview, assertCurrent);
      const rolled = await commit(() => saveOntologyMd(userId, ontologyId, target, writeOptions));
      return {
        status: 'applied',
        ontologyId,
        version: rolled.parsed.meta.version,
        previousVersion: prevVersion,
        summary: `已将「${rolled.parsed.meta.title}」回退到 v${targetVersion}（新版本 v${rolled.parsed.meta.version}）`,
        rollbackHint: { ontologyId, targetVersion: prevVersion },
      };
    }

    if (input.operation === 'edit_markdown') {
      assertCognitionManagementTarget({ ...host, allowDeicticTarget: false }, { id: ontologyId, title });
      let nextMarkdown = '';
      if (typeof input.find === 'string' && typeof input.replace === 'string' && input.markdown === undefined) {
        if (!input.find) return { status: 'blocked', ontologyId, reason: 'find 不能为空' };
        const firstIdx = current.raw.indexOf(input.find);
        if (firstIdx < 0) return { status: 'blocked', ontologyId, reason: '未在 ONTOLOGY.md 中找到要替换的原文片段' };
        if (current.raw.indexOf(input.find, firstIdx + input.find.length) >= 0) {
          return { status: 'blocked', ontologyId, reason: 'find 片段在 ONTOLOGY.md 中出现多次，请提供更精确的唯一上下文' };
        }
        nextMarkdown = current.raw.slice(0, firstIdx) + input.replace + current.raw.slice(firstIdx + input.find.length);
      } else if (typeof input.markdown === 'string' && input.markdown.trim()
        && input.find === undefined && input.replace === undefined) {
        nextMarkdown = input.markdown;
      } else {
        return { status: 'blocked', ontologyId, reason: 'edit_markdown 需要提供成对的 find/replace，或完整的 markdown 原文' };
      }
      const preview = previewMarkdownChange(current, nextMarkdown, previewHeading);
      if (mode === 'propose') {
        await assertCurrent();
        return { status: 'preview', ontologyId, version: prevVersion, summary: reason, preview };
      }
      await confirm(preview, assertCurrent);
      const saved = await commit(() => saveOntologyMd(userId, ontologyId, nextMarkdown, writeOptions));
      return {
        status: 'applied',
        ontologyId,
        version: saved.parsed.meta.version,
        previousVersion: prevVersion,
        summary: `已更新 ${ontologyId}/ONTOLOGY.md（v${prevVersion} → v${saved.parsed.meta.version}）`,
        rollbackHint: { ontologyId, targetVersion: prevVersion },
      };
    }

    // Structured Markdown mutations
    let mutation: OntologyMdMutation;
    switch (input.operation) {
      case 'upsert_rule': {
        const title = String(input.title || '').trim();
        const body = String(input.body || '').trim();
        if (!title || !body) return { status: 'blocked', ontologyId, reason: 'upsert_rule 需要 title 和 body' };
        mutation = {
          kind: 'upsertRule',
          title,
          ...(input.previousTitle ? { previousTitle: input.previousTitle.trim() } : {}),
          body,
          ...(input.condition !== undefined ? { condition: String(input.condition).trim() } : {}),
          ...(input.exception !== undefined ? { exception: String(input.exception).trim() } : {}),
          ...(input.sources?.length ? { sources: input.sources } : {}),
        };
        break;
      }
      case 'delete_rule': {
        const title = String(input.title || '').trim();
        if (!title) return { status: 'blocked', ontologyId, reason: 'delete_rule 需要 title' };
        mutation = { kind: 'deleteRule', ruleTitle: title };
        break;
      }
      case 'upsert_entity': {
        const name = String(input.entityName || input.title || '').trim();
        if (!name) return { status: 'blocked', ontologyId, reason: 'upsert_entity 需要 entityName' };
        mutation = {
          kind: 'upsertEntity',
          name,
          ...(input.previousEntityName ? { previousName: input.previousEntityName.trim() } : {}),
          ...(input.entityType !== undefined ? { entityType: String(input.entityType).trim() } : {}),
          ...(input.summary !== undefined ? { summary: String(input.summary).trim() } : {}),
          ...(input.relations ? { relations: input.relations } : {}),
          ...(input.facts ? { facts: input.facts } : {}),
        };
        break;
      }
      case 'upsert_concept': {
        const name = String(input.conceptName || input.title || '').trim();
        const description = String(input.description || input.body || '').trim();
        if (!name || !description) return { status: 'blocked', ontologyId, reason: 'upsert_concept 需要 conceptName 与 description' };
        mutation = {
          kind: 'upsertConcept',
          name,
          description,
          ...(input.boundary !== undefined ? { boundary: String(input.boundary).trim() } : {}),
        };
        break;
      }
      case 'toggle_issue': {
        const text = String(input.issueText || input.title || '').trim();
        if (!text || typeof input.resolved !== 'boolean') {
          return { status: 'blocked', ontologyId, reason: 'toggle_issue 需要 issueText 与布尔值 resolved' };
        }
        mutation = { kind: 'toggleIssue', text, resolved: input.resolved };
        break;
      }
      default:
        return { status: 'blocked', ontologyId, reason: `不支持的操作类型：${String(input.operation)}` };
    }

    const targetName = mutation.kind === 'upsertRule' ? mutation.previousTitle || mutation.title
      : mutation.kind === 'deleteRule' ? mutation.ruleTitle : mutation.kind === 'upsertEntity' ? mutation.previousName || mutation.name
        : mutation.kind === 'upsertConcept' ? mutation.name : mutation.text;
    const matches = mutation.kind === 'upsertRule' || mutation.kind === 'deleteRule'
      ? current.parsed.rules.filter(row => row.title === targetName)
      : mutation.kind === 'upsertEntity' ? current.parsed.entities.filter(row => row.name === targetName)
        : mutation.kind === 'upsertConcept' ? current.parsed.concepts.filter(row => row.name === targetName)
          : current.parsed.openIssues.filter(row => row.text === targetName);
    if (matches.length > 1) throw new OntologyMdError('invalid_input', '文档有多个同名条目，请在本体页核对');
    if (createOnly && (matches.length || input.previousTitle !== undefined || input.previousEntityName !== undefined)) {
      throw new OntologyMdError('invalid_input', '已有条目请使用 edit_cognition');
    }
    if (!matches.length && (input.previousTitle || input.previousEntityName
      || mutation.kind === 'deleteRule' || mutation.kind === 'toggleIssue')) {
      throw new OntologyMdError('not_found', '没有找到需要编辑的原条目');
    }
    if ((mutation.kind === 'upsertRule' && mutation.previousTitle && mutation.title !== targetName
      && current.parsed.rules.some(row => row.title === mutation.title))
      || (mutation.kind === 'upsertEntity' && mutation.previousName && mutation.name !== targetName
      && current.parsed.entities.some(row => row.name === mutation.name))) {
      throw new OntologyMdError('invalid_input', '文档已有新名称对应的条目');
    }
    // Task proof binds real user intent, so the model's unrelated fields cannot name a target.
    if (!String(host.taskText).normalize('NFKC').includes(targetName.normalize('NFKC'))) {
      assertCognitionManagementTarget(host, { id: ontologyId, title });
    }
    const { nextRaw } = prepareOntologyMdMutation(current, mutation);
    const preview = previewMarkdownChange(current, nextRaw, previewHeading);
    if (mode === 'propose') {
      await assertCurrent();
      return {
        status: 'preview',
        ontologyId,
        version: prevVersion,
        summary: `预览变更（未写入）：${reason}`,
        preview,
      };
    }

    await confirm(preview, assertCurrent);
    const updated = await commit(() => saveOntologyMd(userId, ontologyId, nextRaw, writeOptions));
    return {
      status: 'applied',
      ontologyId,
      version: updated.parsed.meta.version,
      previousVersion: prevVersion,
      summary: `已保存至 ${ontologyId}/ONTOLOGY.md（v${prevVersion} → v${updated.parsed.meta.version}）`,
      rollbackHint: { ontologyId, targetVersion: prevVersion },
    };
  } catch (error) {
    return {
      status: 'blocked',
      reason: error instanceof Error ? error.message : '修改本体失败',
    };
  }
}
