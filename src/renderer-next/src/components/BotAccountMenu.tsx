import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { useI18n } from '../i18n';
import '../../../renderer/modules/ui-user-menu.js';

type T = ReturnType<typeof useI18n>['t'];

const destinations = [
  { action: 'eduseed', icon: 'book-open', key: 'eduseed.bot.title', fallback: '教育 BOT' },
  { action: 'workspace', icon: 'folder', key: 'sidebar.workspace', fallback: '工作空间' },
  { action: 'contacts', icon: 'users', key: 'sidebar.contacts', fallback: '通讯录' },
  { action: 'kb', icon: 'book-open', key: 'sidebar.kb', fallback: '知识库' },
  { action: 'recall', icon: 'git-branch', key: 'sidebar.recall', fallback: '认知资产' },
  { action: 'connections', icon: 'plug', key: 'rendererNext.nav.connections', fallback: '连接与技能' },
  { action: 'run-center', icon: 'activity', key: 'rendererNext.runCenter.title', fallback: '运行中心' },
  { action: 'settings', icon: 'settings', key: 'settings.title', fallback: '设置' },
] as const;
type BotAccountDestination = typeof destinations[number]['action'];

const triggerId = 'bot-account-menu-trigger';
const panelId = 'bot-account-menu-panel';
const { uiUserMenuPanel, uiUserMenuTrigger } = window as typeof window & {
  uiUserMenuPanel(options: {
    header: boolean;
    items: { action: BotAccountDestination; icon: string; label: string; active: boolean }[];
  }): string;
  uiUserMenuTrigger(options: {
    id: string;
    name: string;
    ariaLabel: string;
    avatar: { icon: string };
    open: boolean;
  }): string;
};

/** The BOT footer adopts the shared user-menu markup. Module routing and focus
 * belong to the workbench. Account names, when available, come from its owner. */
export function BotAccountMenu({ t, view, onSelect, accountName }: {
  t: T;
  view: string;
  onSelect: (destination: BotAccountDestination) => void;
  accountName?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<'first' | 'last' | 'trigger' | null>(null);
  const [open, setOpen] = useState(false);
  const name = accountName || t('settings.tab.account', '账号');
  const label = t('hub.chip.user_menu_label', '{name}的用户菜单', { name });

  useLayoutEffect(() => {
    const trigger = host.current?.querySelector<HTMLButtonElement>(`#${triggerId}`);
    trigger?.setAttribute('aria-controls', panelId);
    const items = Array.from(panel.current?.querySelectorAll<HTMLButtonElement>('[data-chip-action]') ?? []);
    for (const item of items) {
      if (item.dataset.chipAction === view) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    }
    const next = pendingFocus.current;
    pendingFocus.current = null;
    if (next === 'trigger') trigger?.focus();
    if (open && next === 'first') items[0]?.focus();
    if (open && next === 'last') items.at(-1)?.focus();
  });

  useEffect(() => {
    if (!open) return;
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !host.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('pointerdown', dismissOutside);
    return () => document.removeEventListener('pointerdown', dismissOutside);
  }, [open]);

  function handleClick(event: React.MouseEvent<HTMLDivElement>) {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest(`#${triggerId}`)) {
      pendingFocus.current = open ? 'trigger' : 'first';
      setOpen(!open);
      return;
    }
    const button = event.target.closest<HTMLButtonElement>('[data-chip-action]');
    const destination = destinations.find(item => item.action === button?.dataset.chipAction);
    if (!destination || !open) return;
    pendingFocus.current = 'trigger';
    setOpen(false);
    onSelect(destination.action);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      pendingFocus.current = 'trigger';
      setOpen(false);
      return;
    }
    if (!(event.target instanceof HTMLElement)) return;
    if (event.target.id === triggerId && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      if (open) {
        const items = Array.from(panel.current?.querySelectorAll<HTMLButtonElement>('[data-chip-action]') ?? []);
        (event.key === 'ArrowDown' ? items[0] : items.at(-1))?.focus();
      } else {
        pendingFocus.current = event.key === 'ArrowDown' ? 'first' : 'last';
        setOpen(true);
      }
      return;
    }
    if (!open || !panel.current?.contains(event.target)) return;
    const items = Array.from(panel.current.querySelectorAll<HTMLButtonElement>('[data-chip-action]'));
    const current = items.indexOf(event.target as HTMLButtonElement);
    const next = event.key === 'Home' ? items[0]
      : event.key === 'End' ? items.at(-1)
        : event.key === 'ArrowDown' ? items[(current + 1) % items.length]
          : event.key === 'ArrowUp' ? items[(current + items.length - 1) % items.length]
            : undefined;
    if (!next) return;
    event.preventDefault();
    next.focus();
  }

  return (
    <div className="bot-account-menu" data-bot-account-menu ref={host} onClick={handleClick} onKeyDown={handleKeyDown}
      onBlur={event => {
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}>
      <div dangerouslySetInnerHTML={{ __html: uiUserMenuTrigger({
        id: triggerId, name, ariaLabel: label, avatar: { icon: 'user' }, open,
      }) }} />
      <div id={panelId} className="bot-account-panel" role="menu" aria-labelledby={triggerId} ref={panel} hidden={!open}
        dangerouslySetInnerHTML={{ __html: uiUserMenuPanel({
          header: false,
          items: destinations.map(({ action, icon, key, fallback }) => ({
            action, icon, label: t(key, fallback), active: view === action,
          })),
        }) }} />
    </div>
  );
}
