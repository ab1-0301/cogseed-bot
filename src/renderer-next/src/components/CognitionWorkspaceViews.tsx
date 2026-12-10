import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { directInboxActions, readCognitionInbox, readCognitionSkills, readNightlyRun, readNightlyStatus,
  resolveInboxItem, startNightlyRun, stopNightlyRun, writeNightlySettings, type InboxAction, type InboxItem,
  type NightlySettings, type NightlyStatus } from '../api/cognitionWorkspace';
import type { useI18n } from '../i18n';
import { ContactsDialog } from './ContactsDialog';
import { LegacyIcon } from './LegacyIcon';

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
      if (current()) setState({ phase: 'ready', value });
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

function InboxActionLabel(t: T, action: InboxAction, item: InboxItem) {
  if (action === 'approve') return t('cognition.scan_adjustment_approve', '批准并写入');
  if (action === 'reject' && item.kind === 'scan_adjustment') return t('cognition.scan_adjustment_reject', '拒绝');
  if (action === 'reject') return t('cognition.inbox_action_reject', '拒绝');
  return t('cognition.inbox_action_ignore', '忽略');
}

export function CognitionApproval({ t, accountGeneration }: ViewProps) {
  const { state, reload, mounted } = useCognitionRead(accountGeneration, readCognitionInbox);
  const { busy, error, clearError, write } = useCognitionWrite(accountGeneration, mounted);
  const [query, setQuery] = useState('');
  const [decision, setDecision] = useState<{ item: InboxItem; action: InboxAction }>();
  const [receipt, setReceipt] = useState('');
  const items = state.phase === 'ready' ? state.value : [];
  const filter = query.trim().toLocaleLowerCase();
  const visible = items.filter(item => `${item.title} ${item.detail ?? ''}`.toLocaleLowerCase().includes(filter));
  const searchLabel = t('cognition.activity_search', '搜索变化内容或适用范围');
  const close = () => { if (!busy) { setDecision(undefined); clearError(); } };

  return <section className="recall-kstar cognition-workspace-view">
    <ViewHeader t={t} title={t('cognition.tab_approval', '审批')} disabled={busy || state.phase === 'loading'}
      refresh={() => void reload()} />
    <ReadNotice state={state} loading={t('common.loading', '加载中…')} />
    {receipt && <p role="status">{receipt}</p>}
    {state.phase === 'ready' && <>
      {items.length > 0 && <input type="search" className="cognition-workspace-search" value={query}
        aria-label={searchLabel} placeholder={searchLabel} onChange={event => setQuery(event.currentTarget.value)} />}
      {items.length === 0 && <p className="section-empty" data-cognition-inbox-empty>
        {t('cognition.activity_empty', '当前没有需要关注的建议')}
      </p>}
      {items.length > 0 && !visible.length && <p className="section-empty">
        {t('cognition.activity_search_empty', '没有匹配的变化，请调整搜索条件。')}
      </p>}
      <ul className="cognition-workspace-list">
        {visible.map(item => <li key={item.id} data-cognition-inbox-id={item.id}>
          <div className="cognition-workspace-row-copy">
            <h3>{item.title}</h3>
            {item.detail && <p>{item.detail}</p>}
            {item.at && <time dateTime={item.at}>{dateLabel(item.at)}</time>}
          </div>
          <div className="plugin-header-actions">
            {directInboxActions(item).map(action => <button key={action} type="button" className="secondary-button"
              disabled={busy} data-cognition-inbox-action={action} onClick={() => { setReceipt(''); setDecision({ item, action }); }}>
              {InboxActionLabel(t, action, item)}
            </button>)}
          </div>
        </li>)}
      </ul>
    </>}
    {decision && <ContactsDialog title={InboxActionLabel(t, decision.action, decision.item)} onClose={close}
      initialFocus="[data-cognition-inbox-cancel]" footer={<>
        <button type="button" className="secondary-button" onClick={close} disabled={busy} data-cognition-inbox-cancel>
          {t('common.cancel', '取消')}
        </button>
        <button type="button" className="primary-button" disabled={busy} data-cognition-inbox-confirm
          onClick={() => void write(async current => {
            await resolveInboxItem(decision.item.id, decision.action);
            if (!current()) return;
            setDecision(undefined);
            setReceipt(t('cognition.inbox_resolved', '已处理'));
            await reload(true);
          })}>{t('common.confirm', '确认')}</button>
      </>}>
      <p>{decision.item.title}</p>
      {decision.item.detail && <p>{decision.item.detail}</p>}
      {error && <p className="plugin-install-error" role="alert">{error}</p>}
    </ContactsDialog>}
  </section>;
}

export function CognitionSkills({ t, accountGeneration, openOntology }: ViewProps & { openOntology: (id: string) => void }) {
  const { state, reload } = useCognitionRead(accountGeneration, readCognitionSkills);
  return <section className="recall-kstar cognition-workspace-view">
    <ViewHeader t={t} title={t('cognition.tab_skill', '认知技能')} disabled={state.phase === 'loading'} refresh={() => void reload()} />
    <ReadNotice state={state} loading={t('common.loading', '加载中…')} />
    {state.phase === 'ready' && <>
      <p className="cognition-workspace-note">{t('cognition.skill_home_intro', '认知技能归属、版本和本体登记。')}</p>
      {!state.value.length && <p className="section-empty">{t('cognition.skill_home_empty', '还没有纳入认知的技能')}</p>}
      <ul className="cognition-workspace-list">
        {state.value.map(skill => {
          const reference = skill.reference;
          return <li key={skill.id} data-cognition-skill-id={skill.id}>
          <div className="cognition-workspace-row-copy">
            <h3>{skill.displayTitle || skill.title}</h3>
            {skill.description && <p>{skill.description}</p>}
            <dl className="cognition-workspace-facts">
              {skill.version && <><dt>{t('cognition.skill_home_version', '当前版本')}</dt><dd>{skill.version}</dd></>}
              <dt>{t('cognition.skill_home_status', '状态')}</dt>
              <dd>{t(`cognition.asset_status.${skill.status}`, skill.status)}</dd>
              {reference && <><dt>{t('cognition.skill_home_pointer', '本体登记')}</dt>
                <dd><button type="button" className="text-button" onClick={() => openOntology(reference.id)}>{reference.id}</button></dd>
              </>}
            </dl>
          </div>
        </li>; })}
      </ul>
    </>}
  </section>;
}

const localizedHistoryState = (row: NightlyStatus['recentRuns'][number]) => {
  if (row.interrupted) return 'interrupted';
  if (row.aborted) return 'aborted';
  if (!row.failed) return 'completed';
  return row.evaluated ? 'partial' : 'failed';
};

function NightlyRunItems({ runId, t, accountGeneration }: ViewProps & { runId: string }) {
  const reader = useCallback(() => readNightlyRun(runId), [runId]);
  const { state, reload } = useCognitionRead(accountGeneration, reader);
  return <>
    <ReadNotice state={state} loading={t('cognition.nightly_loading', '正在读取运行记录…')} />
    {state.phase === 'failed' && <button type="button" className="text-button" onClick={() => void reload()}>
      {t('rendererNext.retry', '重试')}
    </button>}
    {state.phase === 'ready' && <ul className="cognition-workspace-list">
      {state.value.items.map((item, index) => <li key={`${item.at}:${index}`}>
        <div className="cognition-workspace-row-copy">
          <h3>{item.title}</h3>
          <p>{t(`cognition.nightly_outcome_${item.outcome}`, item.outcome)}</p>
          {item.reasons.length > 0 && <p className="cognition-workspace-note">
            {item.reasons.map(reason => t(`cognition.nightly_reason_${reason}`, reason)).join(' · ')}
          </p>}
        </div>
      </li>)}
    </ul>}
  </>;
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

export function CognitionNightly({ t, accountGeneration }: ViewProps) {
  const { state, reload, mounted } = useCognitionRead(accountGeneration, readNightlyStatus);
  const { busy, error, clearError, write } = useCognitionWrite(accountGeneration, mounted);
  const [enable, setEnable] = useState(false);
  const [history, setHistory] = useState('');
  const value = state.phase === 'ready' ? state.value : undefined;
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
        {!value.recentRuns.length && <p className="section-empty">{t('cognition.nightly_empty_title', '还没有运行记录')}</p>}
        <ul className="cognition-workspace-list">
          {value.recentRuns.map(row => <li key={row.runId}>
            <div className="cognition-workspace-row-copy">
              <h4><time dateTime={row.startedAt}>{dateLabel(row.startedAt)}</time></h4>
              <p>{t(`cognition.nightly_trigger_${row.trigger === 'nightly' ? 'auto' : row.trigger}`, row.trigger)}
                {' · '}{t(`cognition.nightly_state_${localizedHistoryState(row)}`, localizedHistoryState(row))}</p>
              {history === row.runId && row.runId && <NightlyRunItems runId={row.runId} t={t} accountGeneration={accountGeneration} />}
            </div>
            {row.runId && <button type="button" className="secondary-button" aria-expanded={history === row.runId}
              onClick={() => setHistory(history === row.runId ? '' : row.runId)}>{t('cognition.nightly_items', '本轮明细')}</button>}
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
