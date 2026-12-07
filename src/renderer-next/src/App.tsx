import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { AlertTriangle, Plus } from 'lucide-react';
import { ipcOnPush } from '@/api/client';
import { queryClient, resetAccountQueries, useAppEnv, useBots } from '@/api/queries';
import { I18nProvider, useI18n } from '@/lib/i18n';
import { applyTheme, subscribeSystemTheme } from '@/lib/theme';
import { subscribeApprovalPushEvents, useApprovalStore } from '@/stores/approval-store';
import { useShellStore, type AppView } from '@/stores/shell-store';
import { subscribeTurnControl, useStreamStore } from '@/stores/stream-store';
import { toast, useToastStore } from '@/stores/toast-store';
import { IconRail } from '@/components/layout/IconRail';
import { BotRosterSidebar } from '@/components/layout/BotRosterSidebar';
import { CommandPalette } from '@/components/layout/CommandPalette';
import { ShortcutsModal } from '@/components/layout/ShortcutsModal';
import { ViewHeader } from '@/components/layout/ViewHeader';
import { Composer } from '@/components/thread/Composer';
import { ThreadHeader } from '@/components/thread/ThreadHeader';
import { ThreadTimeline } from '@/components/thread/ThreadTimeline';
import { resolveBotTint } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { SelectionActionPill } from '@/components/ui/SelectionActionPill';
import { ToastViewport } from '@/components/ui/ToastViewport';
import { CreateBotModal } from '@/views/CreateBotModal';
import { BotEditorModal } from '@/views/BotEditorModal';
import { SpaceManagerModal } from '@/views/SpaceManagerModal';

const loadInspector = () => import('@/components/inspector/InspectorPanel').then(m => ({ default: m.InspectorPanel }));
const loadKnowledge = () => import('@/views/KnowledgeView');
const loadRoutines = () => import('@/views/RoutinesView');
const loadCapabilities = () => import('@/views/CapabilitiesView');
const loadSettings = () => import('@/views/SettingsView');

const InspectorPanel = React.lazy(loadInspector);
const KnowledgeView = React.lazy(loadKnowledge);
const RoutinesView = React.lazy(loadRoutines);
const CapabilitiesView = React.lazy(loadCapabilities);
const SettingsView = React.lazy(loadSettings);

function preloadView(view: AppView) {
  if (view === 'knowledge') void loadKnowledge();
  else if (view === 'routines') void loadRoutines();
  else if (view === 'capabilities') void loadCapabilities();
  else if (view === 'settings') void loadSettings();
}

function WorkspaceShell() {
  const { t } = useI18n();
  const { data: botsRes } = useBots();
  const { data: env } = useAppEnv();

  const activeView = useShellStore((s) => s.activeView);
  const selectedBotId = useShellStore((s) => s.selectedBotId);
  const selectBot = useShellStore((s) => s.selectBot);
  const sidebarCollapsed = useShellStore((s) => s.sidebarCollapsed);
  const zenMode = useShellStore((s) => s.zenMode);
  const inspectorOpen = useShellStore((s) => s.inspectorOpen);
  const setCreateBotModalOpen = useShellStore((s) => s.setCreateBotModalOpen);
  const theme = useShellStore((s) => s.theme);
  const fontSize = useShellStore((s) => s.fontSize);
  const density = useShellStore((s) => s.density);

  const bots = useMemo(() => botsRes?.bots ?? [], [botsRes]);
  const botsRef = useRef(bots);
  botsRef.current = bots;

  useEffect(() => {
    if (activeView !== 'thread' || !bots.length) return;
    const exists = selectedBotId && bots.some((b) => b.agent_id === selectedBotId);
    if (!exists && bots[0]) {
      selectBot(bots[0].agent_id);
    }
  }, [activeView, bots, selectedBotId, selectBot]);

  useEffect(() => {
    if (theme !== 'system') return;
    const sync = () => {
      if (useShellStore.getState().theme === 'system') useShellStore.setState({ dark: applyTheme('system') === 'dark' });
    };
    sync();
    return subscribeSystemTheme(sync);
  }, [theme]);

  // Warm inspector & secondary view chunks on idle so first open has zero loading flash
  useEffect(() => {
    const warm = () => {
      void loadInspector();
      preloadView('knowledge');
      preloadView('routines');
      preloadView('capabilities');
      preloadView('settings');
    };
    if (window.requestIdleCallback) {
      const id = window.requestIdleCallback(warm, { timeout: 2000 });
      return () => window.cancelIdleCallback(id);
    }
    const timer = setTimeout(warm, 1200);
    return () => clearTimeout(timer);
  }, []);

  // Native macOS window-inactive dimming on shell chrome
  useEffect(() => {
    const onBlur = () => document.documentElement.classList.add('window-inactive');
    const onFocus = () => document.documentElement.classList.remove('window-inactive');
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  useEffect(() => {
    return subscribeTurnControl(() => toast.info(t('thread.recovered')));
  }, [t]);

  useEffect(subscribeApprovalPushEvents, []);

  // Global keyboard shortcuts & layered Escape dismissal (registered once)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || (!mod && e.key !== 'Escape')) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"], .popover')) return;
      const shell = useShellStore.getState();

      if (e.key === 'Escape') {
        if (shell.previewArtifact) {
          e.preventDefault();
          shell.closeArtifactPreview();
        } else if (shell.inspectorOpen && shell.activeView === 'thread') {
          e.preventDefault();
          shell.toggleInspector(false);
        } else if (shell.zenMode) {
          e.preventDefault();
          shell.toggleZenMode(false);
        }
        return;
      }

      const key = e.key.toLowerCase();
      if (key === 'k' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        shell.setCommandPaletteOpen(true);
      } else if (key === '/' && !e.altKey) {
        e.preventDefault();
        shell.setShortcutsOpen(true);
      } else if (e.shiftKey && key === 'n') {
        e.preventDefault();
        shell.setCreateBotModalOpen(true);
      } else if (e.shiftKey && key === 'l') {
        e.preventDefault();
        shell.setTheme(shell.dark ? 'light' : 'dark');
      } else if (e.shiftKey && key === 'f') {
        e.preventDefault();
        shell.toggleZenMode();
      } else if (key === 'b' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        shell.toggleSidebar();
      } else if (key === 'i' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        shell.toggleInspector();
      } else if (key === '.') {
        const curBot = shell.selectedBotId;
        if (curBot && useStreamStore.getState().activeByBot[curBot]) {
          e.preventDefault();
          void useStreamStore.getState().stopBotTurn(curBot);
        }
      } else if (!e.shiftKey && !e.altKey && /^[1-9]$/.test(key)) {
        const target = botsRef.current[Number(key) - 1];
        if (target) {
          e.preventDefault();
          shell.selectBot(target.agent_id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const activeBot = useMemo(
    () => bots.find((b) => b.agent_id === selectedBotId) ?? bots[0] ?? null,
    [bots, selectedBotId],
  );

  const botTint = activeView === 'thread' ? resolveBotTint(activeBot?.color) : 'jade';

  return (
    <div
      data-bot-tint={botTint}
      data-font-size={fontSize}
      data-density={density}
      className="app-shell flex h-screen w-screen flex-col overflow-hidden text-[var(--text-primary)]"
    >
      {env?.mainSourceStale && (
        <div className="flex items-center justify-between gap-3 border-b border-[var(--status-warn)]/25 bg-[var(--status-warn-soft)] px-4 py-1.5 text-[12px] text-[var(--status-warn)]">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>{t('app.restart_notice')}</span>
          </div>
          <Button
            variant="secondary"
            size="xs"
            onClick={() => void window.cogseed?.relaunch()}
          >
            {t('app.restart')}
          </Button>
        </div>
      )}

      <div className="flex flex-1 min-h-0 overflow-hidden">
        {!zenMode && <IconRail onPrefetch={preloadView} />}

        {activeView === 'thread' ? (
          <>
            <BotRosterSidebar />
            <main className={zenMode ? 'relative flex flex-1 min-w-0 gap-2 overflow-hidden p-2' : 'relative flex flex-1 min-w-0 gap-2 overflow-hidden p-2 pl-1.5'}>
              {activeBot ? (
                <>
                  <section className="floating-canvas flex flex-1 min-w-0 flex-col overflow-hidden">
                    <ThreadHeader key={activeBot.agent_id} bot={activeBot} />
                    <ThreadTimeline bot={activeBot} />
                    <Composer bot={activeBot} />
                  </section>
                  {inspectorOpen && (
                    <Suspense fallback={null}>
                      <InspectorPanel key={activeBot.agent_id} bot={activeBot} />
                    </Suspense>
                  )}
                </>
              ) : (
                <section className="floating-canvas flex flex-1 flex-col overflow-hidden">
                  {sidebarCollapsed && <ViewHeader><h1 className="font-semibold">{t('nav.bots')}</h1></ViewHeader>}
                  <div className="relative flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
                    <div className="welcome-halo pointer-events-none absolute h-56 w-72 rounded-full blur-2xl" />
                    <h2 className="relative text-[17px] font-semibold tracking-tight">{t('roster.empty')}</h2>
                    <p className="relative max-w-sm text-[13px] text-[var(--text-muted)]">{t('roster.empty_hint')}</p>
                    <Button variant="primary" size="md" className="relative mt-1" onClick={() => setCreateBotModalOpen(true)}>
                      <Plus className="h-4 w-4" />
                      {t('nav.new_bot')}
                    </Button>
                  </div>
                </section>
              )}
            </main>
          </>
        ) : (
          <Suspense
            fallback={
              <main className="flex flex-1 min-w-0 p-2 pl-1.5">
                <div className="floating-canvas flex flex-1 items-center justify-center text-[13px] text-[var(--text-muted)]">
                  {t('common.loading')}
                </div>
              </main>
            }
          >
            {activeView === 'knowledge' && <KnowledgeView />}
            {activeView === 'routines' && <RoutinesView />}
            {activeView === 'capabilities' && <CapabilitiesView />}
            {activeView === 'settings' && <SettingsView />}
          </Suspense>
        )}
      </div>

      <CommandPalette />
      <ShortcutsModal />
      <CreateBotModal />
      <BotEditorModal />
      <SpaceManagerModal />
      <SelectionActionPill />
      <ToastViewport />
    </div>
  );
}

export function App() {
  const [accountVersion, setAccountVersion] = useState(0);
  useEffect(() => {
    const reset = () => {
      useStreamStore.getState().clearAll();
      useApprovalStore.getState().clearAll();
      useShellStore.getState().resetOnAccountSwitch();
      useToastStore.getState().clearAll();
      resetAccountQueries();
      setAccountVersion(version => version + 1);
    };
    const offState = ipcOnPush('hub-account:state-changed', event => {
      if (event.reason === 'signed_out' || event.reason === 'account_deleted') reset();
    });
    const offLogin = ipcOnPush('hub-account:login-result', event => {
      if (event.result === 'success') reset();
    });
    return () => { offState(); offLogin(); };
  }, []);
  return (
    <QueryClientProvider client={queryClient}>
      <I18nProvider>
        <WorkspaceShell key={accountVersion} />
      </I18nProvider>
    </QueryClientProvider>
  );
}
