import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { respondActionApproval, type ApprovalDecision } from '../api/actionApproval';
import type { useI18n } from '../i18n';

type T = ReturnType<typeof useI18n>['t'];
type Phase = 'open' | 'submitting' | 'invalid' | 'expired' | 'error';

interface ApprovalRequest {
  request_id: string;
  actor?: string;
  action?: string;
  target?: string;
  target_verbatim?: boolean;
  scope?: string;
  risk?: string;
  reasons?: string[];
  expires_at?: string;
}

interface QueueItem {
  info: ApprovalRequest;
  expiresAt: number;
}

function text(value: unknown, fallback: string): string {
  const normalized = String(value ?? '').trim();
  return normalized || fallback;
}

function normalize(value: unknown): QueueItem | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const info = value as ApprovalRequest;
  if (typeof info.request_id !== 'string' || !info.request_id) return null;
  if (typeof info.target !== 'string' || typeof info.scope !== 'string') return null;
  const expiresAt = Date.parse(String(info.expires_at || ''));
  return Number.isFinite(expiresAt) && expiresAt > Date.now() ? { info, expiresAt } : null;
}

export function ActionApprovalHost({ t, lang, accountGeneration }: {
  t: T;
  lang: string;
  accountGeneration: { current: number };
}) {
  const [current, setCurrent] = useState<QueueItem | null>(null);
  const [phase, setPhase] = useState<Phase>('open');
  const currentRef = useRef<QueueItem | null>(null);
  const inFlight = useRef<QueueItem | null>(null);
  const queueRef = useRef<QueueItem[]>([]);
  const seenRef = useRef(new Set<string>());
  const mounted = useRef(true);
  const originFocus = useRef<HTMLElement | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const dialogOpen = current !== null;

  const restoreFocus = useCallback(() => {
    const target = originFocus.current;
    originFocus.current = null;
    if (target && document.contains(target)) {
      target.focus();
      return;
    }
    document.querySelector<HTMLElement>('main')?.focus();
  }, []);

  const activateNext = useCallback(() => {
    const next = queueRef.current.shift() ?? null;
    currentRef.current = next;
    if (!next) {
      setCurrent(null);
      setPhase('open');
      restoreFocus();
      return;
    }
    if (!originFocus.current) originFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setCurrent(next);
    setPhase(next.expiresAt <= Date.now() ? 'expired' : 'open');
  }, [restoreFocus]);

  useLayoutEffect(() => {
    mounted.current = true;
    const generation = accountGeneration.current;
    const unsubscribe = window.cogseed?.onPushEvent?.('action-approval:request', (value) => {
      if (!mounted.current || accountGeneration.current !== generation) return;
      const item = normalize(value);
      if (!item || seenRef.current.has(item.info.request_id)) return;
      seenRef.current.add(item.info.request_id);
      queueRef.current.push(item);
      if (!currentRef.current) activateNext();
    });
    return () => {
      mounted.current = false;
      if (typeof unsubscribe === 'function') unsubscribe();
      queueRef.current = [];
      seenRef.current.clear();
      currentRef.current = null;
      inFlight.current = null;
    };
  }, [accountGeneration, activateNext]);

  useEffect(() => {
    if (!current || phase === 'submitting' || phase === 'invalid' || phase === 'expired') return;
    const remaining = current.expiresAt - Date.now();
    if (remaining <= 0) {
      setPhase('expired');
      return;
    }
    const timer = window.setTimeout(() => {
      if (currentRef.current === current && !inFlight.current) {
        setPhase('expired');
      }
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [current, phase]);

  useLayoutEffect(() => {
    if (!dialogOpen) return;
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => { if (dialog?.open) dialog.close(); };
  }, [dialogOpen]);

  useLayoutEffect(() => {
    if (!current) return;
    const selector = phase === 'expired' || phase === 'invalid'
      ? '[data-action-approval-close]'
      : '[data-action-approval-deny]';
    if (phase !== 'submitting') dialogRef.current?.querySelector<HTMLElement>(selector)?.focus();
  }, [current, phase]);

  const finish = useCallback(() => {
    if (!queueRef.current.length && dialogRef.current?.open) dialogRef.current.close();
    activateNext();
  }, [activateNext]);

  const close = useCallback(() => {
    if (phase === 'submitting') return;
    finish();
  }, [finish, phase]);

  const respond = useCallback(async (decision: ApprovalDecision) => {
    const item = currentRef.current;
    if (!item || inFlight.current || phase === 'expired' || phase === 'invalid') return;
    if (Date.now() >= item.expiresAt) {
      setPhase('expired');
      return;
    }
    const account = accountGeneration.current;
    inFlight.current = item;
    setPhase('submitting');
    try {
      const result = await respondActionApproval(item.info.request_id, decision);
      if (!mounted.current || account !== accountGeneration.current || currentRef.current !== item) return;
      if (result.handled === true) {
        finish();
        return;
      }
      setPhase('invalid');
    } catch {
      if (!mounted.current || account !== accountGeneration.current || currentRef.current !== item) return;
      setPhase('error');
    } finally {
      if (inFlight.current === item) inFlight.current = null;
    }
  }, [accountGeneration, finish, phase]);

  if (!current) return null;
  const info = current.info;
  const actor = text(info.actor, t('action_approval.actor_fallback', 'CogSeed Agent'));
  const target = info.target_verbatim === true && typeof info.target === 'string'
    ? info.target
    : text(info.target, t('action_approval.target_unknown', '未提供执行目标'));
  const scope = text(info.scope, t('action_approval.scope_unknown', '仅限本次明确操作'));
  const risk = info.risk === 'critical' ? 'critical' : 'high';
  const reasons = Array.isArray(info.reasons) && info.reasons.length
    ? info.reasons.map((reason) => t(`action_approval.reason.${reason}`, String(reason))).join(t('action_approval.reason_sep', '、'))
    : t('action_approval.reason.default', '该操作可能影响本机或外部服务');
  const expiry = current.expiresAt
    ? new Intl.DateTimeFormat(lang || 'zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(current.expiresAt))
    : t('action_approval.expiry_unknown', '本次请求会自动失效');
  const terminal = phase === 'expired' || phase === 'invalid';
  const status = {
    open: '',
    expired: t('action_approval.expired', '该审批请求已过期。'),
    invalid: t('action_approval.invalid', '该审批请求已结束或不可用。'),
    error: t('action_approval.submit_failed', '决定未送达。请在请求到期前重试。'),
    submitting: t('action_approval.submitting', '正在提交决定…'),
  }[phase];

  return createPortal(
      <dialog ref={dialogRef} className="approval-dialog" aria-modal="true" aria-labelledby="action-approval-title"
        aria-describedby="action-approval-description" data-action-approval-dialog data-action-approval-status={phase}
        onCancel={(event) => { event.preventDefault(); if (terminal) close(); }}>
        <header className="approval-header">
          <h2 id="action-approval-title">{t('action_approval.title', '需要你的批准')}</h2>
          <p id="action-approval-description">{t('action_approval.description', '请核对以下执行范围。拒绝或超时后，该操作不会执行。')}</p>
        </header>
        <dl className="approval-details">
          <div><dt>{t('action_approval.field.actor', '执行主体')}</dt><dd>{actor}</dd></div>
          <div><dt>{t('action_approval.field.target', '目标')}</dt><dd className={info.target_verbatim ? 'approval-target is-verbatim' : 'approval-target'}>{target}</dd></div>
          <div><dt>{t('action_approval.field.scope', '权限范围')}</dt><dd>{scope}</dd></div>
          <div className={`approval-risk is-${risk}`}><dt>{t('action_approval.field.risk', '风险')}</dt><dd>{t(`action_approval.risk.${risk}`, risk === 'critical' ? '高危' : '需要确认')}：{reasons}</dd></div>
          <div><dt>{t('action_approval.field.expiry', '授权有效期')}</dt><dd>{t('action_approval.expiry_at', '请在 {time} 前决定；批准仅用于这一次执行。', { time: expiry })}</dd></div>
        </dl>
        {status && <p className={`approval-status${terminal ? ' is-terminal' : ''}`} role={phase === 'error' || terminal ? 'alert' : 'status'} data-action-approval-status-text>{status}</p>}
        <footer className="approval-actions">
          {terminal ? (
            <button type="button" className="secondary-button" data-action-approval-close onClick={close}>
              {t('action_approval.close', '关闭')}
            </button>
          ) : (
            <>
              <button type="button" className="secondary-button danger-button" data-action-approval-deny
                disabled={phase === 'submitting'} onClick={() => void respond('deny')}>
                {t('action_approval.deny', '拒绝')}
              </button>
              <button type="button" className="primary-button" data-action-approval-approve
                disabled={phase === 'submitting'} onClick={() => void respond('approve')}>
                {phase === 'submitting' ? t('action_approval.submitting', '正在提交决定…') : t('action_approval.approve_once', '仅批准这一次')}
              </button>
            </>
          )}
        </footer>
      </dialog>,
    document.body,
  );
}
