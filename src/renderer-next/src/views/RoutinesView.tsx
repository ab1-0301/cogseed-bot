import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, ArrowUpRight, CheckCircle2, Clock, PauseCircle, Play, Plus, RefreshCw, Trash2, Zap } from 'lucide-react';
import { cogseedApi } from '@/api/client';
import { queryKeys, useAllRoutines, useBackgroundCapability, useBots } from '@/api/queries';
import { ViewHeader } from '@/components/layout/ViewHeader';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { Switch } from '@/components/ui/Switch';
import { Tooltip } from '@/components/ui/Tooltip';
import { cn } from '@/lib/cn';
import { useI18n } from '@/lib/i18n';
import { useShellStore } from '@/stores/shell-store';
import { toast } from '@/stores/toast-store';

const SCHEDULE_TYPES = ['daily', 'weekly', 'monthly', 'interval', 'cron', 'once'] as const;
type RoutineFilter = 'all' | 'active' | 'paused' | 'missed';

function formatCountdown(iso: string | null | undefined, lang: string, dueSoonLabel: string, nextIn: (time: string) => string): string | null {
  if (!iso) return null;
  const diffMs = Date.parse(iso) - Date.now();
  if (Number.isNaN(diffMs)) return null;
  if (diffMs <= 60_000) return dueSoonLabel;
  const mins = Math.round(diffMs / 60_000);
  if (mins < 60) return nextIn(lang === 'zh' ? `${mins} 分钟` : `${mins}m`);
  const hours = Math.round(mins / 60);
  if (hours < 48) return nextIn(lang === 'zh' ? `${hours} 小时` : `${hours}h`);
  const days = Math.round(hours / 24);
  return nextIn(lang === 'zh' ? `${days} 天` : `${days}d`);
}

export default function RoutinesView() {
  const { t, lang, term } = useI18n();
  const qc = useQueryClient();
  const { data: routines = [], isLoading, refetch } = useAllRoutines();
  const { data: bg } = useBackgroundCapability();
  const { data: botsRes } = useBots();
  const selectBot = useShellStore((s) => s.selectBot);

  const [filter, setFilter] = useState<RoutineFilter>('all');
  const [modalOpen, setModalOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [scheduleType, setScheduleType] = useState<string>('daily');
  const [agentId, setAgentId] = useState<string>('');

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: queryKeys.allRoutines });
    void qc.invalidateQueries({ queryKey: ['bot-routines'] });
  };

  const create = useMutation({
    mutationFn: cogseedApi.createAutoTask,
    onSuccess: () => {
      setTitle('');
      setContent('');
      setModalOpen(false);
      invalidate();
    },
  });

  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => cogseedApi.updateAutoTask(id, { enabled }),
    onSuccess: invalidate,
  });

  const triggerNow = useMutation({
    mutationFn: cogseedApi.triggerAutoTask,
    onSuccess: () => {
      toast.success(t('routines.triggered_toast'));
      invalidate();
    },
  });

  const remove = useMutation({
    mutationFn: cogseedApi.deleteAutoTask,
    onSuccess: invalidate,
  });

  const replay = useMutation({
    mutationFn: ({ id, plannedAtUtc }: { id: string; plannedAtUtc?: string }) =>
      cogseedApi.replayRoutine(id, plannedAtUtc),
    onSuccess: invalidate,
  });

  const bots = useMemo(() => botsRes?.bots ?? [], [botsRes]);
  const botMap = useMemo(() => new Map(bots.map(b => [b.agent_id, b.name])), [bots]);
  const openCreateModal = () => {
    setAgentId(bots[0]?.agent_id ?? '');
    setModalOpen(true);
  };

  const counts = useMemo(() => ({
    all: routines.length,
    active: routines.filter(r => r.enabled).length,
    paused: routines.filter(r => !r.enabled).length,
    missed: routines.filter(r => Boolean(r.missedTriggerAt)).length,
  }), [routines]);

  const visibleRoutines = useMemo(() => {
    if (filter === 'active') return routines.filter(r => r.enabled);
    if (filter === 'paused') return routines.filter(r => !r.enabled);
    if (filter === 'missed') return routines.filter(r => Boolean(r.missedTriggerAt));
    return routines;
  }, [routines, filter]);

  const navItems: Array<{ id: RoutineFilter; label: string; count: number; icon: React.ReactNode }> = [
    { id: 'all', label: t('routines.filter_all'), count: counts.all, icon: <Clock size={13.5} /> },
    { id: 'active', label: t('routines.filter_active'), count: counts.active, icon: <CheckCircle2 size={13.5} /> },
    { id: 'paused', label: t('routines.filter_paused'), count: counts.paused, icon: <PauseCircle size={13.5} /> },
    { id: 'missed', label: t('routines.filter_missed'), count: counts.missed, icon: <AlertCircle size={13.5} /> },
  ];

  return (
    <main className="flex flex-1 min-w-0 p-2 pl-1.5">
      <section className="floating-canvas flex flex-1 min-w-0 flex-col overflow-hidden">
        <ViewHeader
          actions={
            <div className="flex items-center gap-1.5">
              <Button variant="ghost" size="sm" onClick={() => void refetch()}>
                <RefreshCw className="h-3.5 w-3.5" />
                {t('common.refresh')}
              </Button>
              <Button variant="primary" size="sm" onClick={openCreateModal}>
                <Plus className="h-3.5 w-3.5" />
                {t('routines.new')}
              </Button>
            </div>
          }
        >
          <Clock className="h-4 w-4 shrink-0 text-[var(--accent)]" />
          <h1 className="truncate text-[14px] font-semibold tracking-[-0.015em]">{t('routines.title')}</h1>
        </ViewHeader>

        {/* Centered Swiss-Grid Filter & Status Subbar */}
        <div className="border-b border-[var(--border-subtle)] px-6 py-3 sm:px-10">
          <div className="mx-auto flex w-full max-w-[920px] flex-wrap items-center justify-between gap-3">
            <nav aria-label={t('routines.title')} className="flex flex-wrap items-center gap-1.5">
              {navItems.map(item => {
                const active = filter === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setFilter(item.id)}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] font-medium transition-colors',
                      active
                        ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    <span className={cn(active ? 'text-[var(--accent)]' : 'opacity-70')}>{item.icon}</span>
                    <span>{item.label}</span>
                    <span className={cn(
                      'rounded-full px-1.5 py-0.25 text-[10.5px] tabular-nums',
                      active ? 'bg-[var(--bg-surface)]/75 text-[var(--accent-text)]' : 'bg-[var(--bg-inset)] text-[var(--text-muted)]',
                    )}>
                      {item.count}
                    </span>
                  </button>
                );
              })}
            </nav>

            {bg && (
              <Badge tone={bg.scheduling || bg.closeToTrayEnabled ? 'success' : 'warn'}>
                {bg.scheduling || bg.closeToTrayEnabled ? t('routines.bg_ready') : t('routines.bg_off')}
              </Badge>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-7 sm:px-10">
          <div className="mx-auto max-w-[920px] space-y-5">
            {isLoading ? (
              <div role="status" className="py-12 text-center text-[13px] text-[var(--text-muted)]">{t('common.loading')}</div>
            ) : visibleRoutines.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[var(--border-default)] py-16 text-center space-y-3">
                <p className="text-[13px] text-[var(--text-muted)]">{t('inspector.empty_routines')}</p>
                <Button variant="secondary" size="sm" onClick={openCreateModal}>
                  <Plus size={14} />
                  {t('routines.new')}
                </Button>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3.5">
                {visibleRoutines.map((rt) => {
                  const countdown = rt.enabled
                    ? formatCountdown(rt.nextRunAt, lang, t('routines.due_soon'), (time) => t('routines.next_in', { time }))
                    : null;
                  return (
                    <article
                      key={rt.id}
                      className="flex flex-col gap-4 rounded-[15px] border border-[var(--border-subtle)] bg-[var(--bg-code)]/55 p-5 transition-colors hover:border-[var(--border-default)] hover:bg-[var(--bg-surface)] hover:shadow-[var(--shadow-xs)] sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-3">
                        <span className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full', rt.enabled ? 'bg-[var(--accent)]' : 'bg-[var(--text-faint)]')} />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={cn('text-[14px] font-semibold', rt.enabled ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]')}>
                              {rt.title}
                            </span>
                            {rt.agentId && botMap.get(rt.agentId) && (
                              <Badge tone="neutral">{botMap.get(rt.agentId)}</Badge>
                            )}
                            {countdown && <Badge tone="accent">{countdown}</Badge>}
                            {rt.missedTriggerAt && <Badge tone="warn">{t('routines.missed')}</Badge>}
                          </div>
                          <div className="mt-2 flex flex-wrap items-center gap-3.5 text-[12px] text-[var(--text-muted)]">
                            {rt.schedule && <span>{t('routines.schedule', { schedule: term('schedule', rt.schedule) })}</span>}
                            {rt.lastRunAt && (
                              <span className="tabular-nums">
                                {t('routines.last_run', { time: new Date(rt.lastRunAt).toLocaleString(lang) })}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2.5 pl-5 sm:pl-0">
                        {rt.missedTriggerAt && (
                          <Button
                            variant="secondary"
                            size="xs"
                            disabled={replay.isPending}
                            onClick={() => replay.mutate({ id: rt.id, plannedAtUtc: rt.missedTriggerAt ?? undefined })}
                          >
                            <Play className="h-3 w-3" />
                            {t('inspector.replay')}
                          </Button>
                        )}
                        <Button
                          variant="secondary"
                          size="xs"
                          disabled={triggerNow.isPending}
                          onClick={() => triggerNow.mutate(rt.id)}
                        >
                          <Zap className="h-3 w-3 text-[var(--accent)]" />
                          {t('routines.run_now')}
                        </Button>
                        <Switch
                          checked={rt.enabled}
                          disabled={toggle.isPending}
                          ariaLabel={rt.title}
                          onChange={enabled => toggle.mutate({ id: rt.id, enabled })}
                        />
                        <div className="flex items-center gap-0.5 border-l border-[var(--border-subtle)] pl-2">
                          {rt.agentId && (
                            <Tooltip label={t('routines.open_bot')}>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                aria-label={t('routines.open_bot')}
                                onClick={() => selectBot(rt.agentId!)}
                              >
                                <ArrowUpRight className="h-3.5 w-3.5" />
                              </Button>
                            </Tooltip>
                          )}
                          <Tooltip label={t('common.delete')}>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-[var(--text-muted)] hover:text-[var(--status-danger)]"
                              aria-label={t('common.delete')}
                              disabled={remove.isPending}
                              onClick={() => remove.mutate(rt.id)}
                            >
                              <Trash2 size={13.5} />
                            </Button>
                          </Tooltip>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </section>

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={t('routines.new')} description={t('routines.new_desc')}>
        <form
          className="space-y-3.5"
          onSubmit={e => {
            e.preventDefault();
            if (!title.trim() || !content.trim()) return;
            create.mutate({
              title: title.trim(),
              content: content.trim(),
              scheduleType,
              agentId: agentId || undefined,
            });
          }}
        >
          <label className="block">
            <span className="field-label">{t('routines.field_title')}</span>
            <input required value={title} onChange={e => setTitle(e.target.value)} placeholder={t('routines.title_hint')} className="field w-full" />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <span className="field-label">{t('routines.field_schedule')}</span>
              <Select
                ariaLabel={t('routines.field_schedule')}
                value={scheduleType}
                options={SCHEDULE_TYPES.map(s => ({ value: s, label: term('schedule', s) }))}
                onChange={setScheduleType}
              />
            </div>
            <div>
              <span className="field-label">{t('routines.field_bot')}</span>
              <Select
                ariaLabel={t('routines.field_bot')}
                value={agentId}
                placeholder={t('model.default')}
                options={bots.map(b => ({ value: b.agent_id, label: b.name }))}
                onChange={setAgentId}
              />
            </div>
          </div>
          <label className="block">
            <span className="field-label">{t('routines.field_prompt')}</span>
            <textarea
              required
              rows={3}
              value={content}
              onChange={e => setContent(e.target.value)}
              placeholder={t('routines.prompt_hint')}
              className="field w-full resize-none"
            />
          </label>
          {create.error && <p role="alert" className="text-xs">{create.error.message}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setModalOpen(false)}>{t('common.cancel')}</Button>
            <Button type="submit" variant="primary" disabled={!title.trim() || !content.trim() || create.isPending}>
              {t('common.create')}
            </Button>
          </div>
        </form>
      </Modal>
    </main>
  );
}
