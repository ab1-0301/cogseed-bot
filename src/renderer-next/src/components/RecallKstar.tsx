import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { confirmKstarReview, listKstarEpisodes, readKstarEpisode, readKstarReviewState, readKstarTrace, type KstarEpisodeDetail, type KstarEpisodeReview, type KstarEpisodeRow, type KstarReviewState, type KstarTrace, type KstarVerdict } from '../api/kstar';
import type { CognitionDestination } from '../api/cognitionOntology';
import { ContactsDialog } from './ContactsDialog';
import type { useI18n } from '../i18n';
import { LegacyIcon } from './LegacyIcon';
import { NavigationTabs } from './NavigationTabs';
import { SharedButton } from './SharedFormControls';
import { CognitionApproval, CognitionNightly, CognitionSkills } from './CognitionWorkspaceViews';
import { CognitionOntology } from './CognitionOntology';
import './cognition-workspace.css';

type T = ReturnType<typeof useI18n>['t'];
type LoadState = 'loading' | 'ready' | 'error';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function timeLabel(value?: string): string {
  if (!value) return '';
  const at = Date.parse(value);
  return Number.isFinite(at) ? new Date(at).toLocaleString() : value;
}

function verdictLabel(t: T, verdict: KstarVerdict): string {
  if (verdict === 'met') return t('rendererNext.kstar.verdictMet', '符合预期');
  if (verdict === 'partial') return t('rendererNext.kstar.verdictPartial', '部分符合');
  if (verdict === 'not_met') return t('rendererNext.kstar.verdictNotMet', '未达预期');
  return t('rendererNext.kstar.verdictSkip', '跳过确认');
}

function outcomeLabel(t: T, outcome: string) {
  const labels: Record<string, string> = {
    better_than_expected: 'better',
    met_expected: 'met',
    worse_than_expected: 'worse',
    unclear: 'unclear',
  };
  const label = Object.hasOwn(labels, outcome) ? labels[outcome] : undefined;
  return label ? t(`cognition.review_outcome_${label}`) : outcome;
}

function reviewLabel(t: T, review: KstarReviewState | undefined, error: string): string {
  if (error) return t('rendererNext.kstar.reviewUnavailable', '审阅状态不可用');
  if (review === undefined) return t('rendererNext.kstar.reviewLoading', '正在读取审阅状态…');
  if (review === null) return t('rendererNext.kstar.noReview', '无审阅记录');
  if (!review.reviewState) return t('rendererNext.kstar.reviewRecorded', '已记录');
  return t(`rendererNext.kstar.reviewState.${review.reviewState}`, review.reviewState);
}

type ViewProps = { t: T; accountGeneration: { current: number } };
const cognitionTabs = [
  { id: 'activity', key: 'cognition.tab_approval', fallback: '审批' },
  { id: 'settings', key: 'cognition.tab_control', fallback: '运行总控台' },
  { id: 'ontology', key: 'cognition.tab_ontology', fallback: '本体' },
  { id: 'skill', key: 'cognition.tab_skill', fallback: '认知技能' },
  { id: 'episodes', key: 'rendererNext.kstar.title', fallback: 'KSTAR 任务复盘' },
] as const;
type CognitionTab = typeof cognitionTabs[number]['id'];

export function RecallKstar({ t, accountGeneration, destination }: ViewProps & { destination?: CognitionDestination }) {
  const [tab, setTab] = useState<CognitionTab>(destination?.home ?? 'settings');
  const [ontologyRecord, setOntologyRecord] = useState(destination?.home === 'ontology' ? destination.id : undefined);
  const [ontologyVersion, setOntologyVersion] = useState(destination?.home === 'ontology' ? destination.version : undefined);
  const [skillRecord, setSkillRecord] = useState(destination?.home === 'skill' ? destination.id : undefined);
  const [approvalRecord, setApprovalRecord] = useState<string>();
  const openTab = useCallback((next: CognitionTab) => {
    setOntologyVersion(undefined);
    setOntologyRecord(undefined);
    setSkillRecord(undefined);
    setApprovalRecord(undefined);
    setTab(next);
  }, []);
  const openOntology = (recordId: string, version?: number) => {
    setSkillRecord(undefined);
    setOntologyVersion(recordId.startsWith('md') ? version : undefined);
    setOntologyRecord(recordId);
    setTab('ontology');
  };
  const openSkill = (skillId: string) => {
    setOntologyVersion(undefined);
    setOntologyRecord(undefined);
    setSkillRecord(skillId);
    setTab('skill');
  };
  const openApproval = (candidateId?: string) => {
    setApprovalRecord(candidateId);
    setTab('activity');
  };
  const items = useMemo(() => cognitionTabs.map(({ id, key, fallback }) => ({
    value: id, label: t(key, fallback),
    attrs: { id: `cognition-tab-${id}`, 'aria-controls': `cognition-panel-${id}`, 'data-cognition-tab': id },
  })), [t]);
  return <section className="module-layout cognition-workspace" data-cognition-workspace>
    <NavigationTabs label={t('sidebar.recall', '认知资产')} value={tab} items={items} onChange={openTab} />
    {cognitionTabs.map(({ id }) => <div key={id} className="module-content cognition-workspace-panel" id={`cognition-panel-${id}`}
      role="tabpanel" aria-labelledby={`cognition-tab-${id}`} hidden={tab !== id}>
      {tab === id && <>
        {id === 'settings' && <CognitionNightly t={t} accountGeneration={accountGeneration}
          openApproval={openApproval} openSkill={openSkill} />}
        {id === 'activity' && <CognitionApproval t={t} accountGeneration={accountGeneration} initialCandidateId={approvalRecord} />}
        {id === 'ontology' && <CognitionOntology t={t} accountGeneration={accountGeneration} initialRecordId={ontologyRecord} initialVersion={ontologyVersion}
          onBack={() => openTab('episodes')} onOpenSkill={openSkill} />}
        {id === 'skill' && <CognitionSkills t={t} accountGeneration={accountGeneration} openOntology={openOntology}
          initialSkillId={skillRecord} />}
        {id === 'episodes' && <KstarEpisodes t={t} accountGeneration={accountGeneration} onOpenAssets={() => openTab('ontology')} />}
      </>}
    </div>)}
  </section>;
}

function KstarEpisodes({ t, accountGeneration, onOpenAssets }: ViewProps & { onOpenAssets: () => void }) {
  const [episodes, setEpisodes] = useState<KstarEpisodeRow[]>([]);
  const [state, setState] = useState<LoadState>('loading');
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [episode, setEpisode] = useState<KstarEpisodeDetail | null>(null);
  const [review, setReview] = useState<KstarEpisodeReview>(null);
  const [reviewState, setReviewState] = useState<KstarReviewState>();
  const [reviewError, setReviewError] = useState('');
  const [trace, setTrace] = useState<KstarTrace | null>(null);
  const [traceError, setTraceError] = useState('');
  const [decision, setDecision] = useState<{ verdict: KstarVerdict; revision: string } | null>(null);
  const [decisionReason, setDecisionReason] = useState('');
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewActionError, setReviewActionError] = useState('');
  const [reviewReceipt, setReviewReceipt] = useState('');
  const [detailState, setDetailState] = useState<LoadState>('loading');
  const [detailError, setDetailError] = useState('');
  const listRequest = useRef(0);
  const detailRequest = useRef(0);
  const reviewRequest = useRef(0);
  const reviewLock = useRef(false);
  const mounted = useRef(true);
  const entryButton = useRef<HTMLButtonElement | null>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;

  const loadList = useCallback(async () => {
    const request = ++listRequest.current;
    const account = accountGeneration.current;
    setState('loading');
    setError('');
    try {
      const result = await listKstarEpisodes(50);
      if (!mounted.current || request !== listRequest.current || account !== accountGeneration.current) return;
      setEpisodes(result.episodes);
      setState('ready');
      setSelectedId((current) => current && result.episodes.some((row) => row.id === current) ? current : null);
    } catch (cause) {
      if (!mounted.current || request !== listRequest.current || account !== accountGeneration.current) return;
      setEpisodes([]);
      setError(errorText(cause));
      setState('error');
    }
  }, [accountGeneration]);

  useEffect(() => {
    mounted.current = true;
    void loadList();
    return () => { mounted.current = false; listRequest.current += 1; detailRequest.current += 1; };
  }, [loadList]);

  const loadTrace = useCallback(async (ref: NonNullable<KstarEpisodeDetail['traceRef']>, request: number, account: number) => {
    const current = () => mounted.current && request === detailRequest.current && account === accountGeneration.current;
    setTraceError('');
    try {
      const result = await readKstarTrace(ref);
      if (current()) setTrace(result);
    } catch (cause) {
      if (current()) setTraceError(errorText(cause));
    }
  }, [accountGeneration]);

  const selectEpisode = useCallback(async (episodeId: string) => {
    const request = ++detailRequest.current;
    const account = accountGeneration.current;
    setSelectedId(episodeId);
    setEpisode(null);
    setReview(null);
    setReviewState(undefined);
    setReviewError('');
    setTrace(null);
    setTraceError('');
    setDecision(null);
    setDecisionReason('');
    setReviewActionError('');
    setReviewReceipt('');
    reviewRequest.current += 1;
    setDetailState('loading');
    setDetailError('');
    try {
      const result = await readKstarEpisode(episodeId);
      if (!mounted.current || request !== detailRequest.current || account !== accountGeneration.current) return;
      if (result.episode.id !== episodeId) throw new Error('KSTAR episode ID mismatch');
      setEpisode(result.episode);
      setReview(result.review);
      setDetailState('ready');
      if (result.episode.traceRef) void loadTrace(result.episode.traceRef, request, account);
      try {
        const reviewResult = await readKstarReviewState(episodeId);
        if (!mounted.current || request !== detailRequest.current || account !== accountGeneration.current) return;
        setReviewState(reviewResult.review);
      } catch (cause) {
        if (!mounted.current || request !== detailRequest.current || account !== accountGeneration.current) return;
        setReviewError(errorText(cause));
      }
    } catch (cause) {
      if (!mounted.current || request !== detailRequest.current || account !== accountGeneration.current) return;
      setEpisode(null);
      setDetailError(errorText(cause));
      setDetailState('error');
    }
  }, [accountGeneration, loadTrace]);

  useEffect(() => {
    if (selectedId && state === 'ready' && !episodes.some((row) => row.id === selectedId)) {
      setSelectedId(null);
      setEpisode(null);
    }
  }, [episodes, selectedId, state]);

  useLayoutEffect(() => {
    if (selectedId && backButton.current?.getClientRects().length) backButton.current.focus();
    if (!selectedId) entryButton.current?.focus();
  }, [selectedId]);

  const openDecision = (verdict: KstarVerdict) => {
    if (!reviewState?.canConfirm || !reviewState.revision) return;
    setDecision({ verdict, revision: reviewState.revision });
    setDecisionReason('');
    setReviewActionError('');
    setReviewReceipt('');
  };

  const submitDecision = async () => {
    const episodeId = selectedIdRef.current;
    if (!episodeId || !decision || reviewLock.current) return;
    const { verdict, revision } = decision;
    const account = accountGeneration.current;
    const request = ++reviewRequest.current;
    const isCurrent = () => mounted.current && request === reviewRequest.current
      && account === accountGeneration.current && selectedIdRef.current === episodeId;
    reviewLock.current = true;
    setReviewBusy(true);
    setReviewActionError('');
    setReviewReceipt('');
    try {
      const receipt = await confirmKstarReview(episodeId, verdict, revision, decisionReason.trim());
      if (!isCurrent()) return;
      const latest = await readKstarReviewState(episodeId);
      if (!isCurrent()) return;
      setReviewState(latest.review);
      setDecision(null);
      const expected = verdict === 'skip' ? 'unknown' : 'confirmed';
      if (latest.review?.reviewState !== expected || latest.review.revision !== receipt.revision) {
        setReviewActionError(t('rendererNext.kstar.reviewStateMismatch', '已收到写入回执，当前审阅状态与决定不一致。'));
        return;
      }
      setReviewReceipt(t('rendererNext.kstar.reviewReceipt', '已记录：{verdict} · 原审阅状态 {state}', {
        verdict: verdictLabel(t, verdict), state: reviewLabel(t, latest.review, ''),
      }));
    } catch (cause) {
      if (!isCurrent()) return;
      setDecision(null);
      setReviewState(undefined);
      const code = (cause as { code?: string } | undefined)?.code;
      setReviewActionError(code === 'E_KSTAR_REVIEW_CHANGED'
        ? t('rendererNext.kstar.reviewStale', '审阅已更新，请核对最新内容后重新决定。')
        : errorText(cause));
      try {
        const latest = await readKstarReviewState(episodeId);
        if (isCurrent()) setReviewState(latest.review);
      } catch (readError) {
        if (isCurrent()) setReviewError(errorText(readError));
      }
    } finally {
      reviewLock.current = false;
      if (mounted.current && account === accountGeneration.current) setReviewBusy(false);
    }
  };

  const displayReview = reviewState?.revision ? reviewState : review;
  const { expectedResult, actualResult } = displayReview ?? {};

  return (
    <section className="recall-kstar" data-kstar aria-labelledby="recall-kstar-title">
      <header className="plugin-header">
        <div>
          <p className="eyebrow">{t('sidebar.recall', '认知资产')}</p>
          <h2 id="recall-kstar-title">{t('rendererNext.kstar.title', 'KSTAR 任务复盘')}</h2>
        </div>
        <div className="plugin-header-actions">
        <button type="button" className="secondary-button" data-kstar-assets onClick={onOpenAssets}>
          {t('rendererNext.kstar.assets', '资产、版本与复用')}
        </button>
        <button type="button" className="icon-button" data-kstar-refresh aria-label={t('rendererNext.refresh', '刷新')}
          title={t('rendererNext.refresh', '刷新')} onClick={() => void loadList()} disabled={state === 'loading'}>
          <LegacyIcon name="refresh" />
        </button>
        </div>
      </header>

      {state === 'loading' && <div className="state-row" role="status" data-kstar-status="loading"><LegacyIcon name="loader" />{t('rendererNext.kstar.loading', '正在读取任务复盘…')}</div>}
      {state === 'error' && (
        <div className="state-card plugin-error" role="alert" data-kstar-status="error">
          <LegacyIcon name="x-circle" />
          <div><strong>{t('rendererNext.kstar.failed', '读取任务复盘失败')}</strong><p>{error}</p></div>
          <button type="button" className="text-button" data-kstar-retry onClick={() => void loadList()}>{t('rendererNext.retry', '重试')}</button>
        </div>
      )}
      {state === 'ready' && !episodes.length && (
        <div className="empty-thread" data-kstar-status="empty">
          <LegacyIcon name="git-branch" />
          <h3>{t('rendererNext.kstar.empty', '还没有任务复盘')}</h3>
        </div>
      )}
      {state === 'ready' && episodes.length > 0 && (
        <div className="recall-kstar-layout" data-kstar-has-selection={Boolean(selectedId)}>
          <nav className="recall-kstar-list" aria-label={t('rendererNext.kstar.list', '任务复盘列表')}>
            {episodes.map((row) => (
              <button key={row.id} type="button" className={`recall-kstar-card${selectedId === row.id ? ' is-selected' : ''}`}
                data-kstar-episode-id={row.id} aria-current={selectedId === row.id ? 'true' : undefined}
                disabled={reviewBusy} onClick={event => { entryButton.current = event.currentTarget; void selectEpisode(row.id); }}>
                <strong>{row.goal || t('rendererNext.kstar.untitled', '未命名任务')}</strong>
                <span>{row.summary || t('rendererNext.kstar.noSummary', '无摘要')}</span>
                <span className="recall-kstar-meta"><span>{row.status || 'unknown'}</span><span>{timeLabel(row.createdAt)}</span></span>
              </button>
            ))}
          </nav>
          <section className="plugin-detail recall-kstar-detail" data-kstar-detail aria-label={t('rendererNext.kstar.detail', '复盘详情')}>
            {selectedId && <button type="button" className="text-button recall-kstar-back" ref={backButton} data-kstar-back
              disabled={reviewBusy} onClick={() => { detailRequest.current += 1; reviewRequest.current += 1; setDecision(null); setSelectedId(null); }}>
              <LegacyIcon name="chevron-left" />{t('rendererNext.kstar.backToReviews', '返回复盘列表')}
            </button>}
            {!selectedId && <p className="section-empty">{t('rendererNext.kstar.select', '选择一条复盘查看真实详情。')}</p>}
            {selectedId && detailState === 'loading' && <div className="state-row" role="status"><LegacyIcon name="loader" />{t('rendererNext.kstar.detailLoading', '正在读取复盘详情…')}</div>}
            {selectedId && detailState === 'error' && (
              <div className="state-card plugin-error" role="alert" data-kstar-detail-status="error">
                <LegacyIcon name="x-circle" />
                <div><strong>{t('rendererNext.kstar.detailFailed', '读取复盘详情失败')}</strong><p>{detailError}</p></div>
                <button type="button" className="text-button" data-kstar-detail-retry onClick={() => void selectEpisode(selectedId)}>{t('rendererNext.retry', '重试')}</button>
              </div>
            )}
            {selectedId && detailState === 'ready' && episode && (
              <>
                <div className="plugin-detail-head"><h3>{episode.goal || t('rendererNext.kstar.untitled', '未命名任务')}</h3><span className="plugin-status">{episode.status || 'unknown'}</span></div>
                <dl className="plugin-facts">
                  <dt>{t('rendererNext.kstar.goal', '目标')}</dt><dd>{episode.goal || t('rendererNext.kstar.none', '无')}</dd>
                  <dt>{t('rendererNext.kstar.conclusion', '结论')}</dt><dd className="recall-kstar-text">{episode.finalText || t('rendererNext.kstar.noConclusion', '暂无结论')}</dd>
                  <dt>{t('rendererNext.kstar.time', '时间')}</dt><dd>{timeLabel(episode.at)}</dd>
                  <dt>{t('rendererNext.kstar.session', '会话')}</dt><dd>{episode.sessionId || '—'}</dd>
                  <dt>{t('rendererNext.kstar.review', '审阅状态')}</dt><dd data-kstar-review-state aria-live="polite">{reviewLabel(t, reviewState, reviewError)}</dd>
                  {displayReview?.outcome && <><dt>{t('rendererNext.kstar.outcome', '复盘结论')}</dt><dd>{outcomeLabel(t, displayReview.outcome)}</dd></>}
                  {displayReview?.attribution && <><dt>{t('rendererNext.kstar.attribution', '归因')}</dt><dd className="recall-kstar-text">{t(`cognition.attribution_${displayReview.attribution}`, displayReview.attribution)}</dd></>}
                  {expectedResult && <><dt>{t('rendererNext.kstar.expected', '预期结果')}</dt><dd className="recall-kstar-text">{expectedResult}</dd></>}
                  {actualResult && <><dt>{t('rendererNext.kstar.actual', '实际结果')}</dt><dd className="recall-kstar-text">{actualResult}</dd></>}
                  {displayReview?.lesson && <><dt>{t('rendererNext.kstar.lesson', '可复用结论')}</dt><dd className="recall-kstar-text">{displayReview.lesson}</dd></>}
                  {displayReview?.confidence !== undefined && <><dt>{t('rendererNext.kstar.confidence', '置信度')}</dt><dd>{displayReview.confidence}</dd></>}
                  {reviewError && <><dt>{t('rendererNext.kstar.reviewError', '审阅状态错误')}</dt><dd>{reviewError}</dd></>}
                </dl>
                <section className="kstar-review-panel" data-kstar-review-panel aria-live="polite">
                  <div className="kstar-review-head">
                    <h4>{t('rendererNext.kstar.reviewDecision', '审阅决定')}</h4>
                    <span className="kstar-review-current">{reviewLabel(t, reviewState, reviewError)}</span>
                  </div>
                  {!reviewError && reviewState?.canConfirm && reviewState.revision ? (
                    <>
                      <p className="thread-subtitle">{t('rendererNext.kstar.reviewHint', '提交时会核对当前审阅内容，避免覆盖其他决定。')}</p>
                      <div className="kstar-review-buttons">
                        <button type="button" className="primary-button" data-kstar-verdict="met" disabled={reviewBusy}
                          onClick={() => openDecision('met')}>{t('rendererNext.kstar.verdictMet', '符合预期')}</button>
                        <button type="button" className="secondary-button" data-kstar-verdict="partial" disabled={reviewBusy}
                          onClick={() => openDecision('partial')}>{t('rendererNext.kstar.verdictPartial', '部分符合')}</button>
                        <button type="button" className="secondary-button" data-kstar-verdict="not_met" disabled={reviewBusy}
                          onClick={() => openDecision('not_met')}>{t('rendererNext.kstar.verdictNotMet', '未达预期')}</button>
                        <button type="button" className="text-button" data-kstar-verdict="skip" disabled={reviewBusy}
                          onClick={() => openDecision('skip')}>{t('rendererNext.kstar.verdictSkip', '跳过确认')}</button>
                      </div>
                    </>
                  ) : reviewState === undefined && !reviewError ? (
                    <p className="section-empty" data-kstar-review-readonly="loading">{t('rendererNext.kstar.reviewLoading', '正在读取审阅状态…')}</p>
                  ) : reviewState === null ? (
                    <p className="section-empty" data-kstar-review-readonly="missing">{t('rendererNext.kstar.reviewMissing', '该复盘没有可写审阅记录。')}</p>
                  ) : reviewError ? (
                    <p className="plugin-install-error" role="alert" data-kstar-review-readonly="error">{t('rendererNext.kstar.reviewReadFailed', '审阅状态读取失败；不提供写入动作。')} <button type="button" className="text-button" onClick={() => void selectEpisode(selectedId)}>{t('rendererNext.retry', '重试')}</button></p>
                  ) : (
                    <p className="section-empty" data-kstar-review-readonly="terminal">{t('rendererNext.kstar.reviewReadOnly', '该审阅当前只读。')}</p>
                  )}
                  {reviewActionError && <p className="plugin-install-error" role="alert" data-kstar-review-error>{reviewActionError}</p>}
                  {reviewReceipt && <p className="task-continuation-ok" role="status" data-kstar-review-receipt>{reviewReceipt}</p>}
                </section>
                <section className="kstar-trace" data-kstar-trace>
                  <h4>{t('rendererNext.kstar.trace', '来源链')}</h4>
                  {traceError && episode.traceRef && <div className="plugin-install-error" role="alert" data-kstar-trace-status="error">
                    <p>{t('rendererNext.kstar.traceFailed', '来源链读取失败')} · {traceError}</p>
                    <SharedButton role="ghost" className="text-button" label={t('rendererNext.retry', '重试')}
                      attrs={{ 'data-kstar-trace-retry': true }}
                      onClick={() => { if (episode.traceRef) void loadTrace(episode.traceRef, detailRequest.current, accountGeneration.current); }} />
                  </div>}
                  {!traceError && !trace && episode.traceRef && <p className="section-empty">{t('rendererNext.kstar.traceLoading', '正在读取来源链…')}</p>}
                  {!episode.traceRef && <p className="section-empty" data-kstar-trace-status="unbound">{t('rendererNext.kstar.traceUnbound', '原记录没有可定位的任务或会话。')}</p>}
                  {trace && trace.nodes.length === 0 && <p className="section-empty" data-kstar-trace-status="empty">{t('rendererNext.kstar.traceEmpty', '原记录没有可读轨迹。')}</p>}
                  {trace && trace.nodes.length > 0 && <div className="kstar-trace-list">
                    {trace.nodes.slice(0, 10).map((node, index) => (
                      <div className="kstar-trace-row" key={`${node.stage}:${node.primaryId || index}`} data-kstar-trace-stage={node.stage}>
                        <span className="kstar-trace-stage">{node.stage}</span>
                        <span className="kstar-trace-status">{node.status}</span>
                        <span className="kstar-trace-summary">{[node.source, node.primaryId, node.summary].filter(Boolean).join(' · ') || '—'}</span>
                      </div>
                    ))}
                  </div>}
                </section>
              </>
            )}
          </section>
        </div>
      )}

      {decision && (
        <ContactsDialog
          title={t('rendererNext.kstar.decisionTitle', '确认审阅决定')}
          description={t('rendererNext.kstar.decisionDescription', '请核对预期结果和实际结果。')}
          onClose={() => { if (!reviewBusy) { setDecision(null); setReviewActionError(''); } }}
          initialFocus="[data-kstar-decision-cancel]"
          footer={<>
            <button type="button" className="secondary-button" data-kstar-decision-cancel disabled={reviewBusy}
              onClick={() => { if (!reviewBusy) { setDecision(null); setReviewActionError(''); } }}>{t('common.cancel', '取消')}</button>
            <button type="button" className="primary-button" data-kstar-decision-confirm disabled={reviewBusy}
              onClick={() => void submitDecision()}>{reviewBusy ? t('rendererNext.kstar.reviewSubmitting', '正在写入…') : t('rendererNext.kstar.reviewSubmit', '提交决定')}</button>
          </>}>
          <div className="kstar-decision" data-kstar-decision-dialog data-kstar-decision={decision.verdict}>
            <p><strong>{t('rendererNext.kstar.selectedVerdict', '所选处置：')}</strong>{verdictLabel(t, decision.verdict)}</p>
            {expectedResult && <p className="kstar-decision-evidence"><strong>{t('rendererNext.kstar.expected', '预期结果')}</strong> {expectedResult}</p>}
            {actualResult && <p className="kstar-decision-evidence"><strong>{t('rendererNext.kstar.actual', '实际结果')}</strong> {actualResult}</p>}
            {decision.verdict !== 'met' && (
              <>
                <label htmlFor="kstar-decision-reason">{t('rendererNext.kstar.reasonOptional', '说明（可选）')}</label>
                <textarea id="kstar-decision-reason" data-kstar-decision-reason rows={3} value={decisionReason}
                  disabled={reviewBusy} onChange={(event) => setDecisionReason(event.target.value)} />
              </>
            )}
            {reviewActionError && <p className="plugin-install-error" role="alert" data-kstar-decision-error>{reviewActionError}</p>}
          </div>
        </ContactsDialog>
      )}
    </section>
  );
}
