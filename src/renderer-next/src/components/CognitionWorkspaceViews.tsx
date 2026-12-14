import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { markCognitionSkill, readCognitionSkillCandidates, readCognitionSkills, readCognitionSkillVersions, readNightlyRun, readNightlyStatus, readSkillEvolutionProposals,
  startNightlyRun, stopNightlyRun, writeNightlySettings,
  type CognitionSkill, type NightlyRunItem, type NightlySettings, type NightlyStatus } from '../api/cognitionWorkspace';
import type { useI18n } from '../i18n';
import { CognitionGrowth } from './CognitionGrowth';
import { ContactsDialog } from './ContactsDialog';
import { LegacyIcon } from './LegacyIcon';
import { SharedButton, SharedField } from './SharedFormControls';

type T = ReturnType<typeof useI18n>['t'];
type AccountGeneration = { current: number };
type ViewProps = { t: T; accountGeneration: AccountGeneration };

type ReadState<T> =
  | { phase: 'loading' }
  | { phase: 'failed'; error: string }
  | { phase: 'ready'; value: T };

function errorText(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}

function useCognitionRead<T>(accountGeneration: AccountGeneration, reader: () => Promise<T>) {
  const [state, setState] = useState<ReadState<T>>({ phase: 'loading' });
  const mounted = useRef(false);
  const token = useRef(0);
  const reload = useCallback(async (background = false) => {
    const request = ++token.current;
    const account = accountGeneration.current;
    const current = () => mounted.current && token.current === request && account === accountGeneration.current;
    if (!background) setState({ phase: 'loading' });
    try {
      const value = await reader();
      if (!current()) return;
      setState({ phase: 'ready', value });
      return value;
    } catch (cause) {
      if (current()) setState({ phase: 'failed', error: errorText(cause) });
    }
  }, [accountGeneration, reader]);

  useEffect(() => {
    mounted.current = true;
    void reload();
    return () => { mounted.current = false; token.current += 1; };
  }, [reload]);
  return { state, reload, mounted };
}

function useCognitionWrite(accountGeneration: AccountGeneration, mounted: { current: boolean }) {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const write = async (run: (current: () => boolean) => Promise<void>) => {
    if (lock.current) return;
    const generation = accountGeneration.current;
    const current = () => mounted.current && generation === accountGeneration.current;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await run(current);
    } catch (cause) {
      if (current()) setError(errorText(cause));
    } finally {
      lock.current = false;
      if (current()) setBusy(false);
    }
  };
  return { busy, error, clearError: () => setError(''), write };
}

function ViewHeader({ t, title, disabled, refresh }: {
  t: T; title: string; disabled: boolean; refresh: () => void;
}) {
  return <header className="plugin-header">
    <h2>{title}</h2>
    <button type="button" className="icon-button" disabled={disabled} onClick={refresh}
      title={t('common.refresh', '刷新')} aria-label={t('common.refresh', '刷新')}><LegacyIcon name="refresh" /></button>
  </header>;
}

function ReadNotice({ state, loading }: { state: ReadState<unknown>; loading: string }) {
  if (state.phase === 'loading') return <p className="state-row" role="status">{loading}</p>;
  if (state.phase === 'failed') return <p className="plugin-install-error" role="alert">{state.error}</p>;
  return null;
}

function dateLabel(at: string) {
  const timestamp = Date.parse(at);
  return Number.isFinite(timestamp) ? new Date(timestamp).toLocaleString() : at;
}

/** The approval seam. The real "需要关注" flow lives in `CognitionGrowth`
 * (candidate queue, source evidence, confirm/defer/reject and readback); this
 * wrapper keeps the existing RecallKstar entry and tab contract unchanged. */
export function CognitionApproval({ t, accountGeneration, initialCandidateId }: ViewProps & { initialCandidateId?: string }) {
  return <CognitionGrowth t={t} accountGeneration={accountGeneration} initialCandidateId={initialCandidateId} />;
}

function skillReferenceLabel(t: T, reference: CognitionSkill['reference']) {
  if (!reference) return t('cognition.skill_reference_missing', '未登记');
  if (reference.versionPolicy === 'pinned' && reference.targetVersion) {
    return t('cognition.skill_pointer_pinned', '固定引用 v{version}', { version: reference.targetVersion });
  }
  if (reference.versionPolicy === 'current') return t('cognition.skill_pointer_follow', '跟随当前版本');
  return t('cognition.skill_pointer_registered', '已登记');
}

function skillStatusLabel(t: T, status: string) {
  if (status === 'active') return t('cognition.skill_status_active', '启用');
  if (status === 'paused') return t('cognition.skill_status_paused', '已停用');
  return t(`cognition.asset_status.${status}`, status);
}

export function CognitionSkills({ t, accountGeneration, openOntology, initialSkillId }: ViewProps & {
  openOntology: (id: string, version?: number) => void;
  initialSkillId?: string;
}) {
  const { state, reload, mounted } = useCognitionRead(accountGeneration, readCognitionSkills);
  const catalog = useCognitionRead(accountGeneration, readCognitionSkillCandidates);
  const { busy, error, write } = useCognitionWrite(accountGeneration, mounted);
  const [receipt, setReceipt] = useState<string>();
  const [selectedSkill, setSelectedSkill] = useState<CognitionSkill>();
  const openedSkill = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (state.phase !== 'ready' || !initialSkillId || openedSkill.current === initialSkillId) return;
    const hit = state.value.find(skill => skill.id === initialSkillId);
    if (!hit) return;
    openedSkill.current = initialSkillId;
    setSelectedSkill(hit);
  }, [initialSkillId, state]);
  const home = state.phase === 'ready' ? state.value : [];
  const includedIds = new Set(home.map(skill => skill.id));
  const candidates = catalog.state.phase === 'ready' ? catalog.state.value.filter(skill => !includedIds.has(skill.id)) : [];
  const refresh = () => {
    setReceipt(undefined);
    void reload();
    void catalog.reload();
  };
  const includeSkill = (id: string) => write(async current => {
    setReceipt(undefined);
    await markCognitionSkill(id);
    if (!current()) return;
    const skills = await reload(true);
    if (!current()) return;
    const skill = skills?.find(record => record.id === id);
    if (!skill || (skill.status === 'active' && !skill.reference)) {
      throw new Error(t('cognition.skill_mark_failed', '纳入认知技能失败'));
    }
    setReceipt(skill.id);
    await catalog.reload(true);
  });
  return <section className="recall-kstar cognition-workspace-view">
    <ViewHeader t={t} title={t('cognition.tab_skill', '认知技能')} disabled={busy || state.phase === 'loading'} refresh={refresh} />
    <ReadNotice state={state} loading={t('common.loading', '加载中…')} />
    {receipt && <p role="status" className="task-continuation-ok" data-cognition-skill-mark-receipt={receipt}>
      {t('cognition.skill_mark_done', '已纳入认知技能')}
    </p>}
    {error && <p role="alert" className="plugin-install-error" data-cognition-skill-mark-error>{error}</p>}
    {state.phase === 'ready' && <>
      <p className="cognition-workspace-note">{t('cognition.skill_home_intro', '认知技能归属、版本和本体登记。')}</p>
      {!state.value.length && <div className="section-empty">
        <h3>{t('cognition.skill_home_empty', '还没有纳入认知的技能')}</h3>
        <p>{t('cognition.skill_home_empty_hint', '技能由技能库创建，这里呈现已纳入认知的技能。')}</p>
      </div>}
      <ul className="cognition-workspace-list">
        {state.value.map(skill => {
          const reference = skill.reference;
          return <li key={skill.id} data-cognition-skill-id={skill.id}>
          <div className="cognition-workspace-row-copy">
            <h3>{skill.displayTitle || skill.title}</h3>
            {skill.description && <p>{skill.description}</p>}
            <dl className="cognition-workspace-facts">
              <dt>{t('cognition.skill_home_version', '当前版本')}</dt>
              <dd>{skill.version ? `v${skill.version}` : t('cognition.skill_version_unrecorded', '未记录')}</dd>
              <dt>{t('cognition.skill_home_status', '状态')}</dt><dd>{skillStatusLabel(t, skill.status)}</dd>
              <dt>{t('cognition.skill_home_pointer', '本体登记')}</dt>
              <dd>{reference ? <SharedButton role="ghost" className="text-button" label={skillReferenceLabel(t, reference)}
                attrs={{ 'data-cognition-skill-ontology': reference.id, title: reference.id }}
                onClick={() => openOntology(reference.id, reference.versionPolicy === 'pinned' ? reference.targetVersion : undefined)} /> : skillReferenceLabel(t, reference)}</dd>
            </dl>
          </div>
          <button type="button" className="secondary-button" data-cognition-skill-detail={skill.id}
            onClick={() => setSelectedSkill(skill)}>{t('cognition.skill_evolution_title', '演进记录')}</button>
        </li>; })}
      </ul>
    </>}
    {state.phase === 'ready' && catalog.state.phase === 'failed' && <>
      <ReadNotice state={catalog.state} loading="" />
      <SharedButton role="ghost" className="text-button" label={t('rendererNext.retry', '重试')}
        onClick={() => void catalog.reload()} />
    </>}
    {state.phase === 'ready' && candidates.length > 0 && <section className="cognition-workspace-block">
      <h3>{t('cognition.skill_candidates_title', '技能库中未纳入的自建技能')}</h3>
      <p className="cognition-workspace-note">{t('cognition.skill_candidates_hint', '纳入只建立归属标记与本体登记，不复制技能正文。')}</p>
      <ul className="cognition-workspace-list">
        {candidates.map(skill => <li key={skill.id}>
          <div className="cognition-workspace-row-copy">
            <h4>{skill.name}</h4>
            <p>{skill.description_zh || skill.description_en}</p>
          </div>
          <SharedButton role="secondary" className="secondary-button" label={t('cognition.skill_mark', '纳入认知技能')} disabled={busy}
            attrs={{ 'data-cognition-skill-mark': skill.id }} onClick={() => void includeSkill(skill.id)} />
        </li>)}
      </ul>
    </section>}
    {selectedSkill && <SkillVersions t={t} accountGeneration={accountGeneration} skill={selectedSkill}
      openOntology={openOntology} onClose={() => setSelectedSkill(undefined)} />}
  </section>;
}

function SkillVersions({ t, accountGeneration, skill, openOntology, onClose }: ViewProps & {
  skill: CognitionSkill; openOntology: (id: string, version?: number) => void; onClose: () => void;
}) {
  const reader = useCallback(() => readCognitionSkillVersions(skill.id), [skill.id]);
  const { state, reload } = useCognitionRead(accountGeneration, reader);
  const reference = skill.reference;
  const sourceLabels: Record<string, string> = {
    formed: t('cognition.skill_source_formed', '形成'),
    migrated: t('cognition.skill_source_migrated', '迁移'),
    manual: t('cognition.skill_source_manual', '手动纳入'),
  };
  const source = skill.source && Object.hasOwn(sourceLabels, skill.source) ? sourceLabels[skill.source] : undefined;
  return <ContactsDialog title={skill.displayTitle || skill.title} onClose={onClose} initialFocus="[data-cognition-skill-close]"
    footer={<button type="button" className="secondary-button" data-cognition-skill-close onClick={onClose}>
      {t('common.close', '关闭')}
    </button>}>
    {skill.description && <p>{skill.description}</p>}
    <dl className="plugin-facts">
      <dt>{t('cognition.skill_home_status', '状态')}</dt><dd>{skillStatusLabel(t, skill.status)}</dd>
      {source && <><dt>{t('cognition.skill_inclusion_source', '纳入方式')}</dt><dd>{source}</dd></>}
      <dt>{t('cognition.skill_home_pointer', '本体登记')}</dt>
      <dd>{reference ? <SharedButton role="ghost" label={skillReferenceLabel(t, reference)}
        onClick={() => openOntology(reference.id, reference.versionPolicy === 'pinned' ? reference.targetVersion : undefined)} /> : skillReferenceLabel(t, reference)}</dd>
    </dl>
    <h3>{t('cognition.skill_home_version', '当前版本')}</h3>
    <ReadNotice state={state} loading={t('common.loading', '加载中…')} />
    {state.phase === 'failed' && <button type="button" className="text-button" onClick={() => void reload()}>
      {t('rendererNext.retry', '重试')}
    </button>}
    {state.phase === 'ready' && <>
      <p>{state.value.version ? `v${state.value.version}` : t('cognition.skill_version_unrecorded', '未记录')}</p>
      <ul className="cognition-workspace-list">{state.value.versions.map(version =>
        <li key={version.revisionId || version.version} data-cognition-skill-version={version.version}>
          <div className="cognition-workspace-row-copy">
            <strong>v{version.version}</strong>
            <time dateTime={version.at}>{dateLabel(version.at)}</time>
            {version.note && <p>{version.note}</p>}
          </div>
        </li>)}</ul>
    </>}
    <SkillEvolutionHistory t={t} accountGeneration={accountGeneration} skillId={skill.id} />
    <p className="cognition-workspace-note">{t('cognition.skill_home_edit_hint', '正文与安装在技能库管理。')}</p>
  </ContactsDialog>;
}

function SkillEvolutionHistory({ t, accountGeneration, skillId }: ViewProps & { skillId: string }) {
  const reader = useCallback(() => readSkillEvolutionProposals(skillId), [skillId]);
  const { state, reload } = useCognitionRead(accountGeneration, reader);
  return <section className="cognition-workspace-block">
    <h3>{t('cognition.skill_evolution_title', '演进记录')}</h3>
    <ReadNotice state={state} loading={t('common.loading', '加载中…')} />
    {state.phase === 'failed' && <SharedButton role="ghost" className="text-button"
      label={t('rendererNext.retry', '重试')} onClick={() => void reload()} />}
    {state.phase === 'ready' && (state.value.length ? <ul className="cognition-workspace-list">
      {state.value.map(proposal => {
        const at = proposal.updatedAt || proposal.createdAt;
        return <li key={proposal.id} data-cognition-skill-evolution-id={proposal.id}>
          <div className="cognition-workspace-row-copy">
            <strong>{t(`cognition.skill_evolution_${proposal.status}`, proposal.status)}
              {proposal.promotedVersion && ` v${proposal.promotedVersion}`}</strong>
            <time dateTime={at}>{dateLabel(at)}</time>
            {proposal.rationale && <p>{proposal.rationale}</p>}
            {proposal.eval?.status && <p>{t(`cognition.skill_evolution_eval_${proposal.eval.status}`, proposal.eval.status)}</p>}
          </div>
        </li>;
      })}
    </ul> : <p className="section-empty">{t('cognition.skill_evolution_empty', '还没有演进记录')}</p>)}
  </section>;
}

const localizedHistoryState = (row: NightlyStatus['recentRuns'][number]) => {
  if (row.interrupted) return 'interrupted';
  if (row.aborted) return 'aborted';
  if (!row.failed) return 'completed';
  return row.evaluated ? 'partial' : 'failed';
};

const NIGHTLY_FILTERS = [
  { value: '', key: 'all', label: '全部' },
  { value: 'awaiting_confirmation', key: 'awaiting', label: '待处理' },
  { value: 'blocked', key: 'blocked', label: '阻塞' },
  { value: 'failed', key: 'failed', label: '失败' },
];

function nightlyOutcomeLabel(t: T, item: NightlyRunItem) {
  if (item.stage === 'conversation') {
    if (item.outcome === 'awaiting_confirmation') return t('cognition.nightly_outcome_formed', '已形成建议');
    if (item.outcome === 'no_change') return t('cognition.nightly_outcome_no_content', '无留存内容');
  }
  if (item.stage === 'inspection' && item.outcome === 'awaiting_confirmation') {
    return t('cognition.nightly_outcome_inspection', '巡检发现 · 待处理');
  }
  const key = item.outcome === 'awaiting_confirmation' ? 'awaiting' : item.outcome;
  return t(`cognition.nightly_outcome_${key}`, item.outcome);
}

const NIGHTLY_REASON_LABELS = new Map([
  ['model_not_configured', 'model'], ['already_applied', 'applied'], ['already_no_change', 'no_change'],
  ['retry_exhausted', 'retry'], ['invalid_ontology_proposal', 'invalid_proposal'],
  ['model_declined', 'declined'], ['no_reusable_lesson', 'no_lesson'], ['no_evolution_signal', 'no_signal'],
  ['evolution_failed', 'failed'], ['low_reuse_value', 'low_value'], ['candidate_unparsable', 'unparsable'],
  ['candidate_quality', 'quality'], ['model_no_candidate', 'no_candidate'], ['unknown message', 'unknown_message'],
  ['summary_model_failed', 'summary_model'], ['summary_output_invalid', 'summary_invalid'],
  ['summary_budget_exhausted', 'summary_budget'], ['summary compression budget exhausted', 'summary_budget'],
  ['output too large', 'summary_budget'], ['compression input too large', 'summary_budget'],
  ['checkpoint summary exceeds budget', 'summary_budget'], ['checkpoint merge exceeds budget', 'summary_budget'],
  ['value_judgment_failed', 'value_failed'], ['extraction_context_too_large', 'context_large'],
  ['candidate_save_failed', 'candidate_save'], ['invalid_model_output', 'invalid_output'],
  ['model_timeout', 'timeout'], ['model_auth_required', 'auth'], ['inspection_baseline_stale', 'baseline_stale'],
  ['stock_model_unavailable', 'stock_model'], ['stock_proposal_retired', 'stock_retired'],
  ['candidate_support_unavailable', 'support'], ['capture_task_failed', 'task_failed'],
  ['auto_apply_cap', 'apply_cap'], ['backlog_remaining', 'backlog'],
  ['review_not_draftable', 'review_waiting'], ['review_confirmation_pending', 'review_waiting'],
  ['background_model_allowance_missing', 'no_allowance'], ['background_learning_disabled', 'learning_off'],
  ['capture_model_failure_hold', 'model_hold'],
]);

function nightlyReasonLabel(t: T, reason: string) {
  const code = reason.split(':', 1)[0];
  const key = NIGHTLY_REASON_LABELS.get(code) || code;
  return t(`cognition.nightly_reason_${key}`, reason);
}

function NightlyRunItems({ row, t, accountGeneration, latest, openApproval, openSkill }: ViewProps & {
  row: NightlyStatus['recentRuns'][number];
  latest?: NightlyStatus['lastRun'];
  openApproval: (candidateId?: string) => void;
  openSkill: (id: string) => void;
}) {
  const runId = row.runId;
  const reader = useCallback(() => latest?.runId === runId
    ? Promise.resolve(latest) : readNightlyRun(runId), [latest, runId]);
  const { state, reload } = useCognitionRead(accountGeneration, reader);
  const [filter, setFilter] = useState('');
  const items = state.phase === 'ready' ? state.value.items || [] : [];
  const filtered = filter ? items.filter(item => item.outcome === filter) : items;
  const counts = (latest?.runId === runId && latest.counts) || row.counts;
  const metrics = [
    ['conversations', counts?.conversations],
    ['candidates', counts?.candidates],
    ['findings', counts?.findings],
    ['awaiting', counts?.pending ?? counts?.awaiting],
    ['skipped', row.skipped],
    ['failed', row.failed],
  ] as const;
  return <div className="cognition-nightly-run-detail" data-cognition-nightly-run-detail={runId}>
    <dl className="cognition-workspace-facts">
      {metrics.map(([key, count]) => count !== undefined && <div className="cognition-ontology-fact" key={key}>
        <dt>{t(`cognition.nightly_metric_${key}`)}</dt><dd>{count}</dd>
      </div>)}
    </dl>
    <ReadNotice state={state} loading={t('cognition.nightly_loading', '正在读取运行记录…')} />
    {state.phase === 'failed' && <SharedButton role="ghost" className="text-button" label={t('rendererNext.retry', '重试')}
      attrs={{ 'data-cognition-nightly-run-retry': true }} onClick={() => void reload()} />}
    {state.phase === 'ready' && (items.length
      ? <SharedField id="cognition-nightly-outcome" kind="select" value={filter} onChange={setFilter}
        ariaLabel={t('cognition.nightly_filter', '筛选')} attrs={{ 'data-cognition-nightly-run-filter': true }}
        options={NIGHTLY_FILTERS.map(({ value, key, label }) => ({ value, label: t(`cognition.nightly_filter_${key}`, label) }))} />
      : <p role="status" className="section-empty" data-cognition-nightly-run-empty>
        {!state.value.items || row.evaluated > 0
          ? t('cognition.nightly_legacy_no_items', '这轮运行只有汇总计数，没有逐条明细。')
          : t('cognition.nightly_no_items', '当前筛选下没有记录。')}
      </p>)}
    {items.length > 0 && !filtered.length && <p className="section-empty" role="status">
      {t('cognition.nightly_no_items', '当前筛选下没有记录。')}
    </p>}
    {filtered.length > 0 && <ul className="cognition-workspace-list">
      {filtered.map((item, index) => {
        const stage = item.stage || 'evolution';
        const targetCandidates = item.targets?.flatMap(target => target.status === 'awaiting_confirmation' && target.candidateId
          ? [target.candidateId] : []) || [];
        const candidates = [...new Set([...(item.candidateIds || []), ...targetCandidates])];
        const skills = [...new Set(item.targets?.flatMap(target => target.skillId ? [target.skillId] : []))];
        return <li key={`${item.at}:${index}`} data-cognition-nightly-item={item.outcome}>
          <div className="cognition-workspace-row-copy">
            <h4>{item.title}</h4>
            <p>{t(`cognition.nightly_stage_${stage}`)} · {nightlyOutcomeLabel(t, item)}</p>
            {item.reasons.length > 0 && <p className="cognition-workspace-note">
              {[...new Set(item.reasons.map(reason => nightlyReasonLabel(t, reason)))].join(' · ')}
            </p>}
            {candidates.length > 0 && <SharedButton role="ghost" className="text-button"
              label={t('cognition.nightly_go_candidate', '去确认')}
              attrs={{ 'data-cognition-nightly-candidate': candidates[0] }}
              onClick={() => openApproval(candidates[0])} />}
            {item.findingKey && <SharedButton role="ghost" className="text-button"
              label={t('cognition.nightly_go_finding', '查看发现')} onClick={() => openApproval()} />}
            {skills.map(skillId => <SharedButton key={skillId} role="ghost" className="text-button"
              label={t('cognition.nightly_go_skill', '查看技能')} onClick={() => openSkill(skillId)} />)}
          </div>
        </li>;
      })}
    </ul>}
  </div>;
}

function NightlyWindow({ t, settings, nextRunAt, busy, save }: {
  t: T; settings: NightlySettings; nextRunAt?: string; busy: boolean; save: (start: string, end: string) => void;
}) {
  const [start, setStart] = useState(settings.nightlyStart);
  const [end, setEnd] = useState(settings.nightlyEnd);
  const [formError, setFormError] = useState('');
  const dirty = start !== settings.nightlyStart || end !== settings.nightlyEnd;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError('');
    if (!dirty || busy) return;
    if (start === end) {
      setFormError(t('cognition.settings_window_same', '开始和结束时间不能相同'));
      return;
    }
    save(start, end);
  };
  return <section className="cognition-workspace-block" data-cognition-nightly-window={settings.nightlyStart}>
    <h3>{t('cognition.settings_window_title', '每日运行窗口')}</h3>
    <form className="cognition-window-form" onSubmit={submit}>
      <label>{t('cognition.settings_window_start', '开始时间')}
        <input type="time" value={start} onChange={event => setStart(event.currentTarget.value)} required data-cognition-window-start />
      </label>
      <label>{t('cognition.settings_window_end', '结束时间')}
        <input type="time" value={end} onChange={event => setEnd(event.currentTarget.value)} required data-cognition-window-end />
      </label>
      <button type="submit" className="secondary-button" disabled={busy || !dirty} data-cognition-window-save>
        {t('cognition.settings_window_save', '保存')}
      </button>
    </form>
    {formError && <p className="plugin-install-error" role="alert">{formError}</p>}
    {nextRunAt && <p>{t('cognition.settings_window_next', '下次自动运行：{time}', { time: dateLabel(nextRunAt) })}</p>}
    <p className="cognition-workspace-note">{t('cognition.settings_window_hint', '应用需保持运行，修改时间从下一轮生效。')}</p>
  </section>;
}

export function CognitionNightly({ t, accountGeneration, openApproval, openSkill }: ViewProps & {
  openApproval: (candidateId?: string) => void; openSkill: (id: string) => void;
}) {
  const { state, reload, mounted } = useCognitionRead(accountGeneration, readNightlyStatus);
  const { busy, error, clearError, write } = useCognitionWrite(accountGeneration, mounted);
  const [enable, setEnable] = useState(false);
  const [history, setHistory] = useState<string>();
  const value = state.phase === 'ready' ? state.value : undefined;
  const selectedRun = history ?? value?.lastRun?.runId;
  useEffect(() => window.cogseed?.onPushEvent?.('cognition:changed', event => {
    if (event.collection === 'evolution-nightly' || event.collection === 'capture-settings') void reload(true);
  }), [reload]);

  const updateSettings = (patch: Partial<NightlySettings>) => write(async current => {
    await writeNightlySettings(patch);
    if (!current()) return;
    setEnable(false);
    await reload(true);
  });

  const execute = (running: boolean) => write(async current => {
    if (running) {
      const result = await stopNightlyRun();
      if (!result.stopping) throw new Error(t('cognition.nightly_not_running', '当前没有正在运行的整理。'));
    } else {
      const result = await startNightlyRun();
      if (!result.accepted) throw new Error(t('cognition.nightly_already_running', '夜间整理正在运行，无需重复启动。'));
    }
    if (current()) await reload(true);
  });

  let runtimeText: ReactNode;
  if (value) {
    const { runtime, window: windowStatus } = value;
    runtimeText = runtime.running
      ? runtime.stopRequested ? t('cognition.nightly_stopping', '正在停止…')
        : t(`cognition.nightly_phase_${runtime.phase || ''}`, t('cognition.nightly_running', '运行中'))
      : windowStatus.state === 'paused' ? t('cognition.nightly_paused', '已暂停')
        : t(`cognition.nightly_state_${windowStatus.state}`, windowStatus.state);
  }

  return <section className="recall-kstar cognition-workspace-view">
    <ViewHeader t={t} title={t('cognition.nightly_page_label', '运行总控台')} disabled={busy || state.phase === 'loading'}
      refresh={() => void reload(true)} />
    <ReadNotice state={state} loading={t('cognition.nightly_loading', '正在读取运行记录…')} />
    {error && !enable && <p className="plugin-install-error" role="alert">{error}</p>}
    {value && <>
      <section className="cognition-workspace-block">
        <div className="cognition-workspace-heading">
          <div>
            <h3>{t('cognition.nightly_title', '夜间整理')}</h3>
            <p className="cognition-workspace-note">{t('cognition.nightly_hint', '每晚查看会话，对照已有本体与认知技能，生成待确认内容。')}</p>
          </div>
          <button type="button" className="secondary-button" disabled={busy || (value.runtime.running && value.runtime.stopRequested)}
            onClick={() => void execute(value.runtime.running)}>{value.runtime.running
              ? t('cognition.nightly_stop', '停止本次') : t('cognition.nightly_run_now', '立即运行')}</button>
        </div>
        <label className="cognition-workspace-switch">
          <input type="checkbox" checked={value.settings.enabled} disabled={busy}
            onChange={event => event.currentTarget.checked ? setEnable(true) : void updateSettings({ enabled: false })} />
          {t('cognition.nightly_switch', '允许自动运行')}
        </label>
        <p role="status">{runtimeText}{value.runtime.running && value.runtime.total > 0 && ` · ${value.runtime.done}/${value.runtime.total}`}
          {value.runtime.running && value.runtime.currentTitle && ` · ${value.runtime.currentTitle}`}</p>
      </section>
      <NightlyWindow key={`${value.settings.nightlyStart}:${value.settings.nightlyEnd}`} t={t} settings={value.settings}
        nextRunAt={value.window.nextRunAt} busy={busy}
        save={(nightlyStart, nightlyEnd) => void updateSettings({ nightlyStart, nightlyEnd })} />
      <section className="cognition-workspace-block">
        <h3>{t('cognition.nightly_history', '运行历史')}</h3>
        {!value.recentRuns.length && <div className="section-empty">
          <h4>{t('cognition.nightly_empty_title', '还没有运行记录')}</h4>
          <p>{t('cognition.nightly_empty_hint', '首次运行后，这里会列出每条结果和原因。')}</p>
        </div>}
        <ul className="cognition-workspace-list">
          {value.recentRuns.map(row => <li key={row.runId}>
            <div className="cognition-workspace-row-copy">
              <h4><time dateTime={row.startedAt}>{dateLabel(row.startedAt)}</time></h4>
              <p>{t(`cognition.nightly_trigger_${row.trigger === 'nightly' ? 'auto' : row.trigger}`, row.trigger)}
                {' · '}{t(`cognition.nightly_state_${localizedHistoryState(row)}`, localizedHistoryState(row))}</p>
            </div>
            {row.runId && <SharedButton role="secondary" className="secondary-button" label={t('cognition.nightly_items', '本轮明细')}
              attrs={{ 'aria-expanded': String(selectedRun === row.runId), 'data-cognition-nightly-run': row.runId }}
              onClick={() => setHistory(selectedRun === row.runId ? '' : row.runId)} />}
            {selectedRun === row.runId && row.runId && <NightlyRunItems key={row.runId} row={row}
              latest={value.lastRun} t={t} accountGeneration={accountGeneration} openApproval={openApproval} openSkill={openSkill} />}
          </li>)}
        </ul>
      </section>
    </>}
    {enable && <ContactsDialog title={t('cognition.nightly_switch', '允许自动运行')}
      description={t('cognition.nightly_enable_confirm', '开启自动运行会使用模型额度。')}
      initialFocus="[data-cognition-nightly-cancel]" onClose={() => { if (!busy) { setEnable(false); clearError(); } }}
      footer={<>
        <button type="button" className="secondary-button" disabled={busy} data-cognition-nightly-cancel
          onClick={() => { setEnable(false); clearError(); }}>{t('common.cancel', '取消')}</button>
        <button type="button" className="primary-button" disabled={busy}
          onClick={() => void updateSettings({ enabled: true })}>{t('common.confirm', '确认')}</button>
      </>}>
      {error && <p className="plugin-install-error" role="alert">{error}</p>}
    </ContactsDialog>}
  </section>;
}
