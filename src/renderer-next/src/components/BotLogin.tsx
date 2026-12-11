import { useRef, useState, type MouseEvent } from 'react';
import type { useI18n } from '../i18n';
import { accountSettings } from '../api/desktopSettings';
import { brandAvatar } from './Avatar';
import '../../../renderer/modules/ui-button.js';
import './bot-login.css';

type T = ReturnType<typeof useI18n>['t'];
type LoginScreen = 'checking' | 'signed_out' | 'unavailable' | 'failed';

const { uiButton } = window as typeof window & {
  uiButton(options: {
    label: string; role: 'primary' | 'secondary' | 'ghost'; loading?: boolean;
    attrs: { 'data-bot-login-action': string };
  }): string;
};

export function BotLogin({ t, screen, loginFailed, onRetry }: {
  t: T; screen: LoginScreen; loginFailed: boolean; onRetry: () => void;
}) {
  const pending = useRef(false);
  const [action, setAction] = useState<'idle' | 'opening' | 'waiting'>('idle');
  const [actionError, setActionError] = useState<'login' | 'legal'>();
  const button = (id: string, label: string, role: 'primary' | 'secondary' | 'ghost', loading = false) =>
    uiButton({ label, role, loading, attrs: { 'data-bot-login-action': id } });

  async function handleAction(event: MouseEvent<HTMLElement>) {
    if (!(event.target instanceof Element)) return;
    const id = event.target.closest<HTMLButtonElement>('[data-bot-login-action]')?.dataset.botLoginAction;
    if (!id || pending.current) return;
    if (id === 'retry') {
      onRetry();
      return;
    }
    const legal = id === 'privacy' || id === 'terms';
    pending.current = true;
    setActionError(undefined);
    try {
      if (legal) await accountSettings.openLegal(id);
      else {
        setAction('opening');
        await accountSettings.login();
        setAction('waiting');
      }
    } catch {
      setActionError(legal ? 'legal' : 'login');
      if (!legal) setAction('idle');
    } finally {
      pending.current = false;
    }
  }

  const waiting = action === 'waiting' && !loginFailed;
  const controls = screen === 'signed_out'
    ? button('login', t(action === 'opening' ? 'hub.account.signing_in' : waiting ? 'rendererNext.loginOpenAgain' : 'hub.account.sign_in'),
      'primary', action === 'opening')
    : screen === 'checking' ? '' : button('retry', t('rendererNext.retry', '重试'), 'secondary');
  const legal = button('terms', t('onboarding.legal_terms', '用户协议'), 'ghost')
    + button('privacy', t('onboarding.legal_privacy', '隐私政策'), 'ghost');

  return <main className="bot-login" data-bot-login={screen}>
    <div className="window-drag-bar" aria-hidden="true" />
    <section className="bot-login-card" aria-labelledby="bot-login-title" onClick={event => void handleAction(event)}>
      <img className="bot-login-mark" src={brandAvatar} alt="" />
      <h1 id="bot-login-title">CogSeed BOT</h1>
      <p>{t('rendererNext.loginRequired', '登录 CogSeed 账号后进入工作台。')}</p>
      {screen === 'checking' && <p role="status">{t('rendererNext.loginChecking', '正在确认账号状态…')}</p>}
      {screen === 'failed' && <p role="alert">{t('rendererNext.loginCheckFailed', '暂时无法确认账号状态，请重试。')}</p>}
      {screen === 'unavailable' && <p role="alert">{t('hub.account.release_gate_closed', '登录服务暂不可用。')}</p>}
      {screen === 'signed_out' && waiting && <p role="status">{t('rendererNext.loginWaiting', '请在浏览器中完成登录，再返回 CogSeed BOT。')}</p>}
      {(actionError === 'login' || loginFailed) && <p role="alert">{t('hub.account.error_start', '登录失败，请重试。')}</p>}
      {actionError === 'legal' && <p role="alert">{t('rendererNext.loginLegalFailed', '暂时无法打开该文件，请重试。')}</p>}
      {controls && <div className="bot-login-controls" dangerouslySetInnerHTML={{ __html: controls }} />}
      <div className="bot-login-legal" dangerouslySetInnerHTML={{ __html: legal }} />
    </section>
  </main>;
}
