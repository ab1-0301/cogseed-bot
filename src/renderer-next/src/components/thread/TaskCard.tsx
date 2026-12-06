import { useState } from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  GitBranch,
  Loader2,
  XCircle,
} from 'lucide-react';
import type { PersonalBotThreadTaskItem } from '@/api/types';
import { useI18n } from '@/lib/i18n';
import { useShellStore } from '@/stores/shell-store';
import { cn } from '@/lib/cn';

function statusDot(status: string): string {
  if (status === 'completed' || status === 'delivered') return 'bg-[var(--status-success)]';
  if (status === 'failed' || status === 'cancelled') return 'bg-[var(--status-danger)]';
  if (status === 'waiting_user' || status === 'recoverable') return 'bg-[var(--status-warn)]';
  if (status === 'running' || status === 'queued') return 'bg-[var(--accent)] animate-pulse';
  return 'bg-[var(--text-faint)]';
}

export function TaskCard({
  task,
  spaceName,
}: {
  task: PersonalBotThreadTaskItem;
  spaceName?: string;
}) {
  const { t, term } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const focusTaskInInspector = useShellStore((s) => s.focusTaskInInspector);
  const totalSteps = task.steps?.length ?? 0;
  const doneSteps = task.steps?.filter(s => s.status === 'completed').length ?? 0;

  return (
    <div className="rounded-[12px] border border-[var(--accent)]/22 bg-[var(--accent-soft)]/55 transition-colors hover:border-[var(--accent)]/38">
      <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
        >
          <span className={cn('h-2 w-2 shrink-0 rounded-full', statusDot(task.status))} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                {task.title}
              </span>
              {(totalSteps > 0 || task.delegation) && (
                expanded
                  ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              )}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
              <span>{term('status', task.presentedState || task.status)}</span>
              {totalSteps > 0 && (
                <>
                  <span className="text-[var(--text-faint)]">·</span>
                  <span className="tabular-nums">{t('task.steps', { done: doneSteps, total: totalSteps })}</span>
                </>
              )}
              {task.artifacts && task.artifacts.length > 0 && (
                <>
                  <span className="text-[var(--text-faint)]">·</span>
                  <span className="inline-flex items-center gap-1">
                    <FileText className="h-3 w-3" />
                    <span>{t(task.artifacts.length === 1 ? 'task.one_artifact' : 'task.artifacts', { n: task.artifacts.length })}</span>
                  </span>
                </>
              )}
              {task.routineRun && (
                <>
                  <span className="text-[var(--text-faint)]">·</span>
                  <span className="inline-flex items-center gap-1 text-[var(--status-info)]">
                    <Clock className="h-3 w-3" />
                    <span>{t('task.routine')}</span>
                  </span>
                </>
              )}
              {spaceName && (
                <>
                  <span className="hidden text-[var(--text-faint)] md:inline">·</span>
                  <span className="hidden md:inline">{spaceName}</span>
                </>
              )}
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => focusTaskInInspector(task.id)}
          className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-semibold text-[var(--accent-text)] hover:bg-[var(--accent-soft)] transition-colors"
        >
          <span>{t('task.view_evidence')}</span>
          <ArrowUpRight className="h-3.5 w-3.5" />
        </button>
      </div>

      {expanded && (totalSteps > 0 || task.delegation) && (
        <div className="border-t border-[var(--accent)]/15 px-4 py-2.5 pl-8 space-y-2">
          {task.delegation && (
            <div className="inline-flex items-center gap-1.5 rounded-md bg-[var(--bg-surface)] px-2 py-0.5 text-[11.5px] text-[var(--accent-text)] border border-[var(--border-subtle)]">
              <GitBranch className="h-3 w-3" />
              {t('task.delegation', { peer: task.delegation.peerId, state: term('status', task.delegation.state) })}
            </div>
          )}
          {task.steps && task.steps.length > 0 && (
            <ul className="space-y-1.5">
              {task.steps.map((step) => (
                <li key={step.id} className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
                  {step.status === 'completed' ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />
                  ) : step.status === 'failed' ? (
                    <XCircle className="h-3.5 w-3.5 shrink-0 text-[var(--status-danger)]" />
                  ) : (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
                  )}
                  <span className="truncate">{step.title}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
