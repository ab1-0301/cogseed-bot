import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Blocks,
  BookOpen,
  Clock,
  CornerDownLeft,
  FileText,
  Folder,
  Maximize2,
  Moon,
  PanelLeft,
  PanelRight,
  Plus,
  Search,
  Send,
  Settings,
  Sun,
  Wrench,
} from 'lucide-react';
import {
  useAllRoutines,
  useBots,
  useKnowledge,
  useLibraryFiles,
  useSkillsDirectory,
  useSpaces,
} from '@/api/queries';
import { StreamingMarkdown } from '@/components/markdown/StreamingMarkdown';
import { Badge } from '@/components/ui/Badge';
import { BotAvatar } from '@/components/ui/Avatar';
import { cn } from '@/lib/cn';
import { useI18n } from '@/lib/i18n';
import { shortcut } from '@/lib/shortcut';
import { resolveTheme } from '@/lib/theme';
import { useShellStore } from '@/stores/shell-store';
import { useStreamStore } from '@/stores/stream-store';

interface PalettePreview {
  badge?: string;
  title: string;
  subtitle?: string;
  markdown?: string;
  meta?: string;
  hero?: React.ReactNode;
}

interface PaletteAction {
  id: string;
  group: string;
  label: string;
  hint?: string;
  kbd?: string;
  icon: React.ReactNode;
  preview: PalettePreview;
  run: () => void;
}

export function CommandPalette() {
  const open = useShellStore((s) => s.commandPaletteOpen);
  if (!open) return null;
  return <CommandPaletteDialog />;
}

function CommandPaletteDialog() {
  const { t, term } = useI18n();
  const setOpen = useShellStore((s) => s.setCommandPaletteOpen);
  const selectBot = useShellStore((s) => s.selectBot);
  const selectedBotId = useShellStore((s) => s.selectedBotId);
  const setBotSpace = useShellStore((s) => s.setBotSpace);
  const setActiveView = useShellStore((s) => s.setActiveView);
  const openKnowledgeItem = useShellStore((s) => s.openKnowledgeItem);
  const openCapabilitiesTab = useShellStore((s) => s.openCapabilitiesTab);
  const setCreateBotModalOpen = useShellStore((s) => s.setCreateBotModalOpen);
  const toggleSidebar = useShellStore((s) => s.toggleSidebar);
  const toggleInspector = useShellStore((s) => s.toggleInspector);
  const toggleZenMode = useShellStore((s) => s.toggleZenMode);
  const zenMode = useShellStore((s) => s.zenMode);
  const dark = resolveTheme(useShellStore((s) => s.theme)) === 'dark';
  const setTheme = useShellStore((s) => s.setTheme);

  const { data: botsRes } = useBots();
  const { data: spaces = [] } = useSpaces();
  const { data: knowledge = [] } = useKnowledge();
  const { data: libraryFiles = [] } = useLibraryFiles();
  const { data: routines = [] } = useAllRoutines();
  const { data: skills = [] } = useSkillsDirectory();

  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const activeItemRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const bots = useMemo(() => botsRes?.bots ?? [], [botsRes]);
  const targetBot = useMemo(
    () => bots.find((b) => b.agent_id === selectedBotId) ?? bots[0] ?? null,
    [bots, selectedBotId],
  );

  const actions = useMemo<PaletteAction[]>(() => {
    const raw = deferredQuery.trim();
    const list: PaletteAction[] = [];

    // Direct Quick Dispatch mode: "> prompt..."
    if (raw.startsWith('>') && targetBot) {
      const prompt = raw.slice(1).trim();
      if (prompt) {
        const spaceId = useShellStore.getState().spaceByBot[targetBot.agent_id] ?? null;
        const executionConfig = useShellStore.getState().executionByBot[targetBot.agent_id];
        list.push({
          id: 'quick:dispatch',
          group: t('cmdk.group_quick'),
          label: t('cmdk.quick_ask', { name: targetBot.name }),
          hint: prompt,
          kbd: '↵',
          icon: <Send className="h-4 w-4 text-[var(--accent)]" />,
          preview: {
            badge: t('cmdk.group_quick'),
            title: t('cmdk.quick_ask', { name: targetBot.name }),
            subtitle: t('cmdk.quick_ask_hint'),
            markdown: prompt,
            hero: <BotAvatar name={targetBot.name} seed={targetBot.agent_id} color={targetBot.color} icon={targetBot.icon} size="lg" />,
          },
          run: () => {
            selectBot(targetBot.agent_id);
            void useStreamStore.getState().sendMessage({
              botId: targetBot.agent_id,
              spaceId,
              content: prompt,
              executionConfig,
            });
          },
        });
      }
      return list;
    }

    const q = raw.toLowerCase();

    bots.forEach((bot, idx) => {
      list.push({
        id: `bot:${bot.agent_id}`,
        group: t('nav.bots'),
        label: bot.name || bot.agent_id,
        hint: bot.description,
        kbd: idx < 9 ? shortcut(String(idx + 1)) : undefined,
        icon: <BotAvatar name={bot.name} seed={bot.agent_id} color={bot.color} icon={bot.icon} size="sm" />,
        preview: {
          badge: bot.enabled ? t('common.enabled') : t('thread.status_disabled'),
          title: bot.name || bot.agent_id,
          subtitle: bot.description || bot.agent_id,
          meta: idx < 9 ? shortcut(String(idx + 1)) : undefined,
          hero: <BotAvatar name={bot.name} seed={bot.agent_id} color={bot.color} icon={bot.icon} size="lg" />,
        },
        run: () => selectBot(bot.agent_id),
      });
    });

    if (selectedBotId) {
      list.push({
        id: 'space:default',
        group: t('thread.space_scope'),
        label: t('thread.default_space'),
        icon: <Folder className="h-4 w-4 text-[var(--text-muted)]" />,
        preview: {
          badge: t('thread.space_scope'),
          title: t('thread.default_space'),
          subtitle: t('thread.all_spaces'),
        },
        run: () => setBotSpace(selectedBotId, null),
      });
      for (const sp of spaces) {
        list.push({
          id: `space:${sp.space_id}`,
          group: t('thread.space_scope'),
          label: sp.name,
          hint: sp.description,
          icon: <Folder className="h-4 w-4 text-[var(--accent)]" />,
          preview: {
            badge: t('thread.space_scope'),
            title: sp.name,
            subtitle: sp.description || sp.path || sp.space_id,
          },
          run: () => setBotSpace(selectedBotId, sp.space_id),
        });
      }
    }

    // Cross-domain Knowledge & Library search
    const knowledgeSlice = q ? knowledge : knowledge.slice(0, 3);
    for (const item of knowledgeSlice) {
      const plain = item.body.replace(/[#*`>|_-]+/g, ' ').replace(/\s+/g, ' ').trim();
      list.push({
        id: `kn:${item.id}`,
        group: t('cmdk.group_knowledge'),
        label: item.title,
        hint: plain.slice(0, 90),
        icon: <BookOpen className="h-4 w-4 text-[var(--accent)]" />,
        preview: {
          badge: t(`knowledge.kind_${item.kind}`),
          title: item.title,
          markdown: item.body.slice(0, 600),
        },
        run: () => openKnowledgeItem('knowledge', item.id),
      });
    }

    if (q) {
      for (const file of libraryFiles) {
        list.push({
          id: `lib:${file.id}`,
          group: t('cmdk.group_library'),
          label: file.name,
          hint: file.path,
          icon: <FileText className="h-4 w-4 text-[var(--text-muted)]" />,
          preview: {
            badge: t('cmdk.group_library'),
            title: file.name,
            subtitle: file.path,
            markdown: file.excerpt?.slice(0, 500),
          },
          run: () => openKnowledgeItem('library', file.id),
        });
      }

      for (const rt of routines) {
        list.push({
          id: `rt:${rt.id}`,
          group: t('cmdk.group_routines'),
          label: rt.title,
          hint: rt.schedule ? term('schedule', rt.schedule) : undefined,
          icon: <Clock className="h-4 w-4 text-[var(--accent)]" />,
          preview: {
            badge: t(rt.enabled ? 'common.enabled' : 'routines.paused'),
            title: rt.title,
            subtitle: rt.schedule ? t('routines.schedule', { schedule: term('schedule', rt.schedule) }) : undefined,
          },
          run: () => setActiveView('routines'),
        });
      }

      for (const sk of skills) {
        list.push({
          id: `sk:${sk.id}`,
          group: t('cmdk.group_skills'),
          label: sk.name,
          hint: sk.description,
          icon: <Wrench className="h-4 w-4 text-[var(--text-muted)]" />,
          preview: {
            badge: term('source', sk.source || 'skill'),
            title: sk.name,
            subtitle: sk.description || t('capabilities.skill_hint'),
          },
          run: () => openCapabilitiesTab('skills'),
        });
      }
    }

    list.push(
      {
        id: 'action:new-bot',
        group: t('cmdk.actions'),
        label: t('nav.new_bot'),
        kbd: shortcut('⇧N'),
        icon: <Plus className="h-4 w-4 text-[var(--accent)]" />,
        preview: {
          badge: t('cmdk.actions'),
          title: t('nav.new_bot'),
          subtitle: t('create_bot.intro'),
          meta: shortcut('⇧N'),
        },
        run: () => setCreateBotModalOpen(true),
      },
      {
        id: 'action:zen-mode',
        group: t('cmdk.actions'),
        label: t(zenMode ? 'zen.exit' : 'zen.enter'),
        kbd: shortcut('⇧F'),
        icon: <Maximize2 className="h-4 w-4 text-[var(--accent)]" />,
        preview: {
          badge: t('cmdk.actions'),
          title: t(zenMode ? 'zen.exit' : 'zen.enter'),
          subtitle: t('shortcuts.zen'),
          meta: shortcut('⇧F'),
        },
        run: () => toggleZenMode(),
      },
      {
        id: 'action:toggle-sidebar',
        group: t('cmdk.actions'),
        label: t('roster.collapse'),
        kbd: shortcut('B'),
        icon: <PanelLeft className="h-4 w-4 text-[var(--text-muted)]" />,
        preview: {
          badge: t('cmdk.actions'),
          title: t('roster.collapse'),
          subtitle: t('shortcuts.sidebar'),
          meta: shortcut('B'),
        },
        run: () => toggleSidebar(),
      },
      {
        id: 'action:toggle-inspector',
        group: t('cmdk.actions'),
        label: t('thread.toggle_inspector'),
        kbd: shortcut('I'),
        icon: <PanelRight className="h-4 w-4 text-[var(--text-muted)]" />,
        preview: {
          badge: t('cmdk.actions'),
          title: t('thread.toggle_inspector'),
          subtitle: t('shortcuts.inspector'),
          meta: shortcut('I'),
        },
        run: () => toggleInspector(),
      },
      {
        id: 'action:knowledge',
        group: t('cmdk.navigation'),
        label: t('nav.knowledge'),
        icon: <BookOpen className="h-4 w-4 text-[var(--text-muted)]" />,
        preview: { badge: t('cmdk.navigation'), title: t('nav.knowledge') },
        run: () => setActiveView('knowledge'),
      },
      {
        id: 'action:routines',
        group: t('cmdk.navigation'),
        label: t('nav.routines'),
        icon: <Clock className="h-4 w-4 text-[var(--text-muted)]" />,
        preview: { badge: t('cmdk.navigation'), title: t('nav.routines') },
        run: () => setActiveView('routines'),
      },
      {
        id: 'action:capabilities',
        group: t('cmdk.navigation'),
        label: t('nav.capabilities'),
        icon: <Blocks className="h-4 w-4 text-[var(--text-muted)]" />,
        preview: { badge: t('cmdk.navigation'), title: t('nav.capabilities') },
        run: () => setActiveView('capabilities'),
      },
      {
        id: 'action:settings',
        group: t('cmdk.navigation'),
        label: t('nav.settings'),
        icon: <Settings className="h-4 w-4 text-[var(--text-muted)]" />,
        preview: { badge: t('cmdk.navigation'), title: t('nav.settings') },
        run: () => setActiveView('settings'),
      },
      {
        id: 'action:theme',
        group: t('cmdk.preferences'),
        label: t(dark ? 'cmdk.switch_light' : 'cmdk.switch_dark'),
        kbd: shortcut('⇧L'),
        icon: dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />,
        preview: {
          badge: t('cmdk.preferences'),
          title: t(dark ? 'cmdk.switch_light' : 'cmdk.switch_dark'),
          meta: shortcut('⇧L'),
        },
        run: () => setTheme(dark ? 'light' : 'dark'),
      },
    );

    if (!q) return list;
    return list.filter(
      (a) =>
        a.label.toLowerCase().includes(q) ||
        (a.hint || '').toLowerCase().includes(q) ||
        (a.preview.markdown || '').toLowerCase().includes(q) ||
        a.group.toLowerCase().includes(q),
    );
  }, [
    bots,
    targetBot,
    spaces,
    knowledge,
    libraryFiles,
    routines,
    skills,
    selectedBotId,
    deferredQuery,
    dark,
    zenMode,
    t,
    term,
    selectBot,
    setBotSpace,
    setActiveView,
    openKnowledgeItem,
    openCapabilitiesTab,
    setCreateBotModalOpen,
    toggleSidebar,
    toggleInspector,
    toggleZenMode,
    setTheme,
  ]);

  const safeIndex = actions.length ? Math.min(activeIndex, actions.length - 1) : 0;
  const activeAction = actions[safeIndex];

  useEffect(() => {
    activeItemRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [safeIndex, deferredQuery]);

  const grouped = useMemo(() => {
    const map = new Map<string, Array<{ action: PaletteAction; flatIndex: number }>>();
    actions.forEach((action, flatIndex) => {
      const bucket = map.get(action.group) ?? [];
      bucket.push({ action, flatIndex });
      map.set(action.group, bucket);
    });
    return Array.from(map.entries());
  }, [actions]);

  const execute = (action: PaletteAction | undefined) => {
    if (!action) return;
    setOpen(false);
    action.run();
  };

  return (
    <div
      className="fixed inset-0 z-[var(--z-overlay)] flex items-start justify-center bg-black/40 backdrop-blur-[4px] pt-[11vh] px-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div className="animate-appear w-full max-w-[760px] overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--bg-elevated)]/96 shadow-[var(--shadow-lg)] backdrop-blur-xl">
        <div className="flex items-center gap-2.5 border-b border-[var(--border-subtle)] px-4 py-3.5">
          <Search className="h-4 w-4 shrink-0 text-[var(--accent)]" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setOpen(false);
              } else if (e.key === 'ArrowDown' && actions.length > 0) {
                e.preventDefault();
                setActiveIndex((i) => Math.min(actions.length - 1, i + 1));
              } else if (e.key === 'ArrowUp' && actions.length > 0) {
                e.preventDefault();
                setActiveIndex((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && actions.length > 0) {
                e.preventDefault();
                execute(actions[safeIndex]);
              }
            }}
            placeholder={t('cmdk.placeholder_v2')}
            className="w-full bg-transparent text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-faint)] focus:outline-none"
          />
          <kbd className="shrink-0 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
            {t('cmdk.escape')}
          </kbd>
        </div>

        <div className="flex h-[348px] min-h-0 divide-x divide-[var(--border-subtle)]">
          {/* Left: Unified Search Results */}
          <div className="w-full overflow-y-auto p-2 space-y-2.5 sm:w-[370px] sm:shrink-0">
            {actions.length === 0 ? (
              <div className="py-16 text-center text-[13px] text-[var(--text-muted)]">
                {t('cmdk.empty')}
              </div>
            ) : (
              grouped.map(([group, entries]) => (
                <div key={group} className="space-y-0.5">
                  <div className="px-2.5 pt-1 pb-1 text-[10.5px] font-semibold tracking-wider text-[var(--text-faint)]">
                    {group}
                  </div>
                  {entries.map(({ action, flatIndex }) => (
                    <button
                      key={action.id}
                      ref={flatIndex === safeIndex ? activeItemRef : undefined}
                      type="button"
                      onMouseEnter={() => setActiveIndex(flatIndex)}
                      onClick={() => execute(action)}
                      className={cn(
                        'flex w-full items-center gap-3 rounded-[10px] px-2.5 py-2 text-left transition-colors',
                        flatIndex === safeIndex
                          ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                          : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]',
                      )}
                    >
                      <span className="shrink-0">{action.icon}</span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13px] font-medium">{action.label}</div>
                        {action.hint && (
                          <div className="truncate text-[11.5px] text-[var(--text-muted)]">
                            {action.hint}
                          </div>
                        )}
                      </div>
                      {action.kbd && (
                        <kbd className="shrink-0 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                          {action.kbd}
                        </kbd>
                      )}
                    </button>
                  ))}
                </div>
              ))
            )}
          </div>

          {/* Right: Live Optical Preview Pane */}
          <div className="hidden min-w-0 flex-1 flex-col justify-between overflow-hidden bg-[var(--bg-code)]/45 p-5 sm:flex">
            {activeAction ? (
              <>
                <div className="min-h-0 flex-1 overflow-y-auto space-y-3">
                  <div className="flex items-start gap-3">
                    {activeAction.preview.hero && <div className="shrink-0">{activeAction.preview.hero}</div>}
                    <div className="min-w-0 flex-1 space-y-1">
                      {activeAction.preview.badge && (
                        <Badge tone="accent">{activeAction.preview.badge}</Badge>
                      )}
                      <h3 className="text-[15px] font-semibold leading-snug tracking-tight text-[var(--text-primary)]">
                        {activeAction.preview.title}
                      </h3>
                      {activeAction.preview.subtitle && (
                        <p className="text-[12.5px] leading-relaxed text-[var(--text-muted)]">
                          {activeAction.preview.subtitle}
                        </p>
                      )}
                    </div>
                  </div>

                  {activeAction.preview.markdown && (
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 text-[12.5px] shadow-[var(--shadow-xs)]">
                      <StreamingMarkdown content={activeAction.preview.markdown} />
                    </div>
                  )}
                </div>

                <div className="mt-3 flex items-center justify-between border-t border-[var(--border-subtle)] pt-2.5 text-[11px] text-[var(--text-faint)]">
                  <span className="inline-flex items-center gap-1.5">
                    <CornerDownLeft size={11} />
                    <span>{t('cmdk.preview_hint')}</span>
                  </span>
                  {activeAction.preview.meta && (
                    <kbd className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                      {activeAction.preview.meta}
                    </kbd>
                  )}
                </div>
              </>
            ) : (
              <div className="flex flex-1 items-center justify-center text-[12.5px] text-[var(--text-faint)]">
                {t('cmdk.empty')}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
