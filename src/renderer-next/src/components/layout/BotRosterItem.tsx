import React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Ellipsis, EyeOff, ShieldAlert, SlidersHorizontal } from 'lucide-react';
import { cogseedApi } from '@/api/client';
import { prefetchBotThread, queryKeys } from '@/api/queries';
import type { PersonalBotSummary, ThreadFilter } from '@/api/types';
import { BotAvatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { usePopover } from '@/components/ui/usePopover';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/cn';
import { useShellStore } from '@/stores/shell-store';
import { useStreamStore } from '@/stores/stream-store';

export const BotRosterItem = React.memo(function BotRosterItem({ bot, selected, approvals, onSelect }: {
  bot: PersonalBotSummary; selected: boolean; approvals: number; onSelect: (botId: string) => void;
}) {
  const { t } = useI18n();
  const { open, setOpen, container, trigger } = usePopover();
  const running = useStreamStore(s => Boolean(s.activeByBot[bot.agent_id]));
  const setEditingBotId = useShellStore(s => s.setEditingBotId);
  const client = useQueryClient();
  const hide = useMutation({
    mutationFn: () => cogseedApi.setBotShelfVisibility(bot.agent_id, true),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.bots }),
  });
  const canHide = !bot.is_default && bot.agent_id !== 'commander';

  const prefetch = () => {
    if (selected) return;
    const shell = useShellStore.getState();
    const filterMode = shell.filterModeByBot[bot.agent_id] ?? 'all-readable-spaces';
    const filter: ThreadFilter = filterMode === 'current-space'
      ? { kind: 'current-space', spaceId: shell.spaceByBot[bot.agent_id] ?? null }
      : { kind: 'all-readable-spaces' };
    prefetchBotThread(bot.agent_id, filter);
  };

  return (
    <div
      ref={container}
      className="group relative"
      onContextMenu={event => {
        event.preventDefault();
        setOpen(true);
      }}
    >
      <div
        className={cn(
          'flex items-center rounded-[11px] pr-1 transition-colors duration-140',
          selected
            ? 'bg-[var(--bg-surface)] shadow-[var(--shadow-xs)] ring-1 ring-[var(--border-subtle)]'
            : 'hover:bg-[var(--bg-surface-hover)]',
        )}
      >
        <button
          type="button"
          onClick={() => onSelect(bot.agent_id)}
          onMouseEnter={prefetch}
          onFocus={prefetch}
          aria-current={selected ? 'page' : undefined}
          className="flex min-w-0 flex-1 items-center gap-2.5 px-2.5 py-2 text-left"
        >
          <BotAvatar
            name={bot.name}
            seed={bot.agent_id}
            color={bot.color}
            icon={bot.icon}
            size="sm"
            isDefault={bot.is_default}
            status={approvals ? 'approval' : running ? 'running' : bot.enabled ? 'online' : 'off'}
          />
          <span className="min-w-0 flex-1">
            <span className={cn(
              'block truncate text-[13px] leading-snug',
              selected ? 'font-semibold text-[var(--text-primary)]' : 'font-medium text-[var(--text-secondary)] group-hover:text-[var(--text-primary)]',
            )}>
              {bot.name}
            </span>
            {bot.description && (
              <span className="block truncate text-[11px] text-[var(--text-muted)]">
                {bot.description}
              </span>
            )}
          </span>
          {approvals > 0 && (
            <span className="flex items-center gap-1 rounded-full bg-[var(--status-warn-soft)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--status-warn)]">
              <ShieldAlert size={11} />
              {approvals}
            </span>
          )}
        </button>

        <Button
          ref={trigger}
          variant="ghost"
          size="icon"
          title={t('roster.actions', { name: bot.name })}
          aria-expanded={open}
          aria-haspopup="menu"
          onClick={() => setOpen(!open)}
          className={cn(
            'h-6 w-6 text-[var(--text-muted)] transition-opacity',
            open ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus:opacity-100',
          )}
        >
          <Ellipsis size={13} />
        </Button>
      </div>

      {open && (
        <div role="menu" aria-label={bot.name} className="popover right-1 top-full mt-1 w-44 p-1 space-y-0.5">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              setEditingBotId(bot.agent_id);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors"
          >
            <SlidersHorizontal size={13} className="text-[var(--text-muted)]" />
            <span>{t('bot_editor.edit')}</span>
          </button>
          {canHide && (
            <button
              type="button"
              role="menuitem"
              disabled={hide.isPending}
              onClick={() => hide.mutate()}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors"
            >
              <EyeOff size={13} className="text-[var(--text-muted)]" />
              <span>{t('roster.hide')}</span>
            </button>
          )}
          {hide.error && <p role="alert" className="px-2 py-1 text-xs">{hide.error.message}</p>}
        </div>
      )}
    </div>
  );
});
