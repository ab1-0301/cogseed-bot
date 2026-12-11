import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import type { useI18n } from '../i18n';
import { accountSettings } from '../api/desktopSettings';
import { brandAvatar } from './Avatar';
import welcomeMascot from '../../../resources/icons/cogseed-squirrel-perch.png';
import '../../../renderer/modules/ui-button.js';
import '../../../renderer/modules/ui-form.js';
import './bot-login.css';

type T = ReturnType<typeof useI18n>['t'];
type Screen = 'checking' | 'welcome' | 'failed';
type Action = 'terms' | 'privacy' | 'continue' | 'login' | 'retry';

const { uiButton, uiCheckbox } = window as typeof window & {
  uiButton(options: {
    label: string; role: 'primary' | 'secondary' | 'ghost'; size?: 'sm'; loading?: boolean; disabled?: boolean;
    attrs: { 'data-bot-login-action': Action };
  }): string;
  uiCheckbox(options: { id: string; label: string }): string;
};

function button(id: Action, label: string, role: 'primary' | 'secondary' | 'ghost', options: {
  size?: 'sm'; loading?: boolean; disabled?: boolean;
} = {}) {
  return uiButton({ label, role, ...options, attrs: { 'data-bot-login-action': id } });
}

function clickedAction(event: MouseEvent<HTMLElement>) {
  if (!(event.target instanceof Element)) return;
  return event.target.closest<HTMLButtonElement>('button[data-bot-login-action]:not(:disabled)')?.dataset.botLoginAction;
}

export function BotLegalLinks({ t, joined = false }: { t: T; joined?: boolean }) {
  const [failed, setFailed] = useState(false);

  async function openDocument(event: MouseEvent<HTMLElement>) {
    const document = clickedAction(event);
    if (document !== 'privacy' && document !== 'terms') return;
    setFailed(false);
    try { await accountSettings.openLegal(document); }
    catch { setFailed(true); }
  }

  return <>
    <span className="bot-legal-links" onClick={event => void openDocument(event)}>
      <span dangerouslySetInnerHTML={{ __html: button('terms', t('onboarding.legal_terms'), 'ghost', { size: 'sm' }) }} />
      {joined && t('onboarding.legal_consent_and')}
      <span dangerouslySetInnerHTML={{ __html: button('privacy', t('onboarding.legal_privacy'), 'ghost', { size: 'sm' }) }} />
    </span>
    {failed && <span role="alert">{t('rendererNext.loginLegalFailed')}</span>}
  </>;
}

export function BotLogin({ t, screen, loginAvailable, loginFailed, onRetry, onContinue }: {
  t: T; screen: Screen; loginAvailable: boolean; loginFailed: boolean;
  onRetry: () => void; onContinue: () => Promise<void>;
}) {
  const [consented, setConsented] = useState(false);
  const [opening, setOpening] = useState<'idle' | 'browser' | 'waiting'>('idle');
  const [loginError, setLoginError] = useState(false);
  const [entering, setEntering] = useState(false);
  const [enterFailed, setEnterFailed] = useState(false);
  const consentInput = useRef<HTMLSpanElement>(null);
  const consentLabel = [
    t('onboarding.legal_consent_prefix'), t('onboarding.legal_terms'),
    t('onboarding.legal_consent_and'), t('onboarding.legal_privacy'),
  ].join(' ');
  const consentHtml = uiCheckbox({ id: 'bot-legal-consent', label: consentLabel });

  useLayoutEffect(() => {
    const input = consentInput.current?.querySelector('input');
    if (input) input.checked = consented;
  }, [consented, consentHtml, screen]);

  async function handleAction(event: MouseEvent<HTMLElement>) {
    const action = clickedAction(event);
    if (action === 'retry') {
      onRetry();
    } else if (action === 'continue' && consented && !entering) {
      setEntering(true);
      setEnterFailed(false);
      try { await onContinue(); }
      catch {
        setEntering(false);
        setEnterFailed(true);
      }
    } else if (action === 'login' && consented && loginAvailable && opening !== 'browser') {
      setLoginError(false);
      setOpening('browser');
      try {
        await accountSettings.login();
        setOpening('waiting');
      } catch {
        setLoginError(true);
        setOpening('idle');
      }
    }
  }

  const waiting = opening === 'waiting' && !loginFailed;
  const controls = screen === 'welcome'
    ? button('continue', t('rendererNext.enterWorkbench'), 'primary', { disabled: !consented, loading: entering }) +
      (loginAvailable ? button('login', t(opening === 'browser' ? 'hub.account.signing_in'
        : waiting ? 'rendererNext.loginOpenAgain' : 'hub.account.sign_in'), 'ghost',
      { disabled: !consented, loading: opening === 'browser' }) : '')
    : screen === 'failed' ? button('retry', t('rendererNext.retry'), 'secondary') : '';

  return <main className="bot-login" data-bot-login={screen}>
    <div className="window-drag-bar" aria-hidden="true" />
    <section className="bot-login-card" aria-labelledby="bot-login-title">
      <div className="bot-login-art" aria-hidden="true"><img src={welcomeMascot} alt="" /></div>
      <div className="bot-login-body">
        <header className="bot-login-heading">
          <img className="bot-login-mark" src={brandAvatar} alt="" />
          <h1 id="bot-login-title">CogSeed BOT</h1>
          <p>{t('rendererNext.onboardingIntro', '无需登录即可在本机使用。登录后可使用云同步和社区功能。')}</p>
        </header>
        {screen === 'checking' && <p role="status">{t('rendererNext.onboardingChecking')}</p>}
        {(screen === 'failed' || enterFailed) && <p role="alert">{t('rendererNext.onboardingFailed')}</p>}
        {loginAvailable && waiting && <p role="status">{t('rendererNext.loginWaiting')}</p>}
        {loginAvailable && (loginError || loginFailed) && <p role="alert">{t('hub.account.error_start')}</p>}
        <div className="bot-login-legal">
          {screen === 'welcome' && <label>
            <span ref={consentInput} onInput={event => {
              if (event.target instanceof HTMLInputElement) setConsented(event.target.checked);
            }} dangerouslySetInnerHTML={{ __html: consentHtml }} />
            {t('onboarding.legal_consent_prefix')}
          </label>}
          <BotLegalLinks t={t} joined={screen === 'welcome'} />
        </div>
        {controls && <div className="bot-login-controls" onClick={event => void handleAction(event)}
          dangerouslySetInnerHTML={{ __html: controls }} />}
      </div>
    </section>
  </main>;
}
