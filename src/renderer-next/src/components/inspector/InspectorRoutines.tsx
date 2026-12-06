import { Clock, Play } from 'lucide-react';
import { useBackgroundCapability, useReplayRoutineMutation } from '@/api/queries';
import type { PersonalBotRoutine } from '@/api/types';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/cn';

export function InspectorRoutines({ botId, routines }: { botId: string; routines: PersonalBotRoutine[] }) {
  const { t, term } = useI18n();
  const bgQuery = useBackgroundCapability();
  const replayRoutine = useReplayRoutineMutation(botId);
  return (
    <>
      {bgQuery.data && (
        <div
          className={cn(
            'rounded-xl border p-2.5 text-[11.5px] leading-relaxed',
            bgQuery.data.scheduling || bgQuery.data.closeToTrayEnabled
              ? 'border-[var(--status-success)]/22 bg-[var(--status-success-soft)] text-[var(--status-success)]'
              : 'border-[var(--status-warn)]/22 bg-[var(--status-warn-soft)] text-[var(--status-warn)]',
          )}
        >
          {bgQuery.data.scheduling || bgQuery.data.closeToTrayEnabled
            ? t('routines.bg_ready')
            : t('routines.bg_off')}
        </div>
      )}

      {routines.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--border-default)] px-4 py-8 text-center text-[12.5px] text-[var(--text-muted)]">
          {t('inspector.empty_routines')}
        </div>
      ) : (
        routines.map((rt) => (
          <div
            key={rt.id}
            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-code)]/70 p-3.5 transition-colors hover:border-[var(--border-default)]"
          >
            <div className="flex items-start justify-between gap-2">
              <span className="text-[12.5px] font-semibold leading-snug text-[var(--text-primary)]">
                {rt.title}
              </span>
              <Badge tone={rt.enabled ? 'success' : 'neutral'}>
                {t(rt.status === 'running' ? 'thread.status_running' : rt.enabled ? 'common.enabled' : 'routines.paused')}
              </Badge>
            </div>
            {rt.schedule && (
              <div className="mt-1.5 flex items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                <Clock className="h-3 w-3" />
                <span>{term('schedule', rt.schedule)}</span>
              </div>
            )}
            {rt.missedTriggerAt && (
              <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg bg-[var(--status-warn-soft)] px-2.5 py-1.5">
                <span className="text-[11px] text-[var(--status-warn)]">{t('routines.missed')}</span>
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={replayRoutine.isPending}
                  onClick={() =>
                    replayRoutine.mutate({
                      routineId: rt.id,
                      plannedAtUtc: rt.missedTriggerAt ?? undefined,
                    })
                  }
                >
                  <Play className="h-3 w-3" />
                  {t('inspector.replay')}
                </Button>
              </div>
            )}
          </div>
        ))
      )}
    </>
  );
}
