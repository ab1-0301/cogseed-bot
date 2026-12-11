import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  buildGrowthQueue, buildGrowthUpdatePayload, confirmSkillEvolutionProposal, deferCognitionCandidate,
  directInboxActions, growthCandidateTitle, growthContentCategory, growthOntologyRecheckRequired,
  growthReadbackMatches, growthUpdateReadbackMatches, isSkillEvolutionPending, promoteCognitionCandidate,
  promoteSkillEvolutionProposal, readCognitionGrowthCandidate, readCognitionGrowthCandidates, readCognitionGrowthEvidence, readCognitionInbox,
  readCognitionSourceMessage, readSkillEvolutionProposals, rejectCognitionCandidate, resolveInboxItem, updateCognitionCandidate,
  type GrowthCandidate, type GrowthCandidateEdit, type GrowthEvidence, type InboxAction, type InboxItem,
  type SkillEvolutionProposal,
} from '../api/cognitionWorkspace';
import type { useI18n } from '../i18n';
import { ContactsDialog } from './ContactsDialog';
import { LegacyIcon } from './LegacyIcon';
import '../../../renderer/modules/ui-tabs.js';
import './cognition-growth.css';

type T = ReturnType<typeof useI18n>['t'];
type AccountGeneration = { current: number };
type Props = { t: T; accountGeneration: AccountGeneration };
type GrowthTab = 'attention' | 'done';
type Phase = 'loading' | 'ready' | 'failed';
type Loadable<T> = { phase: Phase; items: T[]; error: string };
type CandidateAction = 'promote' | 'reject' | 'defer';

const { uiTabs, hydrateUiTabs } = window as typeof window & {
  uiTabs(options: {
    className: string; ariaLabel: string; value: GrowthTab;
    items: { value: GrowthTab; label: string; count: number; attrs: Record<string, string> }[];
  }): string;
  hydrateUiTabs(container: HTMLElement): void;
};

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function errorCode(cause: unknown): string {
  return String((cause as { code?: unknown } | undefined)?.code || '');
}

function dateLabel(value?: string): string {
  if (!value) return '';
  const at = Date.parse(value);
  return Number.isFinite(at) ? new Date(at).toLocaleString() : value;
}

function useLoadable<T>(accountGeneration: AccountGeneration, reader: () => Promise<T[]>) {
  const [state, setState] = useState<Loadable<T>>({ phase: 'loading', items: [], error: '' });
  const mounted = useRef(false);
  const token = useRef(0);
  const reload = useCallback(async (background = false): Promise<T[] | null> => {
    const request = ++token.current;
    const account = accountGeneration.current;
    const current = () => mounted.current && token.current === request && account === accountGeneration.current;
    if (!background) setState(previous => ({ ...previous, phase: 'loading', error: '' }));
    try {
      const items = await reader();
      if (!current()) return null;
      setState({ phase: 'ready', items, error: '' });
      return items;
    } catch (cause) {
      if (!current()) return null;
      // A failed refresh keeps the last readable list; the error is shown
      // beside it. It must never turn "read failed" into "nothing to do".
      setState(previous => previous.items.length
        ? { phase: 'ready', items: previous.items, error: errorText(cause) }
        : { phase: 'failed', items: [], error: errorText(cause) });
      return null;
    }
  }, [accountGeneration, reader]);
  useEffect(() => {
    mounted.current = true;
    void reload();
    return () => {
      mounted.current = false;
      token.current += 1;
    };
  }, [reload]);
  return { state, reload };
}

function GrowthTabs({ t, value, attentionCount, doneCount, onChange }: {
  t: T; value: GrowthTab; attentionCount: number; doneCount: number; onChange: (next: GrowthTab) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const container = host.current;
    if (!container) return;
    const focused = container.contains(document.activeElement);
    container.innerHTML = uiTabs({
      className: 'cognition-growth-tabs',
      ariaLabel: t('cognition.growth_views', '需要关注与已处理'),
      value,
      items: [
        { value: 'attention', label: t('cognition.growth_view_attention', '需要关注'), count: attentionCount,
          attrs: { 'data-cognition-growth-tab': 'attention' } },
        { value: 'done', label: t('cognition.growth_view_done', '已处理'), count: doneCount,
          attrs: { 'data-cognition-growth-tab': 'done' } },
      ],
    });
    hydrateUiTabs(container);
    const select = (event: Event) => {
      const next = (event as CustomEvent<{ value: GrowthTab }>).detail.value;
      if (next === 'attention' || next === 'done') onChange(next);
    };
    container.addEventListener('ui-tabs-change', select);
    if (focused) container.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
    return () => container.removeEventListener('ui-tabs-change', select);
  }, [attentionCount, doneCount, onChange, t, value]);
  return <div ref={host} />;
}

function scopeValues(candidate: GrowthCandidate): string[] {
  return String(candidate.suggestedScope || '').split(',').map(value => value.trim()).filter(Boolean);
}

function scopeLabel(t: T, candidate: GrowthCandidate): string {
  const values = scopeValues(candidate);
  if (!values.length) return t('cognition.activity_scope_unknown', '范围待核对');
  const labels: Record<string, [string, string]> = {
    general: ['cognition.capture.scope_general', '跨任务通用'],
    personal: ['cognition.capture.scope_personal', '个人偏好与身份'],
    report: ['cognition.capture.scope_report', '报告'],
    code: ['cognition.capture.scope_code', '编程'],
    review: ['cognition.capture.scope_review', '审查与评审'],
    product: ['cognition.capture.scope_product', '产品工作'],
  };
  return values.map(value => {
    const entry = labels[value.toLocaleLowerCase()];
    return entry ? t(entry[0], entry[1]) : value;
  }).join('、');
}

function typeLabel(t: T, candidate: GrowthCandidate): string {
  const labels: Record<string, [string, string]> = {
    cognition: ['cognition.growth_type_cognition', '认知内容'],
    personal: ['ws.asset_type.personal', '个人身份与偏好'],
    rule: ['ws.asset_type.rule', '决策规则与方法'],
    template: ['ws.asset_type.template', '文档模板及项目事实'],
    skill_method: ['ws.asset_type.skill_method', '可复用的技能'],
    fact: ['cognition.asset_category_fact', '事实与知识'],
  };
  const entry = labels[String(candidate.suggestedType || '')];
  return entry ? t(entry[0], entry[1]) : t('cognition.growth_type_other', '其他');
}

function riskLabel(t: T, candidate: GrowthCandidate): string {
  const labels: Record<string, [string, string]> = {
    low: ['cognition.capture.risk_low', '低'],
    medium: ['cognition.capture.risk_medium', '中'],
    high: ['cognition.capture.risk_high', '高'],
  };
  const entry = labels[String(candidate.risk || '')];
  return entry ? t(entry[0], entry[1]) : t('cognition.growth_type_other', '其他');
}

function statusLabel(t: T, candidate: GrowthCandidate): string {
  if (candidate.contentPurgedAt) return t('cognition.content_purged', '内容已清除');
  if (candidate.ontologyHandoff?.status === 'integrated' || candidate.status === 'integrated')
    return t('cognition.activity_outcome_integrated', '已纳入本体');
  if (candidate.status === 'confirmed') return t('cognition.activity_outcome_confirmed', '已保存');
  if (candidate.status === 'rejected') return t('cognition.activity_outcome_rejected', '已拒绝');
  if (candidate.status === 'ignored') return t('cognition.activity_outcome_ignored', '已忽略');
  if (candidate.status === 'expired') return t('cognition.activity_outcome_expired', '已过期');
  if (candidate.status === 'superseded') return t('cognition.candidate_status_expired', '已失效');
  if (candidate.status === 'failed') return t('cognition.candidate_status_failed', '处理失败');
  if (candidate.status === 'deferred' || candidate.capabilities.isSnoozed)
    return t('cognition.activity_deferred_result', '稍后 · 待处理');
  if (candidate.capabilities.displayState === 'retired')
    return t('cognition.candidate_status_retired', '旧资产候选');
  if (candidate.capabilities.displayState === 'weak_evidence')
    return t('cognition.candidate_status_weak_evidence', '证据不足');
  if (candidate.capabilities.eligibility === 'ineligible')
    return t('cognition.activity_attention_content', '需修改内容后重核');
  return t('cognition.candidate_status_pending', '待确认');
}

function reasonLabel(t: T, candidate: GrowthCandidate): string {
  if (candidate.contentPurgedAt) return t('cognition.content_purged', '内容已清除');
  if (candidate.capabilities.isSnoozed) return t('cognition.activity_deferred_result', '稍后 · 待处理');
  if (candidate.ontologyHandoff || ['confirmed', 'integrated', 'rejected', 'ignored', 'expired', 'superseded'].includes(candidate.status))
    return statusLabel(t, candidate);
  const reasons = candidate.capabilities.ineligibleReasons ?? [];
  if (reasons.includes('type_conflicts_with_existing'))
    return t('cognition.activity_attention_conflict', '需裁定冲突');
  if (reasons.some(reason => ['rule_boundary_required', 'rule_missing_boundary'].includes(reason)))
    return t('cognition.activity_attention_boundary', '需补充边界');
  if (candidate.capabilities.displayState === 'weak_evidence' || reasons.includes('evidence_missing'))
    return t('cognition.activity_attention_evidence', '需补充或核对证据');
  if (candidate.capabilities.eligibility === 'ineligible')
    return t('cognition.activity_attention_content', '需修改内容后重核');
  const labels: Record<string, [string, string]> = {
    create: ['cognition.activity_decision_create', '确认保存'],
    update: ['cognition.activity_decision_update', '核对更新'],
    limit_scope: ['cognition.activity_decision_limit_scope', '核对范围'],
    pause: ['cognition.activity_decision_pause', '确认停用'],
    keep_current: ['cognition.activity_decision_keep_current', '确认保留现有内容'],
    reject: ['cognition.activity_decision_reject', '确认忽略'],
  };
  const entry = labels[String(candidate.suggestedAction || 'create')];
  return entry ? t(entry[0], entry[1]) : t('cognition.activity_check', '需要核对');
}

function sourceLabel(t: T, candidate: GrowthCandidate): string {
  if (candidate.origin === 'manual') return t('cognition.source_manual', '手动输入');
  const signal = candidate.learningSignal as { source?: unknown } | null | undefined;
  if (signal && String(signal.source || '') === 'preference_scan')
    return t('cognition.source_pref_scan', '偏好扫描');
  if (signal || candidate.learningProvenance || candidate.origin === 'kstar')
    return t('cognition.source_kstar_review', '任务复盘');
  if (candidate.origin === 'teaching') return t('cognition.source_teaching', '教学记录');
  return t('cognition.source_capture', '会话整理');
}

function promoteLabel(t: T, candidate: GrowthCandidate): string {
  if (candidate.proposalTarget === 'ontology') return t('cognition.ontology_proposal_save', '保存本体变化');
  if (['update', 'limit_scope'].includes(String(candidate.suggestedAction || '')) && candidate.targetAssetId)
    return t('recall.asset_approval.confirm', '保存更新');
  return t('cognition.candidate_save_and_use', '保存');
}

function sourceKindLabel(t: T, ref: GrowthEvidence['ref']): string {
  const kind = String(ref.kind || '');
  if (kind === 'conversation' || kind === 'message') return t('cognition.source_conversation', '会话');
  if (kind === 'artifact_file' || kind === 'artifact') return t('cognition.source_artifact', 'Artifact 与文件');
  if (kind === 'execution_evaluation' || kind === 'execution') return t('cognition.growth_source_execution', '任务复盘');
  if (kind === 'user_teaching_signal') return t('cognition.growth_source_teaching', '教学记录');
  if (kind === 'authorized_external_system') return t('cognition.growth_source_external', '外部系统');
  return t('cognition.evidence_fallback', '来源记录');
}

function evidenceStateText(t: T, item: GrowthEvidence): string {
  if (item.state === 'available') return '';
  if (item.state === 'unavailable') return t('cognition.source_unavailable_label', '来源记录不可用');
  if (item.state === 'missing') return t('cognition.growth_evidence_missing', '来源记录不存在');
  if (item.state === 'read_failed') return t('cognition.activity_source_unavailable', '当前无法读取此来源，不能核对原文；其他可用来源仍可逐项查看。');
  if (item.state === 'changed') return t('cognition.activity_source_changed', '来源内容发生变化，需要重新核对原文。');
  if (item.state === 'ambiguous') return t('cognition.activity_source_ambiguous', '找到多处相同原文，尚未确定引用位置。');
  if (item.state === 'unmatched') return t('cognition.activity_source_unmatched', '来源线索已保留，但未在对应消息或附件中找到原文。');
  if (item.state === 'unrecorded') return t('cognition.growth_evidence_no_excerpt', '此来源未保留可读的原文摘录。');
  return '';
}

function candidateErrorText(t: T, cause: unknown): string {
  if (!errorCode(cause)) return errorText(cause);
  if (errorCode(cause) === 'two_homes_target_retired')
    return t('cognition.candidate_error_two_homes_retired', '资产库已退役：新知识只能保存到本体或技能包，这条旧资产候选不能再确认。');
  if (errorCode(cause) === 'baseline_changed')
    return t('cognition.candidate_error_changed_during_confirmation', '确认过程中这条候选被改动过，当前内容可能已更新。请重新核对后再确认。');
  if (errorCode(cause) === 'recall_candidate_terminal')
    return t('cognition.candidate_error_terminal', '这条候选已经处理过了（已确认、已拒绝或已失效），不能再改。');
  if (errorCode(cause) === 'recall_candidate_evidence_insufficient')
    return t('cognition.candidate_error_evidence_insufficient', '证据不足：补上可追溯的证据引用后才能确认。');
  if (errorCode(cause) === 'recall_candidate_risk_gate')
    return t('cognition.candidate_error_risk_gate', '这是高风险变更，需要你单独确认后才能保存。');
  if (errorCode(cause) === 'recall_candidate_not_found')
    return t('cognition.candidate_error_not_found', '这条候选已经不在了，可能已被处理或已过期。');
  if (errorCode(cause) === 'recall_candidate_content_too_long')
    return t('cognition.candidate_error_content_too_long', '内容太长，先精简后再保存。');
  if (errorCode(cause) === 'ontology_meaning_unresolved')
    return t('cognition.candidate_error_ontology_unresolved', '本体建议还有未明确的含义，先核对再保存。');
  if (errorCode(cause) === 'recall_candidate_similar_asset')
    return t('cognition.candidate_error_similar_asset', '检测到与现有资产高度相似——确认是新条目，还是同一条的修订（改为更新）。');
  if (errorCode(cause) === 'recall_candidate_duplicate')
    return t('cognition.candidate_error_duplicate', '已经有一条内容相同的候选，先去处理那一条。');
  if (errorCode(cause) === 'recall_candidate_unknown_source')
    return t('cognition.candidate_error_unknown_source', '有一条证据引用在来源列表里找不到，不能保存。证据只能从真实来源中选取。');
  if (errorCode(cause) === 'recall_candidate_handoff_incomplete')
    return t('cognition.candidate_error_handoff_incomplete', '上一次确认没有走完，资产还没落定。先重试确认，再修改内容。');
  if (errorCode(cause) === 'recall_candidate_scope_policy_mismatch')
    return t('cognition.candidate_error_scope_mismatch', '这条建议与目标资产的使用范围不一致，不能合并更新。请保存为新资产，或选择范围相同的目标。');
  if (errorCode(cause) === 'recall_candidate_security_blocked')
    return t('cognition.candidate_error_security_blocked', '内容被认知安全闸门拦下，不能沉淀为资产。');
  if (errorCode(cause) === 'recall_capture_not_review_ready')
    return t('cognition.candidate_error_capture_not_review_ready', '它所属的整理任务还没到可复核状态，稍后再确认。');
  if (errorCode(cause) === 'recall_capture_writing')
    return t('cognition.candidate_error_capture_writing', '它所属的整理任务正在写入，等这一次写完再试。');
  return t('cognition.candidate_error_generic', '这次操作没有完成，请稍后重试。');
}

function inboxErrorText(t: T, cause: unknown): string {
  if (errorCode(cause) === 'promotion_gate_rejected')
    return t('cognition.inbox_error_gate_rejected', '选边已生效，但保留的这一条还需要你到「待我处理」的候选详情里完成确认。');
  if (errorCode(cause) === 'version_conflict')
    return t('cognition.inbox_error_version_conflict', '这条资产刚被别的改动更新过（版本冲突），请重试。');
  if (errorCode(cause) === 'unsupported_item_kind')
    return t('cognition.inbox_error_item_kind_unsupported', '这条待办指向的对象已不存在或不能再在这里处置，请刷新列表查看最新状态。');
  if (errorCode(cause) === 'unsupported_action')
    return t('cognition.inbox_error_action_unsupported', '这个操作不适用于这条待办，请刷新后查看最新状态。');
  return errorText(cause);
}

function inboxActionLabel(t: T, action: InboxAction, item: InboxItem): string {
  if (action === 'claim') return t('cognition.inbox_action_claim', '保留这一条');
  if (action === 'approve') return t('cognition.scan_adjustment_approve', '批准并写入');
  if (action === 'reject' && item.kind === 'scan_adjustment') return t('cognition.scan_adjustment_reject', '拒绝');
  if (action === 'reject') return t('cognition.inbox_action_reject', '拒绝');
  return t('cognition.inbox_action_ignore', '忽略');
}

type SourceTarget = {
  conversationId: string;
  messageId: string;
  title?: string;
  location?: string;
};

function EvidenceBlock({ t, candidate, state, onRetry, onOpenSource }: {
  t: T;
  candidate: GrowthCandidate;
  state: { id: string; phase: Phase; items: GrowthEvidence[]; error: string } | null;
  onRetry: () => void;
  onOpenSource: (target: SourceTarget) => void;
}) {
  const loaded = state && state.id === candidate.id ? state : null;
  const count = loaded?.phase === 'ready' ? loaded.items.length : 0;
  return <section className="cognition-growth-evidence" data-cognition-growth-evidence>
    <div className="cognition-growth-evidence-head">
      <h4>{t('cognition.growth_evidence_title', '来源证据')}</h4>
      {count > 0 && <span className="cognition-workspace-note">{count}</span>}
    </div>
    {(!loaded || loaded.phase === 'loading')
      && <p className="state-row" role="status">{t('cognition.growth_evidence_loading', '正在读取来源证据…')}</p>}
    {loaded?.phase === 'failed' && <>
      <p className="plugin-install-error" role="alert">{t('cognition.growth_evidence_failed', '来源证据读取失败')} · {loaded.error}</p>
      <button type="button" className="text-button" onClick={onRetry}>{t('rendererNext.retry', '重试')}</button>
    </>}
    {loaded?.phase === 'ready' && loaded.items.length === 0
      && <p className="section-empty">{t('cognition.growth_evidence_empty', '没有可核对的来源记录')}</p>}
    {loaded?.phase === 'ready' && loaded.items.length > 0
      && <ul className="cognition-growth-evidence-list">
        {loaded.items.map((item, index) => {
          const title = item.title || item.ref.title
            || (item.ref.kind === 'conversation'
              ? t('cognition.evidence_conversation_generic', '一段对话')
              : t('cognition.evidence_fallback', '来源记录'));
          const stateText = evidenceStateText(t, item);
          const excerpt = String(item.excerpt || '').trim();
          const sourceLines = item.location
            ? t('cognition.activity_source_lines', '原文第 {start}–{end} 行', {
              start: String(item.location.startLine), end: String(item.location.endLine),
            })
            : '';
          return <li key={`${item.ref.kind || 'source'}:${item.ref.id || index}:${index}`}>
            <div className="cognition-growth-evidence-head">
              <strong>{title}</strong>
              <span className="cognition-workspace-note">{sourceKindLabel(t, item.ref)}</span>
            </div>
            {stateText && <p className="cognition-workspace-note">{stateText}</p>}
            {!stateText && !excerpt
              && <p className="cognition-workspace-note">{t('cognition.growth_evidence_no_excerpt', '此来源未保留可读的原文摘录。')}</p>}
            {excerpt && (excerpt.length > 600
              ? <details className="cognition-growth-excerpt">
                <summary>{excerpt.slice(0, 240)}…</summary>
                <p>{excerpt}</p>
              </details>
              : <blockquote className="cognition-growth-excerpt">
                {item.excerptKind === 'conversation_context'
                  && <span className="cognition-growth-excerpt-label">{t('cognition.prototype_context_excerpt', '来源对话节选（供核对）')}</span>}
                <p>{excerpt}</p>
              </blockquote>)}
            {sourceLines && <p className="cognition-workspace-note"
              data-cognition-growth-source-location={`${item.location?.startLine}:${item.location?.endLine}`}>{sourceLines}</p>}
            {!sourceLines && item.state === 'available' && <p className="cognition-workspace-note"
              data-cognition-growth-source-location={item.openTarget ? 'message' : 'missing'}>
              {item.openTarget
                ? t('cognition.growth_evidence_location_partial', '来源可定位到对话消息，但未记录行号。')
                : t('cognition.growth_evidence_location_missing', '来源未记录可定位位置。')}
            </p>}
            {item.openTarget?.attachmentName && <p className="cognition-workspace-note">
              {t('cognition.growth_evidence_attachment', '附件：{name}', { name: item.openTarget.attachmentName })}
            </p>}
            {item.openTarget && <button type="button" className="text-button"
              data-cognition-source-open={item.openTarget.messageId}
              onClick={() => onOpenSource({
                conversationId: item.openTarget!.conversationId,
                messageId: item.openTarget!.messageId,
                title,
                ...(sourceLines ? { location: sourceLines } : {}),
              })}>
              {t('cognition.growth_source_open', '查看原文')}
            </button>}
          </li>;
        })}
      </ul>}
  </section>;
}

const CONTENT_CATEGORIES = [
  ['rule', 'cognition.content_category_rule', '规则'],
  ['preference', 'cognition.content_category_preference', '偏好'],
  ['template', 'cognition.content_category_template', '模板'],
  ['method', 'cognition.content_category_method', '方法'],
  ['lesson', 'cognition.content_category_lesson', '经验教训'],
  ['unclassified', 'cognition.content_category_unclassified', '待分类'],
] as const;

function editLines(value: string): string[] {
  return value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

function SourceMessageDialog({ t, target, accountGeneration, onClose }: {
  t: T;
  target: SourceTarget;
  accountGeneration: AccountGeneration;
  onClose: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{
    phase: Phase;
    message?: Awaited<ReturnType<typeof readCognitionSourceMessage>>;
    error?: string;
  }>({ phase: 'loading' });

  useEffect(() => {
    let active = true;
    const account = accountGeneration.current;
    setState({ phase: 'loading' });
    readCognitionSourceMessage(target.conversationId, target.messageId)
      .then(message => {
        if (active && account === accountGeneration.current) setState({ phase: 'ready', message });
      })
      .catch(cause => {
        if (active && account === accountGeneration.current) setState({ phase: 'failed', error: errorText(cause) });
      });
    return () => { active = false; };
  }, [accountGeneration, attempt, target]);

  const message = state.message;
  const role = message?.from === 'user'
    ? t('rendererNext.roleUser', '用户')
    : message?.from === 'system'
      ? t('rendererNext.roleSystem', '系统')
      : t('rendererNext.roleAssistant', '助手');
  return <ContactsDialog title={t('cognition.growth_source_title', '来源原文')}
    description={target.title} onClose={onClose} initialFocus="[data-cognition-source-close]"
    footer={<button type="button" className="secondary-button" data-cognition-source-close onClick={onClose}>
      {t('common.close', '关闭')}
    </button>}>
    <div data-cognition-source-dialog>
      {state.phase === 'loading' && <p className="state-row" role="status">{t('cognition.growth_source_loading', '正在读取来源原文…')}</p>}
      {state.phase === 'failed' && <>
        <p className="plugin-install-error" role="alert">{t('cognition.growth_source_failed', '来源原文读取失败')} · {state.error}</p>
        <button type="button" className="text-button" data-cognition-source-retry
          onClick={() => setAttempt(value => value + 1)}>{t('rendererNext.retry', '重试')}</button>
      </>}
      {state.phase === 'ready' && message && !message.found && <p className="section-empty">
        {t('cognition.growth_source_not_found', '当前可读窗口里找不到这条来源消息；它可能超出最近 500 条或已被删除。')}
      </p>}
      {state.phase === 'ready' && message?.found && <>
        <p className="cognition-workspace-note">
          {[message.conversationTitle || target.title, role, message.at ? dateLabel(message.at) : ''].filter(Boolean).join(' · ')}
        </p>
        {target.location && <p className="cognition-workspace-note">{target.location}</p>}
        {message.deleted
          ? <p className="section-empty" role="status">{t('cognition.growth_source_deleted', '这条来源消息已删除。')}</p>
          : <blockquote className="cognition-growth-excerpt">
            <p>{message.text || t('cognition.growth_source_empty', '这条消息没有可读正文。')}</p>
          </blockquote>}
      </>}
    </div>
  </ContactsDialog>;
}

function CandidateEditor({ t, candidate, busy, error, onSave, onCancel }: {
  t: T;
  candidate: GrowthCandidate;
  busy: boolean;
  error: string;
  onSave: (edit: GrowthCandidateEdit) => void;
  onCancel: () => void;
}) {
  const ontology = candidate.proposalTarget === 'ontology';
  const [summary, setSummary] = useState(candidate.summary || '');
  const [judgment, setJudgment] = useState(candidate.judgment || '');
  const [value, setValue] = useState(candidate.value || '');
  const [contentCategory, setContentCategory] = useState(growthContentCategory(candidate));
  const [suggestedScope, setSuggestedScope] = useState(candidate.suggestedScope || '');
  const [applicable, setApplicable] = useState((candidate.applicableWhen ?? []).join('\n'));
  const [forbidden, setForbidden] = useState((candidate.forbiddenWhen ?? []).join('\n'));
  const [uncertainty, setUncertainty] = useState(candidate.uncertainty || '');
  const [formError, setFormError] = useState('');

  const validate = (): string => {
    if (!summary.trim()) return t('cognition.growth_edit_name_required', '请填写认知名称。');
    if (!judgment.trim()) return t('cognition.growth_edit_content_required', '请填写可复用内容。');
    if (summary.trim().length > 60) return t('cognition.growth_edit_name_too_long', '认知名称最多 60 个字符。');
    if (judgment.trim().length > 4_000) return t('cognition.growth_edit_content_too_long', '可复用内容最多 4000 个字符。');
    if (!ontology && !value.trim()) return t('cognition.growth_edit_value_required', '请填写用途。');
    if (!ontology && value.trim().length > 4_000) return t('cognition.growth_edit_value_too_long', '用途最多 4000 个字符。');
    if (!ontology && !suggestedScope.trim()) return t('cognition.candidate_scope_required', '先填写作用范围：没有范围的资产不会被带入任何任务。');
    if (!ontology && suggestedScope.trim().length > 500) return t('cognition.growth_edit_scope_too_long', '适用范围最多 500 个字符。');
    if (!ontology && editLines(applicable).length > 32) return t('cognition.growth_edit_conditions_limit', '适用场景最多 32 条。');
    if (!ontology && editLines(forbidden).length > 32) return t('cognition.growth_edit_conditions_limit', '禁用场景最多 32 条。');
    if (!ontology && [...editLines(applicable), ...editLines(forbidden)].some(line => line.length > 500))
      return t('cognition.growth_edit_condition_too_long', '每条适用或禁用场景最多 500 个字符。');
    if (!ontology && uncertainty.trim().length > 1_000) return t('cognition.growth_edit_uncertainty_too_long', '不确定性说明最多 1000 个字符。');
    return '';
  };

  const submit = () => {
    const invalid = validate();
    if (invalid) {
      setFormError(invalid);
      return;
    }
    setFormError('');
    onSave({
      summary: summary.trim(),
      judgment: judgment.trim(),
      value: ontology ? String(candidate.value || '') : value.trim(),
      suggestedScope: ontology ? String(candidate.suggestedScope || '') : suggestedScope.trim(),
      applicableWhen: ontology ? (candidate.applicableWhen ?? []) : editLines(applicable),
      forbiddenWhen: ontology ? (candidate.forbiddenWhen ?? []) : editLines(forbidden),
      uncertainty: ontology ? String(candidate.uncertainty || '') : uncertainty.trim(),
      ...(!ontology ? { contentCategory } : {}),
    });
  };

  return <form className="cognition-growth-editor" data-cognition-growth-editor
    onSubmit={event => { event.preventDefault(); if (!busy) submit(); }}>
    <p className="cognition-workspace-note">
      {ontology
        ? t('cognition.growth_edit_ontology_hint', '这里保存的是修改要求；保存后需要重新核对关联的本体建议，不能直接确认保存。')
        : t('cognition.growth_edit_hint', '保存会保留原有来源引用、目标与风险规格；不会改写来源证据。')}
    </p>
    {(formError || error) && <p className="plugin-install-error" role="alert">{formError || error}</p>}
    <label className="cognition-growth-field">
      <span>{t('cognition.capture.name', '认知名称')}</span>
      <input value={summary} maxLength={60} disabled={busy} data-cognition-growth-field="summary"
        onChange={event => setSummary(event.currentTarget.value)} />
    </label>
    <label className="cognition-growth-field">
      <span>{ontology ? t('cognition.ontology_edit_request', '修改要求') : t('cognition.capture.summary', '可复用内容')}</span>
      <textarea value={judgment} maxLength={4_000} rows={5} disabled={busy} data-cognition-growth-field="judgment"
        onChange={event => setJudgment(event.currentTarget.value)} />
    </label>
    {!ontology && <>
      <label className="cognition-growth-field">
        <span>{t('cognition.detail_future_use', '用途')}</span>
        <textarea value={value} maxLength={4_000} rows={3} disabled={busy} data-cognition-growth-field="value"
          onChange={event => setValue(event.currentTarget.value)} />
      </label>
      <label className="cognition-growth-field">
        <span>{t('cognition.content_category', '分类')}</span>
        <select value={contentCategory} disabled={busy} data-cognition-growth-field="contentCategory"
          onChange={event => setContentCategory(event.currentTarget.value)}>
          {CONTENT_CATEGORIES.map(([value, key, fallback]) =>
            <option key={value} value={value}>{t(key, fallback)}</option>)}
        </select>
      </label>
      <label className="cognition-growth-field">
        <span>{t('cognition.candidate_scope_domain', '适用任务')}</span>
        <input value={suggestedScope} maxLength={500} disabled={busy} data-cognition-growth-field="scope"
          onChange={event => setSuggestedScope(event.currentTarget.value)} />
      </label>
      <label className="cognition-growth-field">
        <span>{t('cognition.asset_version_applicable', '适用场景')}</span>
        <textarea value={applicable} rows={2} disabled={busy} data-cognition-growth-field="applicable"
          placeholder={t('cognition.growth_edit_lines_hint', '每行一条')}
          onChange={event => setApplicable(event.currentTarget.value)} />
      </label>
      <label className="cognition-growth-field">
        <span>{t('cognition.asset_version_forbidden', '禁用场景')}</span>
        <textarea value={forbidden} rows={2} disabled={busy} data-cognition-growth-field="forbidden"
          placeholder={t('cognition.growth_edit_lines_hint', '每行一条')}
          onChange={event => setForbidden(event.currentTarget.value)} />
      </label>
      <label className="cognition-growth-field">
        <span>{t('cognition.chain_uncertainty_label', '还不确定的地方')}</span>
        <textarea value={uncertainty} maxLength={1_000} rows={2} disabled={busy} data-cognition-growth-field="uncertainty"
          onChange={event => setUncertainty(event.currentTarget.value)} />
      </label>
    </>}
    <div className="cognition-growth-actions">
      <button type="submit" className="primary-button" disabled={busy} data-cognition-growth-action="save-edit">
        {busy ? t('common.loading', '加载中…') : t('cognition.activity_save_validate', '保存修改并校验')}
      </button>
      <button type="button" className="secondary-button" disabled={busy} data-cognition-growth-action="cancel-edit"
        onClick={onCancel}>{t('common.cancel', '取消')}</button>
    </div>
  </form>;
}

function CandidateDetail({ t, candidate, evidence, busy, error, editing, onAction, onRetryEvidence, onBack, onEdit, onCancelEdit, onSaveEdit, onOpenSource }: {
  t: T;
  candidate: GrowthCandidate;
  evidence: { id: string; phase: Phase; items: GrowthEvidence[]; error: string } | null;
  busy: boolean;
  error: string;
  editing: boolean;
  onAction: (action: CandidateAction) => void;
  onRetryEvidence: () => void;
  onBack: () => void;
  onEdit: () => void;
  onCancelEdit: () => void;
  onSaveEdit: (edit: GrowthCandidateEdit) => void;
  onOpenSource: (target: SourceTarget) => void;
}) {
  const done = ['confirmed', 'integrated', 'rejected', 'ignored', 'expired', 'superseded'].includes(candidate.status)
    || Boolean(candidate.contentPurgedAt);
  const capabilities = candidate.capabilities;
  const recheckRequired = growthOntologyRecheckRequired(candidate);
  const canPromote = !done && !recheckRequired && capabilities.eligibility !== 'ineligible'
    && (capabilities.canPromote === true || capabilities.canConfirm === true);
  const canEdit = !done && capabilities.canEdit === true;
  const canDefer = !done && capabilities.canDefer === true;
  const canReject = !done && capabilities.canReject === true;
  const title = growthCandidateTitle(candidate) || t('cognition.candidate_untitled', '未命名候选');
  const at = done ? candidate.updatedAt || candidate.createdAt : candidate.createdAt || candidate.updatedAt;
  const target = candidate.proposalTarget === 'ontology'
    ? t('cognition.tab_ontology', '本体')
    : candidate.proposalTarget === 'skill'
      ? t('cognition.tab_skill', '认知技能')
      : '';
  return <>
    <button type="button" className="text-button cognition-growth-back" onClick={onBack}>
      <LegacyIcon name="chevron-left" />{t('common.back', '返回')}
    </button>
    <div className="plugin-detail-head" data-cognition-growth-detail-id={candidate.id}>
      <h3>{title}</h3>
      <span className="plugin-status">{statusLabel(t, candidate)}</span>
    </div>
    <p className="cognition-workspace-note">
      {[sourceLabel(t, candidate), reasonLabel(t, candidate), target, dateLabel(at)].filter(Boolean).join(' · ')}
    </p>
    {error && !editing && <p className="plugin-install-error" role="alert">{error}</p>}
    {recheckRequired && <p className="cognition-growth-warning" role="status">
      {(candidate.ontologyFormation?.blockedReasons ?? []).includes('candidate_edited_requires_ontology_review')
        ? t('cognition.formation_edited_review', '你已修改认知内容，关联本体建议仍基于旧内容；请重新核对整体变化后再确认。')
        : t('cognition.growth_ontology_blocked', '关联变化尚不能保存，需要重新核对或提取。')}
    </p>}
    {editing ? <CandidateEditor t={t} candidate={candidate} busy={busy} error={error}
      onSave={onSaveEdit} onCancel={onCancelEdit} /> : <>
      <dl className="plugin-facts">
        <dt>{t('cognition.asset_version_diff_scope', '适用范围')}</dt><dd>{scopeLabel(t, candidate)}</dd>
        <dt>{t('cognition.type', '类型')}</dt><dd>{typeLabel(t, candidate)}</dd>
        <dt>{t('cognition.capture.risk', '风险等级')}</dt><dd>{riskLabel(t, candidate)}</dd>
        <dt>{t('cognition.activity_result', '处理结果')}</dt><dd>{statusLabel(t, candidate)}</dd>
        {candidate.processingActor && <><dt>{t('cognition.activity_actor', '处理者')}</dt><dd>{candidate.processingActor}</dd></>}
        {candidate.processingReason && <><dt>{t('cognition.activity_reason', '处理依据')}</dt><dd>{candidate.processingReason}</dd></>}
      </dl>
      <section className="cognition-growth-content">
        <h4>{t('cognition.detail_content_label', '建议保存的内容')}</h4>
        <p>{candidate.judgment || t('cognition.activity_not_recorded', '未记录')}</p>
        {candidate.value && <><h4>{t('cognition.detail_future_use', '用途')}</h4><p>{candidate.value}</p></>}
        {candidate.uncertainty && <><h4>{t('cognition.chain_uncertainty_label', '还不确定的地方')}</h4><p>{candidate.uncertainty}</p></>}
        {candidate.capabilities.eligibility === 'ineligible' && <p className="cognition-growth-warning" role="status">
          {t('cognition.growth_ineligible_hint', '这条内容还不够格成为正式认知；先修改到合格后再确认。')}
        </p>}
      </section>
    </>}
    <EvidenceBlock t={t} candidate={candidate} state={evidence} onRetry={onRetryEvidence} onOpenSource={onOpenSource} />
    {!editing && busy && <p className="cognition-workspace-note" role="status">{t('common.loading', '加载中…')}</p>}
    {!editing && !done && (canPromote || canEdit || canDefer || canReject) && <div className="cognition-growth-actions">
      {canPromote && <button type="button" className="primary-button" disabled={busy}
        data-cognition-growth-action="promote" onClick={() => onAction('promote')}>{promoteLabel(t, candidate)}</button>}
      {canEdit && <button type="button" className="secondary-button" disabled={busy}
        data-cognition-growth-action="edit" onClick={onEdit}>{t('cognition.activity_edit_content', '修改内容')}</button>}
      {canDefer && <button type="button" className="secondary-button" disabled={busy}
        data-cognition-growth-action="defer" onClick={() => onAction('defer')}>{t('cognition.activity_defer', '稍后处理')}</button>}
      {canReject && <button type="button" className="secondary-button" disabled={busy}
        data-cognition-growth-action="reject" onClick={() => onAction('reject')}>{t('cognition.candidate_reject', '不保存')}</button>}
    </div>}
    {!editing && !done && !canPromote && !canEdit && !canDefer && !canReject
      && <p className="section-empty">{t('cognition.growth_no_actions', '这条建议目前只能查看，暂时不能在这里处理。')}</p>}
    {!editing && done && <p className="cognition-workspace-note">{t('cognition.growth_done_readonly', '已处理的建议只读；结果以这里读回的状态为准。')}</p>}
  </>;
}

function CandidateActionDialog({ t, candidate, action, busy, error, onClose, onConfirm }: {
  t: T; candidate: GrowthCandidate; action: CandidateAction; busy: boolean; error: string;
  onClose: () => void; onConfirm: () => void;
}) {
  const promote = action === 'promote';
  const title = promote
    ? t('cognition.growth_confirm_title', '确认保存这条认知')
    : t('cognition.growth_reject_title', '确认拒绝这条建议');
  const description = promote
    ? t('cognition.growth_promote_description', '请核对内容、适用范围与来源证据；保存结果以读回状态为准。')
    : t('cognition.growth_reject_description', '拒绝后这条建议会从需要关注中移除；读回确认前不会显示为已拒绝。');
  return <ContactsDialog title={title} description={description} onClose={onClose}
    initialFocus="[data-cognition-growth-cancel]" footer={<>
      <button type="button" className="secondary-button" disabled={busy} data-cognition-growth-cancel onClick={onClose}>
        {t('common.cancel', '取消')}
      </button>
      <button type="button" className="primary-button" disabled={busy} data-cognition-growth-confirm onClick={onConfirm}>
        {busy ? t('common.loading', '加载中…') : promote ? promoteLabel(t, candidate) : t('cognition.growth_reject_confirm', '拒绝')}
      </button>
    </>}>
    <p><strong>{growthCandidateTitle(candidate) || t('cognition.candidate_untitled', '未命名候选')}</strong></p>
    <p className="cognition-workspace-note">
      {[scopeLabel(t, candidate), typeLabel(t, candidate), reasonLabel(t, candidate)].join(' · ')}
    </p>
    {candidate.judgment && <p className="cognition-growth-dialog-copy">{candidate.judgment.slice(0, 600)}</p>}
    {promote && candidate.risk === 'high'
      && <p className="cognition-growth-warning" role="status">{t('cognition.candidate_high_risk_confirm', '这是高风险资产变更。确认继续保存吗？')}</p>}
    {promote && candidate.capabilities.kstarDraftApproval === true
      && <p className="cognition-workspace-note">{t('cognition.activity_draft_review_hint', '批准此改动会同时确认对应的任务复盘。')}</p>}
    {error && <p className="plugin-install-error" role="alert">{error}</p>}
  </ContactsDialog>;
}

function InboxActionDialog({ t, item, action, busy, error, onClose, onConfirm }: {
  t: T; item: InboxItem; action: InboxAction; busy: boolean; error: string;
  onClose: () => void; onConfirm: () => void;
}) {
  return <ContactsDialog title={inboxActionLabel(t, action, item)} onClose={onClose}
    initialFocus="[data-cognition-inbox-cancel]" footer={<>
      <button type="button" className="secondary-button" disabled={busy} data-cognition-inbox-cancel onClick={onClose}>
        {t('common.cancel', '取消')}
      </button>
      <button type="button" className="primary-button" disabled={busy} data-cognition-inbox-confirm onClick={onConfirm}>
        {busy ? t('common.loading', '加载中…') : t('common.confirm', '确认')}
      </button>
    </>}>
    <p>{item.title}</p>
    {item.detail && <p>{item.detail}</p>}
    {action === 'claim' && <p className="cognition-workspace-note">
      {t('cognition.growth_claim_note', '保留这条后，同组冲突的另一条会先被拒绝；保留的这条仍需通过完整确认检查。')}
    </p>}
    {error && <p className="plugin-install-error" role="alert">{error}</p>}
  </ContactsDialog>;
}

const SCAN_FIELD_LABELS: Record<string, [string, string]> = {
  name: ['cognition.capture.name', '认知名称'],
  module: ['cognition.growth_scan_field_module', '所属模块'],
  requirement: ['cognition.capture.summary', '可复用内容'],
  conversationGuidance: ['cognition.growth_scan_field_guidance', '对话注入正文'],
  condition: ['cognition.formation_conditions', '适用条件'],
  exception: ['cognition.formation_exception', '例外'],
  strength: ['cognition.formation_strength', '采用要求'],
  effect: ['cognition.formation_effect', '对后续任务的影响'],
  access: ['cognition.formation_status', '状态与使用权限'],
  description: ['cognition.formation_description', '含义与说明'],
  aliases: ['cognition.formation_aliases', '其他名称'],
  type: ['cognition.type', '类型'],
  subject: ['cognition.formation_subject', '主体'],
  definition: ['cognition.formation_relation', '关系'],
  value: ['cognition.formation_value', '取值'],
  body: ['cognition.detail_content_label', '建议保存的内容'],
};

function scanFieldLabel(t: T, key: string): string {
  const entry = SCAN_FIELD_LABELS[key];
  return entry ? t(entry[0], entry[1]) : t('cognition.growth_scan_field_other', '内容字段');
}

function scanActionLabel(t: T, action: string): string {
  if (action === 'modify') return t('cognition.scan_action_modify', '更新内容');
  if (action === 'create') return t('cognition.scan_action_create', '新增内容');
  if (action === 'merge') return t('cognition.scan_action_merge', '合并');
  if (action === 'archive_delete') return t('cognition.scan_action_archive', '归档 / 移出认知');
  return t('cognition.activity_check', '需要核对');
}

function ScanDetailDialog({ t, item, onClose }: { t: T; item: InboxItem; onClose: () => void }) {
  const scan = item.scan;
  if (!scan) return null;
  const target = scan.target
    ? `${scan.target.title || t('cognition.candidate_untitled', '未命名候选')}${scan.target.version ? ` · v${scan.target.version}` : ''}`
    : t('cognition.activity_target_missing', '未读到目标资产');
  const mergeInto = scan.mergeInto
    ? `${scan.mergeInto.title || t('cognition.candidate_untitled', '未命名候选')}${scan.mergeInto.version ? ` · v${scan.mergeInto.version}` : ''}`
    : '';
  const counts = scan.evidenceCounts;
  const evidenceCounts = counts
    ? t('cognition.growth_scan_evidence_counts', '对话 {conversations} · 任务复盘 {reviews} · 采用记录 {usage} · 结构检查 {structural}', {
      conversations: String(counts.conversations), reviews: String(counts.reviews),
      usage: String(counts.usage), structural: String(counts.structural),
    })
    : '';
  const createFields = scan.createRecord
    ? [
      [t('cognition.capture.name', '认知名称'), scan.createRecord.name],
      [t('cognition.formation_description', '含义与说明'), scan.createRecord.description],
      [t('cognition.capture.summary', '可复用内容'), scan.createRecord.requirement],
      [t('cognition.formation_value', '取值'), scan.createRecord.value],
    ].filter(([, value]) => String(value || '').trim())
    : [];
  return <ContactsDialog title={t('cognition.scan_detail_title', '变更详情')} onClose={onClose}
    initialFocus="[data-cognition-scan-close]" footer={
      <button type="button" className="secondary-button" data-cognition-scan-close onClick={onClose}>
        {t('common.close', '关闭')}
      </button>
    }>
    <div data-cognition-scan-dialog>
      <p><strong>{item.title}</strong></p>
      {item.detail && <p className="cognition-workspace-note">{item.detail}</p>}
      <dl className="plugin-facts">
        <dt>{t('cognition.growth_scan_action', '建议动作')}</dt><dd>{scanActionLabel(t, scan.action)}</dd>
        <dt>{t('cognition.activity_target_label', '目标 / 版本')}</dt><dd>{target}</dd>
        {mergeInto && <><dt>{t('cognition.growth_scan_merge_keep', '保留')}</dt><dd>{mergeInto}</dd></>}
      </dl>
      {createFields.length > 0 && <section className="cognition-growth-scan-section">
        <h4>{t('cognition.scan_create_title', '拟新增内容')}</h4>
        <dl className="plugin-facts">
          {createFields.flatMap(([label, value]) => [
            <dt key={`dt:${label}`}>{label}</dt>,
            <dd key={`dd:${label}`}>{value}</dd>,
          ])}
        </dl>
      </section>}
      {scan.patch?.length ? <section className="cognition-growth-scan-section">
        <h4>{t('cognition.detail_changes', '本次变化')}</h4>
        <ul className="cognition-growth-scan-fields">
          {scan.patch.map(row => <li key={row.key} data-cognition-scan-field={row.key}>
            <strong>{scanFieldLabel(t, row.key)}</strong>
            <p>{row.structured
              ? t('cognition.growth_scan_field_structured', '结构化取值已变更，需要核对原对象。')
              : (row.value || t('cognition.activity_not_recorded', '未记录'))}</p>
          </li>)}
        </ul>
      </section> : null}
      {scan.skillPatch && <section className="cognition-growth-scan-section">
        <h4>{t('cognition.growth_scan_skill_patch', '技能正文补丁')}</h4>
        <p className="cognition-workspace-note">{scan.skillPatch.file}</p>
        {scan.skillPatch.find && <><h5>{t('cognition.formation_before', '修改前')}</h5>
          <blockquote className="cognition-growth-excerpt"><p>{scan.skillPatch.find}</p></blockquote></>}
        {scan.skillPatch.replace && <><h5>{t('cognition.formation_after', '拟保存内容')}</h5>
          <blockquote className="cognition-growth-excerpt"><p>{scan.skillPatch.replace}</p></blockquote></>}
        {scan.skillPatch.content && <><h5>{t('cognition.growth_scan_skill_content', '新正文')}</h5>
          <blockquote className="cognition-growth-excerpt"><p>{scan.skillPatch.content}</p></blockquote></>}
      </section>}
      {(evidenceCounts || scan.evidenceLabels?.length) && <section className="cognition-growth-scan-section">
        <h4>{t('cognition.growth_scan_evidence_title', '巡检依据')}</h4>
        {evidenceCounts && <p className="cognition-workspace-note">{evidenceCounts}</p>}
        {scan.evidenceLabels?.length ? <ul className="cognition-growth-scan-fields">
          {scan.evidenceLabels.map((label, index) => <li key={`${index}:${label}`}><p>{label}</p></li>)}
        </ul> : null}
      </section>}
    </div>
  </ContactsDialog>;
}

const EVOLUTION_GATE_LABELS: Record<string, [string, string]> = {
  structure: ['cognition.growth_evolution_gate_structure', '结构校验'],
  eval_cases: ['cognition.growth_evolution_gate_eval', '回归用例'],
  security_scan: ['cognition.growth_evolution_gate_security', '安全扫描'],
  staged_ceiling: ['cognition.growth_evolution_gate_ceiling', '灰度上限'],
};

function evolutionStatusLabel(t: T, proposal: SkillEvolutionProposal): string {
  const key = `skills.evolution.status_${proposal.status}`;
  const labels: Record<string, string> = {
    staged: '待确认', confirmed: '已确认（staged）', promoted: '已晋升',
    rejected: '已拒绝', rolled_back: '已回退',
  };
  return t(key, labels[proposal.status] || t('cognition.growth_evolution_status_unknown', '状态待核对'));
}

function evolutionErrorText(t: T, cause: unknown): string {
  const reason = errorText(cause);
  if (/proposal is not staged/i.test(reason)) return t('cognition.growth_evolution_not_staged', '这条提案已不在待确认状态，请刷新。');
  if (/proposal changed before confirmation|binding changed|confirmation record missing or changed/i.test(reason))
    return t('cognition.growth_evolution_changed', '提案在你确认前发生了变化，请刷新核对。');
  if (/proposal is not confirmed/i.test(reason)) return t('cognition.growth_evolution_not_confirmed', '这条提案还没有确认，不能直接晋升。');
  if (/not confirmed|invalid user acknowledgement|confirmation owner mismatch/i.test(reason))
    return t('cognition.growth_evolution_not_confirmed', '没有完成确认，请重新核对后重试。');
  return errorCode(cause)
    ? t('cognition.growth_evolution_action_failed', '技能演进操作没有完成，请刷新后重试。')
    : t('skills.evolution.action_failed_with', '操作失败：{reason}', { reason });
}

function EvolutionDialog({ t, proposal, action, busy, error, onClose, onConfirm }: {
  t: T; proposal: SkillEvolutionProposal; action: 'confirm' | 'promote'; busy: boolean; error: string;
  onClose: () => void; onConfirm: () => void;
}) {
  const promote = action === 'promote';
  const gates = proposal.gates.map(gate => {
    const entry = EVOLUTION_GATE_LABELS[gate.gate];
    return `${entry ? t(entry[0], entry[1]) : t('cognition.growth_evolution_gate_unknown', '检查项')}：${t(gate.ok ? 'skills.evolution.gate_passed' : 'skills.evolution.gate_failed', gate.ok ? '通过' : '未通过')}`;
  }).join(' · ');
  return <ContactsDialog
    title={promote ? t('skills.evolution.promote', '晋升到正文') : t('skills.evolution.confirm', '确认提案')}
    description={promote
      ? t('cognition.growth_evolution_promote_description', '晋升会写入技能正文并生成新版本；请确认提案与检查结果。')
      : t('cognition.growth_evolution_confirm_description', '确认后提案仍停留在 staged，不会自动覆盖技能正文；之后还需要显式晋升。')}
    onClose={onClose} initialFocus="[data-cognition-evolution-cancel]" footer={<>
      <button type="button" className="secondary-button" disabled={busy} data-cognition-evolution-cancel onClick={onClose}>
        {t('common.cancel', '取消')}
      </button>
      <button type="button" className="primary-button" disabled={busy} data-cognition-evolution-confirm onClick={onConfirm}>
        {busy ? t('common.loading', '加载中…') : promote ? t('skills.evolution.promote', '晋升到正文') : t('skills.evolution.confirm', '确认提案')}
      </button>
    </>}>
    <p><strong>{proposal.title || proposal.skillId}</strong></p>
    {proposal.rationale && <p className="cognition-growth-dialog-copy">{proposal.rationale}</p>}
    <p className="cognition-workspace-note">
      {[evolutionStatusLabel(t, proposal), proposal.baseVersion ? `v${proposal.baseVersion}` : '',
        proposal.evidenceRefs.length ? t('cognition.growth_evolution_evidence', '证据 {count} 项', { count: proposal.evidenceRefs.length }) : '']
        .filter(Boolean).join(' · ')}
    </p>
    {gates && <p className="cognition-workspace-note">{gates}</p>}
    {error && <p className="plugin-install-error" role="alert">{error}</p>}
  </ContactsDialog>;
}

export function CognitionGrowth({ t, accountGeneration, initialCandidateId }: Props & { initialCandidateId?: string }) {
  const candidates = useLoadable(accountGeneration, readCognitionGrowthCandidates);
  const inbox = useLoadable(accountGeneration, readCognitionInbox);
  const evolution = useLoadable(accountGeneration, readSkillEvolutionProposals);
  const [view, setView] = useState<GrowthTab>('attention');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [editingId, setEditingId] = useState('');
  const [evidence, setEvidence] = useState<{ id: string; phase: Phase; items: GrowthEvidence[]; error: string } | null>(null);
  const [candidateDecision, setCandidateDecision] = useState<{ candidate: GrowthCandidate; action: CandidateAction } | null>(null);
  const [inboxDecision, setInboxDecision] = useState<{ item: InboxItem; action: InboxAction } | null>(null);
  const [evolutionDecision, setEvolutionDecision] = useState<{ proposal: SkillEvolutionProposal; action: 'confirm' | 'promote' } | null>(null);
  const [scanDetail, setScanDetail] = useState<InboxItem | null>(null);
  const [sourceTarget, setSourceTarget] = useState<SourceTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState('');
  const mounted = useRef(false);
  const writeLock = useRef(false);
  const evidenceToken = useRef(0);
  const openedCandidate = useRef<string | undefined>(undefined);
  const candidateDetail = useRef<HTMLElement>(null);
  const [missingCandidate, setMissingCandidate] = useState(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const queue = useMemo(
    () => buildGrowthQueue(candidates.state.items, inbox.state.items),
    [candidates.state.items, inbox.state.items],
  );
  const candidateById = useMemo(
    () => new Map(candidates.state.items.map(candidate => [candidate.id, candidate])),
    [candidates.state.items],
  );
  const selectedCandidate = selectedId ? candidateById.get(selectedId) : undefined;
  const selectedEvidence = evidence && evidence.id === selectedId ? evidence : null;
  const pendingEvolution = useMemo(
    () => evolution.state.items.filter(isSkillEvolutionPending),
    [evolution.state.items],
  );
  const attentionCount = queue.attention.length + queue.inboxRows.length + pendingEvolution.length;

  useEffect(() => {
    if (!initialCandidateId || openedCandidate.current === initialCandidateId || candidates.state.phase !== 'ready') return;
    openedCandidate.current = initialCandidateId;
    const requestedView = queue.attention.some(candidate => candidate.id === initialCandidateId) ? 'attention'
      : queue.done.some(candidate => candidate.id === initialCandidateId) ? 'done' : undefined;
    if (requestedView) {
      setView(requestedView);
      setSelectedId(initialCandidateId);
    } else {
      setMissingCandidate(true);
    }
  }, [candidates.state.phase, initialCandidateId, queue.attention, queue.done]);

  useEffect(() => {
    if (initialCandidateId && selectedId === initialCandidateId) candidateDetail.current?.focus();
  }, [initialCandidateId, selectedId]);

  const loadEvidence = useCallback(async (candidateId: string) => {
    const request = ++evidenceToken.current;
    const account = accountGeneration.current;
    const current = () => mounted.current && evidenceToken.current === request
      && account === accountGeneration.current;
    setEvidence({ id: candidateId, phase: 'loading', items: [], error: '' });
    try {
      const items = await readCognitionGrowthEvidence(candidateId);
      if (current()) setEvidence({ id: candidateId, phase: 'ready', items, error: '' });
    } catch (cause) {
      if (current()) setEvidence({ id: candidateId, phase: 'failed', items: [], error: errorText(cause) });
    }
  }, [accountGeneration]);

  useEffect(() => {
    if (!selectedId) {
      evidenceToken.current += 1;
      setEvidence(null);
      return;
    }
    void loadEvidence(selectedId);
    return () => { evidenceToken.current += 1; };
  }, [loadEvidence, selectedId]);

  useEffect(() => {
    if (selectedId && candidates.state.phase === 'ready' && !candidateById.has(selectedId)) setSelectedId('');
  }, [candidateById, candidates.state.phase, selectedId]);

  // Cognition writes are broadcast by the host; refresh in the background but
  // coalesce bursts so a review action does not trigger a read storm.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = window.cogseed?.onPushEvent?.('cognition:changed', event => {
      const collection = String(event.collection || '');
      if (!['candidates', 'ability-assets', 'ability-asset-versions', 'ontology'].includes(collection)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void candidates.reload(true);
        void inbox.reload(true);
      }, 250);
    });
    return () => {
      if (timer) clearTimeout(timer);
      stop?.();
    };
  }, [candidates.reload, inbox.reload]);

  const changeView = useCallback((next: GrowthTab) => {
    setView(next);
    setMissingCandidate(false);
    setSelectedId('');
    setEditingId('');
    setCandidateDecision(null);
    setInboxDecision(null);
    setEvolutionDecision(null);
    setScanDetail(null);
    setSourceTarget(null);
    setError('');
    setReceipt('');
  }, []);

  const selectCandidate = (candidateId: string) => {
    if (selectedId !== candidateId) setEditingId('');
    setMissingCandidate(false);
    setSelectedId(candidateId);
    setError('');
    setReceipt('');
  };

  const refresh = () => {
    setReceipt('');
    setError('');
    void candidates.reload();
    void inbox.reload();
    void evolution.reload();
  };

  const runCandidateAction = useCallback(async (candidate: GrowthCandidate, action: CandidateAction) => {
    if (writeLock.current) return;
    const account = accountGeneration.current;
    const current = () => mounted.current && account === accountGeneration.current;
    writeLock.current = true;
    setBusy(true);
    setError('');
    setReceipt('');
    try {
      if (action === 'promote') {
        await promoteCognitionCandidate(candidate.id, { riskAcknowledged: candidate.risk === 'high' });
      } else if (action === 'reject') {
        await rejectCognitionCandidate(candidate.id);
      } else {
        await deferCognitionCandidate(candidate.id);
      }
      if (!current()) return;
      // Read the exact object even when a refresh or the queue limit moves it
      // out of the visible activity page after the write.
      let fresh: GrowthCandidate;
      try {
        fresh = await readCognitionGrowthCandidate(candidate.id);
      } catch {
        throw new Error(t('cognition.growth_readback_failed', '写入已提交，但读回候选失败，请刷新核对。'));
      }
      if (!current()) return;
      const expectation = action === 'promote' ? 'promoted' : action === 'reject' ? 'rejected' : 'deferred';
      if (fresh.id !== candidate.id || !growthReadbackMatches(fresh, expectation)) {
        throw new Error(t('cognition.growth_readback_mismatch', '已收到写入回执，但读回状态仍是「{status}」，请刷新核对。', {
          status: statusLabel(t, fresh),
        }));
      }
      const freshStatus = statusLabel(t, fresh);
      setCandidateDecision(null);
      setEditingId('');
      setSelectedId('');
      setReceipt(action === 'promote'
        ? t('cognition.growth_receipt_promote', '已保存：读回状态为「{status}」。', { status: freshStatus })
        : action === 'reject'
          ? t('cognition.growth_receipt_reject', '已拒绝：读回状态为「{status}」。', { status: freshStatus })
          : t('cognition.growth_receipt_defer', '已稍后处理：仍保留在需要关注中。'));
      void candidates.reload(true);
      void inbox.reload(true);
    } catch (cause) {
      if (current()) setError(candidateErrorText(t, cause));
    } finally {
      writeLock.current = false;
      if (current()) setBusy(false);
    }
  }, [accountGeneration, candidates.reload, t]);

  const runCandidateUpdate = useCallback(async (candidate: GrowthCandidate, edit: GrowthCandidateEdit) => {
    if (writeLock.current) return;
    let payload;
    try {
      payload = buildGrowthUpdatePayload(candidate, edit);
    } catch (cause) {
      setError(errorText(cause));
      return;
    }
    const account = accountGeneration.current;
    const current = () => mounted.current && account === accountGeneration.current;
    writeLock.current = true;
    setBusy(true);
    setError('');
    setReceipt('');
    try {
      await updateCognitionCandidate(payload);
      if (!current()) return;
      let fresh: GrowthCandidate;
      try {
        fresh = await readCognitionGrowthCandidate(candidate.id);
      } catch {
        throw new Error(t('cognition.growth_readback_failed', '写入已提交，但读回候选失败，请刷新核对。'));
      }
      if (!current()) return;
      if (fresh.id !== candidate.id || !growthUpdateReadbackMatches(candidate, fresh, edit)) {
        throw new Error(t('cognition.growth_edit_readback_mismatch', '保存已提交，但读回内容或来源引用与提交不一致；请刷新核对，不能据此认为已保存。'));
      }
      setEditingId('');
      setReceipt(growthOntologyRecheckRequired(fresh)
        ? t('cognition.growth_edit_receipt_recheck', '修改已保存并读回；关联本体建议需要重新核对后才能确认。')
        : t('cognition.growth_edit_receipt', '修改已保存并读回。'));
      void candidates.reload(true);
    } catch (cause) {
      if (current()) setError(candidateErrorText(t, cause));
    } finally {
      writeLock.current = false;
      if (current()) setBusy(false);
    }
  }, [accountGeneration, candidates.reload, t]);

  const runEvolutionAction = useCallback(async (
    proposal: SkillEvolutionProposal,
    action: 'confirm' | 'promote',
  ) => {
    if (writeLock.current) return;
    const account = accountGeneration.current;
    const current = () => mounted.current && account === accountGeneration.current;
    writeLock.current = true;
    setBusy(true);
    setError('');
    setReceipt('');
    try {
      let promotedVersion = '';
      if (action === 'confirm') {
        const result = await confirmSkillEvolutionProposal(proposal.skillId, proposal.id);
        if (!result.confirmed) throw new Error(result.reason || t('skills.evolution.action_failed', '操作失败，请稍后重试'));
      } else {
        const result = await promoteSkillEvolutionProposal(proposal.skillId, proposal.id);
        if (!result.promoted) throw new Error(result.reason || t('skills.evolution.action_failed', '操作失败，请稍后重试'));
        promotedVersion = result.version || '';
      }
      if (!current()) return;
      let refreshed: SkillEvolutionProposal[];
      try {
        refreshed = await readSkillEvolutionProposals();
      } catch {
        throw new Error(t('cognition.growth_readback_failed', '写入已提交，但读回清单失败；请刷新核对，不能据此认为已完成。'));
      }
      if (!current()) return;
      const fresh = refreshed.find(row => row.id === proposal.id && row.skillId === proposal.skillId);
      if (!fresh) throw new Error(t('cognition.growth_evolution_readback_missing', '已收到技能演进回执，但读回清单里找不到这条提案；请刷新核对。'));
      if (action === 'confirm' && fresh.status !== 'confirmed') {
        throw new Error(t('cognition.growth_evolution_readback_mismatch', '已收到回执，但读回状态仍是「{status}」，请刷新核对。', { status: evolutionStatusLabel(t, fresh) }));
      }
      if (action === 'promote' && fresh.status !== 'promoted') {
        throw new Error(t('cognition.growth_evolution_readback_mismatch', '已收到回执，但读回状态仍是「{status}」，请刷新核对。', { status: evolutionStatusLabel(t, fresh) }));
      }
      setEvolutionDecision(null);
      setReceipt(action === 'confirm'
        ? t('cognition.growth_evolution_confirmed', '技能演进提案已确认；仍停留在 staged，不会覆盖技能正文。')
        : t('cognition.growth_evolution_promoted', '技能演进已晋升到正文，读回版本：{version}。', {
          version: fresh.promotedVersion || promotedVersion || '—',
        }));
      void evolution.reload(true);
    } catch (cause) {
      if (current()) setError(evolutionErrorText(t, cause));
    } finally {
      writeLock.current = false;
      if (current()) setBusy(false);
    }
  }, [accountGeneration, evolution.reload, t]);

  const runInboxAction = useCallback(async (item: InboxItem, action: InboxAction) => {
    if (writeLock.current) return;
    const account = accountGeneration.current;
    const current = () => mounted.current && account === accountGeneration.current;
    writeLock.current = true;
    setBusy(true);
    setError('');
    setReceipt('');
    try {
      await resolveInboxItem(item.id, action);
      if (!current()) return;
      let refreshed: InboxItem[];
      try {
        refreshed = await readCognitionInbox();
      } catch {
        throw new Error(t('cognition.growth_readback_failed', '写入已提交，但读回清单失败；请刷新核对，不能据此认为已完成。'));
      }
      if (!current()) return;
      if (refreshed.some(entry => entry.id === item.id))
        throw new Error(t('cognition.growth_inbox_still_pending', '已收到处理回执，但这条待办仍在清单里，请刷新核对。'));
      setInboxDecision(null);
      setEditingId('');
      setReceipt(t('cognition.inbox_resolved', '已处理'));
      // `claim` also moves a candidate; refresh both surfaces in the
      // background so a failed follow-up read cannot undo the receipt.
      void inbox.reload(true);
      void candidates.reload(true);
    } catch (cause) {
      if (current()) {
        setError(inboxErrorText(t, cause));
        // `claim` can reject the sibling side before the kept candidate fails
        // its promotion gate. Refresh so the list reflects that partial state.
        if (errorCode(cause) === 'promotion_gate_rejected') {
          void inbox.reload(true);
          void candidates.reload(true);
        }
      }
    } finally {
      writeLock.current = false;
      if (current()) setBusy(false);
    }
  }, [accountGeneration, candidates.reload, inbox.reload, t]);

  const closeDialogs = () => {
    if (busy) return;
    setCandidateDecision(null);
    setInboxDecision(null);
    setEvolutionDecision(null);
    setScanDetail(null);
    setSourceTarget(null);
    setError('');
  };

  const normalizedQuery = query.trim().toLocaleLowerCase();
  const matches = (value: string) => !normalizedQuery || value.toLocaleLowerCase().includes(normalizedQuery);
  const visibleAttention = queue.attention.filter(candidate => matches([
    growthCandidateTitle(candidate), candidate.judgment, candidate.value,
    scopeLabel(t, candidate), statusLabel(t, candidate), reasonLabel(t, candidate),
  ].filter(Boolean).join(' ')));
  // The activity queue can carry a long processed history; render the newest
  // page-sized slice and leave older records for a follow-up pagination pass.
  const doneRows = queue.done.slice(0, 50);
  const visibleDone = doneRows.filter(candidate => matches([
    growthCandidateTitle(candidate), candidate.judgment, candidate.value,
    scopeLabel(t, candidate), statusLabel(t, candidate),
  ].filter(Boolean).join(' ')));
  const visibleInbox = queue.inboxRows.filter(item => matches(`${item.title} ${item.detail || ''}`));
  const visibleEvolution = pendingEvolution.filter(proposal => matches([
    proposal.title, proposal.skillId, proposal.rationale, proposal.status,
  ].filter(Boolean).join(' ')));
  const showSearch = view === 'attention'
    ? queue.attention.length + queue.inboxRows.length + pendingEvolution.length > 0
    : queue.done.length > 0;
  const readbackHint = t('cognition.growth_readback_hint', '处理结果以页面读回的候选或待办状态为准。');

  return <section className="recall-kstar cognition-workspace-view" data-cognition-growth>
    <header className="plugin-header">
      <h2>{t('cognition.tab_approval', '审批')}</h2>
      <button type="button" className="icon-button" disabled={busy || (candidates.state.phase === 'loading' && inbox.state.phase === 'loading')}
        onClick={refresh} title={t('common.refresh', '刷新')} aria-label={t('common.refresh', '刷新')}>
        <LegacyIcon name="refresh" />
      </button>
    </header>
    <GrowthTabs t={t} value={view} attentionCount={attentionCount} doneCount={queue.done.length} onChange={changeView} />
    {missingCandidate && <p className="plugin-install-error" role="alert">
      {t('cognition.candidate_error_not_found', '这条候选已经不在了，可能已被处理或已过期。')}
    </p>}
    {receipt && <p className="task-continuation-ok" role="status" data-cognition-growth-receipt>{receipt}</p>}
    {error && !candidateDecision && !inboxDecision && !evolutionDecision && !scanDetail && !sourceTarget && !selectedCandidate
      && <p className="plugin-install-error" role="alert">{error}</p>}
    {showSearch && <input type="search" className="cognition-workspace-search" value={query}
      aria-label={t('cognition.activity_search', '搜索变化内容或适用范围')}
      placeholder={t('cognition.activity_search_placeholder', '搜索标题、摘要或适用范围')}
      onChange={event => setQuery(event.currentTarget.value)} />}
    <div className="recall-kstar-layout cognition-growth-layout" data-cognition-growth-has-selection={Boolean(selectedId)}>
      <div className="cognition-growth-queue">
        {view === 'attention' ? <>
          <section className="cognition-growth-section">
            <div className="cognition-growth-section-head">
              <h3>{t('cognition.growth_candidates_title', '认知建议')}</h3>
              <span className="cognition-workspace-note">{queue.attention.length}</span>
            </div>
            {candidates.state.error && <p className="plugin-install-error" role="alert">
              {candidates.state.error}
              <button type="button" className="text-button" onClick={() => void candidates.reload()}>{t('rendererNext.retry', '重试')}</button>
            </p>}
            {candidates.state.phase === 'loading' && !candidates.state.items.length
              && <p className="state-row" role="status">{t('common.loading', '加载中…')}</p>}
            {candidates.state.phase === 'loading' && candidates.state.items.length > 0
              && <p className="cognition-workspace-note" role="status">{t('common.loading', '加载中…')}</p>}
            {candidates.state.phase === 'failed'
              && <p className="section-empty">{t('cognition.growth_candidates_read_failed', '认知建议读取失败；下面的其他待办仍可单独处理。')}</p>}
            {candidates.state.phase === 'ready' && !queue.attention.length
              && <p className="section-empty" data-cognition-growth-empty>
                {t('cognition.growth_candidates_empty', '还没有形成需要你确认的认知建议')}
              </p>}
            {queue.attention.length > 0 && !visibleAttention.length
              && <p className="section-empty">{t('cognition.activity_search_empty', '没有匹配的变化，请调整搜索条件。')}</p>}
            {visibleAttention.length > 0 && <ul className="cognition-growth-list">
              {visibleAttention.map(candidate => <li key={candidate.id}
                className={`cognition-growth-item${selectedId === candidate.id ? ' is-selected' : ''}`}
                data-cognition-growth-candidate-id={candidate.id}>
                <button type="button" className="cognition-growth-item-main" aria-pressed={selectedId === candidate.id}
                  onClick={() => selectCandidate(candidate.id)}>
                  <span className="cognition-growth-item-head">
                    <strong>{growthCandidateTitle(candidate) || t('cognition.candidate_untitled', '未命名候选')}</strong>
                    <span className="cognition-growth-item-status">{statusLabel(t, candidate)}</span>
                  </span>
                  <span className="cognition-growth-item-meta">
                    <span>{sourceLabel(t, candidate)}</span>
                    <span>{reasonLabel(t, candidate)}</span>
                    <span>{scopeLabel(t, candidate)}</span>
                    <time dateTime={candidate.createdAt || candidate.updatedAt}>{dateLabel(candidate.createdAt || candidate.updatedAt)}</time>
                  </span>
                  {candidate.judgment && <span className="cognition-growth-item-copy">{candidate.judgment}</span>}
                </button>
                <span className="cognition-growth-item-chevron" aria-hidden="true"><LegacyIcon name="chevron-right" /></span>
              </li>)}
            </ul>}
            {queue.excludedCount > 0 && <p className="cognition-workspace-note">
              {t('cognition.growth_excluded_note', '另有 {count} 条记录被标记为不适合进入认知生长，未在此列出。', { count: queue.excludedCount })}
            </p>}
          </section>
          <section className="cognition-growth-section">
            <div className="cognition-growth-section-head">
              <h3>{t('cognition.growth_other_title', '其他待办')}</h3>
              <span className="cognition-workspace-note">{queue.inboxRows.length}</span>
            </div>
            {inbox.state.error && <p className="plugin-install-error" role="alert">
              {inbox.state.error}
              <button type="button" className="text-button" onClick={() => void inbox.reload()}>{t('rendererNext.retry', '重试')}</button>
            </p>}
            {inbox.state.phase === 'loading' && !inbox.state.items.length
              && <p className="state-row" role="status">{t('common.loading', '加载中…')}</p>}
            {inbox.state.phase === 'loading' && inbox.state.items.length > 0
              && <p className="cognition-workspace-note" role="status">{t('common.loading', '加载中…')}</p>}
            {inbox.state.phase === 'failed'
              && <p className="section-empty">{t('cognition.growth_inbox_read_failed', '其他待办读取失败；认知建议仍可单独处理。')}</p>}
            {inbox.state.phase === 'ready' && !queue.inboxRows.length
              && <p className="section-empty" data-cognition-inbox-empty>
                {queue.attention.length || queue.done.length
                  ? t('cognition.growth_other_empty', '当前没有其他待办')
                  : t('cognition.activity_empty', '当前没有需要关注的建议')}
              </p>}
            {queue.inboxRows.length > 0 && !visibleInbox.length
              && <p className="section-empty">{t('cognition.activity_search_empty', '没有匹配的变化，请调整搜索条件。')}</p>}
            {visibleInbox.length > 0 && <ul className="cognition-workspace-list">
              {visibleInbox.map(item => <li key={item.id} data-cognition-inbox-id={item.id}>
                <div className="cognition-workspace-row-copy">
                  <h3>{item.title}</h3>
                  {item.detail && <p>{item.detail}</p>}
                  {item.at && <time dateTime={item.at}>{dateLabel(item.at)}</time>}
                </div>
                <div className="plugin-header-actions">
                  {item.scan && <button type="button" className="text-button" disabled={busy}
                    data-cognition-scan-detail={item.id} onClick={() => setScanDetail(item)}>
                    {t('cognition.scan_detail_open', '查看变更')}
                  </button>}
                  {directInboxActions(item).map(action => <button key={action} type="button" className="secondary-button"
                    disabled={busy} data-cognition-inbox-action={action}
                    onClick={() => { setError(''); setReceipt(''); setInboxDecision({ item, action }); }}>
                    {inboxActionLabel(t, action, item)}
                  </button>)}
                </div>
              </li>)}
            </ul>}
          </section>
          <section className="cognition-growth-section" data-cognition-evolution>
            <div className="cognition-growth-section-head">
              <h3>{t('skills.evolution.label', '自进化提案')}</h3>
              <span className="cognition-workspace-note">{pendingEvolution.length}</span>
            </div>
            {evolution.state.error && <p className="plugin-install-error" role="alert">
              {evolution.state.error}
              <button type="button" className="text-button" onClick={() => void evolution.reload()}>{t('rendererNext.retry', '重试')}</button>
            </p>}
            {evolution.state.phase === 'loading' && !evolution.state.items.length
              && <p className="state-row" role="status">{t('skills.evolution.loading', '正在读取进化提案…')}</p>}
            {evolution.state.phase === 'loading' && evolution.state.items.length > 0
              && <p className="cognition-workspace-note" role="status">{t('common.loading', '加载中…')}</p>}
            {evolution.state.phase === 'failed'
              && <p className="section-empty">{t('skills.evolution.list_failed', '无法读取进化提案')}</p>}
            {evolution.state.phase === 'ready' && !pendingEvolution.length
              && <p className="section-empty" data-cognition-evolution-empty>
                {t('skills.evolution.empty_title', '暂无进化提案')}
              </p>}
            {pendingEvolution.length > 0 && !visibleEvolution.length
              && <p className="section-empty">{t('cognition.activity_search_empty', '没有匹配的变化，请调整搜索条件。')}</p>}
            {visibleEvolution.length > 0 && <ul className="cognition-workspace-list">
              {visibleEvolution.map(proposal => <li key={proposal.id}
                data-cognition-evolution-id={proposal.id} data-cognition-evolution-status={proposal.status}>
                <div className="cognition-workspace-row-copy">
                  <h3>{proposal.title || proposal.skillId}</h3>
                  {proposal.rationale && <p>{proposal.rationale}</p>}
                  <p className="cognition-workspace-note">
                    {[evolutionStatusLabel(t, proposal),
                      proposal.baseVersion ? t('cognition.growth_evolution_base', '基于 v{version}', { version: proposal.baseVersion }) : '',
                      proposal.evidenceRefs.length
                        ? t('cognition.growth_evolution_evidence', '证据 {count} 项', { count: proposal.evidenceRefs.length })
                        : '',
                      proposal.createdAt ? dateLabel(proposal.createdAt) : ''].filter(Boolean).join(' · ')}
                  </p>
                  {proposal.gates.length > 0 && <p className="cognition-workspace-note">
                    {proposal.gates.map(gate => {
                      const entry = EVOLUTION_GATE_LABELS[gate.gate];
                      return `${entry ? t(entry[0], entry[1]) : t('cognition.growth_evolution_gate_unknown', '检查项')}：${t(gate.ok ? 'skills.evolution.gate_passed' : 'skills.evolution.gate_failed', gate.ok ? '通过' : '未通过')}`;
                    }).join(' · ')}
                  </p>}
                </div>
                <div className="plugin-header-actions">
                  {proposal.status === 'staged' && <button type="button" className="secondary-button" disabled={busy}
                    data-cognition-evolution-action="confirm"
                    onClick={() => { setError(''); setReceipt(''); setEvolutionDecision({ proposal, action: 'confirm' }); }}>
                    {t('skills.evolution.confirm', '确认提案')}
                  </button>}
                  {proposal.status === 'confirmed' && <button type="button" className="primary-button" disabled={busy}
                    data-cognition-evolution-action="promote"
                    onClick={() => { setError(''); setReceipt(''); setEvolutionDecision({ proposal, action: 'promote' }); }}>
                    {t('skills.evolution.promote', '晋升到正文')}
                  </button>}
                </div>
              </li>)}
            </ul>}
            {evolution.state.phase === 'ready' && pendingEvolution.length === 0
              && <p className="cognition-workspace-note">{t('skills.evolution.empty_hint', '任务复盘发现差于预期、且改进落在这个技能上时，会在这里生成有界补丁提案。')}</p>}
          </section>
        </> : <section className="cognition-growth-section">
          <div className="cognition-growth-section-head">
            <h3>{t('cognition.growth_view_done', '已处理')}</h3>
            <span className="cognition-workspace-note">{queue.done.length}</span>
          </div>
          {candidates.state.error && <p className="plugin-install-error" role="alert">
            {candidates.state.error}
            <button type="button" className="text-button" onClick={() => void candidates.reload()}>{t('rendererNext.retry', '重试')}</button>
          </p>}
          {candidates.state.phase === 'loading' && !candidates.state.items.length
            && <p className="state-row" role="status">{t('common.loading', '加载中…')}</p>}
          {candidates.state.phase === 'loading' && candidates.state.items.length > 0
            && <p className="cognition-workspace-note" role="status">{t('common.loading', '加载中…')}</p>}
          {candidates.state.phase === 'failed'
            && <p className="section-empty">{t('cognition.growth_candidates_read_failed', '认知建议读取失败，请刷新重试。')}</p>}
          {candidates.state.phase === 'ready' && !queue.done.length
            && <p className="section-empty" data-cognition-growth-done-empty>
              {t('cognition.growth_done_empty', '还没有处理记录')}
            </p>}
          {queue.done.length > 0 && !visibleDone.length
            && <p className="section-empty">{t('cognition.activity_search_empty', '没有匹配的变化，请调整搜索条件。')}</p>}
          {visibleDone.length > 0 && <ul className="cognition-growth-list">
            {visibleDone.map(candidate => <li key={candidate.id}
              className={`cognition-growth-item${selectedId === candidate.id ? ' is-selected' : ''}`}
              data-cognition-growth-candidate-id={candidate.id}>
              <button type="button" className="cognition-growth-item-main" aria-pressed={selectedId === candidate.id}
                onClick={() => selectCandidate(candidate.id)}>
                <span className="cognition-growth-item-head">
                  <strong>{growthCandidateTitle(candidate) || t('cognition.candidate_untitled', '未命名候选')}</strong>
                  <span className="cognition-growth-item-status">{statusLabel(t, candidate)}</span>
                </span>
                <span className="cognition-growth-item-meta">
                  <span>{sourceLabel(t, candidate)}</span>
                  <span>{scopeLabel(t, candidate)}</span>
                  <time dateTime={candidate.updatedAt || candidate.createdAt}>{dateLabel(candidate.updatedAt || candidate.createdAt)}</time>
                </span>
                {candidate.judgment && <span className="cognition-growth-item-copy">{candidate.judgment}</span>}
              </button>
              <span className="cognition-growth-item-chevron" aria-hidden="true"><LegacyIcon name="chevron-right" /></span>
            </li>)}
          </ul>}
          {queue.done.length > doneRows.length && <p className="cognition-workspace-note">
            {t('cognition.growth_done_more', '只显示最近 50 条处理记录。')}
          </p>}
          <p className="cognition-workspace-note">{t('cognition.activity_results_hint', '查看已经确认、更新或忽略的结果。逐次编辑记录保留在对应条目的历史中。')}</p>
        </section>}
      </div>
      <section ref={candidateDetail} tabIndex={-1} className="plugin-detail cognition-growth-detail"
        data-cognition-growth-detail aria-label={t('cognition.detail_content_label', '建议保存的内容')}>
        {selectedCandidate
          ? <CandidateDetail t={t} candidate={selectedCandidate} evidence={selectedEvidence} busy={busy} error={error}
            editing={editingId === selectedCandidate.id}
            onAction={action => {
              if (action === 'defer') {
                void runCandidateAction(selectedCandidate, action);
                return;
              }
              setError('');
              setReceipt('');
              setCandidateDecision({ candidate: selectedCandidate, action });
            }}
            onRetryEvidence={() => void loadEvidence(selectedCandidate.id)}
            onBack={() => { setSelectedId(''); setEditingId(''); setError(''); }}
            onEdit={() => { setEditingId(selectedCandidate.id); setError(''); setReceipt(''); }}
            onCancelEdit={() => { setEditingId(''); setError(''); }}
            onSaveEdit={edit => void runCandidateUpdate(selectedCandidate, edit)}
            onOpenSource={target => setSourceTarget(target)} />
          : <p className="section-empty">{t('cognition.growth_detail_empty', '选择一条建议查看依据和处理方式。')}</p>}
        <p className="cognition-workspace-note">{readbackHint}</p>
      </section>
    </div>
    {candidateDecision && <CandidateActionDialog t={t} candidate={candidateDecision.candidate} action={candidateDecision.action}
      busy={busy} error={error} onClose={closeDialogs}
      onConfirm={() => void runCandidateAction(candidateDecision.candidate, candidateDecision.action)} />}
    {inboxDecision && <InboxActionDialog t={t} item={inboxDecision.item} action={inboxDecision.action}
      busy={busy} error={error} onClose={closeDialogs}
      onConfirm={() => void runInboxAction(inboxDecision.item, inboxDecision.action)} />}
    {evolutionDecision && <EvolutionDialog t={t} proposal={evolutionDecision.proposal} action={evolutionDecision.action}
      busy={busy} error={error} onClose={closeDialogs}
      onConfirm={() => void runEvolutionAction(evolutionDecision.proposal, evolutionDecision.action)} />}
    {scanDetail && <ScanDetailDialog t={t} item={scanDetail} onClose={() => setScanDetail(null)} />}
    {sourceTarget && <SourceMessageDialog t={t} target={sourceTarget} accountGeneration={accountGeneration}
      onClose={() => setSourceTarget(null)} />}
  </section>;
}
