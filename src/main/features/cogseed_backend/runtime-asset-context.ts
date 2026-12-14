/**
 * Main-process assembly of confirmed recall ability assets for CogSeed Runtime
 * tasks.
 *
 * The CogSeed Runtime worker is an isolated process and must never read the
 * recall store itself. The main process reads confirmed projections here and
 * ships the assembled text block through the existing `context` slot of the
 * Runtime JSONL protocol — the same path `resolveRuntimeCapabilities` uses
 * for trusted host capabilities ("never accepted from external callers").
 *
 * Writes exactly two things at the injection site: the ContextReuseReceipt and
 * one InjectionReceipt per injected asset. Host task/execution coordinates bind
 * new runtime receipts to the persisted terminal result, not a UI message.
 * Never candidates, assets, or projections. Record both receipts at the
 * injection site so terminal transfer proofs refer to the exact loaded assets.
 */

import { isDeepStrictEqual } from 'node:util';
import { createLogger } from '../../logger';
import { readDisabledSets } from '../component_enabled';
import type { OntologySourceContext } from '../cognition/ontology/source-admission';
import type { RuntimeContextItem } from '../cogseed_runtime/protocol';
import {
  buildConfirmedProjectionPromptContext,
  buildDispatchedAssetsPromptBlock,
} from '../recall/prompt-injection';
import { runtimeResultAnchor } from '../recall/runtime-result-content';

const log = createLogger('cogseed-backend:runtime-asset-context');

/** Bounded size for the assembled asset block shipped to the Runtime worker.
 *  Recall's own `buildConfirmedProjectionPromptBlock` caps at 14k; keep the
 *  worker-facing contract slightly above that so recall-level limits remain
 *  authoritative, while this module still enforces a hard ceiling. */
export const MAX_RUNTIME_ASSET_CONTEXT_CHARS = 16_000;

export interface RuntimeAssetContextAssembly {
  items: RuntimeContextItem[];
  assetIds: string[];
  omittedAssetIds?: string[];
}

export interface RuntimeDispatchedAssetContextAssembly {
  items: RuntimeContextItem[];
  assetIds: string[];
}

export interface RuntimeOntologyContextInput {
  taskText: string;
  purpose?: string;
  taskKind?: string;
  topicQuery?: string;
  executionId?: string;
  agentId?: string;
  projectId?: string;
  workspaceId?: string;
  resolvedWorkspaceId?: string | null;
  conversationKind?: string;
  fileKinds?: string[];
  allowedSkillIds?: readonly string[];
  injectedAssetIds?: string[];
}

export interface DispatchedRuntimeAssetContextInput {
  agentId?: string;
  taskText: string;
  purpose: string;
  taskId?: string;
  executionId?: string;
  projectId?: string;
  workspaceId?: string;
  conversationKind?: string;
}

/**
 * 一个会话属于个人 Bot 时，装配该 Bot 已确认的规则引用。
 *
 * 只返回真正被 Recall 接受、且当前版本仍等于确认版本的引用；任何失败都
 * 退化为空（不阻断任务），并把丢弃原因留在日志里。
 */
async function _personalBotRuleBlock(
  userId: string,
  conversationId: string,
  runtimeContext: { purpose?: string },
): Promise<{ block: string; assets: Array<{ id: string; version: string }> } | null> {
  try {
    const rules = await import('../personal_bot_rules');
    const agentId = await rules.personalBotAgentIdForConversation(userId, conversationId);
    if (!agentId) return null;
    const resolved = await rules.resolvePersonalBotRulesForRun(userId, agentId, runtimeContext.purpose || '');
    if (!resolved.promptBlock) {
      if (resolved.dropped.length) {
        log.info('personal bot rules not injected', {
          agent: agentId,
          dropped: resolved.dropped.map((item) => item.reason).join(','),
        });
      }
      return null;
    }
    return { block: resolved.promptBlock, assets: resolved.assets };
  } catch (error) {
    log.warn('personal bot rule injection failed', { error: (error as Error).message });
    return null;
  }
}

/**
 * Assemble the explicit assets granted by Commander for a Runtime launch.
 *
 * This remains in the main-process asset assembler so every Recall read has a
 * single, auditable boundary before text crosses into the isolated worker.
 */
export async function buildDispatchedRuntimeAssetContextAssembly(
  userId: string,
  assetIds: string[],
  context: DispatchedRuntimeAssetContextInput,
): Promise<RuntimeDispatchedAssetContextAssembly> {
  try {
    const dispatched = await buildDispatchedAssetsPromptBlock(userId, assetIds, context);
    if (!dispatched.promptBlock) return { items: [], assetIds: [] };
    if (context.taskId && context.executionId) {
      const { recordInjectionReceipt } = await import('../recall/injection-receipt');
      await Promise.allSettled(dispatched.assets.map(asset => recordInjectionReceipt(userId, { taskRunId: context.taskId!,
        assetId: asset.id, assetVersion: asset.version, boundary: 'real', status: 'injected', channel: 'runtime',
        messageId: runtimeResultAnchor(context.executionId!) })));
    }
    return {
      items: [{
        type: 'text',
        label: 'Commander-dispatched ability assets',
        content: dispatched.promptBlock,
      }],
      assetIds: dispatched.assets.map(asset => asset.id),
    };
  } catch (error) {
    log.warn('Commander-dispatched asset context assembly failed', { error: (error as Error).message });
    return { items: [], assetIds: [] };
  }
}

export async function buildDispatchedRuntimeAssetContext(
  userId: string,
  assetIds: string[],
  context: DispatchedRuntimeAssetContextInput,
): Promise<RuntimeContextItem[]> {
  return (await buildDispatchedRuntimeAssetContextAssembly(userId, assetIds, context)).items;
}

/**
 * Assemble confirmed reusable ability assets for a CogSeed Runtime task.
 *
 * Returns an empty array when the conversation has no confirmed projection,
 * when no asset is active, or on any recall read failure (soft failure: the
 * runtime task must still run without assets).
 */
export async function buildRuntimeAssetContextAssembly(
  userId: string,
  conversationId: string,
  taskId?: string,
  executionId?: string,
  runtimeContext: import('../cognition/runtime-eligibility').AssetRuntimeContext = {},
): Promise<RuntimeAssetContextAssembly> {
  let block: string;
  let citations: Array<{ assetId: string; version: string; projectionId: string }> = [];
  try {
    const context = await buildConfirmedProjectionPromptContext(userId, conversationId,
      { ...runtimeContext, ...(taskId ? { taskRunId: taskId } : {}) });
    block = context.promptBlock;
    citations = context.citations.map((citation) => ({ assetId: citation.assetId, version: citation.version, projectionId: citation.projectionId }));
  } catch (error) {
    log.warn('runtime asset context assembly failed', { error: (error as Error).message });
    return { items: [], assetIds: [] };
  }
  // 个人 Bot 的规则引用：正文仍在 Recall，这里只把用户确认过的引用按当前
  // 版本与用途再装配一次；版本对不上或已撤销的引用不进入 block。
  const personalBotBlock = await _personalBotRuleBlock(userId, conversationId, runtimeContext);
  if (personalBotBlock) {
    block = block ? `${block}\n\n${personalBotBlock.block}` : personalBotBlock.block;
    citations.push(...personalBotBlock.assets.map((asset) => ({
      assetId: asset.id,
      version: asset.version,
      projectionId: 'personal-bot-rules',
    })));
  }
  const assetIds = [...new Set(citations.map((citation) => citation.assetId).filter(Boolean))];
  if (!block) return { items: [], assetIds: [] };
  // A whole block is either supplied or omitted; never cut its final exception
  // while recording every asset as successfully supplied.
  if (block.length > MAX_RUNTIME_ASSET_CONTEXT_CHARS) {
    return { items: [], assetIds: [], omittedAssetIds: assetIds };
  }
  // 回执键与终态事件对齐：`recall-bridge` 用 taskId 作为 reuse turn id，
  // `terminal-proof.collectLoadedAssetsFromReceipts` 按 `turn-<id>` 回读。
  // 只有真的注入了资产（citations 非空）才落——没有注入就不该有加载凭证。
  if (taskId && assetIds.length) {
    try {
      const { prepareReceipt } = await import('../p3394/context-reuse-receipt');
      await prepareReceipt(
        userId,
        {
          executionId: `turn-${taskId}`,
          targetSessionId: conversationId,
          reusedRefs: assetIds,
          omittedRefs: [],
          permissionMode: 'read-only',
          allowedScopes: ['cognition:projection'],
          boundary: 'real',
        },
        { sessionId: conversationId },
      ).catch(() => undefined);
    } catch (error) {
      // 回执落库失败不阻断任务启动——只是这次不产生迁移凭证。
      log.warn('runtime asset reuse receipt failed', { error: (error as Error).message });
    }
    // Runtime has no required group-chat message. New host launches supply the
    // execution identity, so the receipt can use a stable terminal-result
    // anchor; historical three-argument callers retain their old receipt shape.
    try {
      const { recordInjectionReceipt } = await import('../recall/injection-receipt');
      await Promise.allSettled(citations.map((citation) => recordInjectionReceipt(userId, {
        assetId: citation.assetId,
        assetVersion: citation.version,
        taskRunId: taskId,
        boundary: 'real',
        status: 'injected',
        channel: executionId ? 'runtime' : 'projection',
        ...(executionId ? { messageId: runtimeResultAnchor(executionId), projectionId: citation.projectionId } : {}),
      })));
    } catch (error) {
      log.warn('runtime asset injection receipts failed', { error: (error as Error).message });
    }
  }
  return {
    items: [{
      type: 'text',
      label: 'Confirmed reusable ability assets',
      content: block,
    }],
    assetIds,
  };
}

export async function buildRuntimeAssetContext(
  userId: string,
  conversationId: string,
  taskId?: string,
  executionId?: string,
  runtimeContext: import('../cognition/runtime-eligibility').AssetRuntimeContext = {},
): Promise<RuntimeContextItem[]> {
  return (await buildRuntimeAssetContextAssembly(userId, conversationId, taskId, executionId, runtimeContext)).items;
}

export async function buildRuntimeOntologyContext(
  userId: string,
  taskId: string,
  input: RuntimeOntologyContextInput,
): Promise<RuntimeContextItem[]> {
  try {
    const { shouldPreferOntologyMdForStanding } = await import('../cognition/ontology-md/standing');
    if (shouldPreferOntologyMdForStanding(userId)) {
      const { prepareCognitionBeforeTurn, recordOntologyMdReadReceipt } = await import('../cognition/harness/cognition-harness');
      const { ontologyMdReadRef, ontologyMdTaskContext } = await import('../cognition/ontology-md/task-read');
      const turnText = [input.taskText, input.topicQuery, input.purpose, input.taskKind].filter(Boolean).join('\n');
      const harness = await prepareCognitionBeforeTurn({
        userId, cid: taskId, fromUser: true, turnText, markdownOnly: true,
        ...ontologyMdTaskContext(input),
        allowedSkillIds: new Set(input.allowedSkillIds),
        disabledSkillIds: readDisabledSets(userId).skills,
      });
      harness.assertCurrent();
      if (!harness.promptAppend) return [];
      const refs = harness.standingItems.flatMap(item => {
        const ref = ontologyMdReadRef(item.moduleId, item.recordId, item.version, item.kind);
        return ref ? [ref] : [];
      });
      await recordOntologyMdReadReceipt(userId, taskId, refs, input.executionId);
      harness.assertCurrent();
      return [{ type: 'text', label: 'Task ontology', content: harness.promptAppend }];
    }

    const { buildTaskOntologyContext } = await import('../cognition/ontology/task-context');
    const result = await buildTaskOntologyContext({
      userId,
      taskText: input.taskText,
      context: {
        taskText: input.taskText,
        ...(input.purpose ? { purpose: input.purpose } : {}),
        ...(input.agentId ? { agentId: input.agentId } : {}),
        ...(input.projectId ? { projectId: input.projectId } : {}),
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
        ...(input.conversationKind ? { conversationKind: input.conversationKind } : {}),
        ...(input.fileKinds?.length ? { fileKinds: input.fileKinds } : {}),
      },
      ...(input.purpose ? { purpose: input.purpose } : {}),
      ...(input.taskKind ? { taskKind: input.taskKind } : {}),
      ...(input.topicQuery ? { topicQuery: input.topicQuery } : {}),
      injectedAssetIds: input.injectedAssetIds || [],
    });
    if (result.errorCode) {
      log.warn('task ontology context unavailable', { code: result.errorCode });
    }
    if (!result.promptBlock) return [];
    if (result.readRefs.length) {
      try {
        const { recordOntologyQueryReadReceipt } = await import('../cognition/ontology/query-receipt');
        await recordOntologyQueryReadReceipt(userId, taskId, result.readRefs, input.executionId);
      } catch (error) {
        log.warn('runtime ontology read receipt failed', { error: (error as Error).message });
      }
    }
    return [{ type: 'text', label: 'Task ontology', content: result.promptBlock }];
  } catch (error) {
    log.warn('runtime ontology context assembly failed', { error: (error as Error).message });
    return [];
  }
}


/** Pointer-only joint-v1 context. No body/read/use receipt is produced here.
 * A refresh rechecks the original admitted records without ranking a second
 * time; the controller separately re-derives live task/conversation scope. */
export async function buildRuntimeRulePointerContext(
  userId: string,
  conversationId: string,
  taskText: string,
  scope: OntologySourceContext,
  allowedSkillIds: readonly string[] = [],
): Promise<{ refresh: () => Promise<RuntimeContextItem[]> }> {
  const pointers = await import('../cognition/ontology/rule-pointers');
  const { shouldPreferOntologyMdForStanding } = await import('../cognition/ontology-md/standing');
  const markdownAuthority = shouldPreferOntologyMdForStanding(userId);
  const { prepareCognitionBeforeTurn } = await import('../cognition/harness/cognition-harness');
  const { ontologyMdReadRef, ontologyMdTaskContext } = await import('../cognition/ontology-md/task-read');
  const markdown = await prepareCognitionBeforeTurn({
    userId, cid: conversationId, fromUser: true, turnText: taskText, markdownOnly: true,
    ...ontologyMdTaskContext(scope),
    allowedSkillIds: new Set(allowedSkillIds),
    disabledSkillIds: readDisabledSets(userId).skills,
  }).catch(error => {
    log.warn('markdown rule pointer context unavailable', { error: (error as Error).name });
    return undefined;
  });
  const markdownPointers = [
    ...(markdown?.rulePointers ?? []),
    ...(markdown?.standingItems ?? []).filter(item => item.kind === 'rule').map(item => ({
      recordId: item.recordId, moduleId: item.moduleId, title: item.title,
      strength: item.strength ?? 'required', match: 'content' as const, score: 0,
      applicableWhen: [], forbiddenWhen: [],
    })),
  ].filter(pointer => ontologyMdReadRef(pointer.moduleId, pointer.recordId, 1, 'rule'))
    .map(pointer => ({ ...pointer, moduleId: `md:${pointer.moduleId}` }));
  const renderMarkdown = (): RuntimeContextItem[] => {
    if (!markdown || !markdownPointers.length && !markdown.linkedSkillBlock) return [];
    try { markdown.assertCurrent(); }
    catch {
      return [{ type: 'text', label: 'Markdown rule pointers',
        content: 'Markdown rule pointer coverage changed. Refresh with ontology_task_query before using these rules.' }];
    }
    const lines = pointers.renderRulePointerLines({ pointers: markdownPointers }, { maxChars: 1_650, maxLineChars: 550 });
    return [{ type: 'text', label: 'Markdown rule pointers', content: [
      ...(lines ? ['### Stored Markdown rules',
        lines,
        'Read the exact rule with ontology_task_query using query=recordId and module_id=module. Check any conditions and exceptions before use.'] : []),
      ...(markdown.linkedSkillBlock ? ['### Related Skills', markdown.linkedSkillBlock] : []),
    ].join('\n') }];
  };
  if (markdownAuthority) return { refresh: async () => renderMarkdown() };

  const sources = await import('../cognition/ontology/source-admission');
  const { readOntologyDocument } = await import('../cognition/ontology/service');
  const doc = readOntologyDocument(userId);
  const selection = await pointers.selectSourceAdmittedRulePointers(userId, taskText, scope);
  const render = (value: typeof selection): RuntimeContextItem[] => {
    const lines: string[] = [];
    if (value.pointers.length) lines.push('### Applicable stored rules (not read yet)',
      pointers.renderRulePointerLines({ pointers: value.pointers }));
    if (value.semanticPointers.length) lines.push('### Stored rule candidates (applicability unconfirmed)',
      'Semantic similarity is advisory only. Applicability is unknown: read and check the full rule before deciding whether it applies.',
      pointers.renderRulePointerLines({ pointers: value.semanticPointers }));
    if (!value.complete) lines.push('Rule pointer coverage is incomplete. Do not infer that no stored rules exist.');
    if (value.truncated) lines.push('The bounded rule scan was truncated; these pointers are not a complete check.');
    if (value.semanticDegraded) lines.push('Semantic ranking was unavailable; missing candidates do not establish absence or inapplicability.');
    if (!lines.length) return [];
    lines.push('Full text is not included. Read with ontology_task_query using query=recordId and module_id=module before relying on a rule. A pointer does not prove reading, adoption, execution or effectiveness.');
    return [{ type: 'text', label: 'Stored rule pointers', content: lines.join('\n') }];
  };
  return { refresh: async () => {
    if (shouldPreferOntologyMdForStanding(userId)) return [{ type: 'text',
      label: 'Stored rule pointers', content: 'Ontology changed. Use ontology_task_query to check the current store.' }];
    const current = readOntologyDocument(userId);
    // A changed ontology must be ranked in a later task, not silently mixed
    // with this selection or replaced with the old synchronous selector.
    if (current.revision !== doc.revision) return [
      ...render({ ...selection, pointers: [], semanticPointers: [], complete: false }), ...renderMarkdown(),
    ];
    const statuses = await sources.assessOntologySources(userId, current, scope);
    if (shouldPreferOntologyMdForStanding(userId)) return [];
    const admitted = (pointer: typeof selection.pointers[number]) => statuses.get(pointer.recordId) === 'allowed'
      && statuses.get(pointer.moduleId) === 'allowed'
      && isDeepStrictEqual(current.records[pointer.recordId], doc.records[pointer.recordId]);
    return [...render({ ...selection, pointers: selection.pointers.filter(admitted),
      semanticPointers: selection.semanticPointers.filter(admitted),
      complete: selection.complete && ![...statuses.values()].includes('unavailable') }), ...renderMarkdown()];
  } };
}
