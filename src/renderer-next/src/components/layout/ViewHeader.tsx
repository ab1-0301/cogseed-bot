import type { ReactNode } from 'react';
import { Minimize2, PanelLeftOpen } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/cn';
import { useI18n } from '@/lib/i18n';
import { shortcut } from '@/lib/shortcut';
import { useShellStore } from '@/stores/shell-store';

export function ViewHeader({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  const { t } = useI18n();
  const activeView = useShellStore(s => s.activeView);
  const collapsed = useShellStore(s => s.sidebarCollapsed);
  const zenMode = useShellStore(s => s.zenMode);
  const toggleSidebar = useShellStore(s => s.toggleSidebar);
  const toggleZenMode = useShellStore(s => s.toggleZenMode);
  const showExpand = activeView === 'thread' && collapsed && !zenMode;

  return (
    <header className={cn(
      'drag-region flex h-[var(--titlebar-h)] shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5',
      zenMode && 'macos-traffic-inset',
    )}>
      <div className="no-drag flex min-w-0 items-center gap-2.5">
        {showExpand && (
          <Button
            variant="ghost"
            size="icon"
            onClick={toggleSidebar}
            aria-label={t('roster.expand')}
            title={`${t('roster.expand')} (${shortcut('B')})`}
          >
            <PanelLeftOpen size={15} />
          </Button>
        )}
        {children}
      </div>
      {(actions || zenMode) && (
        <div className="no-drag flex shrink-0 items-center gap-1.5">
          {actions}
          {zenMode && (
            <Button
              variant="secondary"
              size="xs"
              onClick={() => toggleZenMode(false)}
              title={`${t('zen.exit')} (${shortcut('⇧F')})`}
              className="border-[var(--accent)]/35 bg-[var(--accent-soft)] text-[var(--accent-text)] hover:bg-[var(--accent-soft)]"
            >
              <Minimize2 size={12} />
              <span>{t('zen.exit')}</span>
            </Button>
          )}
        </div>
      )}
    </header>
  );
}
