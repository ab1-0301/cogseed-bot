import { useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronRight, FileSearch, GitBranch } from 'lucide-react';
import type { DelegationPeer, PersonalBotThreadTaskItem } from '@/api/types';
import { Badge } from '@/components/ui/Badge';
import { useI18n } from '@/lib/i18n';
import { useShellStore } from '@/stores/shell-store';
import { cn } from '@/lib/cn';
import { TaskEvidence } from './TaskEvidence';
import { DelegationForm } from './DelegationForm';

export function InspectorTask({ botId, task, peers }: { botId: string; task: PersonalBotThreadTaskItem; peers: DelegationPeer[] }) {
  const { t, term } = useI18n();
  const focused = useShellStore(s => s.selectedTaskId === task.id);
  const [expanded, setExpanded] = useState(false);
  const open = focused || expanded;

  return (
    <article
      className={cn(
        'rounded-xl border bg-[var(--bg-code)]/70 p-3.5 text-xs transition-all',
        focused ? 'border-[var(--accent)]/55 bg-[var(--bg-surface)] ring-1 ring-[var(--accent-ring)]' : 'border-[var(--border-subtle)] hover:border-[var(--border-default)]',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-[13px] font-semibold leading-snug text-[var(--text-primary)]">{task.title}</h3>
        <Badge tone={task.status === 'completed' ? 'success' : task.status === 'failed' ? 'danger' : 'accent'}>
          {term('status', task.presentedState || task.status)}
        </Badge>
      </div>

      {!!task.steps?.length && (
        <ul className="mt-2.5 space-y-1.5 text-[12px] text-[var(--text-secondary)]">
          {task.steps.map(step => (
            <li key={step.id} className="flex items-center gap-2">
              <CheckCircle2
                size={13}
                className={step.status === 'completed' ? 'shrink-0 text-[var(--status-success)]' : 'shrink-0 text-[var(--text-faint)]'}
              />
              <span className="truncate">{step.title}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-3 border-t border-[var(--border-subtle)] pt-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            if (focused) useShellStore.setState({ selectedTaskId: null });
            setExpanded(!open);
          }}
          className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors"
        >
          <span className="inline-flex items-center gap-1.5">
            <FileSearch size={13} className="text-[var(--accent)]" />
            <span>{t('evidence.title')}</span>
          </span>
          {open ? <ChevronDown size={13} className="text-[var(--text-muted)]" /> : <ChevronRight size={13} className="text-[var(--text-muted)]" />}
        </button>

        {open && (
          <div className="mt-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-inset)]/60 p-3">
            <TaskEvidence botId={botId} task={task} />
          </div>
        )}
      </div>

      {task.delegation && (
        <div className="mt-2 flex items-center gap-1.5 rounded-lg bg-[var(--accent-soft)] px-2.5 py-1.5 text-[11.5px] text-[var(--accent-text)]">
          <GitBranch size={12} />
          <span>P3394 · {task.delegation.peerId} · {term('status', task.delegation.state)}</span>
        </div>
      )}

      {peers.length > 0 && !task.delegation && <DelegationForm botId={botId} task={task} peers={peers} />}
    </article>
  );
}
