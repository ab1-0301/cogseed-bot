import { useMemo } from 'react';
import { VirtualTimeline } from './VirtualTimeline';
import { TimelineContent, type HistoryRow, type TimelineRow } from './TimelineRow';
import { useDashboardWatch } from '@/lib/dashboard-watch';
import { AlertCircle, ArrowUpRight, BookOpen, Clock, FileText, Folder, Layers, RefreshCw } from 'lucide-react';
import type { PersonalBotSummary, ThreadFilter } from '@/api/types';
import { useSpaces, useThreadPage, useThreadTasks } from '@/api/queries';
import { useI18n } from '@/lib/i18n';
import { useApprovalStore } from '@/stores/approval-store';
import { useShellStore } from '@/stores/shell-store';
import { useStreamStore } from '@/stores/stream-store';
import { BotAvatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';

const STARTERS = [
  { idx: 1, icon: FileText },
  { idx: 2, icon: Layers },
  { idx: 3, icon: BookOpen },
  { idx: 4, icon: Clock },
] as const;

function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function formatDayLabel(ms: number, lang: string, todayLabel: string, yesterdayLabel: string): string {
  const now = new Date();
  const target = new Date(ms);
  if (dayKey(ms) === dayKey(now.getTime())) return todayLabel;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (dayKey(ms) === dayKey(yesterday.getTime())) return yesterdayLabel;
  return target.toLocaleDateString(lang === 'zh' ? 'zh-CN' : 'en-US', {
    month: 'short',
    day: 'numeric',
    ...(target.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
}

export function ThreadTimeline({ bot }: { bot: PersonalBotSummary }) {
  const { t, lang } = useI18n();
  useDashboardWatch(bot.agent_id);

  const spaceId = useShellStore((s) => s.spaceByBot[bot.agent_id] ?? null);
  const filterMode = useShellStore((s) => s.filterModeByBot[bot.agent_id] ?? 'all-readable-spaces');
  const setBotFilterMode = useShellStore((s) => s.setBotFilterMode);
  const setDraft = useShellStore((s) => s.setDraft);
  const focusComposer = useShellStore((s) => s.focusComposer);
  const scopeKey = JSON.stringify([bot.agent_id, spaceId]);

  const filter: ThreadFilter = useMemo(
    () =>
      filterMode === 'current-space'
        ? { kind: 'current-space', spaceId }
        : { kind: 'all-readable-spaces' },
    [filterMode, spaceId],
  );

  const { data: spaces = [] } = useSpaces();
  const spaceNameMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const sp of spaces) m.set(sp.space_id, sp.name);
    return m;
  }, [spaces]);

  const pageQuery = useThreadPage(bot.agent_id, filter);
  const tasksQuery = useThreadTasks(bot.agent_id, filter);
  const activeTurn = useStreamStore((s) => s.activeByBot[bot.agent_id]);
  const approvals = useApprovalStore((s) => s.items);

  const relevantApprovals = useMemo(
    () => approvals.filter((a) => !a.botId || a.botId === bot.agent_id),
    [approvals, bot.agent_id],
  );

  const historyRows = useMemo<TimelineRow[]>(() => {
    const history: HistoryRow[] = [];

    for (const item of pageQuery.data?.pages.flatMap(page => page.items).reverse() ?? []) {
      history.push({
        id: `msg-${item.key}`,
        at: item.timestamp ? Date.parse(item.timestamp) || 0 : 0,
        kind: 'message',
        item,
      });
    }

    for (const task of tasksQuery.data ?? []) {
      if (task.parentTaskId) continue;
      history.push({
        id: `task-${task.id}`,
        at: task.updatedAt ? Date.parse(task.updatedAt) || 0 : 0,
        kind: 'task',
        task,
      });
    }

    history.sort((a, b) => a.at - b.at);

    // Insert clean date dividers only when dates span multiple days or real timestamps exist
    const merged: TimelineRow[] = [];
    const todayLabel = t('date.today');
    const yesterdayLabel = t('date.yesterday');
    let lastDay = '';
    for (const entry of history) {
      if (entry.at > 86_400_000) {
        const key = dayKey(entry.at);
        if (key !== lastDay) {
          lastDay = key;
          merged.push({
            id: `day-${key}`,
            kind: 'date-divider',
            label: formatDayLabel(entry.at, lang, todayLabel, yesterdayLabel),
          });
        }
      }
      merged.push(entry);
    }
    return merged;
  }, [pageQuery.data, tasksQuery.data, lang, t]);

  const rows = useMemo<TimelineRow[]>(() => {
    const showLive = activeTurn && (filter.kind === 'all-readable-spaces' || activeTurn.input.spaceId === filter.spaceId);
    if (!showLive && relevantApprovals.length === 0) return historyRows;

    const merged = historyRows.slice();
    if (showLive) {
      merged.push({
        id: `live-u-${activeTurn.requestId}`,
        startedAt: activeTurn.startedAt,
        kind: 'live-user',
        text: activeTurn.input.content,
        files: activeTurn.input.draftAttachments?.selected.map(file => file.name),
        spaceId: activeTurn.input.spaceId,
      });
      merged.push({
        id: `live-a-${activeTurn.requestId}`,
        kind: 'live-assistant',
        text: activeTurn.assistantText,
        thinking: activeTurn.thinkingText,
        steps: activeTurn.steps,
        error: activeTurn.error,
      });
    }

    for (const ap of relevantApprovals) {
      merged.push({
        id: `approval-${ap.id}`,
        kind: 'approval',
        approval: ap,
      });
    }

    return merged;
  }, [historyRows, activeTurn, relevantApprovals, filter]);

  if (pageQuery.isLoading && rows.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center text-[13px] text-[var(--text-muted)]">
        {t('thread.loading')}
      </div>
    );
  }

  if (pageQuery.isError && rows.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <AlertCircle className="h-6 w-6 text-[var(--status-danger)]" />
        <p className="text-[13px] text-[var(--text-secondary)]">
          {pageQuery.error.message}
        </p>
        <Button variant="secondary" size="sm" onClick={() => void pageQuery.refetch()}>
          <RefreshCw className="h-3.5 w-3.5" />
          {t('common.refresh')}
        </Button>
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <div className="relative flex flex-1 flex-col items-center justify-center overflow-y-auto px-6 py-10">
        <div className="welcome-halo pointer-events-none absolute top-1/2 left-1/2 h-56 w-80 -translate-x-1/2 -translate-y-2/3 rounded-full blur-2xl" />

        <div className="relative flex w-full max-w-[560px] flex-col items-center text-center">
          <div className="mb-4 rounded-[18px] bg-[var(--bg-surface)] p-1 ring-1 ring-[var(--border-subtle)] shadow-[var(--shadow-sm)]">
            <BotAvatar
              name={bot.name}
              seed={bot.agent_id}
              color={bot.color}
              icon={bot.icon}
              isDefault={bot.is_default}
              size="lg"
            />
          </div>

          <h2 className="text-[20px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]">
            {t('thread.empty_title', { name: bot.name })}
          </h2>
          <p className="mt-1.5 max-w-md text-[13px] leading-relaxed text-[var(--text-muted)]">
            {bot.description || t('thread.empty_desc')}
          </p>

          {filterMode === 'current-space' && (
            <div className="mt-4">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setBotFilterMode(bot.agent_id, 'all-readable-spaces')}
              >
                <Folder className="h-3.5 w-3.5" />
                {t('thread.all_spaces')}
              </Button>
            </div>
          )}

          <div className="mt-7 grid w-full grid-cols-1 gap-2.5 sm:grid-cols-2">
            {STARTERS.map(({ idx, icon: Icon }) => {
              const title = t(`thread.starter_${idx}_title`);
              const desc = t(`thread.starter_${idx}_desc`);
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => {
                    setDraft(scopeKey, title);
                    focusComposer();
                  }}
                  className="group flex flex-col items-start rounded-[13px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3.5 text-left shadow-[var(--shadow-xs)] transition-colors duration-140 ease-out hover:border-[var(--accent)]/45 hover:bg-[var(--bg-code)]"
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent-text)] transition-colors">
                      <Icon size={13.5} className="shrink-0 text-[var(--accent)] opacity-80" />
                      <span>{title}</span>
                    </span>
                    <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-faint)] opacity-0 transition-opacity group-hover:opacity-100 group-hover:text-[var(--accent)]" />
                  </div>
                  <span className="mt-1.5 text-[11.5px] leading-relaxed text-[var(--text-muted)] text-pretty">
                    {desc}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  return <VirtualTimeline key={JSON.stringify([bot.agent_id, filter])} rows={rows}
    hasOlder={pageQuery.hasNextPage} loading={pageQuery.isFetchingNextPage}
    error={pageQuery.isFetchNextPageError ? pageQuery.error.message : undefined}
    loadOlder={() => void pageQuery.fetchNextPage({ cancelRefetch: false })}
    refresh={() => void pageQuery.refetch()}
    renderRow={row => <TimelineContent row={row} bot={bot} spaceNameMap={spaceNameMap} />} />;
}
