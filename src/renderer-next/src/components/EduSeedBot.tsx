import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  EDUSEED_PACKAGE, eduSeedWrite, type EduSeedPreview, type EduSeedRead, type EduSeedReadResult,
  type EduSeedStatus, type EduSeedWrite, type EduSeedWriteResult,
} from '../../../shared/eduseed-bot-contract';
import { confirmEduSeedAction, deleteEducationBot, loadEduSeedBot, previewEduSeedAction, readEduSeedCourse } from '../api/eduseedBot';
import type { useI18n } from '../i18n';
import { ContactsDialog } from './ContactsDialog';
import { SharedButton, SharedField } from './SharedFormControls';
import './eduseed-bot.css';

type T = ReturnType<typeof useI18n>['t'];
type FormAction = EduSeedWrite['action'];

const actions: Record<FormAction, string> = {
  'submit-project': 'eduseed.bot.submit',
  'publish-challenge': 'eduseed.bot.publish',
  'submit-review': 'eduseed.bot.review',
};
const forms: Record<FormAction, readonly string[]> = {
  'submit-project': ['challengeId', 'githubRepoUrl', 'projectTitle', 'aarText', 'selfEvaluationText', 'isPublic'],
  'publish-challenge': ['title', 'deadline', 'deliverables', 'rubric'],
  'submit-review': ['submissionId', 'submissionRecordId', 'decision', 'score', 'feedback'],
};
const textAreas = new Set(['aarText', 'selfEvaluationText', 'deliverables', 'rubric', 'feedback']);
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

function EduSeedResults({ result, t, onRead, onSubmit }: {
  result: EduSeedReadResult;
  t: T;
  onRead: (input: EduSeedRead) => void;
  onSubmit?: (challengeId: string) => void;
}) {
  if (result.action === 'list-challenges') {
    return result.challenges.length ? <ul className="eduseed-bot-rows">
      {result.challenges.map(row => <li key={row.challenge_id}>
        <div><strong>{row.title}</strong>{row.deadline && <p>{row.deadline}</p>}</div>
        <SharedButton role="ghost" label={t('eduseed.bot.details', '查看挑战')}
          attrs={{ 'data-eduseed-challenge': row.challenge_id }}
          onClick={() => onRead({ action: 'get-challenge', challengeId: row.challenge_id })} />
      </li>)}
    </ul> : <p className="state-row">{t('eduseed.bot.empty', '平台暂未返回记录。')}</p>;
  }
  if (result.action === 'get-challenge') {
    const { challenge } = result;
    return <article className="eduseed-bot-detail">
      <h3>{challenge.title}</h3>
      {(['brief', 'objective', 'deliverables', 'rubric'] as const).map(key => challenge[key] && <div key={key}>
        <strong>{t(`eduseed.bot.field.${key}`, key)}</strong><p>{challenge[key]}</p>
      </div>)}
      {onSubmit && <SharedButton role="primary" label={t(actions['submit-project'], '提交项目')}
        onClick={() => onSubmit(challenge.challenge_id)} />}
    </article>;
  }
  if (result.action === 'list-my-submissions') {
    return result.submissions.length ? <ul className="eduseed-bot-rows">
      {result.submissions.map(row => <li key={row.submission_id}>
        <div><strong>{row.project_title || row.submission_id}</strong><p>{row.status || row.task_state}</p></div>
        <SharedButton role="ghost" label={t('eduseed.bot.evaluation', '查看评阅')}
          onClick={() => onRead({ action: 'get-evaluation', submissionId: row.submission_id })} />
      </li>)}
    </ul> : <p className="state-row">{t('eduseed.bot.empty', '平台暂未返回记录。')}</p>;
  }
  if (result.action === 'get-dashboard') {
    return <dl className="eduseed-bot-stats">
      {Object.entries(result.stats).map(([key, value]) => <div key={key}>
        <dt>{t(`eduseed.bot.stat.${key}`, key)}</dt><dd>{value}</dd>
      </div>)}
    </dl>;
  }
  if (result.action === 'get-task') return <p role="status">{t('eduseed.bot.taskStatus', '平台状态 {status}', { status: result.status })}</p>;
  const evaluation = result.evaluation;
  return evaluation ? <article className="eduseed-bot-detail">
    <h3>{t('eduseed.bot.evaluation', '查看评阅')}</h3>
    {(evaluation.score_total ?? evaluation.score) !== undefined && <p>
      {t('eduseed.bot.field.score', '评分')} {evaluation.score_total ?? evaluation.score}
    </p>}
    <p>{evaluation.feedback || evaluation.suggestions || evaluation.summary}</p>
  </article> : <p className="state-row">{t('eduseed.bot.empty', '平台暂未返回记录。')}</p>;
}

export function EduSeedBot({ t, accountGeneration, targetId, onManagePlugin, onRemoved }: {
  t: T; accountGeneration: { current: number }; targetId?: string;
  onManagePlugin: () => void; onRemoved: (id: string) => void;
}) {
  const [status, setStatus] = useState<EduSeedStatus>();
  const [result, setResult] = useState<EduSeedReadResult>();
  const [receipt, setReceipt] = useState<EduSeedWriteResult>();
  const [preview, setPreview] = useState<EduSeedPreview>();
  const [draft, setDraft] = useState<FormAction>();
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string }>();
  const revision = useRef(0);
  const inFlight = useRef(false);

  const refresh = useCallback(async () => {
    const operation = ++revision.current;
    const account = accountGeneration.current;
    try {
      const next = await loadEduSeedBot();
      if (operation === revision.current && account === accountGeneration.current) setStatus(next);
    } catch (cause) {
      if (operation === revision.current && account === accountGeneration.current) setError(message(cause));
    }
  }, [accountGeneration]);

  useEffect(() => {
    void refresh();
    const reset = () => {
      setStatus(undefined);
      setResult(undefined);
      setReceipt(undefined);
      setDraft(undefined);
      setFields({});
      setPreview(undefined);
      setError('');
      void refresh();
    };
    const off = window.cogseed?.onPushEvent?.('packages:auth-changed', (event) => {
      if (event.name && event.name !== EDUSEED_PACKAGE) return;
      reset();
    });
    const offLifecycle = window.cogseed?.onPushEvent?.('packages:eduseed-bot-changed', reset);
    return () => { revision.current++; off?.(); offLifecycle?.(); };
  }, [refresh]);

  const doWork = async <TResult,>(work: () => Promise<TResult>, accept: (value: TResult) => void) => {
    if (inFlight.current) return;
    inFlight.current = true;
    const scope = revision.current;
    const account = accountGeneration.current;
    const current = () => scope === revision.current && account === accountGeneration.current;
    setBusy(true);
    setError('');
    try {
      const value = await work();
      if (current()) accept(value);
    } catch (cause) {
      if (current()) setError(message(cause));
    } finally {
      inFlight.current = false;
      if (account === accountGeneration.current) setBusy(false);
    }
  };

  const openDraft = (action: FormAction, values: Record<string, string> = {}) => {
    setError('');
    setReceipt(undefined);
    setDraft(action);
    setFields(values);
  };
  const bot = status?.bot;
  const ready = bot?.state === 'ready' && (!targetId || targetId === bot.id);
  const run = (input: EduSeedRead) => {
    if (ready) void doWork(() => readEduSeedCourse(bot.id, input), setResult);
  };
  const requestConfirmation = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft || !ready) return;
    const values: Record<string, unknown> = { action: draft };
    for (const key of forms[draft]) {
      if (key === 'score') values[key] = fields[key]?.trim() ? Number(fields[key]) : undefined;
      else if (key === 'isPublic') values[key] = fields[key] === 'true';
      else values[key] = fields[key] || (key === 'decision' ? 'accept' : '');
    }
    const parsed = eduSeedWrite.safeParse(values);
    if (!parsed.success) {
      setError(t('eduseed.bot.invalidForm', '请检查必填信息、GitHub 仓库地址、日期和评分。'));
      return;
    }
    void doWork(() => previewEduSeedAction(bot.id, parsed.data), setPreview);
  };
  const submit = () => {
    if (!preview || inFlight.current || !ready) return;
    const { token } = preview;
    setPreview(undefined);
    void doWork(() => confirmEduSeedAction(bot.id, token), outcome => {
      setDraft(undefined);
      setFields({});
      setReceipt(outcome);
    });
  };

  async function removeBot() {
    if (!deleteTarget || inFlight.current) return;
    const account = accountGeneration.current;
    const id = deleteTarget.id;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      const next = await deleteEducationBot(id);
      if (account !== accountGeneration.current) return;
      setStatus(next);
      setDeleteTarget(undefined);
      onRemoved(id);
    } catch (cause) {
      if (account === accountGeneration.current) setError(message(cause));
    } finally {
      inFlight.current = false;
      if (account === accountGeneration.current) setBusy(false);
    }
  }

  const formRef = useRef<HTMLFormElement>(null);
  const title = bot && bot.state !== 'recycled' ? bot.name : t('eduseed.bot.title', '教育 BOT');
  const label = (field: string) => t(`eduseed.bot.field.${field}`, field);

  return <section className="module-layout eduseed-bot" data-eduseed-bot aria-labelledby="eduseed-bot-title">
    <header className="plugin-header">
      <div><h2 id="eduseed-bot-title">{title}</h2>
        {status?.identity && status.role && <p className="eduseed-identity">
          {t(`eduseed.bot.role.${status.role}`, status.role)} · {status.identity}
          {status.courseId && <> · {status.courseId}</>}
        </p>}
      </div>
      <SharedButton role="ghost" label={t('common.refresh', '刷新')} icon="refresh" disabled={busy}
        onClick={() => void refresh()} />
      {ready && <SharedButton role="secondary" label={t('eduseed.bot.connection', '平台授权')}
        onClick={onManagePlugin} />}
    </header>

    {error && <p role="alert" className="plugin-install-error" data-eduseed-error>{error}</p>}
    {busy && <p role="status" className="state-row">{t('common.loading', '加载中…')}</p>}
    {status && !ready && <section className="eduseed-bot-detail" data-eduseed-state={status.state}>
      <p>{!status.installed ? t('eduseed.bot.missing', '先安装随桌面端提供的 EduSeed 课程客户端。')
        : !status.enabled ? t('eduseed.bot.disabled', 'EduSeed 课程客户端目前已停用。')
          : !status.hubSignedIn ? t('plugins.auth_need_hub_login', '请先登录 CogSeed 账号，再连接课程平台')
            : status.state === 'B' ? t('plugins.auth_state_pending', '请在浏览器完成确认，再回到教育 BOT。')
              : bot?.state === 'deleting' ? t('eduseed.lifecycle.deletePending', '删除还未完成，请在教育 BOT 设置中继续。')
                : status.state === 'D' ? t('plugins.auth_state_ineligible', '这门课需要合作账号才能使用')
                  : status.connectionId ? t('eduseed.lifecycle.finishInPlugin', '请在 EduSeed 插件详情中完成创建或重新绑定。')
                : t('eduseed.bot.connectNote', '连接课程平台后，教育 BOT 会按你的学生或教师身份显示操作。')}</p>
      {bot?.state !== 'deleting' && <SharedButton role="primary"
        label={t('eduseed.lifecycle.managePlugin', '前往 EduSeed 插件')} attrs={{ 'data-eduseed-manage-plugin': '' }}
        disabled={busy} onClick={onManagePlugin} />}
    </section>}

    {bot && bot.state !== 'recycled' && bot.state !== 'creating' && (!targetId || targetId === bot.id) && (
      <details className="eduseed-bot-detail">
        <summary>{t('eduseed.lifecycle.settings', '教育 BOT 设置')}</summary>
        <SharedButton role="secondary" label={t('eduseed.lifecycle.delete', '删除教育 BOT')}
          attrs={{ 'data-eduseed-delete': '' }} disabled={busy} onClick={() => { setError(''); setDeleteTarget(bot); }} />
      </details>
    )}
    {deleteTarget && <ContactsDialog title={t('eduseed.lifecycle.delete', '删除教育 BOT')}
      description={t('eduseed.lifecycle.deleteConfirm', '将「{name}」移入回收站，并退出它的本机 EduSeed 绑定。恢复 BOT 后可以重新连接。',
        { name: deleteTarget.name })}
      alert initialFocus="[data-eduseed-delete-cancel]" onClose={() => { if (!inFlight.current) setDeleteTarget(undefined); }}
      footer={<>
        <SharedButton role="secondary" label={t('common.cancel', '取消')} disabled={busy}
          attrs={{ 'data-eduseed-delete-cancel': '' }} onClick={() => setDeleteTarget(undefined)} />
        <SharedButton role="primary" label={t('eduseed.lifecycle.delete', '删除教育 BOT')} disabled={busy}
          attrs={{ 'data-eduseed-delete-confirm': '' }} onClick={() => void removeBot()} />
      </>}>{error && <p role="alert">{error}</p>}</ContactsDialog>}

    {ready && <>
      <nav className="eduseed-bot-actions" aria-label={title}>
        <SharedButton role="secondary" label={t('eduseed.bot.challenges', '课程挑战')} attrs={{ 'data-eduseed-read': 'challenges' }}
          disabled={busy} onClick={() => run({ action: 'list-challenges' })} />
        {status?.role === 'student' && <>
          <SharedButton role="secondary" label={t('eduseed.bot.submissions', '我的提交')} disabled={busy}
            onClick={() => run({ action: 'list-my-submissions' })} />
          <SharedButton role="secondary" label={t(actions['submit-project'], '提交项目')} disabled={busy}
            attrs={{ 'data-eduseed-draft': 'submit-project' }} onClick={() => openDraft('submit-project')} />
        </>}
        {status?.role === 'teacher' && <>
          <SharedButton role="secondary" label={t('eduseed.bot.dashboard', '班级进度')} disabled={busy}
            onClick={() => run({ action: 'get-dashboard' })} />
          <SharedButton role="secondary" label={t(actions['publish-challenge'], '发布挑战')} disabled={busy}
            attrs={{ 'data-eduseed-draft': 'publish-challenge' }} onClick={() => openDraft('publish-challenge')} />
          <SharedButton role="secondary" label={t(actions['submit-review'], '教师终审')} disabled={busy}
            onClick={() => openDraft('submit-review')} />
        </>}
      </nav>

      {draft && <form ref={formRef} className="eduseed-bot-form" onSubmit={requestConfirmation} data-eduseed-form={draft}>
        <h3>{t(actions[draft], draft)}</h3>
        {forms[draft].map(key => {
          const id = `eduseed-field-${key}`;
          const options = key === 'decision' ? ['accept', 'return'] : key === 'isPublic' ? ['false', 'true'] : undefined;
          return <label key={key} htmlFor={id}>{label(key)}
            <SharedField id={id} kind={options ? 'select' : textAreas.has(key) ? 'textarea' : undefined}
              value={fields[key] ?? options?.[0] ?? ''} disabled={busy} required
              ariaLabel={label(key)} options={options?.map(value => ({ value, label: t(`eduseed.bot.option.${value}`, value) }))}
              attrs={{ 'data-eduseed-field': key }}
              onChange={value => setFields(previous => ({ ...previous, [key]: value }))} />
          </label>;
        })}
        <div className="eduseed-bot-actions">
          <SharedButton role="primary" label={t('eduseed.bot.preview', '核对后继续')} disabled={busy}
            attrs={{ 'data-eduseed-preview': '' }} onClick={() => formRef.current?.requestSubmit()} />
          <SharedButton role="ghost" label={t('common.cancel', '取消')} disabled={busy}
            onClick={() => { setDraft(undefined); setFields({}); }} />
        </div>
      </form>}

      {receipt && <section className="eduseed-bot-detail" role="status" data-eduseed-receipt>
        <strong>{t('eduseed.bot.receipt', 'EduSeed 已接收请求')}</strong>
        {(receipt.submissionId || receipt.challengeId || receipt.taskId) && <p>
          {receipt.submissionId || receipt.challengeId || receipt.taskId}
        </p>}
        {receipt.message && <p>{receipt.message}</p>}
        {receipt.taskId && <SharedButton role="ghost" label={t('eduseed.bot.track', '查询处理状态')}
          onClick={() => run({ action: 'get-task', taskId: receipt.taskId! })} />}
      </section>}

      {result && <div data-eduseed-result={result.action}><EduSeedResults result={result} t={t} onRead={run}
        onSubmit={status?.role === 'student' ? challengeId => openDraft('submit-project', { challengeId }) : undefined} /></div>}
    </>}

    {preview && ready && <ContactsDialog title={t(actions[preview.action], preview.action)}
      description={t('eduseed.bot.confirmDescription', '以下内容将以当前课程身份写入 EduSeed，请核对后确认。')}
      onClose={() => setPreview(undefined)} initialFocus="[data-eduseed-confirm-cancel]" footer={<>
        <SharedButton role="secondary" label={t('common.cancel', '取消')} attrs={{ 'data-eduseed-confirm-cancel': '' }}
          onClick={() => setPreview(undefined)} />
        <SharedButton role="primary" label={t('common.confirm', '确认')} disabled={busy}
          attrs={{ 'data-eduseed-confirm': '' }} onClick={submit} />
      </>}>
      <dl className="eduseed-bot-stats">
        <div><dt>{t('eduseed.bot.account', '课程身份')}</dt><dd>{status?.identity}</dd></div>
        {Object.entries(preview.input).map(([key, value]) => <div key={key}>
          <dt>{label(key)}</dt><dd>{typeof value === 'boolean' || key === 'decision'
            ? t(`eduseed.bot.option.${String(value)}`, String(value)) : value}</dd>
        </div>)}
      </dl>
    </ContactsDialog>}
  </section>;
}
