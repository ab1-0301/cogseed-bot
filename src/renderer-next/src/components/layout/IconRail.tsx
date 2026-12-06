import {
  Blocks,
  BookOpen,
  Clock,
  MessageSquare,
  Moon,
  Settings,
  Sun,
} from 'lucide-react';
import { useKnowledgeCandidates } from '@/api/queries';
import { Tooltip } from '@/components/ui/Tooltip';
import { cn } from '@/lib/cn';
import { useI18n } from '@/lib/i18n';
import { shortcut } from '@/lib/shortcut';
import { resolveTheme } from '@/lib/theme';
import { useShellStore, type AppView } from '@/stores/shell-store';

export function IconRail({ onPrefetch }: { onPrefetch?: (view: AppView) => void } = {}) {
  const { t } = useI18n();
  const activeView = useShellStore((s) => s.activeView);
  const setActiveView = useShellStore((s) => s.setActiveView);
  const theme = useShellStore((s) => s.theme);
  const setTheme = useShellStore((s) => s.setTheme);
  const dark = resolveTheme(theme) === 'dark';
  const { data: candidates = [] } = useKnowledgeCandidates();

  const primaryItems: Array<{ id: AppView; label: string; icon: React.ReactNode; dot?: boolean }> = [
    { id: 'thread', label: t('nav.bots'), icon: <MessageSquare size={17} strokeWidth={1.85} /> },
    { id: 'knowledge', label: t('nav.knowledge'), icon: <BookOpen size={17} strokeWidth={1.85} />, dot: candidates.length > 0 },
    { id: 'routines', label: t('nav.routines'), icon: <Clock size={17} strokeWidth={1.85} /> },
    { id: 'capabilities', label: t('nav.capabilities'), icon: <Blocks size={17} strokeWidth={1.85} /> },
  ];

  return (
    <nav
      aria-label={t('app.name')}
      className="shell-chrome drag-region macos-rail-top flex w-[50px] shrink-0 flex-col items-center justify-between border-r border-[var(--border-subtle)]/75 pb-3.5 select-none"
    >
      <div className="no-drag flex flex-col items-center">
        <div className="flex h-[var(--titlebar-h)] items-center justify-center pt-1">
          <Tooltip label={t('app.name')} side="right">
            <button
              type="button"
              onClick={() => setActiveView('thread')}
              aria-label={t('app.name')}
              className="brand-emblem flex h-8 w-8 items-center justify-center rounded-[10px] text-white transition-opacity duration-140 hover:opacity-92"
            >
              <svg width="15.5" height="15.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 22c5.5 0 9-4 9-9.5C21 7 16 3 12 2 8 3 3 7 3 12.5 3 18 6.5 22 12 22Z" />
                <path d="M12 22V10" />
                <path d="M12 14l4-4" />
                <path d="M12 12l-3.5-3.5" />
              </svg>
            </button>
          </Tooltip>
        </div>

        <div className="mt-2 flex flex-col items-center gap-2">
          {primaryItems.map((item) => (
            <RailButton
              key={item.id}
              active={activeView === item.id}
              label={item.label}
              icon={item.icon}
              dot={item.dot}
              onPrefetch={item.id !== 'thread' ? () => onPrefetch?.(item.id) : undefined}
              onClick={() => setActiveView(item.id)}
            />
          ))}
        </div>
      </div>

      <div className="no-drag flex flex-col items-center gap-2">
        <RailButton
          active={false}
          label={t('nav.toggle_theme')}
          kbd={shortcut('⇧L')}
          icon={dark ? <Sun size={16} strokeWidth={1.85} /> : <Moon size={16} strokeWidth={1.85} />}
          onClick={() => setTheme(dark ? 'light' : 'dark')}
        />
        <RailButton
          active={activeView === 'settings'}
          label={t('nav.settings')}
          icon={<Settings size={16.5} strokeWidth={1.85} />}
          onPrefetch={() => onPrefetch?.('settings')}
          onClick={() => setActiveView('settings')}
        />
      </div>
    </nav>
  );
}

function RailButton({
  active,
  label,
  kbd,
  icon,
  dot,
  onPrefetch,
  onClick,
}: {
  active: boolean;
  label: string;
  kbd?: string;
  icon: React.ReactNode;
  dot?: boolean;
  onPrefetch?: () => void;
  onClick: () => void;
}) {
  return (
    <Tooltip label={label} kbd={kbd} side="right">
      <button
        type="button"
        onClick={onClick}
        onMouseEnter={onPrefetch}
        onFocus={onPrefetch}
        aria-label={label}
        aria-current={active ? 'page' : undefined}
        className={cn(
          'relative flex h-9 w-9 items-center justify-center rounded-[10px] transition-colors duration-140 ease-out',
          active
            ? 'bg-[var(--accent-soft)] text-[var(--accent)] shadow-[inset_0_0_0_1px_var(--accent-ring)]'
            : 'text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
        )}
      >
        {active && (
          <span
            className="absolute -left-[6px] h-4 w-[3px] rounded-r-full bg-[var(--accent)]"
            aria-hidden="true"
          />
        )}
        {icon}
        {dot && !active && (
          <span
            className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-[var(--accent)]"
            aria-hidden="true"
          />
        )}
      </button>
    </Tooltip>
  );
}
