import type { DraftFile, DraftHandle, ExecutionConfig } from '@/api/thread-types';
import { create } from 'zustand';
import { applyTheme, getSavedTheme, saveTheme, type ThemeMode } from '@/lib/theme';

export type AppView = 'thread' | 'knowledge' | 'routines' | 'capabilities' | 'settings';
export type InspectorTab = 'tasks' | 'rules' | 'routines' | 'artifacts' | 'history';
type CapabilitiesTab = 'agents' | 'skills' | 'connectors';
type ThreadFilterMode = 'all-readable-spaces' | 'current-space';
export type ReadingFontSize = 'sm' | 'md' | 'lg';
export type InterfaceDensity = 'comfortable' | 'compact';

export interface PreviewArtifact {
  id: string;
  title: string;
  subtitle?: string;
  kind: 'markdown' | 'code' | 'html' | 'svg' | 'mermaid' | 'table';
  language?: string;
  content: string;
  taskCid?: string;
  filePath?: string;
}

interface KnowledgeFocus {
  tab: 'knowledge' | 'library';
  id: string;
}

interface QuoteDraft {
  author: string;
  excerpt: string;
}

export const defaultPanelWidths = { sidebar: 236, inspector: 372 } as const;
export const panelWidths = { sidebar: [212, 316], inspector: [320, 560] } as const;

export interface FileDraft {
  handle?: DraftHandle;
  items: DraftFile[];
  busy?: boolean;
  error?: string;
}

const LAST_BOT_KEY = 'last_personal_bot_id';
const executionKey = 'cogseed.renderer.execution';
const defaultExecutionKey = 'cogseed.renderer.default_execution';
const fontSizeKey = 'cogseed.renderer.font_size';
const densityKey = 'cogseed.renderer.density';
const sendModKey = 'cogseed.renderer.send_mod_enter';

function savedExecution(): Record<string, ExecutionConfig | undefined> {
  try {
    return JSON.parse(localStorage.getItem(executionKey) ?? '{}');
  } catch {
    return {};
  }
}

function savedDefaultExecution(): ExecutionConfig | undefined {
  try {
    const raw = localStorage.getItem(defaultExecutionKey);
    return raw ? (JSON.parse(raw) as ExecutionConfig) : undefined;
  } catch {
    return undefined;
  }
}

function savedFontSize(): ReadingFontSize {
  const val = localStorage.getItem(fontSizeKey);
  return val === 'sm' || val === 'lg' ? val : 'md';
}

function savedDensity(): InterfaceDensity {
  return localStorage.getItem(densityKey) === 'compact' ? 'compact' : 'comfortable';
}

function savedSendModEnter(): boolean {
  return localStorage.getItem(sendModKey) === '1';
}

interface ShellState {
  executionByBot: Record<string, ExecutionConfig | undefined>;
  setExecution: (botId: string, config: ExecutionConfig | undefined) => void;
  defaultExecution: ExecutionConfig | undefined;
  setDefaultExecution: (config: ExecutionConfig | undefined) => void;
  sendWithModEnter: boolean;
  setSendWithModEnter: (enabled: boolean) => void;
  filesByScope: Record<string, FileDraft | undefined>;
  setFiles: (scope: string, files: FileDraft | undefined) => void;
  activeView: AppView;
  selectedBotId: string | null;
  spaceByBot: Record<string, string | null>;
  filterModeByBot: Record<string, ThreadFilterMode>;
  draftByScope: Record<string, string>;
  quoteByBot: Record<string, QuoteDraft | null>;
  lastSentByBot: Record<string, string>;
  composerFocusTick: number;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  zenMode: boolean;
  inspectorOpen: boolean;
  inspectorTab: InspectorTab;
  inspectorWidth: number;
  selectedTaskId: string | null;
  previewArtifact: PreviewArtifact | null;
  knowledgeFocus: KnowledgeFocus | null;
  capabilitiesTab: CapabilitiesTab;
  commandPaletteOpen: boolean;
  shortcutsOpen: boolean;
  createBotModalOpen: boolean;
  editingBotId: string | null;
  spaceModalOpen: boolean;
  theme: ThemeMode;
  dark: boolean;
  fontSize: ReadingFontSize;
  density: InterfaceDensity;

  setActiveView: (view: AppView) => void;
  selectBot: (botId: string) => void;
  setBotSpace: (botId: string, spaceId: string | null) => void;
  setBotFilterMode: (botId: string, mode: ThreadFilterMode) => void;
  setDraft: (scopeKey: string, text: string) => void;
  appendToDraft: (scopeKey: string, text: string) => void;
  setQuote: (botId: string, quote: QuoteDraft | null) => void;
  setLastSent: (botId: string, text: string) => void;
  focusComposer: () => void;
  toggleSidebar: () => void;
  setSidebarWidth: (width: number) => void;
  toggleZenMode: (on?: boolean) => void;
  toggleInspector: (open?: boolean) => void;
  setInspectorTab: (tab: InspectorTab) => void;
  setInspectorWidth: (width: number) => void;
  focusTaskInInspector: (taskId: string) => void;
  openArtifactPreview: (artifact: PreviewArtifact) => void;
  closeArtifactPreview: () => void;
  openKnowledgeItem: (tab: 'knowledge' | 'library', id: string) => void;
  clearKnowledgeFocus: () => void;
  openCapabilitiesTab: (tab: CapabilitiesTab) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
  setCreateBotModalOpen: (open: boolean) => void;
  setEditingBotId: (botId: string | null) => void;
  setSpaceModalOpen: (open: boolean) => void;
  setTheme: (mode: ThemeMode) => void;
  setFontSize: (size: ReadingFontSize) => void;
  setDensity: (density: InterfaceDensity) => void;
  resetOnAccountSwitch: () => void;
}

const initialTheme = getSavedTheme();

export function executionForBot(botId: string): ExecutionConfig | undefined {
  const { executionByBot, defaultExecution } = useShellStore.getState();
  const override = executionByBot[botId];
  if (!override) return defaultExecution;
  if (!defaultExecution) return override;
  const { model, provider } = override.model ? override : defaultExecution;
  return { model, provider, effort: override.effort ?? defaultExecution.effort };
}

export const useShellStore = create<ShellState>((set) => ({
  executionByBot: savedExecution(),
  setExecution: (id, config) => set(s => {
    const executionByBot = { ...s.executionByBot, [id]: config };
    localStorage.setItem(executionKey, JSON.stringify(executionByBot));
    return { executionByBot };
  }),
  defaultExecution: savedDefaultExecution(),
  setDefaultExecution: (defaultExecution) => {
    const config = defaultExecution?.model || defaultExecution?.effort ? defaultExecution : undefined;
    if (config) {
      localStorage.setItem(defaultExecutionKey, JSON.stringify(config));
    } else {
      localStorage.removeItem(defaultExecutionKey);
    }
    set({ defaultExecution: config });
  },
  sendWithModEnter: savedSendModEnter(),
  setSendWithModEnter: (sendWithModEnter) => {
    localStorage.setItem(sendModKey, sendWithModEnter ? '1' : '0');
    set({ sendWithModEnter });
  },
  filesByScope: {},
  setFiles: (scope, files) => set(s => ({ filesByScope: { ...s.filesByScope, [scope]: files } })),
  activeView: 'thread',
  selectedBotId: localStorage.getItem(LAST_BOT_KEY) || null,
  spaceByBot: {},
  filterModeByBot: {},
  draftByScope: {},
  quoteByBot: {},
  lastSentByBot: {},
  composerFocusTick: 0,
  sidebarCollapsed: false,
  sidebarWidth: defaultPanelWidths.sidebar,
  zenMode: false,
  inspectorOpen: false,
  inspectorTab: 'tasks',
  inspectorWidth: defaultPanelWidths.inspector,
  selectedTaskId: null,
  previewArtifact: null,
  knowledgeFocus: null,
  capabilitiesTab: 'agents',
  commandPaletteOpen: false,
  shortcutsOpen: false,
  createBotModalOpen: false,
  editingBotId: null,
  spaceModalOpen: false,
  theme: initialTheme,
  dark: applyTheme(initialTheme) === 'dark',
  fontSize: savedFontSize(),
  density: savedDensity(),

  setActiveView: (activeView) => set({ activeView }),

  selectBot: (botId) => {
    localStorage.setItem(LAST_BOT_KEY, botId);
    set({ selectedBotId: botId, activeView: 'thread', selectedTaskId: null, previewArtifact: null });
  },

  setBotSpace: (botId, spaceId) =>
    set((s) => ({
      spaceByBot: { ...s.spaceByBot, [botId]: spaceId },
    })),

  setBotFilterMode: (botId, mode) =>
    set((s) => ({
      filterModeByBot: { ...s.filterModeByBot, [botId]: mode },
    })),

  setDraft: (scopeKey, text) =>
    set((s) => ({
      draftByScope: { ...s.draftByScope, [scopeKey]: text },
    })),

  appendToDraft: (scopeKey, text) => set(s => {
    const draft = s.draftByScope[scopeKey] ?? '';
    const separator = draft && !draft.endsWith('\n') ? '\n' : '';
    return { draftByScope: { ...s.draftByScope, [scopeKey]: draft + separator + text } };
  }),

  setQuote: (botId, quote) =>
    set((s) => ({
      quoteByBot: { ...s.quoteByBot, [botId]: quote },
    })),

  setLastSent: (botId, text) =>
    set((s) => ({
      lastSentByBot: { ...s.lastSentByBot, [botId]: text },
    })),

  focusComposer: () => set((s) => ({ composerFocusTick: s.composerFocusTick + 1 })),

  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  setSidebarWidth: (width) => set({ sidebarWidth: Math.max(panelWidths.sidebar[0], Math.min(panelWidths.sidebar[1], width)) }),
  toggleZenMode: (on) => set((s) => ({ zenMode: on ?? !s.zenMode })),

  toggleInspector: (open) =>
    set((s) => ({ inspectorOpen: open ?? !s.inspectorOpen })),

  setInspectorTab: (inspectorTab) => set({ inspectorTab, inspectorOpen: true, previewArtifact: null }),
  setInspectorWidth: (width) => set({ inspectorWidth: Math.max(panelWidths.inspector[0], Math.min(panelWidths.inspector[1], width)) }),

  focusTaskInInspector: (taskId) =>
    set({ selectedTaskId: taskId, inspectorTab: 'tasks', inspectorOpen: true, previewArtifact: null }),

  openArtifactPreview: (previewArtifact) =>
    set({ previewArtifact, inspectorTab: 'artifacts', inspectorOpen: true }),

  closeArtifactPreview: () => set({ previewArtifact: null }),

  openKnowledgeItem: (tab, id) =>
    set({ activeView: 'knowledge', knowledgeFocus: { tab, id } }),

  clearKnowledgeFocus: () => set({ knowledgeFocus: null }),

  openCapabilitiesTab: (capabilitiesTab) =>
    set({ activeView: 'capabilities', capabilitiesTab }),

  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
  setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
  setCreateBotModalOpen: (createBotModalOpen) => set({ createBotModalOpen }),
  setEditingBotId: (editingBotId) => set({ editingBotId }),
  setSpaceModalOpen: (spaceModalOpen) => set({ spaceModalOpen }),

  setTheme: (mode) => {
    saveTheme(mode);
    set({ theme: mode, dark: applyTheme(mode) === 'dark' });
  },

  setFontSize: (fontSize) => {
    localStorage.setItem(fontSizeKey, fontSize);
    set({ fontSize });
  },

  setDensity: (density) => {
    localStorage.setItem(densityKey, density);
    set({ density });
  },

  resetOnAccountSwitch: () => {
    localStorage.removeItem(LAST_BOT_KEY);
    localStorage.removeItem(executionKey);
    localStorage.removeItem(defaultExecutionKey);
    set({
      selectedBotId: null,
      spaceByBot: {},
      filterModeByBot: {},
      draftByScope: {},
      quoteByBot: {},
      lastSentByBot: {},
      composerFocusTick: 0,
      filesByScope: {},
      executionByBot: {},
      defaultExecution: undefined,
      selectedTaskId: null,
      previewArtifact: null,
      editingBotId: null,
      knowledgeFocus: null,
      commandPaletteOpen: false,
      shortcutsOpen: false,
      createBotModalOpen: false,
      spaceModalOpen: false,
    });
  },
}));
