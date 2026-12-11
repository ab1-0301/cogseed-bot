import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { z } from 'zod';
import '../../../renderer/modules/ui-tabs.js';
import { invokeContract } from '../api/bridge';
import { listBotWorkspaces } from '../api/botWorkspaces';
import type { useI18n } from '../i18n';
import { BotDetailAction, BotDetailArtifacts } from './BotDetailArtifacts';
import { SettingsConfirm } from './DesktopSettingsControls';
import './bot-conversation-details.css';

type T = ReturnType<typeof useI18n>['t'];
type SpaceScope = string | null | undefined;
export type AssistantDetailTab = 'tasks' | 'rules' | 'routines' | 'artifacts' | 'history';
type ReadTab = Extract<AssistantDetailTab, 'rules' | 'history'>;

const tabs = [
  { value: 'tasks', fallback: '任务' },
  { value: 'rules', fallback: '规则' },
  { value: 'routines', fallback: '例程' },
  { value: 'artifacts', fallback: '产物' },
  { value: 'history', fallback: '历史' },
] satisfies { value: AssistantDetailTab; fallback: string }[];

const rulesContract = {
  channel: 'personal_bot.list_rules',
  result: z.object({ rules: z.array(z.object({
    ruleId: z.string(), purpose: z.string(), assetVersion: z.string(), revokedAt: z.string().optional(),
  })) }),
} as const;

const revokeRuleContract = {
  channel: 'personal_bot.revoke_rule', result: z.object({ revoked: z.boolean() }),
} as const;

const historyContract = {
  channel: 'personal_bot.list_sessions',
  result: z.object({ sessions: z.array(z.object({
    conversation_id: z.string(), title: z.string(), updated_at: z.string(), space_id: z.string().nullable(),
    checkpoint_branch: z.literal(true).optional(),
  })) }),
} as const;

export type AssistantHistoryRecord = z.output<typeof historyContract.result>['sessions'][number];

const { uiTabs, hydrateUiTabs } = window as typeof window & {
  uiTabs(options: {
    className: string;
    ariaLabel: string;
    value: AssistantDetailTab;
    items: { value: AssistantDetailTab; label: string; attrs: Record<string, string> }[];
  }): string;
  hydrateUiTabs(container: HTMLElement): void;
};

type ReadResult =
  | { kind: 'rules'; rules: z.output<typeof rulesContract.result>['rules'] }
  | { kind: 'history'; sessions: z.output<typeof historyContract.result>['sessions'] };
type ReadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; result: ReadResult };

async function readDetails(kind: ReadTab, assistantId: string, spaceId: SpaceScope): Promise<ReadResult> {
  const args = { agentId: assistantId };
  if (kind === 'rules') return { kind, ...await invokeContract(rulesContract, args) };

  const [{ sessions }, workspaces] = await Promise.all([
    invokeContract(historyContract, {
      ...args,
      limit: 50,
      ...(spaceId === undefined ? {} : { spaceId }),
    }),
    spaceId === null ? [] : listBotWorkspaces(assistantId),
  ]);
  // The existing history endpoint returns rows bound to the assistant. Use its
  // current workspace scope separately to omit titles from former workspaces.
  const allowed = new Set(workspaces.map(space => space.space_id));
  return { kind, sessions: sessions.filter(row =>
    (spaceId === undefined || row.space_id === spaceId) && (row.space_id === null || allowed.has(row.space_id))) };
}

function DetailsReadPanel({ kind, assistantId, spaceId, t, accountGeneration, onOpenHistory }: {
  kind: ReadTab;
  assistantId: string;
  spaceId: SpaceScope;
  t: T;
  accountGeneration: { current: number };
  onOpenHistory: (record: AssistantHistoryRecord) => void;
}) {
  const [state, setState] = useState<ReadState>({ status: 'loading' });
  const [revision, setRevision] = useState(0);
  const [ruleToRevoke, setRuleToRevoke] = useState<{ ruleId: string; purpose: string }>();
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState(false);
  const activePanel = useRef(false);
  const revocationInFlight = useRef(false);

  useLayoutEffect(() => {
    activePanel.current = true;
    return () => { activePanel.current = false; };
  }, []);

  useEffect(() => {
    const account = accountGeneration.current;
    let active = true;
    setState({ status: 'loading' });
    void readDetails(kind, assistantId, spaceId).then(result => {
      if (active && account === accountGeneration.current) setState({ status: 'ready', result });
    }, error => {
      if (active && account === accountGeneration.current) {
        setState({ status: 'error', message: error instanceof Error ? error.message : String(error) });
      }
    });
    return () => { active = false; };
  }, [accountGeneration, assistantId, kind, revision, spaceId]);

  async function revokeSelectedRule() {
    if (!ruleToRevoke || revocationInFlight.current) return;
    const account = accountGeneration.current;
    const current = () => activePanel.current && account === accountGeneration.current;
    revocationInFlight.current = true;
    setRuleToRevoke(undefined);
    setRevoking(true);
    setRevokeError(false);
    try {
      await invokeContract(revokeRuleContract, { agentId: assistantId, ruleId: ruleToRevoke.ruleId });
      if (current()) setRevision(value => value + 1);
    } catch {
      if (current()) setRevokeError(true);
    } finally {
      revocationInFlight.current = false;
      if (current()) setRevoking(false);
    }
  }

  if (state.status === 'loading') return <p className="state-row" role="status">{t('common.loading', '加载中…')}</p>;
  if (state.status === 'error') {
    return <div className="state-card" role="alert">
      <div><strong>{kind === 'rules' ? t('personal_bot.rules_failed', '规则读取失败')
        : t('rendererNext.detail.historyFailed', '无法读取历史记录')}</strong><p>{state.message}</p></div>
      <BotDetailAction label={t('common.retry')} attrs={{ 'data-bot-detail-retry': '' }} onClick={() => setRevision(value => value + 1)} />
    </div>;
  }

  const { result } = state;
  if (result.kind === 'rules') {
    if (!result.rules.length) return <p className="section-empty">{t('personal_bot.rules_empty', '还没有确认过的规则')}</p>;
    return <>
      <p className="section-empty">{t('rendererNext.detail.assistantScope', '适用于当前助手')}</p>
      <ul className="bot-detail-items">
        {result.rules.map(rule => <li key={rule.ruleId}>
          <strong>{rule.purpose || t('personal_bot.rule_default_purpose', '同类任务')}</strong>
          <span>{rule.revokedAt ? t('personal_bot.rule_revoked', '已撤销')
            : t('rendererNext.detail.ruleConfirmed', '已确认')}</span>
          <small>{t('personal_bot.rule_version', '版本 {version}', { version: rule.assetVersion })}</small>
          {!rule.revokedAt && <BotDetailAction label={t('personal_bot.rule_revoke')} attrs={{ 'data-bot-detail-revoke-rule': rule.ruleId }}
            disabled={revoking} onClick={() => setRuleToRevoke(rule)} />}
        </li>)}
      </ul>
      {revokeError && <p role="alert">{t('personal_bot.rule_revoke_failed')}</p>}
      {ruleToRevoke && <SettingsConfirm t={t} title={t('personal_bot.rule_revoke')}
        description={t('personal_bot.rule_revoke_confirm', '撤销此规则？', { purpose: ruleToRevoke.purpose })}
        action={t('personal_bot.rule_revoke')} danger onClose={() => setRuleToRevoke(undefined)}
        onConfirm={() => void revokeSelectedRule()} />}
    </>;
  }
  if (!result.sessions.length) return <p className="section-empty">{t('rendererNext.detail.historyEmpty', '此空间暂无历史记录。')}</p>;
  return <ul className="bot-detail-items">
    {result.sessions.map(session => <li key={session.conversation_id}>
      <BotDetailAction label={session.title || t('chat.untitled')} attrs={{ 'data-bot-detail-history-open': session.conversation_id }}
        onClick={() => onOpenHistory(session)} />
      {Number.isFinite(Date.parse(session.updated_at)) && <small>
        <time dateTime={session.updated_at}>{new Date(session.updated_at).toLocaleString()}</time>
      </small>}
    </li>)}
  </ul>;
}

export function BotConversationDetails({
  assistantId, spaceId, t, accountGeneration, children, onOpenHistory, routines, active, onTabChange,
}: {
  assistantId: string;
  spaceId: SpaceScope;
  t: T;
  accountGeneration: { current: number };
  children: ReactNode;
  onOpenHistory: (record: AssistantHistoryRecord) => void;
  routines: ReactNode;
  active: AssistantDetailTab;
  onTabChange: (tab: AssistantDetailTab) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const id = useId();
  const panelId = (tab: AssistantDetailTab) => `${id}-panel-${tab}`;
  const tabId = (tab: AssistantDetailTab) => `${id}-tab-${tab}`;

  useLayoutEffect(() => {
    const container = host.current;
    if (!container) return;
    const hadFocus = container.contains(document.activeElement);
    container.innerHTML = uiTabs({
      className: 'bot-detail-tabs',
      ariaLabel: t('rendererNext.detail.tabsLabel', '助手详情'),
      value: active,
      items: tabs.map(({ value, fallback }) => ({
        value, label: t(`rendererNext.detail.${value}`, fallback),
        attrs: { id: `${id}-tab-${value}`, 'aria-controls': `${id}-panel-${value}`, 'data-bot-detail-tab': value },
      })),
    });
    hydrateUiTabs(container);
    const select = (event: Event) => {
      const value = (event as CustomEvent<{ value: unknown }>).detail?.value;
      const tab = tabs.find(item => item.value === value);
      if (tab) onTabChange(tab.value);
    };
    container.addEventListener('ui-tabs-change', select);
    if (hadFocus) container.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
    return () => container.removeEventListener('ui-tabs-change', select);
  }, [active, id, onTabChange, t]);

  return <div className="bot-conversation-details">
    <div ref={host} />
    {tabs.map(({ value }) => (
      <div key={value} id={panelId(value)} role="tabpanel" aria-labelledby={tabId(value)}
        hidden={active !== value} tabIndex={value === 'tasks' ? undefined : 0}>
        {value === 'tasks' ? children
          : active !== value ? null
            : value === 'routines' ? routines
              : value === 'artifacts' ? <BotDetailArtifacts assistantId={assistantId} spaceId={spaceId} t={t} accountGeneration={accountGeneration} />
              : <DetailsReadPanel key={JSON.stringify([value, assistantId, spaceId === undefined ? [] : [spaceId], accountGeneration.current])}
                kind={value} assistantId={assistantId} spaceId={spaceId} t={t} accountGeneration={accountGeneration}
                onOpenHistory={onOpenHistory} />}
      </div>
    ))}
  </div>;
}
