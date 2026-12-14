/**
 * Unified Cognition Harness lifecycle layer (`beforeTurn` / `inLoop` / `afterTurn`).
 *
 * Centralizes knowledge assembly across BOTH homes (L1 standing `ONTOLOGY.md` rules,
 * conditional rule catalog, L1.5 on-demand rule pointers, cross-home `[[skill:]]`
 * pointers, and knowledge pointers), L2 tool read receipts, and after-turn honest
 * citation reconciliation so `bus.ts`, subagents, and background loops share one
 * deterministic, Markdown-first contract.
 */
import { createLogger } from '../../../logger';
import { safeId } from '../../../storage';
import { maskId } from '../../../util/log-redact';
import { userOntologyDir } from '../../../paths';
import { createReadInputProof } from '../../../util/read-input-proof';
import {
  renderStandingOntologyPromptBlock,
  selectStandingOntologyRecords,
  type StandingOntologyItem,
} from '../ontology/standing-injection';
import {
  renderRulePointerLines,
  selectSourceAdmittedRulePointers,
  type RulePointer,
} from '../ontology/rule-pointers';
import {
  listOntologyQueryReadReceipts,
  recordOntologyQueryReadReceipt,
  type OntologyQueryReadRef,
} from '../ontology/query-receipt';
import { readOntologyDocument } from '../ontology/service';
import { listOntologiesMd, ontologyMdFile, readOntologyMd } from '../ontology-md/store';
import { selectOntologyMdRulePointers } from '../ontology-md/rule-pointers';
import { ontologyMdVisibleToTask, selectStandingOntologyMd, shouldPreferOntologyMdForStanding } from '../ontology-md/standing';
import { readOntologyMdRecord } from '../ontology-md/query';
import { composeAssetContextBlock, formatKnowledgePointerLines, type RecallPromptCitation } from '../../recall/prompt-injection';
import type { RecallMessageCitation } from '../../group_chat/visibility';
import {
  collectLinkedSkillPointers,
  renderLinkedSkillPointerBlock,
  resolveInstalledSkillMeta,
  type HarnessSkillPointer,
} from './skill-bridge';

const log = createLogger('cognition.harness');

export interface CognitionBeforeTurnInput {
  userId: string;
  cid: string;
  fromUser: boolean;
  turnText: string;
  taskGoal?: string;
  ledgerResumeText?: string;
  agentId?: string;
  resolvedWorkspaceId?: string | null;
  projectId?: string;
  workspaceId?: string;
  recallCitations?: readonly RecallPromptCitation[];
  recallProfileBlock?: string;
  markdownOnly?: boolean;
  disabledSkillIds?: ReadonlySet<string>;
  allowedSkillIds?: ReadonlySet<string>;
  /** Turn/task run id under which L1 standing exposure is receipted so cited markers become usage receipts. */
  receiptRunId?: string;
}

export interface CognitionBeforeTurnBudget {
  standingChars: number;
  pointerChars: number;
  linkedSkillChars: number;
  totalChars: number;
}

export interface CognitionBeforeTurnResult {
  standingItems: StandingOntologyItem[];
  standingBlock: string;
  rulePointerBlock: string;
  semanticRulePointerBlock: string;
  promptAppend: string;
  rulePointers: RulePointer[];
  pointerCount: number;
  semanticPointerCount: number;
  assertCurrent(): void;
  catalogCount: number;
  linkedSkillPointers: HarnessSkillPointer[];
  linkedSkillBlock: string;
  budget: CognitionBeforeTurnBudget;
}

/**
 * Before-Turn Harness hook: assembles L1 standing ontology rules and conditional rule catalog
 * (from `ONTOLOGY.md`), L1.5 on-demand rule pointers (deduplicated against L1), cross-home
 * `[[skill:]]` pointers, and knowledge pointers without blocking first-token generation.
 */
export async function prepareCognitionBeforeTurn(
  input: CognitionBeforeTurnInput,
): Promise<CognitionBeforeTurnResult> {
  let standingItems: StandingOntologyItem[] = [];
  let standingBlock = '';
  let rulePointerBlock = '';
  let rulePointers: RulePointer[] = [];
  let semanticRulePointerBlock = '';
  let pointerCount = 0;
  let semanticPointerCount = 0;
  const proof = createReadInputProof();
  const markdownOnly = input.markdownOnly || shouldPreferOntologyMdForStanding(input.userId);
  let catalogCount = 0;
  let linkedSkillPointers: HarnessSkillPointer[] = [];
  let linkedSkillBlock = '';

  const scope = {
    agentId: input.agentId, resolvedWorkspaceId: input.resolvedWorkspaceId,
    ...(input.projectId ? { projectId: input.projectId } : {}),
    ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
  };

  if (input.fromUser) {
    if (markdownOnly) {
      proof.directory(userOntologyDir(input.userId));
      for (const doc of listOntologiesMd(input.userId)) {
        if (ontologyMdVisibleToTask(doc, scope)) proof.file(ontologyMdFile(input.userId, doc.id));
      }
    }
    try {
      const standing = markdownOnly ? selectStandingOntologyMd(input.userId, scope) : selectStandingOntologyRecords(input.userId, scope);
      standingItems = standing.items;
      // Preserve conditional catalog emitted by `selectStandingOntologyMd` instead of re-rendering `items` alone.
      standingBlock = standing.promptBlock || renderStandingOntologyPromptBlock(standing.items);
      if ('catalog' in standing && Array.isArray((standing as { catalog?: unknown[] }).catalog)) {
        catalogCount = (standing as { catalog: unknown[] }).catalog.length;
      }
    } catch (error) {
      log.warn('harness standing ontology injection failed', {
        cid: maskId(input.cid),
        error: error instanceof Error ? error.message : String(error),
      });
    }

    const standingRecordIds = new Set(standingItems.map((entry) => entry.recordId));
    // L1 exposure receipt: injected general rules carry citation markers; receipting the exact
    // versions lets a later citation in the persisted answer become an honest usage receipt.
    if (input.receiptRunId && standingItems.length) {
      const refs: OntologyQueryReadRef[] = standingItems
        .filter((item) => /^md(?:-(?:rule|entity|concept))?:/.test(item.recordId))
        .slice(0, 150)
        .map((item) => ({
          moduleId: item.moduleId,
          recordId: item.recordId,
          recordVersion: Math.max(1, Math.trunc(item.version || 1)),
          kind: item.kind === 'assertion' ? 'assertion' : 'rule',
          sourceKind: 'user',
        }));
      if (refs.length) {
        await recordOntologyQueryReadReceipt(input.userId, input.receiptRunId, refs).catch((error) => {
          log.warn('harness standing exposure receipt failed', {
            cid: maskId(input.cid),
            error: error instanceof Error ? error.message : String(error),
          });
        });
      }
    }
    const rawTurn = String(input.turnText || '').trim();
    const extraParts = [input.taskGoal || '', input.ledgerResumeText || '']
      .map((part) => String(part).trim())
      .filter((part) => Boolean(part) && !rawTurn.includes(part));
    const combinedTurnText = [rawTurn, ...extraParts].filter(Boolean).join('\n');
    const matchedRuleIds: string[] = [];

    try {
      const selection = markdownOnly
        ? { ...selectOntologyMdRulePointers(input.userId, combinedTurnText, scope), semanticPointers: [] }
        : await selectSourceAdmittedRulePointers(input.userId, combinedTurnText, scope);
      const filteredPointers = selection.pointers.filter((p) => !standingRecordIds.has(p.recordId));
      const filteredSemantic = selection.semanticPointers.filter((p) => !standingRecordIds.has(p.recordId));
      pointerCount = filteredPointers.length;
      rulePointers = filteredPointers;
      semanticPointerCount = filteredSemantic.length;
      for (const p of filteredPointers) matchedRuleIds.push(p.recordId);
      for (const p of filteredSemantic) matchedRuleIds.push(p.recordId);
      rulePointerBlock = renderRulePointerLines({ pointers: filteredPointers });
      semanticRulePointerBlock = filteredSemantic.length
        ? renderRulePointerLines({ pointers: filteredSemantic })
        : '';
    } catch (error) {
      log.warn('harness rule pointer injection failed', {
        cid: maskId(input.cid),
        error: error instanceof Error ? error.message : String(error),
      });
    }

    try {
      linkedSkillPointers = collectLinkedSkillPointers(input.userId, {
        turnText: combinedTurnText,
        scope,
        matchedRuleIds,
        disabledSkillIds: input.disabledSkillIds,
        allowedSkillIds: input.allowedSkillIds,
      });
      linkedSkillBlock = renderLinkedSkillPointerBlock(linkedSkillPointers);
    } catch (error) {
      log.warn('harness linked skill pointer resolution failed', {
        cid: maskId(input.cid),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  let promptAppend = '';
  try {
    const knowledgePointers = input.recallCitations?.length ? formatKnowledgePointerLines(input.recallCitations) : '';
    promptAppend = composeAssetContextBlock({
      ...(standingBlock ? { standingOntology: standingBlock } : {}),
      ...(knowledgePointers ? { pointers: knowledgePointers } : {}),
      ...(rulePointerBlock ? { rulePointers: rulePointerBlock } : {}),
      ...(semanticRulePointerBlock ? { semanticRulePointers: semanticRulePointerBlock } : {}),
      ...(linkedSkillBlock ? { linkedSkills: linkedSkillBlock } : {}),
      ...(input.recallProfileBlock ? { profile: input.recallProfileBlock } : {}),
    });
  } catch (error) {
    log.warn('harness asset context compose failed; falling back to concatenation', {
      cid: maskId(input.cid),
      error: error instanceof Error ? error.message : String(error),
    });
    promptAppend = [standingBlock, input.recallProfileBlock || '', rulePointerBlock, semanticRulePointerBlock, linkedSkillBlock]
      .filter(Boolean)
      .join('\n\n');
  }

  const budget: CognitionBeforeTurnBudget = {
    standingChars: standingBlock.length,
    pointerChars: rulePointerBlock.length + semanticRulePointerBlock.length,
    linkedSkillChars: linkedSkillBlock.length,
    totalChars: promptAppend.length,
  };

  proof.assertCurrent();
  return {
    standingItems,
    standingBlock,
    rulePointerBlock,
    semanticRulePointerBlock,
    promptAppend,
    rulePointers,
    pointerCount,
    semanticPointerCount,
    assertCurrent: proof.assertCurrent,
    catalogCount,
    linkedSkillPointers,
    linkedSkillBlock,
    budget,
  };
}

/**
 * In-Loop Harness hook: records honest L2 read receipts whenever `cognition_ontology_query`
 * returns live `ONTOLOGY.md` rules, entities, or document excerpts.
 */
export async function recordOntologyMdReadReceipt(
  userId: string,
  runId: string | undefined,
  refs: readonly OntologyQueryReadRef[],
  executionId?: string,
): Promise<{ id?: string; status: 'recorded' | 'no_turn_id' | 'no_result_refs' | 'unavailable' }> {
  if (!runId) return { status: 'no_turn_id' };
  if (!refs.length) return { status: 'no_result_refs' };
  try {
    const receipt = await recordOntologyQueryReadReceipt(userId, runId, [...refs], executionId);
    return receipt ? { id: receipt.id, status: 'recorded' } : { status: 'no_result_refs' };
  } catch (error) {
    log.warn('harness ontology-md read receipt failed', {
      userId: maskId(userId),
      runId: maskId(runId),
      error: error instanceof Error ? error.message : String(error),
    });
    return { status: 'unavailable' };
  }
}

export type PersistedHarnessCitation = RecallMessageCitation;

export interface CognitionAfterTurnInput {
  userId: string;
  cid: string;
  turnId: string;
  activeKstarTaskId?: string;
  turnSuccess: boolean;
  isCommander: boolean;
  includeSubagentCitations?: boolean;
  standingItems: readonly Pick<StandingOntologyItem, 'recordId' | 'moduleId' | 'kind' | 'title' | 'version'>[];
  existingCitationIds: readonly string[];
  markdownOnly?: boolean;
  workspaceId?: string;
  agentId?: string;
  resolvedWorkspaceId?: string | null;
  projectId?: string;
  invokedSkillIds?: readonly string[];
}

export interface CognitionAfterTurnResult {
  addedCitations: PersistedHarnessCitation[];
  l2ReadRecordIds: string[];
  invokedSkillCitationIds: string[];
}

function resolveMdCitationRef(
  userId: string,
  recordId: string,
): { title: string; kind: 'rule' | 'assertion'; version: number } | null {
  const m = /^md-(rule|entity|concept):([^:]+):(.+)$/.exec(recordId);
  if (m) {
    const [, kindRaw, ontId, label] = m;
    if (!safeId(ontId)) return null;
    const doc = readOntologyMd(userId, ontId);
    if (!doc || doc.parsed.meta.status !== 'active' || doc.parsed.meta.access !== 'task') return null;
    return {
      title: label,
      kind: kindRaw === 'rule' ? 'rule' : 'assertion',
      version: doc.parsed.meta.version,
    };
  }
  if (recordId.startsWith('md:')) {
    const ontId = recordId.slice(3);
    if (!safeId(ontId)) return null;
    const doc = readOntologyMd(userId, ontId);
    if (!doc || doc.parsed.meta.status !== 'active' || doc.parsed.meta.access !== 'task') return null;
    return { title: doc.parsed.meta.title, kind: 'assertion', version: doc.parsed.meta.version };
  }
  return null;
}

/**
 * After-Turn Harness hook: reconciles honest L1 standing citations, L2 `cognition_ontology_query`
 * read citations across BOTH `ONTOLOGY.md` and legacy records, AND genuinely invoked skills.
 */
export async function finalizeCognitionAfterTurn(
  input: CognitionAfterTurnInput,
): Promise<CognitionAfterTurnResult> {
  const addedCitations: PersistedHarnessCitation[] = [];
  const l2ReadRecordIds: string[] = [];
  const invokedSkillCitationIds: string[] = [];
  if (!input.turnSuccess || (!input.isCommander && !input.includeSubagentCitations)) {
    return { addedCitations, l2ReadRecordIds, invokedSkillCitationIds };
  }

  const seenKeys = new Set(input.existingCitationIds.filter(Boolean));
  const standingIdSet = new Set(input.standingItems.map((item) => item.recordId));
  const markdownOnly = input.markdownOnly || shouldPreferOntologyMdForStanding(input.userId);
  const turnTag = input.turnId.replace(/[^A-Za-z0-9_-]/g, '').slice(-24) || 'turn';

  for (const standing of input.standingItems) {
    if (seenKeys.has(standing.recordId)) continue;
    seenKeys.add(standing.recordId);
    addedCitations.push({
      asset_id: standing.recordId,
      record_id: standing.recordId,
      title: standing.title,
      type: standing.kind === 'rule' ? 'rule' : 'fact',
      version: String(standing.version),
      scope: 'standing',
      projection_id: `standing-${turnTag}`,
      match_method: 'standing_preference',
      home: 'ontology',
      home_label: standing.kind === 'rule' ? '本体·规则' : '本体·陈述',
      home_kind: standing.kind,
      home_id: standing.recordId,
      home_title: standing.title,
    });
  }

  for (const rawSkillId of input.invokedSkillIds || []) {
    const skillId = String(rawSkillId || '').trim();
    if (!skillId || !safeId(skillId)) continue;
    const assetKey = `skill-${skillId}`;
    if (seenKeys.has(skillId) || seenKeys.has(assetKey)) continue;
    seenKeys.add(skillId);
    seenKeys.add(assetKey);
    const meta = resolveInstalledSkillMeta(input.userId, skillId, { agentId: input.agentId });
    const title = meta?.title || skillId;
    addedCitations.push({
      asset_id: assetKey,
      record_id: assetKey,
      title,
      type: 'skill_method',
      version: meta?.version || '1',
      scope: 'skill_invoked',
      projection_id: `skill-invoked-${turnTag}`,
      match_method: 'skill_invoked',
      home: 'skill',
      home_label: '认知技能',
      home_kind: 'bundle',
      home_id: skillId,
      home_title: title,
    });
    invokedSkillCitationIds.push(skillId);
  }

  try {
    const queryKeys = [
      input.turnId,
      ...(input.activeKstarTaskId && input.activeKstarTaskId !== input.turnId ? [input.activeKstarTaskId] : []),
    ];
    const receiptLists = await Promise.all(
      queryKeys.map((key) => listOntologyQueryReadReceipts(input.userId, key).catch(() => [])),
    );
    const readReceipts = receiptLists.flat();
    if (readReceipts.length) {
      let legacyDoc: ReturnType<typeof readOntologyDocument> | null | undefined;
      for (const rec of readReceipts) {
        for (const ref of rec.recordRefs) {
          if (ref.kind === 'reference') continue;
          // Exposure through L1 is not an on-demand L2 read.
          if (standingIdSet.has(ref.recordId)) continue;

          // 1. Prefer native ONTOLOGY.md resolution for md-* references.
          const mdRecord = markdownOnly ? readOntologyMdRecord(input.userId, ref.recordId, {
            context: { agentId: input.agentId, resolvedWorkspaceId: input.resolvedWorkspaceId, workspaceId: input.workspaceId, projectId: input.projectId },
          }) : undefined;
          const mdHit = markdownOnly && (!mdRecord || mdRecord.accessible === false) ? null : resolveMdCitationRef(input.userId, ref.recordId);
          if (mdHit) {
            if (!l2ReadRecordIds.includes(ref.recordId)) l2ReadRecordIds.push(ref.recordId);
            if (seenKeys.has(ref.recordId)) continue;
            seenKeys.add(ref.recordId);
            addedCitations.push({
              asset_id: ref.recordId,
              record_id: ref.recordId,
              title: mdHit.title,
              type: mdHit.kind === 'rule' ? 'rule' : 'fact',
              version: String(ref.recordVersion || mdHit.version || 1),
              scope: 'ontology_query',
              projection_id: `ont-read-${turnTag}`,
              match_method: 'ontology',
              home: 'ontology',
              home_label: mdHit.kind === 'rule' ? '本体·规则' : '本体·陈述',
              home_kind: mdHit.kind,
              home_id: ref.recordId,
              home_title: mdHit.title,
            });
            continue;
          }

          // 2. Fallback to legacy JSON store resolution for historical records.
          if (markdownOnly || ref.kind !== 'rule' && ref.kind !== 'assertion') continue;
          if (legacyDoc === undefined) {
            try { legacyDoc = readOntologyDocument(input.userId); } catch { legacyDoc = null; }
          }
          const record = legacyDoc?.records[ref.recordId];
          if (!record || record.status !== 'active' || record.access !== 'task') continue;
          if (!l2ReadRecordIds.includes(ref.recordId)) l2ReadRecordIds.push(ref.recordId);
          if (seenKeys.has(ref.recordId)) continue;
          seenKeys.add(ref.recordId);
          let title = '';
          if (record.kind === 'rule') title = record.name;
          else if (record.kind === 'assertion') {
            const subj = legacyDoc!.records[record.subjectId];
            const def = legacyDoc!.records[record.definitionId];
            const subjName = subj && 'name' in subj ? subj.name : record.subjectId;
            const defName = def && 'name' in def ? def.name : record.definitionId;
            title = `${subjName} · ${defName}`;
          }
          if (!title) continue;
          addedCitations.push({
            asset_id: record.id,
            record_id: record.id,
            title,
            type: record.kind === 'rule' ? 'rule' : 'fact',
            version: String(ref.recordVersion || record.version || 1),
            scope: 'ontology_query',
            projection_id: `ont-read-${turnTag}`,
            match_method: 'ontology',
            home: 'ontology',
            home_label: record.kind === 'rule' ? '本体·规则' : '本体·陈述',
            home_kind: record.kind === 'rule' ? 'rule' : 'assertion',
            home_id: record.id,
            home_title: title,
          });
        }
      }
    }
  } catch (error) {
    log.warn('harness after-turn citation reconciliation failed', {
      cid: maskId(input.cid),
      error: error instanceof Error ? error.message : String(error),
    });
  }

  return { addedCitations, l2ReadRecordIds, invokedSkillCitationIds };
}

export function resolveOntologyMdDeepLink(
  userId: string,
  rawId: string,
): { home: 'ontology'; id: string; moduleId: string; recordId: string } | null {
  const m = /^md-(?:rule|entity|concept):([^:]+):.+$/.exec(rawId);
  const ontId = m ? m[1] : rawId.startsWith('md:') ? rawId.slice(3) : '';
  if (!ontId || !safeId(ontId)) return null;
  const doc = readOntologyMd(userId, ontId);
  if (!doc) return null;
  return { home: 'ontology', id: rawId, moduleId: doc.id, recordId: rawId };
}

export function resolveCognitionHarnessDeepLink(
  userId: string,
  rawId: string,
): { home: 'ontology'; id: string; moduleId: string; recordId: string } | { home: 'skill'; id: string; skillId: string; recordId: string } | null {
  const mdLink = resolveOntologyMdDeepLink(userId, rawId);
  if (mdLink) return mdLink;
  if (rawId.startsWith('skill-') || rawId.startsWith('skill:')) {
    const skillId = rawId.slice(6).trim();
    if (!skillId || !safeId(skillId)) return null;
    const meta = resolveInstalledSkillMeta(userId, skillId);
    if (!meta) return null;
    return { home: 'skill', id: rawId, skillId: meta.skillId, recordId: rawId };
  }
  return null;
}
