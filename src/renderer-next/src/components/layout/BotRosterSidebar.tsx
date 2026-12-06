import { useDeferredValue, useMemo, useState } from 'react';
import { FolderPlus, PanelLeftClose, Plus, Search } from 'lucide-react';
import { BotRosterItem } from './BotRosterItem';
import { ResizeHandle } from './ResizeHandle';
import { useAppEnv, useBots, useSpaces } from '@/api/queries';
import { cn } from '@/lib/cn';
import { useI18n } from '@/lib/i18n';
import { shortcut } from '@/lib/shortcut';
import { useApprovalStore } from '@/stores/approval-store';
import { useShellStore } from '@/stores/shell-store';
import { SPACE_DOTS } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';

export function BotRosterSidebar() {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const { data: botsRes } = useBots();
  const { data: spaces = [] } = useSpaces();
  const { data: env } = useAppEnv();

  const activeView = useShellStore((s) => s.activeView);
  const selectedBotId = useShellStore((s) => s.selectedBotId);
  const selectBot = useShellStore((s) => s.selectBot);
  const setBotSpace = useShellStore((s) => s.setBotSpace);
  const sidebarCollapsed = useShellStore((s) => s.sidebarCollapsed);
  const zenMode = useShellStore((s) => s.zenMode);
  const sidebarWidth = useShellStore((s) => s.sidebarWidth);
  const toggleSidebar = useShellStore((s) => s.toggleSidebar);
  const setCommandPaletteOpen = useShellStore((s) => s.setCommandPaletteOpen);
  const setCreateBotModalOpen = useShellStore((s) => s.setCreateBotModalOpen);
  const setSpaceModalOpen = useShellStore((s) => s.setSpaceModalOpen);

  const approvals = useApprovalStore((s) => s.items);

  const bots = useMemo(() => botsRes?.bots ?? [], [botsRes]);
  const targetBotId = selectedBotId ?? bots[0]?.agent_id ?? null;
  const activeSpaceId = useShellStore((s) => (targetBotId ? s.spaceByBot[targetBotId] ?? null : null));

  const deferredQuery = useDeferredValue(query);
  const filteredBots = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    if (!q) return bots;
    return bots.filter(
      (b) =>
        b.name.toLowerCase().includes(q) ||
        b.agent_id.toLowerCase().includes(q) ||
        (b.description || '').toLowerCase().includes(q),
    );
  }, [bots, deferredQuery]);

  const pendingByBot = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of approvals) {
      if (item.botId) map.set(item.botId, (map.get(item.botId) ?? 0) + 1);
    }
    return map;
  }, [approvals]);

  if (sidebarCollapsed || zenMode) return null;

  const handleSelectSpace = (spaceId: string | null) => {
    if (!targetBotId) return;
    setBotSpace(targetBotId, spaceId);
    selectBot(targetBotId);
  };

  return (
    <aside
      style={{ width: sidebarWidth }}
      className="shell-chrome macos-pane-top relative flex h-full shrink-0 flex-col bg-transparent select-none"
    >
      <ResizeHandle panel="sidebar" />

      {/* Title Row */}
      <div className="drag-region flex h-[var(--titlebar-h)] shrink-0 items-center justify-between gap-1.5 px-3.5 pt-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[14px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            {t('app.name')}
          </span>
          {env?.preview && <Badge tone="accent">{t('app.preview_mode')}</Badge>}
        </div>

        <div className="no-drag flex items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 text-[var(--text-muted)]"
            title={t('nav.new_bot')}
            onClick={() => setCreateBotModalOpen(true)}
          >
            <Plus className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 text-[var(--text-muted)]"
            aria-label={t('roster.collapse')}
            title={`${t('roster.collapse')} (${shortcut('B')})`}
            onClick={toggleSidebar}
          >
            <PanelLeftClose className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Unified Search + Cmd+K Trigger */}
      <div className="px-3 pb-3 pt-0.5">
        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2.5 z-10 h-3.5 w-3.5 text-[var(--text-faint)]" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('nav.search_placeholder')}
            className="h-8.5 w-full rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 pl-8 pr-11 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-faint)] focus:border-[var(--border-strong)] focus:bg-[var(--bg-surface)] focus:outline-none transition-colors"
          />
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            title={`${t('nav.command_palette')} (${shortcut('K')})`}
            className="absolute right-1.5 z-10 rounded-[5px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] leading-none text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
          >
            {shortcut('K')}
          </button>
        </div>
      </div>

      {/* Scrollable BOT Roster + Workspaces (clean breathing room, no awkward bottom footer) */}
      <div className="flex-1 overflow-y-auto px-3 pb-4 space-y-6">
        <div>
          <div className="flex items-center justify-between px-2 pb-2">
            <span className="text-[11px] font-semibold tracking-wide text-[var(--text-faint)]">
              {t('nav.bots')}
            </span>
            <span className="tabular-nums text-[10.5px] font-medium text-[var(--text-faint)]">
              {bots.length}
            </span>
          </div>

          <div className="space-y-1">
            {filteredBots.length === 0 ? (
              <div className="px-3 py-6 text-center text-[12px] text-[var(--text-muted)]">
                {t('nav.no_bots_match')}
              </div>
            ) : (
              filteredBots.map((bot) => (
                <BotRosterItem
                  key={bot.agent_id}
                  bot={bot}
                  selected={activeView === 'thread' && selectedBotId === bot.agent_id}
                  approvals={pendingByBot.get(bot.agent_id) ?? 0}
                  onSelect={selectBot}
                />
              ))
            )}
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between px-2 pb-2">
            <span className="text-[11px] font-semibold tracking-wide text-[var(--text-faint)]">
              {t('nav.spaces')}
            </span>
            <button
              type="button"
              onClick={() => setSpaceModalOpen(true)}
              title={t('spaces.manage')}
              className="flex h-5 w-5 items-center justify-center rounded-md text-[var(--text-faint)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors"
            >
              <FolderPlus size={12} />
            </button>
          </div>

          <div className="space-y-1">
            <button
              type="button"
              onClick={() => handleSelectSpace(null)}
              className={cn(
                'flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-[12.5px] transition-colors',
                activeView === 'thread' && activeSpaceId === null
                  ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-[var(--shadow-xs)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]" />
              <span className="truncate">{t('thread.default_space')}</span>
            </button>

            {spaces.map((sp, i) => {
              const isSelected = activeView === 'thread' && activeSpaceId === sp.space_id;
              return (
                <button
                  key={sp.space_id}
                  type="button"
                  onClick={() => handleSelectSpace(sp.space_id)}
                  className={cn(
                    'flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-[12.5px] transition-colors',
                    isSelected
                      ? 'bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-[var(--shadow-xs)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                  )}
                >
                  <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', SPACE_DOTS[i % SPACE_DOTS.length])} />
                  <span className="truncate">{sp.name}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </aside>
  );
}
