import { useDeferredValue, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, Blocks, Bot, Eye, Plug, Plus, Search, SlidersHorizontal, Wrench } from 'lucide-react';
import { cogseedApi } from '@/api/client';
import { queryKeys, useAddBotToShelfMutation, useAgentsDirectory, useBots, useSkillsDirectory } from '@/api/queries';
import { ViewHeader } from '@/components/layout/ViewHeader';
import { BotAvatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Switch } from '@/components/ui/Switch';
import { cn } from '@/lib/cn';
import { useI18n } from '@/lib/i18n';
import { useShellStore } from '@/stores/shell-store';
import { ConnectorsTab } from './ConnectorsTab';
import { SkillEditorModal } from './SkillEditorModal';

export default function CapabilitiesView() {
  const { t, lang, term } = useI18n();
  const qc = useQueryClient();
  const tab = useShellStore((s) => s.capabilitiesTab);
  const setTab = useShellStore((s) => s.openCapabilitiesTab);
  const [query, setQuery] = useState('');
  const [editingSkill, setEditingSkill] = useState<string | null>(null);

  const { data: agents = [] } = useAgentsDirectory();
  const { data: skills = [] } = useSkillsDirectory();
  const { data: botsRes } = useBots();
  const addToShelf = useAddBotToShelfMutation();
  const selectBot = useShellStore((s) => s.selectBot);
  const setEditingBotId = useShellStore((s) => s.setEditingBotId);
  const setCreateBotModalOpen = useShellStore((s) => s.setCreateBotModalOpen);

  const toggleSkill = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => cogseedApi.setSkillEnabled(id, enabled),
    onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.skills }),
  });

  const rosterIds = useMemo(() => new Set((botsRes?.bots ?? []).map((b) => b.agent_id)), [botsRes]);
  const hiddenIds = useMemo(() => new Set(botsRes?.hiddenIds), [botsRes]);
  const deferredQuery = useDeferredValue(query);
  const q = deferredQuery.trim().toLowerCase();

  const visibleAgents = useMemo(
    () => (q ? agents.filter(a => a.name.toLowerCase().includes(q) ||
      ((lang === 'zh' ? a.description_zh : a.description_en) || a.description || '').toLowerCase().includes(q)) : agents),
    [agents, q, lang],
  );

  const visibleSkills = useMemo(
    () => (q ? skills.filter(s => s.name.toLowerCase().includes(q) || (s.description || '').toLowerCase().includes(q)) : skills),
    [skills, q],
  );

  const navItems = [
    { id: 'agents' as const, label: t('capabilities.agents'), count: agents.length, icon: <Bot size={13.5} /> },
    { id: 'skills' as const, label: t('capabilities.skills'), count: skills.length, icon: <Wrench size={13.5} /> },
    { id: 'connectors' as const, label: t('capabilities.connectors'), icon: <Plug size={13.5} /> },
  ];

  return (
    <main className="flex flex-1 min-w-0 p-2 pl-1.5">
      <section className="floating-canvas flex flex-1 min-w-0 flex-col overflow-hidden">
        <ViewHeader
          actions={
            tab === 'agents' ? (
              <Button variant="primary" size="sm" onClick={() => setCreateBotModalOpen(true)}>
                <Plus size={14} />
                {t('nav.new_bot')}
              </Button>
            ) : tab === 'skills' ? (
              <Button variant="primary" size="sm" onClick={() => setEditingSkill('new')}>
                <Plus size={14} />
                {t('skills.new_title')}
              </Button>
            ) : undefined
          }
        >
          <Blocks className="h-4 w-4 shrink-0 text-[var(--accent)]" />
          <h1 className="truncate text-[14px] font-semibold tracking-[-0.015em]">{t('capabilities.title')}</h1>
        </ViewHeader>

        {/* Centered Swiss-Grid Tabs + Inline Filter */}
        <div className="border-b border-[var(--border-subtle)] px-6 py-3 sm:px-10">
          <div className="mx-auto flex w-full max-w-[960px] flex-wrap items-center justify-between gap-3">
            <nav aria-label={t('capabilities.title')} className="flex flex-wrap items-center gap-1.5">
              {navItems.map(item => {
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setTab(item.id)}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] font-medium transition-colors',
                      active
                        ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    <span className={cn(active ? 'text-[var(--accent)]' : 'opacity-70')}>{item.icon}</span>
                    <span>{item.label}</span>
                    {typeof item.count === 'number' && (
                      <span className={cn(
                        'rounded-full px-1.5 py-0.25 text-[10.5px] tabular-nums',
                        active ? 'bg-[var(--bg-surface)]/75 text-[var(--accent-text)]' : 'bg-[var(--bg-inset)] text-[var(--text-muted)]',
                      )}>
                        {item.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>

            {tab !== 'connectors' && (
              <div className="relative w-full sm:w-64">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 z-10 -translate-y-1/2 h-3.5 w-3.5 text-[var(--text-faint)]" />
                <input
                  type="search"
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                  placeholder={t('capabilities.filter')}
                  className="field h-8 w-full pl-8"
                />
              </div>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-7 sm:px-10">
          <div className="mx-auto max-w-[960px] space-y-5">
            {tab === 'connectors' ? (
              <ConnectorsTab />
            ) : tab === 'agents' ? (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {visibleAgents.map((ag) => {
                  const inRoster = rosterIds.has(ag.agent_id);
                  const hidden = hiddenIds.has(ag.agent_id);
                  const desc = (lang === 'zh' ? ag.description_zh : ag.description_en) || ag.description;
                  const kind = ag.runtime?.kind ?? 'native';
                  const native = kind === 'native' || kind === 'in_process';
                  const eligible = ag.agent_id !== 'commander' && ag.interaction_mode !== 'management_only' && native;

                  return (
                    <article
                      key={ag.agent_id}
                      className="flex flex-col justify-between gap-4 rounded-[15px] border border-[var(--border-subtle)] bg-[var(--bg-code)]/55 p-5 transition-colors hover:border-[var(--border-default)] hover:bg-[var(--bg-surface)] hover:shadow-[var(--shadow-xs)]"
                    >
                      <div className="flex items-start gap-3">
                        <BotAvatar name={ag.name} seed={ag.agent_id} color={ag.color} icon={ag.icon} size="md" />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">{ag.name}</span>
                            <Badge>{term('source', ag.source || 'local')}</Badge>
                            {ag.runtime?.kind && ag.runtime.kind !== 'native' && ag.runtime.kind !== 'in_process' && (
                              <Badge tone="info">{ag.runtime.kind}</Badge>
                            )}
                            {hidden && <Badge tone="warn">{t('roster.hidden')}</Badge>}
                          </div>
                          {(desc || native) && (
                            <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-[var(--text-muted)]">
                              {desc || t('capabilities.native_bot')}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
                        <Button
                          variant="ghost"
                          size="xs"
                          className="text-[var(--text-muted)]"
                          title={t('bot_editor.edit')}
                          aria-label={t('bot_editor.edit')}
                          onClick={() => setEditingBotId(ag.agent_id)}
                        >
                          <SlidersHorizontal size={12.5} />
                          <span>{t('common.edit')}</span>
                        </Button>

                        {inRoster ? (
                          <Button variant="secondary" size="xs" onClick={() => selectBot(ag.agent_id)}>
                            <span>{t('capabilities.open_bot')}</span>
                            <ArrowUpRight size={13} />
                          </Button>
                        ) : hidden || eligible ? (
                          <Button
                            variant={hidden ? 'secondary' : 'primary'}
                            size="xs"
                            disabled={!botsRes || addToShelf.isPending}
                            onClick={() =>
                              addToShelf.mutate(ag.agent_id, hidden ? undefined : {
                                onSuccess: () => selectBot(ag.agent_id),
                              })
                            }
                          >
                            {hidden ? <Eye size={13} /> : <Plus size={13} />}
                            {t(hidden ? 'roster.restore' : 'capabilities.add_to_roster')}
                          </Button>
                        ) : (
                          <Badge>{t(native ? 'capabilities.management_only' : 'capabilities.non_native')}</Badge>
                        )}
                      </div>
                      {addToShelf.variables === ag.agent_id && addToShelf.error && (
                        <p role="alert" className="text-xs">{addToShelf.error.message}</p>
                      )}
                    </article>
                  );
                })}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {visibleSkills.map((sk) => (
                  <article
                    key={sk.id}
                    className="flex flex-col justify-between gap-4 rounded-[15px] border border-[var(--border-subtle)] bg-[var(--bg-code)]/55 p-5 transition-colors hover:border-[var(--border-default)] hover:bg-[var(--bg-surface)] hover:shadow-[var(--shadow-xs)]"
                  >
                    <button
                      type="button"
                      onClick={() => setEditingSkill(sk.id)}
                      className="flex items-start gap-3 text-left"
                    >
                      <span className="flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-[10px] bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Wrench size={14} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">{sk.name}</span>
                          <Badge>{term('source', sk.source || 'skill')}</Badge>
                        </div>
                        <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-[var(--text-muted)]">
                          {sk.description || t('capabilities.skill_hint')}
                        </p>
                      </div>
                    </button>
                    <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-3">
                      <Button variant="ghost" size="xs" onClick={() => setEditingSkill(sk.id)}>
                        {t('common.edit')}
                      </Button>
                      <Switch
                        checked={sk.enabled !== false}
                        ariaLabel={sk.name}
                        disabled={toggleSkill.isPending}
                        onChange={enabled => toggleSkill.mutate({ id: sk.id, enabled })}
                      />
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {editingSkill && <SkillEditorModal key={editingSkill} skillId={editingSkill} onClose={() => setEditingSkill(null)} />}
    </main>
  );
}
