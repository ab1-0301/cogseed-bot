import { useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Maximize2,
  Minimize2,
  PanelLeftOpen,
  PanelRight,
  Plus,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import type { PersonalBotSummary } from '@/api/types';
import { useSpaces } from '@/api/queries';
import { cn } from '@/lib/cn';
import { useI18n } from '@/lib/i18n';
import { shortcut } from '@/lib/shortcut';
import { useShellStore } from '@/stores/shell-store';
import { useStreamStore } from '@/stores/stream-store';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Tooltip } from '@/components/ui/Tooltip';
import { usePopover } from '@/components/ui/usePopover';
import { ThreadSearch } from './ThreadSearch';

export function ThreadHeader({ bot }: { bot: PersonalBotSummary }) {
  const { t } = useI18n();
  const spaceMenu = usePopover();

  const { data: spaces = [] } = useSpaces();
  const sidebarCollapsed = useShellStore((s) => s.sidebarCollapsed);
  const zenMode = useShellStore((s) => s.zenMode);
  const toggleSidebar = useShellStore((s) => s.toggleSidebar);
  const toggleZenMode = useShellStore((s) => s.toggleZenMode);
  const inspectorOpen = useShellStore((s) => s.inspectorOpen);
  const toggleInspector = useShellStore((s) => s.toggleInspector);
  const setEditingBotId = useShellStore((s) => s.setEditingBotId);
  const setSpaceModalOpen = useShellStore((s) => s.setSpaceModalOpen);

  const [searchOpen, setSearchOpen] = useState(false);
  const searchButton = useRef<HTMLButtonElement>(null);
  function closeSearch() {
    setSearchOpen(false);
    searchButton.current?.focus();
  }

  const spaceId = useShellStore((s) => s.spaceByBot[bot.agent_id] ?? null);
  const setBotSpace = useShellStore((s) => s.setBotSpace);
  const filterMode = useShellStore((s) => s.filterModeByBot[bot.agent_id] ?? 'all-readable-spaces');
  const setBotFilterMode = useShellStore((s) => s.setBotFilterMode);

  const isRunning = useStreamStore((s) => Boolean(s.activeByBot[bot.agent_id]));

  const currentSpaceName =
    spaceId === null
      ? t('thread.default_space')
      : spaces.find((s) => s.space_id === spaceId)?.name || spaceId;

  const isScoped = spaceId !== null || filterMode === 'current-space';

  return (
    <>
      <header
        className={cn(
          'drag-region flex h-[var(--titlebar-h)] shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5',
          (sidebarCollapsed || zenMode) && 'macos-traffic-inset',
        )}
      >
        <div className="no-drag flex min-w-0 items-center gap-2.5">
          {sidebarCollapsed && !zenMode && (
            <Button
              variant="ghost"
              size="icon"
              onClick={toggleSidebar}
              aria-label={t('roster.expand')}
              title={`${t('roster.expand')} (${shortcut('B')})`}
            >
              <PanelLeftOpen className="h-4 w-4" />
            </Button>
          )}

          <h1 className="truncate text-[14px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
            {bot.name || bot.agent_id}
          </h1>

          {/* Inline Jade Space Pill */}
          <div className="relative" ref={spaceMenu.container}>
            <button
              ref={spaceMenu.trigger}
              type="button"
              aria-expanded={spaceMenu.open}
              onClick={() => spaceMenu.setOpen(!spaceMenu.open)}
              className={cn(
                'inline-flex h-6.5 items-center gap-1.5 rounded-full px-2.5 text-[11.5px] font-medium whitespace-nowrap transition-colors',
                isScoped
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                  : 'bg-[var(--bg-inset)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-active)] hover:text-[var(--text-primary)]',
              )}
            >
              <span
                className={cn(
                  'h-1.5 w-1.5 shrink-0 rounded-full',
                  isScoped ? 'bg-[var(--accent)]' : 'bg-[var(--text-faint)]',
                )}
              />
              <span className="max-w-[130px] truncate">{currentSpaceName}</span>
              {filterMode === 'current-space' && (
                <span className="hidden sm:inline text-[10.5px] opacity-75">· {t('thread.current_space')}</span>
              )}
              <ChevronDown className="h-3 w-3 opacity-60" />
            </button>

            {spaceMenu.open && (
              <div className="popover left-0 top-full mt-1.5 w-68 p-2 space-y-2">
                <div className="grid grid-cols-2 gap-1 rounded-lg bg-[var(--bg-inset)] p-0.5 text-[11.5px]">
                  <button
                    type="button"
                    onClick={() => {
                      setBotFilterMode(bot.agent_id, 'all-readable-spaces');
                      spaceMenu.setOpen(false);
                    }}
                    className={cn(
                      'rounded-md py-1 font-medium transition-all',
                      filterMode === 'all-readable-spaces'
                        ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    {t('thread.all_spaces')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBotFilterMode(bot.agent_id, 'current-space');
                      spaceMenu.setOpen(false);
                    }}
                    className={cn(
                      'rounded-md py-1 font-medium transition-all',
                      filterMode === 'current-space'
                        ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    {t('thread.current_space')}
                  </button>
                </div>

                <div className="px-2 pt-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-faint)]">
                  {t('thread.space_scope')}
                </div>

                <div className="max-h-52 overflow-y-auto space-y-0.5">
                  <SpaceOption
                    selected={spaceId === null}
                    name={t('thread.default_space')}
                    onClick={() => {
                      setBotSpace(bot.agent_id, null);
                      spaceMenu.setOpen(false);
                    }}
                  />
                  {spaces.map((sp) => (
                    <SpaceOption
                      key={sp.space_id}
                      selected={spaceId === sp.space_id}
                      name={sp.name}
                      desc={sp.description}
                      onClick={() => {
                        setBotSpace(bot.agent_id, sp.space_id);
                        spaceMenu.setOpen(false);
                      }}
                    />
                  ))}
                </div>

                <div className="border-t border-[var(--border-subtle)] pt-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      spaceMenu.setOpen(false);
                      setSpaceModalOpen(true);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>{t('spaces.manage')}</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {isRunning ? (
            <Badge tone="accent" pulse>{t('thread.status_running')}</Badge>
          ) : !bot.enabled ? (
            <Badge tone="neutral">{t('thread.status_disabled')}</Badge>
          ) : null}
        </div>

        <div className="no-drag flex shrink-0 items-center gap-1">
          <Tooltip label={t('thread.search')} side="bottom">
            <Button
              variant="ghost"
              size="icon"
              ref={searchButton}
              title={t('thread.search')}
              aria-label={t('thread.search')}
              aria-expanded={searchOpen}
              onClick={() => setSearchOpen(!searchOpen)}
            >
              <Search className="h-3.5 w-3.5" />
            </Button>
          </Tooltip>

          <Tooltip label={t('bot_editor.edit')} side="bottom">
            <Button
              variant="ghost"
              size="icon"
              aria-label={t('bot_editor.edit')}
              onClick={() => setEditingBotId(bot.agent_id)}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </Button>
          </Tooltip>

          <Tooltip label={t(zenMode ? 'zen.exit' : 'zen.enter')} kbd={shortcut('⇧F')} side="bottom">
            <Button
              variant={zenMode ? 'secondary' : 'ghost'}
              size={zenMode ? 'sm' : 'icon'}
              aria-label={t(zenMode ? 'zen.exit' : 'zen.enter')}
              aria-pressed={zenMode}
              onClick={() => toggleZenMode()}
              className={cn(
                zenMode && 'border-[var(--accent)]/35 bg-[var(--accent-soft)] text-[var(--accent-text)] hover:bg-[var(--accent-soft)]',
              )}
            >
              {zenMode ? (
                <>
                  <Minimize2 className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{t('zen.exit')}</span>
                </>
              ) : (
                <Maximize2 className="h-3.5 w-3.5" />
              )}
            </Button>
          </Tooltip>

          <Tooltip label={t('thread.toggle_inspector')} kbd={shortcut('I')} side="bottom" align="end">
            <Button
              variant={inspectorOpen ? 'secondary' : 'ghost'}
              size="sm"
              onClick={() => toggleInspector()}
              aria-pressed={inspectorOpen}
              className={cn(
                'whitespace-nowrap',
                inspectorOpen
                  ? 'border-[var(--accent)]/35 bg-[var(--accent-soft)] text-[var(--accent-text)] hover:bg-[var(--accent-soft)]'
                  : 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-default)]',
              )}
            >
              <PanelRight className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{t('thread.inspector')}</span>
            </Button>
          </Tooltip>
        </div>
      </header>

      {searchOpen && (
        <ThreadSearch
          botId={bot.agent_id}
          spaceId={filterMode === 'current-space' ? spaceId : undefined}
          onClose={closeSearch}
        />
      )}
    </>
  );
}

function SpaceOption({
  selected,
  name,
  desc,
  onClick,
}: {
  selected: boolean;
  name: string;
  desc?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors',
        selected ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]' : 'hover:bg-[var(--bg-surface-hover)]',
      )}
    >
      <div className="min-w-0">
        <div className="truncate text-[12.5px] font-medium">{name}</div>
        {desc && <div className="truncate text-[11px] text-[var(--text-muted)]">{desc}</div>}
      </div>
      {selected && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
    </button>
  );
}
