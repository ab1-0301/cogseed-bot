import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  addBotToShelf, listBots, readThreadSearch, readThreadTasks, rememberAssistant,
  type Bot, type SearchResult, type ThreadFilter, type ThreadItem, type ThreadTask,
} from './api/directory';
import { listSpaces, type SpaceItem } from './api/spaces';
import { listBotWorkspaces, readBotCollaborators } from './api/botWorkspaces';
import { listAgents, type AgentSummary } from './api/agents';
import { loadEduSeedBot } from './api/eduseedBot';
import { EDUSEED_PACKAGE } from '../../shared/eduseed-bot-contract';
import { Avatar, brandAvatar, useAvatarCatalog } from './components/Avatar';
import { APP_RAIL_ITEMS, type AppRailItem } from './legacy';
import { LegacyIcon } from './components/LegacyIcon';
import { ConnectionsCatalog } from './components/ConnectionsCatalog';
import { ContactsPage } from './components/ContactsPage';
import { KnowledgeBasePage } from './components/KnowledgeBasePage';
import { AutoTasksPage, type RoutineExecutionReceipt } from './components/AutoTasksPage';
import { clearPendingContactQuestions } from './components/ContactConversationWorkspace';
import { ActionApprovalHost } from './components/ActionApprovalHost';
import { Composer, clearComposerPending } from './components/Composer';
import { TaskContinuation, clearTaskContinuations } from './components/TaskContinuation';
import { TaskCheckpoints } from './components/TaskCheckpoints';
import { TaskForm, clearTaskFormPending } from './components/TaskForm';
import { RunCenter } from './components/RunCenter';
import { WorkspaceSpaces } from './components/WorkspaceSpaces';
import { RecallKstar } from './components/RecallKstar';
import { BotMessageCognition } from './components/BotMessageCognition';
import type { CognitionDestination } from './api/cognitionOntology';
import { BotAccountMenu } from './components/BotAccountMenu';
import { BotSettings } from './components/BotSettings';
import { BotWorkspaceDialog } from './components/BotWorkspaceDialog';
import { BotConversationDetails, type AssistantDetailTab, type AssistantHistoryRecord } from './components/BotConversationDetails';
import { BotDetailAction } from './components/BotDetailArtifacts';
import { BotLogin } from './components/BotLogin';
import { BotCreator } from './components/BotCreator';
import { AssistantDelete } from './components/AssistantDelete';
import { threadMessageText, useBotTimeline } from './components/useBotTimeline';
import { EduSeedBot } from './components/EduSeedBot';
import { accountSettings, onboardingSettings } from './api/desktopSettings';
import { useI18n } from './i18n';
import '../../renderer/modules/ui-status.js';

const { uiBadge } = window as typeof window & {
  uiBadge(options: { label: string; attrs: Record<string, string> }): string;
};

type LoadState = 'idle' | 'loading' | 'ready' | 'error';
type TaskCard = ThreadTask & { childForms?: ThreadTask[] };
type ThreadPanel = 'search' | 'tasks';
type WorkspaceAction = { kind: 'space'; assistant: Bot } | { kind: 'team'; assistant: Bot; space: SpaceItem };
type WorkspaceDirectory = { assistantId: string; state: LoadState; spaces: SpaceItem[]; error?: string };
type Collaborators = Awaited<ReturnType<typeof readBotCollaborators>>;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function taskRequestTime(task: ThreadTask): number {
  const created = Date.parse(task.createdAt ?? '');
  return Number.isFinite(created) ? created : Date.parse(task.updatedAt) || 0;
}

function taskNeedsAttention(task: TaskCard): boolean {
  return Boolean(task.waitingFor || task.blockedBy || task.childForms?.some(child => child.waitingFor))
    || ['running', 'waiting_user', 'recoverable'].includes(task.status)
    || ['needs-verification', 'waiting-collaborator'].includes(task.presentedState);
}

function messageRole(message: Record<string, unknown>): 'user' | 'assistant' | 'system' {
  const role = message.role ?? message.from ?? message.author;
  if (role === 'user') return 'user';
  if (role === 'system') return 'system';
  return 'assistant';
}

function messageId(item: ThreadItem): string {
  const message = item.kind === 'message' ? item.message : {};
  return item.origin.messageId
    || (typeof message.id === 'string' ? message.id : '')
    || item.key;
}

function Workbench({ lang, t, accountGeneration, resumeEducationPlugin, onEducationSignIn }: ReturnType<typeof useI18n> & {
  accountGeneration: { current: number };
  resumeEducationPlugin: boolean;
  onEducationSignIn: () => Promise<void>;
}) {
  const [view, setView] = useState(resumeEducationPlugin ? 'connections' : 'task');
  const [cognitionDestination, setCognitionDestination] = useState<CognitionDestination>();
  const [knowledgeBaseVisited, setKnowledgeBaseVisited] = useState(false);
  const [detailDestination, setDetailDestination] = useState<string | undefined>(resumeEducationPlugin ? EDUSEED_PACKAGE : undefined);
  const settingsReturnView = useRef('task');
  const [narrowDirectory, setNarrowDirectory] = useState(!resumeEducationPlugin);
  const [actors, setActors] = useState<AgentSummary[]>([]);
  const [actorsState, setActorsState] = useState<LoadState>('loading');
  const [threadPanel, setThreadPanel] = useState<ThreadPanel | null>(null);
  const [detailTab, setDetailTab] = useState<AssistantDetailTab>('tasks');
  const catalogLoaded = useAvatarCatalog();
  const assistantSearch = useRef<HTMLInputElement>(null);
  const threadHeading = useRef<HTMLHeadingElement>(null);
  const threadPanelHeading = useRef<HTMLHeadingElement>(null);
  const panelOrigin = useRef<HTMLButtonElement>(null);
  const workspace = useRef<HTMLElement>(null);
  const [bots, setBots] = useState<Bot[]>([]);
  const [botsState, setBotsState] = useState<LoadState>('idle');
  const [botsError, setBotsError] = useState('');
  const [educationId, setEducationId] = useState<string>();
  const [educationAssistantIds, setEducationAssistantIds] = useState<string[]>([]);
  const [educationReady, setEducationReady] = useState(false);
  const [lastAssistantId, setLastAssistantId] = useState<string>();
  const startupPending = useRef(!resumeEducationPlugin);
  const directoryRequest = useRef(0);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [spaceValue, setSpaceValue] = useState('all');
  const [spaces, setSpaces] = useState<SpaceItem[]>([]);
  const [directory, setDirectory] = useState<WorkspaceDirectory>();
  const [workspaceAction, setWorkspaceAction] = useState<WorkspaceAction | null>(null);
  const [collaborators, setCollaborators] = useState<{ key: string; rows: Collaborators }>();
  const [teamRevision, setTeamRevision] = useState(0);
  const workspaceSelections = useRef(new Map<string, string>());
  const workspaceRequest = useRef(0);
  const activeAssistant = useRef<string | null>(null);
  const [historyRecord, setHistoryRecord] = useState<AssistantHistoryRecord>();
  const visibleConversations = useRef(new Set<string>());
  const acceptedConversations = useRef(new Set<string>());
  const [searchQuery, setSearchQuery] = useState('');
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searchTotal, setSearchTotal] = useState(0);
  const [searchState, setSearchState] = useState<LoadState>('idle');
  const [searchError, setSearchError] = useState('');
  const [tasks, setTasks] = useState<TaskCard[]>([]);
  const [tasksState, setTasksState] = useState<LoadState>('idle');
  const [tasksError, setTasksError] = useState('');
  const [routineExecutionReceipts, setRoutineExecutionReceipts] = useState(() => new Map<string, RoutineExecutionReceipt>());
  const searchRequest = useRef(0);
  const tasksRequest = useRef(0);
  const composing = useRef(false);

  useLayoutEffect(() => { workspace.current?.scrollTo(0, 0); }, [view]);

  const labelFor = useCallback((item: AppRailItem) => t(item.labelKey, item.fallback), [t]);
  const selectedDirectory = directory?.assistantId === selectedId ? directory : undefined;
  const assistantSpaces = selectedDirectory?.spaces ?? [];
  const selectedSpace = assistantSpaces.find(space => space.space_id === spaceValue);
  const hasNamedScope = spaceValue !== 'all' && spaceValue !== 'default';
  const canReadScope = !hasNamedScope || (selectedDirectory?.state === 'ready' && Boolean(selectedSpace));
  const collaboratorKey = selectedId && selectedSpace ? JSON.stringify([selectedId, selectedSpace.space_id, teamRevision]) : '';
  const activeCollaborators = collaborators?.key === collaboratorKey ? collaborators.rows : [];

  const loadAssistantSpaces = useCallback(async (assistantId: string) => {
    const request = ++workspaceRequest.current;
    const account = accountGeneration.current;
    const current = () => request === workspaceRequest.current && account === accountGeneration.current;
    setDirectory(previous => ({
      assistantId, state: 'loading', spaces: previous?.assistantId === assistantId ? previous.spaces : [],
    }));
    try {
      const spaces = await listBotWorkspaces(assistantId);
      if (current()) setDirectory({ assistantId, spaces, state: 'ready' });
    } catch (error) {
      if (current()) setDirectory({ assistantId, spaces: [], state: 'error', error: errorText(error) });
      throw error;
    }
  }, [accountGeneration]);

  useEffect(() => {
    if (!selectedId) return;
    void loadAssistantSpaces(selectedId).catch(() => {});
    return () => { workspaceRequest.current += 1; };
  }, [selectedId, loadAssistantSpaces]);

  useEffect(() => {
    if (!collaboratorKey || !selectedId || !selectedSpace || !canReadScope) return;
    let current = true;
    const account = accountGeneration.current;
    void readBotCollaborators(selectedId, selectedSpace.space_id).then(rows => {
      if (current && account === accountGeneration.current) setCollaborators({ key: collaboratorKey, rows });
    }, () => {});
    return () => { current = false; };
  }, [accountGeneration, canReadScope, collaboratorKey, selectedId, selectedSpace]);

  const loadDirectory = useCallback(async (background = false) => {
    const request = ++directoryRequest.current;
    const account = accountGeneration.current;
    const current = () => request === directoryRequest.current && account === accountGeneration.current;
    if (!background) setBotsState('loading');
    setBotsError('');
    try {
      const result = await listBots();
      if (!current()) return;
      setBots(result.bots.filter((bot) => !result.hidden.has(bot.agent_id)));
      setLastAssistantId(result.lastAssistantId);
      setBotsState('ready');
    } catch (error) {
      if (!current() || background) return;
      setBots([]);
      setBotsError(errorText(error));
      setBotsState('error');
    }
  }, [accountGeneration]);

  const loadSpaces = useCallback(async () => {
    try {
      setSpaces(await listSpaces());
    } catch {
      setSpaces([]);
    }
  }, []);

  useEffect(() => { void loadDirectory(); }, [loadDirectory]);
  useEffect(() => { void loadSpaces(); }, [loadSpaces]);
  useEffect(() => {
    const account = accountGeneration.current;
    let generation = 0;
    const load = async () => {
      const request = ++generation;
      try {
        const { bot, assistantIds } = await loadEduSeedBot();
        if (account !== accountGeneration.current || request !== generation) return;
        setEducationId(bot && bot.state !== 'recycled' && bot.state !== 'creating' ? bot.id : undefined);
        setEducationAssistantIds(assistantIds ?? []);
      } catch {
        // An unavailable education integration must not hide ordinary assistants.
      } finally {
        if (account === accountGeneration.current && request === generation) setEducationReady(true);
      }
    };
    void load();
    const off = window.cogseed?.onPushEvent?.('packages:eduseed-bot-changed', () => {
      void load();
      void loadDirectory(true);
    });
    return () => { generation++; off?.(); };
  }, [accountGeneration, loadDirectory]);

  const loadActors = useCallback(async () => {
    const currentAccount = accountGeneration.current;
    setActorsState('loading');
    try {
      const result = await listAgents();
      if (currentAccount !== accountGeneration.current) return;
      setActors(result);
      setActorsState('ready');
    } catch {
      if (currentAccount === accountGeneration.current) setActorsState('error');
    }
  }, [accountGeneration]);
  useEffect(() => { void loadActors(); }, [loadActors]);

  const filter = useMemo<ThreadFilter>(() => (
    spaceValue === 'all'
      ? { kind: 'all-readable-spaces' }
      : { kind: 'current-space', spaceId: spaceValue === 'default' ? null : spaceValue }
  ), [spaceValue]);
  const sourceId = historyRecord?.conversation_id;

  const { history, view: timeline, messages, rememberPosition, newMessages, loadEarlier, reset: resetTimeline,
    refresh: refreshTimeline, jumpToLatest } = useBotTimeline(selectedId, filter, sourceId,
    view === 'task' && canReadScope, accountGeneration);
  const items = useMemo(() => [...messages].reverse(), [messages]);

  const loadTasks = useCallback(async (assistantId: string, nextFilter: ThreadFilter) => {
    const request = ++tasksRequest.current;
    setTasksState('loading');
    setTasksError('');
    try {
      const result = await readThreadTasks(assistantId, nextFilter);
      if (request !== tasksRequest.current) return;
      // Parent tasks are the timeline rows; child tasks are represented by
      // their parent, matching the classic projection's read behavior.
      const byId = new Map<string, ThreadTask>();
      for (const task of result.items) {
        if (task.parentTaskId) continue;
        const key = task.routineRun ? JSON.stringify([task.routineRun.routineId, task.routineRun.runKey]) : task.id;
        const existing = byId.get(key);
        if (!existing || Date.parse(task.updatedAt) >= Date.parse(existing.updatedAt)) byId.set(key, task);
      }
      const childForms = new Map<string, ThreadTask[]>();
      for (const task of result.items) {
        if (!task.parentTaskId) continue;
        const siblings = childForms.get(task.parentTaskId) ?? [];
        siblings.push(task);
        childForms.set(task.parentTaskId, siblings);
      }
      setTasks([...byId.values()].map(task => ({ ...task, childForms: childForms.get(task.id) }))
        .sort((a, b) => taskRequestTime(b) - taskRequestTime(a)
          || (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0) || a.id.localeCompare(b.id)));
      setTasksState('ready');
    } catch (error) {
      if (request !== tasksRequest.current) return;
      setTasks([]);
      setTasksError(errorText(error));
      setTasksState('error');
    }
  }, []);

  const refreshAfterComposer = useCallback((cid?: string) => {
    if (!selectedId) return;
    if (cid) acceptedConversations.current.add(cid);
    refreshTimeline(Boolean(cid));
    void loadTasks(selectedId, filter);
  }, [filter, loadTasks, refreshTimeline, selectedId]);

  useLayoutEffect(() => {
    const visible = new Set(items.map(item => item.origin.conversationId));
    visibleConversations.current = visible;
    for (const cid of visible) acceptedConversations.current.delete(cid);
  }, [items]);

  useLayoutEffect(() => {
    if (view !== 'task' || !selectedId || !canReadScope) return;
    const account = accountGeneration.current;
    let queued: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = window.cogseed?.onPushEvent?.('conversations:updated', event => {
      const cid = event.cid;
      if (account !== accountGeneration.current || typeof cid !== 'string' || event.from === 'user'
        || !(visibleConversations.current.has(cid) || acceptedConversations.current.has(cid))) return;
      if (queued) return;
      queued = setTimeout(() => {
        queued = undefined;
        if (account === accountGeneration.current) refreshAfterComposer();
      }, 120);
    });
    return () => {
      clearTimeout(queued);
      unsubscribe?.();
      acceptedConversations.current.clear();
      visibleConversations.current.clear();
    };
  }, [accountGeneration, canReadScope, refreshAfterComposer, selectedId, view]);

  const clearSearch = useCallback(() => {
    searchRequest.current += 1;
    setSearchQuery('');
    setSubmittedQuery('');
    setSearchResults([]);
    setSearchTotal(0);
    setSearchError('');
    setSearchState('idle');
  }, []);

  const runSearch = useCallback(async (queryText: string) => {
    const query = queryText.trim();
    if (!selectedId || !query || !canReadScope) {
      clearSearch();
      return;
    }
    const request = ++searchRequest.current;
    const spaceId = spaceValue === 'all' ? undefined : spaceValue === 'default' ? null : spaceValue;
    setSubmittedQuery(query);
    setSearchState('loading');
    setSearchError('');
    setSearchResults([]);
    setSearchTotal(0);
    try {
      const result = await readThreadSearch(selectedId, query, spaceId);
      if (request !== searchRequest.current) return;
      setSearchResults(result.results);
      setSearchTotal(result.total);
      setSearchState('ready');
    } catch (error) {
      if (request !== searchRequest.current) return;
      setSearchResults([]);
      setSearchTotal(0);
      setSearchError(errorText(error));
      setSearchState('error');
    }
  }, [clearSearch, selectedId, spaceValue, canReadScope]);

  const submitSearch = useCallback((event: FormEvent) => {
    event.preventDefault();
    if (composing.current) return;
    void runSearch(searchQuery);
  }, [runSearch, searchQuery]);

  useLayoutEffect(() => {
    // Scope/view changes invalidate both in-flight searches and task reads.
    searchRequest.current += 1;
    tasksRequest.current += 1;
    setSearchResults([]);
    setSearchTotal(0);
    setSearchError('');
    setSearchState('idle');
    setSubmittedQuery('');
    setTasks([]);
    setTasksError('');
    setTasksState('idle');
  }, [selectedId, filter, view]);

  useEffect(() => {
    if (view !== 'task' || !selectedId || !canReadScope) return;
    void loadTasks(selectedId, filter);
  }, [view, selectedId, filter, loadTasks, canReadScope]);

  useEffect(() => {
    if (!selectedId || !bots.length) return;
    if (!bots.some((bot) => bot.agent_id === selectedId)) setSelectedId(null);
  }, [bots, selectedId]);

  useEffect(() => {
    if (selectedDirectory?.state !== 'ready' || !hasNamedScope || selectedSpace || !selectedId) return;
    workspaceSelections.current.delete(selectedId);
    setSpaceValue('all');
  }, [selectedDirectory, hasNamedScope, selectedSpace, selectedId]);

  const filteredBots = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    if (!needle) return bots;
    return bots.filter((bot) => `${bot.name}\n${bot.description}\n${bot.agent_id}`.toLocaleLowerCase().includes(needle));
  }, [bots, query]);

  const selectedBot = bots.find((bot) => bot.agent_id === selectedId) ?? null;
  const canRecycleSelected = selectedBot?.source === 'custom' && !educationAssistantIds.includes(selectedBot.agent_id);
  const actorsById = useMemo(() => new Map([...actors, ...bots].map(actor => [actor.agent_id, actor])), [actors, bots]);

  function openAssistant(id: string) {
    if (id === educationId) {
      openEducation(id);
      return;
    }
    startupPending.current = false;
    void rememberAssistant(id).catch(() => {});
    setHistoryRecord(undefined);
    if (id !== selectedId) {
      setDetailDestination(undefined);
      if (view !== 'task' || threadPanel !== 'tasks' || detailTab !== 'routines') {
        setThreadPanel(window.matchMedia('(min-width: 1100px)').matches ? 'tasks' : null);
        setDetailTab('tasks');
      }
      setSpaceValue(workspaceSelections.current.get(id) ?? 'all');
    }
    activeAssistant.current = id;
    setView('task');
    setSelectedId(id);
    setNarrowDirectory(false);
    if (window.matchMedia('(max-width: 700px)').matches) requestAnimationFrame(() => threadHeading.current?.focus());
  }

  function openEducation(id: string) {
    startupPending.current = false;
    void rememberAssistant(id).catch(() => {});
    setEducationId(id);
    setEducationAssistantIds(ids => ids.includes(id) ? ids : [...ids, id]);
    setSelectedId(id);
    setHistoryRecord(undefined);
    setQuery('');
    openModule('eduseed', id);
    void loadDirectory(true);
  }

  useEffect(() => {
    if (!startupPending.current || botsState !== 'ready' || !educationReady) return;
    startupPending.current = false;
    const initial = bots.find(bot => bot.agent_id === lastAssistantId && bot.enabled) ?? bots[0];
    if (initial) openAssistant(initial.agent_id);
  }, [bots, botsState, educationReady, lastAssistantId, openAssistant]);

  function onEducationRemoved(id: string) {
    if (selectedId === id) setSelectedId(null);
    if (educationId === id) setEducationId(undefined);
    setEducationAssistantIds(ids => ids.filter(item => item !== id));
    setView('task');
    setDetailDestination(undefined);
    setNarrowDirectory(true);
    void loadDirectory(true);
  }

  function onAssistantRemoved(id: string) {
    directoryRequest.current += 1;
    workspaceSelections.current.delete(id);
    setBots(rows => rows.filter(row => row.agent_id !== id));
    setActors(rows => rows.filter(row => row.agent_id !== id));
    setTeamRevision(revision => revision + 1);
    if (activeAssistant.current === id) {
      activeAssistant.current = null;
      setSelectedId(null);
      setHistoryRecord(undefined);
      setDirectory(undefined);
      setWorkspaceAction(null);
      setThreadPanel(null);
      setNarrowDirectory(true);
      setSpaceValue('all');
      requestAnimationFrame(() => assistantSearch.current?.focus());
    }
    void loadDirectory(true);
    void loadActors();
  }

  function showCreatedBot(bot: Bot, open: boolean) {
    directoryRequest.current += 1;
    setBots(rows => rows.some(row => row.agent_id === bot.agent_id)
      ? rows.map(row => row.agent_id === bot.agent_id ? bot : row) : [...rows, bot]);
    setBotsState('ready');
    setBotsError('');
    void loadDirectory(true);
    void loadActors();
    if (open) {
      setQuery('');
      openAssistant(bot.agent_id);
    }
  }

  async function startWorkspaceTask(assistantId: string, spaceId: string) {
    const account = accountGeneration.current;
    const sameAccount = () => account === accountGeneration.current;
    if (educationAssistantIds.includes(assistantId)) throw new Error(t('rendererNext.workspaces.unavailable'));
    const scope = await listBotWorkspaces(assistantId);
    if (!sameAccount()) return;
    if (!scope.some(space => space.space_id === spaceId)) throw new Error(t('rendererNext.workspaces.unavailable'));
    if (!bots.some(bot => bot.agent_id === assistantId)) {
      const bot = await addBotToShelf(assistantId);
      if (!sameAccount()) return;
      showCreatedBot(bot, false);
    }
    openAssistant(assistantId);
    setThreadPanel(null);
    workspaceSelections.current.set(assistantId, spaceId);
    setDirectory({ assistantId, state: 'ready', spaces: scope });
    setSpaceValue(spaceId);
  }

  function selectWorkspace(value: string) {
    setHistoryRecord(undefined);
    if (value !== spaceValue && detailTab !== 'routines') setDetailTab('tasks');
    if (selectedId) workspaceSelections.current.set(selectedId, value);
    setSpaceValue(value);
  }

  async function updateWorkspace(spaceId: string) {
    const owner = workspaceAction?.assistant.agent_id;
    if (!owner) return;
    const account = accountGeneration.current;
    await Promise.all([loadAssistantSpaces(owner), loadSpaces(), loadDirectory(), loadActors()]);
    if (account !== accountGeneration.current || activeAssistant.current !== owner) return;
    selectWorkspace(spaceId);
    setTeamRevision(value => value + 1);
  }

  function openModule(module: string, detailId?: string) {
    startupPending.current = false;
    if (module === 'settings' && view !== 'settings') settingsReturnView.current = view;
    if (module === 'kb') setKnowledgeBaseVisited(true);
    setView(module);
    setDetailDestination(detailId);
    setCognitionDestination(undefined);
    setNarrowDirectory(module === 'task' && !selectedId);
    if (module !== 'task' && window.matchMedia('(max-width: 700px)').matches) {
      requestAnimationFrame(() => workspace.current?.focus());
    }
  }

  function openHistory(record: AssistantHistoryRecord) {
    if (record.checkpoint_branch && (record.space_id ?? 'default') !== spaceValue) selectWorkspace(record.space_id ?? 'default');
    setHistoryRecord(record);
    setThreadPanel(null);
    requestAnimationFrame(() => history.current?.focus());
  }

  function closeHistory() {
    const returnId = historyRecord?.conversation_id;
    setHistoryRecord(undefined);
    setThreadPanel('tasks');
    if (returnId) requestAnimationFrame(() => document.querySelector<HTMLElement>(
      `[data-bot-detail-history-open="${CSS.escape(returnId)}"]`,
    )?.focus());
  }

  useLayoutEffect(() => {
    workspace.current?.scrollTo(0, 0);
  }, [view]);

  function closeThreadPanel() {
    setThreadPanel(null);
    requestAnimationFrame(() => panelOrigin.current?.focus());
  }

  function toggleAssistantDetails(trigger: HTMLButtonElement) {
    panelOrigin.current = trigger;
    if (threadPanel) {
      closeThreadPanel();
      return;
    }
    setThreadPanel('tasks');
    requestAnimationFrame(() => threadPanelHeading.current?.focus());
  }

  function showAssistantDirectory() {
    setNarrowDirectory(true);
    requestAnimationFrame(() => {
      const row = selectedId && document.querySelector<HTMLElement>(`[data-assistant-shell-id="${CSS.escape(selectedId)}"]`);
      if (row && row.getClientRects().length) row.focus();
      else assistantSearch.current?.focus();
    });
  }

  const currentRail = APP_RAIL_ITEMS.find((item) => item.module === view) ?? APP_RAIL_ITEMS[0];
  const currentLabel = view === 'task' ? t('rendererNext.assistants', '助手') :
    view === 'settings' ? t('settings.title', '设置') : view === 'eduseed' ? t('eduseed.bot.title', '教育 BOT')
      : currentRail ? labelFor(currentRail) : '';
  const isMac = /Macintosh/.test(navigator.userAgent);

  const originLabel = useCallback((item: ThreadItem) => {
    const origin = item.origin;
    if (origin.spaceScope === 'legacy-unscoped') return t('personal_bot.thread_unknown_space', '旧记录空间未知');
    if (origin.spaceId) {
      return assistantSpaces.find(space => space.space_id === origin.spaceId)?.name
        || t('rendererNext.unknownWorkspaceName', '工作空间');
    }
    if (origin.projectId) return t('rendererNext.projectOrigin', `项目 ${origin.projectId}`, { id: origin.projectId });
    return t('rendererNext.defaultSpace', '默认空间');
  }, [assistantSpaces, t]);

  const locale = lang === 'zh' ? 'zh-CN' : 'en-US';

  const taskStatusLabel = useCallback((task: ThreadTask) => {
    if (task.blockedBy === 'gate') return t('personal_bot.status_blocked_gate', '等待审批');
    if (task.blockedBy === 'step') return t('personal_bot.status_blocked_step', '等待步骤');
    if (task.blockedBy === 'conflict') return t('personal_bot.status_blocked_conflict', '存在冲突');
    if (task.presentedState === 'needs-verification') return t('personal_bot.status_needs_verification', '需要核验');
    if (task.presentedState === 'waiting-collaborator') return t('personal_bot.status_waiting_collaborator', '等待协作');
    return t(`personal_bot.status.${task.presentedState}`, t('personal_bot.thread_unknown_status', '未知状态'));
  }, [t]);

  const taskSourceLabel = useCallback((task: ThreadTask) => {
    if (task.spaceId) {
      const name = spaces.find((space) => space.space_id === task.spaceId)?.name || task.spaceId;
      return t('rendererNext.spaceOrigin', `空间 ${name}`, { id: name });
    }
    if (task.projectId) return t('rendererNext.projectOrigin', `项目 ${task.projectId}`, { id: task.projectId });
    return t('rendererNext.taskDefaultSpace', '默认空间');
  }, [spaces, t]);

  const [currentTask, ...olderTasks] = tasks;
  const importantTasks = olderTasks.filter(taskNeedsAttention);
  const historicalTasks = olderTasks.filter(task => !taskNeedsAttention(task));

  const searchKindLabel = useCallback((kind: SearchResult['kind']) => {
    const key = `rendererNext.searchKind${kind[0].toUpperCase()}${kind.slice(1)}`;
    return t(key, kind);
  }, [t]);

  const onSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229 || composing.current)) event.preventDefault();
  };

  function renderTaskCard(task: TaskCard) {
    if (!selectedBot) return null;
    const status = taskStatusLabel(task);
    return (
      <article key={task.id} className="task-card" data-thread-task-id={task.id}>
        <div className="task-card-head">
          <h3>{task.title.trim() || t('personal_bot.current_task')}</h3>
          <span className="task-status">{status}</span>
        </div>
        {spaceValue === 'all' && (task.spaceId || task.projectId) && <p className="task-source">{taskSourceLabel(task)}</p>}
        <details className="task-details">
          <summary>{t('rendererNext.taskDetails', '查看详情')}</summary>
          <BotDetailAction label={t('rendererNext.detail.openRun')} attrs={{ 'data-thread-open-run': task.id }}
            onClick={() => openModule('run-center', task.id)} />
          {task.cid && <TaskCheckpoints key={task.cid} cid={task.cid} t={t} accountGeneration={accountGeneration}
            onFork={branch => {
              if (branch.assistantId !== selectedBot.agent_id) return;
              openHistory({ conversation_id: branch.cid, title: branch.title, space_id: branch.spaceId,
                updated_at: branch.updatedAt, checkpoint_branch: true });
            }} />}
          {Boolean(task.steps?.length) && (
            <div className="task-steps">
              <h4>{t('rendererNext.taskSteps', '步骤')}</h4>
              <ol>{task.steps?.map(step => <li key={step.id}><span>{step.title}</span><span>{step.status}</span></li>)}</ol>
            </div>
          )}
          <TaskContinuation task={task} assistantId={selectedBot.agent_id} statusLabel={status} sourceLabel={taskSourceLabel(task)}
            t={t} accountGeneration={accountGeneration} onAccepted={refreshAfterComposer} />
          <TaskForm key={`form-${task.id}`} task={task} assistantId={selectedBot.agent_id} t={t}
            accountGeneration={accountGeneration} onAccepted={refreshAfterComposer} />
          {task.childForms?.map(child => <TaskForm key={child.id} task={child} assistantId={selectedBot.agent_id}
            t={t} accountGeneration={accountGeneration} onAccepted={refreshAfterComposer} />)}
        </details>
      </article>
    );
  }

  return (
    <div className={`app-shell app-shell--bot${isMac ? ' app-shell--macos' : ''}${view === 'task' ? ' app-shell--task' : ''}`}
      data-narrow-assistant-directory={narrowDirectory || (view === 'task' && !selectedBot)}>
      {isMac && <div className="window-drag-bar" aria-hidden="true" />}

      <aside className="assistant-sidebar" aria-label={t('rendererNext.assistants', '助手')}>
        <header className="sidebar-header">
          <h1 className="bot-sidebar-brand"><img className="brand-mark" alt="" src={brandAvatar} />CogSeed BOT</h1>
          <button type="button" className="icon-button" aria-label={t('rendererNext.refresh', '刷新助手目录')}
            title={t('rendererNext.refresh', '刷新助手目录')} onClick={() => void loadDirectory()}>
            <LegacyIcon name="refresh" />
          </button>
        </header>

        <div className="assistant-directory">
          <label className="search-box">
            <LegacyIcon name="search" />
            <span className="sr-only">{t('rendererNext.searchAssistants', '搜索助手')}</span>
            <input ref={assistantSearch} value={query} onChange={(event) => setQuery(event.target.value)}
              placeholder={t('rendererNext.searchAssistants', '搜索助手')} type="search" />
          </label>

          <div className="directory-heading">
            <BotCreator t={t} accountGeneration={accountGeneration} onCreated={showCreatedBot} />
            {botsState === 'ready' && <span className="count">{t('rendererNext.nav.assistantCount', '{count} 位助手', { count: filteredBots.length })}</span>}
          </div>

          <div className="assistant-list" data-assistant-directory-state={botsState} aria-busy={botsState === 'loading' || undefined}>
            {botsState === 'loading' && (
              <div className="state-row" role="status">
                <LegacyIcon name="loader" />{t('rendererNext.loadingAssistants', '正在读取助手目录…')}
              </div>
            )}
            {botsState === 'error' && (
              <div className="state-card" role="alert">
                <LegacyIcon name="x-circle" />
                <div><strong>{t('rendererNext.assistantLoadFailed', '无法读取助手')}</strong><p>{botsError}</p></div>
                <button type="button" className="text-button" onClick={() => void loadDirectory()}>
                  {t('rendererNext.retry', '重试')}
                </button>
              </div>
            )}
            {botsState === 'ready' && !filteredBots.length && (
              <div className="state-card" role="status">
                <LegacyIcon name="message-square" />
                <div><strong>{bots.length ? t('rendererNext.noMatchingAssistants', '没有匹配的助手') : t('rendererNext.noAssistants', '还没有助手')}</strong>
                  <p>{bots.length ? t('rendererNext.changeSearch', '换一个搜索词。') : t('rendererNext.noAssistantsForAccount', '当前账户没有可显示的助手。')}</p></div>
              </div>
            )}
            {botsState === 'ready' && filteredBots.map((bot) => (
              <button
                key={bot.agent_id}
                type="button"
                className={`assistant-item${selectedId === bot.agent_id ? ' is-selected' : ''}`}
                data-assistant-shell-id={bot.agent_id}
                aria-current={selectedId === bot.agent_id ? 'page' : undefined}
                onClick={() => openAssistant(bot.agent_id)}
              >
                <Avatar identity={bot} size={34} catalogLoaded={catalogLoaded} />
                <span className="assistant-copy">
                  <span className="assistant-title">
                    <span className="assistant-name">{bot.name}</span>
                    {educationAssistantIds.includes(bot.agent_id) && <span className="assistant-plugin-source"
                      dangerouslySetInnerHTML={{ __html: uiBadge({
                        label: t('eduseed.lifecycle.pluginBadge', '教育插件'),
                        attrs: { 'data-eduseed-assistant-badge': '', title: 'EduSeed' },
                      }) }} />}
                  </span>
                  {!bot.enabled && <span className="assistant-availability">{t('rendererNext.connections.disabled', '已停用')}</span>}
                  {bot.description && <span className="assistant-description">{bot.description}</span>}
                </span>
                <LegacyIcon name="chevron-right" />
              </button>
            ))}
          </div>
          {selectedBot && <section className="bot-workspace-list" aria-label={t('sidebar.workspace', '工作空间')}>
            <header className="bot-workspace-heading">
              <strong>{t('sidebar.workspace', '工作空间')}</strong>
              <button type="button" className="icon-button" data-bot-space-add
                title={t('rendererNext.workspaces.addSpace', '添加工作空间')}
                aria-label={t('rendererNext.workspaces.addSpace', '添加工作空间')}
                onClick={() => setWorkspaceAction({ kind: 'space', assistant: selectedBot })}>
                <LegacyIcon name="plus" />
              </button>
            </header>
            {selectedDirectory?.state === 'error' && <div className="state-row" role="alert">
              {selectedDirectory.error}
              <button type="button" className="text-button"
                onClick={() => void loadAssistantSpaces(selectedBot.agent_id).catch(() => {})}>{t('rendererNext.retry', '重试')}</button>
            </div>}
            {assistantSpaces.map(space => <button key={space.space_id} type="button" className="bot-workspace-row"
              data-bot-space-id={space.space_id} aria-current={spaceValue === space.space_id ? 'true' : undefined}
              onClick={() => { selectWorkspace(space.space_id); openModule('task'); }}>
              <LegacyIcon name="folder" />{space.name}
            </button>)}
          </section>}
        </div>
        <BotAccountMenu t={t} view={view} onSelect={openModule} />
      </aside>

      <main className="workspace" data-bot-module={view} ref={workspace} aria-label={currentLabel} tabIndex={-1}>
        {view !== 'task' && <button type="button" className="text-button bot-mobile-directory-back"
          onClick={showAssistantDirectory}><LegacyIcon name="chevron-left" />{t('rendererNext.assistants', '助手')}</button>}
        {view === 'connections' ? (
          <ConnectionsCatalog t={t} lang={lang} accountGeneration={accountGeneration} agents={actors} agentsState={actorsState}
            catalogLoaded={catalogLoaded} onRefreshAgents={loadActors}
            availableAgentIds={new Set(bots.map(bot => bot.agent_id))} onOpenAssistant={openAssistant}
            key={detailDestination ?? 'connections'} initialPackage={detailDestination}
            onOpenEducation={openEducation} onEducationSignIn={onEducationSignIn} />
        ) : view === 'eduseed' ? (
          <EduSeedBot t={t} accountGeneration={accountGeneration} targetId={detailDestination}
            onManagePlugin={() => openModule('connections', EDUSEED_PACKAGE)} onRemoved={onEducationRemoved} />
        ) : view === 'contacts' ? (
          <ContactsPage t={t} accountGeneration={accountGeneration} />
        ) : view === 'run-center' ? (
          <RunCenter t={t} accountGeneration={accountGeneration} initialTaskId={detailDestination} agents={actors} />
        ) : view === 'workspace' ? (
          <WorkspaceSpaces t={t} lang={lang} accountGeneration={accountGeneration} onStartTask={startWorkspaceTask} onChanged={() => {
            void loadSpaces();
            if (selectedId) void loadAssistantSpaces(selectedId).catch(() => {});
            setTeamRevision(value => value + 1);
          }} />
        ) : view === 'recall' ? (
          <RecallKstar t={t} accountGeneration={accountGeneration} destination={cognitionDestination} />
        ) : view === 'settings' ? (
          <BotSettings t={t} lang={lang} onNavigate={openModule} onBack={() => openModule(settingsReturnView.current)} />
        ) : view !== 'task' && view !== 'kb' ? (
          <div className="placeholder">
            <LegacyIcon name={currentRail?.icon ?? 'message-square'} />
            <h2>{currentLabel}</h2>
            <p>{t('rendererNext.unwired', '该一级入口尚未在当前 React 候选切片接线。没有发起业务请求。')}</p>
            <button type="button" className="primary-button" onClick={() => setView('task')}>
              {t('rendererNext.backToTask', '返回会话')}
            </button>
          </div>
        ) : null}
        {knowledgeBaseVisited && <KnowledgeBasePage t={t} accountGeneration={accountGeneration} visible={view === 'kb'} />}
        <section className="thread-view" hidden={view !== 'task'} aria-label={t('rendererNext.timeline', '助手时间线')}>
          <div className="thread-toolbar">
            {selectedBot && <button type="button" className="text-button thread-directory-back" data-thread-directory-back
              onClick={showAssistantDirectory}><LegacyIcon name="chevron-left" />{t('rendererNext.assistants', '助手')}</button>}
            <header className="thread-header">
              <div className="thread-identity">
                {selectedBot && <Avatar identity={selectedBot} size={48} catalogLoaded={catalogLoaded} />}
                <div>
                  <h2 ref={threadHeading} tabIndex={-1} id="assistant-thread-title">{selectedBot ? selectedBot.name : t('rendererNext.selectAssistant', '选择助手')}</h2>
                  {selectedBot?.description && <p className="thread-subtitle">{selectedBot.description}</p>}
                </div>
              </div>
              {selectedBot && <div className="thread-panel-actions">
                <button type="button" className="secondary-button" data-thread-panel-toggle="tasks"
                  aria-expanded={Boolean(threadPanel)} aria-controls="assistant-thread-panel"
                  onClick={event => toggleAssistantDetails(event.currentTarget)}>
                  <LegacyIcon name="activity" />{t('rendererNext.detail.tabsLabel', '助手详情')}
                </button>
              </div>}
            </header>
          </div>

          <div className="thread-columns" data-thread-panel-open={Boolean(threadPanel && selectedBot)}>
            {view === 'task' && selectedBot && (
              <aside className="thread-inspector" hidden={!threadPanel} aria-labelledby="assistant-thread-panel-title" id="assistant-thread-panel"
                onKeyDown={event => {
                  if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing
                    && event.target instanceof Node && event.currentTarget.contains(event.target)) closeThreadPanel();
                }}>
                <header className="thread-inspector-header">
                  <h3 id="assistant-thread-panel-title" ref={threadPanelHeading} tabIndex={-1}>
                    {threadPanel === 'search' ? t('rendererNext.search', '搜索') : t('rendererNext.detail.tabsLabel', '助手详情')}
                  </h3>
                  <div className="thread-panel-actions">
                    {threadPanel === 'tasks' && canRecycleSelected && <AssistantDelete key={selectedBot.agent_id}
                      assistant={selectedBot} t={t} accountGeneration={accountGeneration} onRemoved={onAssistantRemoved} />}
                    {threadPanel === 'tasks' && <button type="button" className="icon-button" data-thread-panel-toggle="search"
                      aria-label={t('rendererNext.historySearch', '搜索历史')} title={t('rendererNext.historySearch', '搜索历史')}
                      onClick={() => {
                        setThreadPanel('search');
                        requestAnimationFrame(() => document.getElementById('react-thread-search-input')?.focus());
                      }}><LegacyIcon name="search" /></button>}
                    <button type="button" className="text-button" data-thread-panel-close onClick={() => {
                      if (threadPanel !== 'search') { closeThreadPanel(); return; }
                      setThreadPanel('tasks');
                      requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-thread-panel-toggle="search"]')?.focus());
                    }}>
                      <LegacyIcon name="chevron-left" />{threadPanel === 'search'
                        ? t('rendererNext.detail.tabsLabel', '助手详情')
                        : t('rendererNext.nav.backToConversation', '返回助手')}
                    </button>
                  </div>
                </header>
                <div hidden={threadPanel !== 'search'}>
                  <form id="react-thread-search-form" className="search-form" onSubmit={submitSearch} role="search">
                    <label htmlFor="react-thread-search-input" className="sr-only">
                      {t('rendererNext.search', '搜索')}
                    </label>
                    <div className="search-form-row">
                      <input
                        id="react-thread-search-input"
                        type="search"
                        value={searchQuery}
                        onChange={(event) => setSearchQuery(event.target.value)}
                        onCompositionStart={() => { composing.current = true; }}
                        onCompositionEnd={() => { composing.current = false; }}
                        onKeyDown={onSearchKeyDown}
                        placeholder={t('rendererNext.searchPlaceholder', '搜索该助手的历史消息…')}
                        aria-label={t('rendererNext.search', '搜索')}
                      />
                      <button type="submit" className="primary-button" disabled={searchState === 'loading'}>
                        {t('rendererNext.searchSubmit', '搜索')}
                      </button>
                      <button type="button" className="text-button" data-react-thread-search-clear
                        onClick={clearSearch} disabled={searchState === 'idle' && !searchQuery}>
                        {t('rendererNext.searchClear', '清除')}
                      </button>
                    </div>
                  </form>

                  {searchState === 'loading' && (
                    <div className="state-row" role="status">
                      <LegacyIcon name="loader" />{t('rendererNext.searching', '正在搜索…')}
                    </div>
                  )}
                  {searchState === 'error' && (
                    <div className="state-card search-error" role="alert">
                      <LegacyIcon name="x-circle" />
                      <div><strong>{t('rendererNext.searchFailed', '搜索失败')}</strong><p>{searchError}</p></div>
                      <button type="button" className="text-button" onClick={() => void runSearch(submittedQuery || searchQuery)}>
                        {t('rendererNext.retry', '重试')}
                      </button>
                    </div>
                  )}
                  {searchState === 'ready' && (
                    <section className="search-results" aria-label={t('rendererNext.search', '搜索')}>
                      <div className="section-heading">
                        <span>{t('rendererNext.searchTotal', '共 {count} 条', { count: searchTotal })}</span>
                        {submittedQuery && <span className="submitted-query">“{submittedQuery}”</span>}
                      </div>
                      {!searchResults.length && (
                        <div className="state-card" role="status">
                          <LegacyIcon name="search" />
                          <div><strong>{t('rendererNext.searchNoResults', '没有匹配结果')}</strong></div>
                        </div>
                      )}
                      {searchResults.map((result, index) => {
                        const cid = typeof result.cid === 'string' ? result.cid : undefined;
                        const messageId = typeof result.msg_id === 'string' ? result.msg_id : undefined;
                        const spaceId = typeof result.space_id === 'string' ? result.space_id : undefined;
                        const spaceName = typeof result.space_name === 'string' ? result.space_name : spaceId;
                        const source = typeof result.conv_title === 'string' ? result.conv_title : cid;
                        return (
                          <article key={`${cid ?? result.kind}-${messageId ?? index}`} className="search-result"
                            data-react-thread-search-result data-search-kind={result.kind}
                            data-search-conversation-id={cid} data-search-message-id={messageId}
                            data-search-space-id={spaceId}>
                            <div className="message-meta">
                              <span className="message-role">{source || searchKindLabel(result.kind)}</span>
                              <span className="message-origin">{spaceName
                                ? t('rendererNext.spaceOrigin', `空间 ${spaceName}`, { id: spaceName })
                                : t('rendererNext.defaultSpace', '默认空间')}</span>
                            </div>
                            <p className="message-body">{result.snippet}</p>
                          </article>
                        );
                      })}
                    </section>
                  )}

                </div>
                <div hidden={threadPanel !== 'tasks'}>
                <BotConversationDetails key={JSON.stringify([selectedBot.agent_id, spaceValue])}
                  assistantId={selectedBot.agent_id} spaceId={hasNamedScope ? spaceValue : spaceValue === 'default' ? null : undefined}
                  t={t} accountGeneration={accountGeneration} onOpenHistory={openHistory} active={detailTab} onTabChange={setDetailTab}
                  routines={threadPanel === 'tasks' && <AutoTasksPage assistant={selectedBot} t={t} accountGeneration={accountGeneration}
                    executionReceipts={routineExecutionReceipts}
                    onExecutionReceipt={(key, receipt) => setRoutineExecutionReceipts(current => new Map(current).set(key, receipt))} />}>
                <section className="task-section" aria-label={t('rendererNext.tasks', '相关任务')}>
                  {tasksState === 'loading' && (
                    <div className="state-row" role="status">
                      <LegacyIcon name="loader" />{t('rendererNext.tasksLoading', '正在读取任务…')}
                    </div>
                  )}
                  {tasksState === 'error' && (
                    <div className="state-card" role="alert">
                      <LegacyIcon name="x-circle" />
                      <div><strong>{t('rendererNext.tasksFailed', '读取任务失败')}</strong><p>{tasksError}</p></div>
                      <button type="button" className="text-button" onClick={() => void loadTasks(selectedBot.agent_id, filter)}>
                        {t('rendererNext.retry', '重试')}
                      </button>
                    </div>
                  )}
                  {tasksState === 'ready' && !tasks.length && (
                    <p className="section-empty">{t('rendererNext.taskNone', '没有相关任务')}</p>
                  )}
                  {tasksState === 'ready' && currentTask && <>
                    {renderTaskCard(currentTask)}
                    {importantTasks.map(renderTaskCard)}
                    {historicalTasks.length > 0 && <details className="task-details" data-thread-task-history>
                      <summary>{t('personal_bot.task_history')}</summary>
                      {historicalTasks.map(renderTaskCard)}
                    </details>}
                  </>}
                </section>
                </BotConversationDetails>
                </div>
              </aside>
            )}

            <div className="thread-conversation">
              {historyRecord && <div className="task-card-head thread-history-source" data-thread-history-source={historyRecord.conversation_id}>
                <strong>{historyRecord.title || t('chat.untitled')}</strong>
                <BotDetailAction label={t('rendererNext.detail.returnTimeline')} attrs={{ 'data-thread-history-close': '' }} onClick={closeHistory} />
              </div>}
              <div className="thread-history" ref={history} onScroll={rememberPosition} tabIndex={0} aria-label={t('rendererNext.timeline', '助手时间线')}>
                {!selectedBot && (
                  <div className="empty-thread">
                    <LegacyIcon name="message-square" />
                    <p>{t('rendererNext.nav.pickAssistant', '从列表选择一位助手。')}</p>
                  </div>
                )}

                {selectedBot && timeline.status === 'loading' && (
                  <div className="state-row thread-loading" role="status">
                    <LegacyIcon name="loader" />{t('rendererNext.loadingTimeline', '正在读取时间线…', { name: selectedBot.name })}
                  </div>
                )}
                {selectedBot && timeline.status === 'error' && (
                  <div className="state-card thread-error" role="alert">
                    <LegacyIcon name="x-circle" />
                    <div><strong>{t('rendererNext.timelineLoadFailed', '读取时间线失败')}</strong><p>{timeline.error}</p></div>
                    <BotDetailAction label={t('rendererNext.retry', '重试')} onClick={resetTimeline} />
                  </div>
                )}
                {selectedBot && timeline.status === 'ready' && !items.length && (
                  <div className="empty-thread">
                    <LegacyIcon name="message-square" />
                    <h3>{t('rendererNext.noMessages', '还没有可读消息')}</h3>
                  </div>
                )}

                {selectedBot && timeline.status === 'ready' && (timeline.nextCursor || timeline.paging === 'error') && (
                  <div className="thread-pagination">
                    {timeline.paging === 'error' && <span role="alert">{t('rendererNext.paginationFailed', '加载更早消息失败')}</span>}
                    <BotDetailAction label={timeline.paging === 'loading' ? t('rendererNext.loadingMore', '加载中…')
                      : timeline.paging === 'error' ? t('rendererNext.retry', '重试') : t('rendererNext.loadEarlier', '加载更早消息')}
                      loading={timeline.paging === 'loading'} disabled={timeline.paging === 'loading'}
                      attrs={{ 'data-thread-load-more': '' }} onClick={() => {
                        if (document.activeElement?.matches('[data-thread-load-more]')) history.current?.focus({ preventScroll: true });
                        loadEarlier();
                      }} />
                    {timeline.paging === 'error' && <BotDetailAction label={t('rendererNext.timelineReload', '重新读取时间线')}
                      onClick={resetTimeline} />}
                  </div>
                )}
                {selectedBot && timeline.status === 'ready' && items.map((item) => {
                  const origin = item.origin;
                  const unavailable = item.kind === 'unavailable';
                  const message = item.kind === 'message' ? item.message : {};
                  const role = messageRole(message);
                  const actor = !unavailable && role === 'assistant' && typeof message.from === 'string'
                    ? actorsById.get(message.from) : undefined;
                  const roleLabel = role === 'user' ? t('rendererNext.roleUser', '用户')
                    : role === 'system' ? t('rendererNext.roleSystem', '系统')
                      : t('rendererNext.roleAssistant', '助手');
                  return (
                    <article
                      key={item.key}
                      className={`thread-message${unavailable ? ' is-unavailable' : ''}`}
                      data-thread-message-id={messageId(item)}
                      data-thread-item-key={item.key}
                      data-source-id={origin.sourceId}
                      data-conversation-id={origin.conversationId}
                      data-space-id={origin.spaceId ?? ''}
                      data-project-id={origin.projectId ?? ''}
                      data-message-kind={item.kind}
                    >
                      <div className="message-meta">
                        {actor && <Avatar identity={actor} size={26} catalogLoaded={catalogLoaded} />}
                        <span className="message-role">{unavailable ? t('rendererNext.unavailableMessage', '不可用消息') : actor?.name || roleLabel}</span>
                        <span className="message-origin">{originLabel(item)}</span>
                        {item.timestamp && <time dateTime={item.timestamp}>{new Date(item.timestamp).toLocaleString(locale)}</time>}
                      </div>
                      {unavailable
                        ? <p className="message-body">{t('rendererNext.originalUnavailable', '原始消息不可用。来源：')}<code>{origin.sourceId}</code></p>
                        : role === 'assistant'
                          ? <BotMessageCognition message={message} text={threadMessageText(message) || t('rendererNext.emptyMessage', '（空消息）')}
                            t={t} account={accountGeneration} onOpen={destination => {
                              openModule('recall');
                              setCognitionDestination(destination);
                            }} />
                          : <p className="message-body">{threadMessageText(message) || t('rendererNext.emptyMessage', '（空消息）')}</p>}
                    </article>
                  );
                })}

              </div>
              <div className="thread-footer">
                {(newMessages || timeline.refresh !== 'idle') && <div className="thread-latest">
                  {timeline.refresh === 'error'
                    ? <BotDetailAction label={t('rendererNext.timelineRetryRefresh', '消息更新失败，重试')} onClick={() => refreshTimeline()} />
                    : <BotDetailAction label={timeline.refresh === 'disconnected' ? t('rendererNext.timelineReloadLatest', '重新读取最新消息')
                      : t('rendererNext.timelineJumpLatest', '回到最新消息')} attrs={{ 'data-thread-jump-latest': '' }}
                      onClick={() => { jumpToLatest(); history.current?.focus({ preventScroll: true }); }} />}
                </div>}
                {selectedBot && <Composer key={JSON.stringify([selectedBot.agent_id, hasNamedScope ? spaceValue : null, historyRecord?.checkpoint_branch ? sourceId : null])}
                  assistant={selectedBot} spaces={assistantSpaces} spaceId={hasNamedScope ? spaceValue : null}
                  branchCid={historyRecord?.checkpoint_branch ? sourceId : undefined}
                  workspaceSelection={spaceValue} workspaceRevision={teamRevision} onSpaceChange={selectWorkspace} available={canReadScope}
                  onManageCollaborators={selectedSpace && canReadScope
                    ? () => setWorkspaceAction({ kind: 'team', assistant: selectedBot, space: selectedSpace })
                    : undefined}
                  visible={view === 'task' && !narrowDirectory && (!historyRecord || historyRecord.checkpoint_branch === true)}
                  collaborators={activeCollaborators} agents={actorsById} t={t}
                  onAccepted={refreshAfterComposer} accountGeneration={accountGeneration} />}
              </div>
            </div>
          </div>
        </section>
      </main>
      {workspaceAction && <BotWorkspaceDialog action={workspaceAction} t={t} spaces={spaces}
        accountGeneration={accountGeneration} onClose={() => setWorkspaceAction(null)} onChanged={updateWorkspace} />}
      <ActionApprovalHost t={t} lang={lang} accountGeneration={accountGeneration} />
    </div>
  );
}

function App() {
  const i18n = useI18n();
  const accountGeneration = useRef(0);
  const [accountKey, setAccountKey] = useState(0);
  const educationLoginPending = useRef(false);
  const [resumeEducationPlugin, setResumeEducationPlugin] = useState(false);
  const [onboarding, setOnboarding] = useState<'checking' | 'welcome' | 'ready' | 'failed'>('checking');
  const [loginAvailable, setLoginAvailable] = useState(false);
  const [loginFailed, setLoginFailed] = useState(false);
  const readOnboarding = useCallback(() => {
    setOnboarding('checking');
    void onboardingSettings.status().then(
      completed => setOnboarding(completed ? 'ready' : 'welcome'),
      () => setOnboarding('failed'),
    );
  }, []);

  useEffect(readOnboarding, [readOnboarding]);
  const signInForEducation = useCallback(async () => {
    educationLoginPending.current = true;
    try { await accountSettings.login(); }
    catch (error) {
      educationLoginPending.current = false;
      throw error;
    }
  }, []);
  useLayoutEffect(() => {
    const subscribe = window.cogseed?.onPushEvent;
    let accountRequest = 0;
    const refreshAccount = () => {
      const request = ++accountRequest;
      void accountSettings.desktopAccess().then(
        state => { if (request === accountRequest) setLoginAvailable(state === 'signed_out'); },
        () => { if (request === accountRequest) setLoginAvailable(false); },
      );
    };
    const resetAccount = (resumePlugin = false) => {
      accountGeneration.current += 1;
      clearComposerPending();
      clearTaskContinuations();
      clearTaskFormPending();
      clearPendingContactQuestions();
      setResumeEducationPlugin(resumePlugin);
      setAccountKey(accountGeneration.current);
      setLoginFailed(false);
      refreshAccount();
    };
    const stopLogin = subscribe?.('hub-account:login-result', event => {
      if (event.result === 'success') {
        resetAccount(educationLoginPending.current);
        educationLoginPending.current = false;
      } else if (event.result === 'failure') {
        educationLoginPending.current = false;
        setLoginFailed(true);
      }
    });
    const stopAccount = subscribe?.('hub-account:state-changed', event => {
      if (event.reason === 'signed_out' || event.reason === 'account_deleted' || event.reason === 'session_expired') {
        educationLoginPending.current = false;
        resetAccount();
      }
    });
    refreshAccount();
    return () => {
      accountRequest += 1;
      stopLogin?.();
      stopAccount?.();
    };
  }, []);

  if (onboarding !== 'ready') return <BotLogin t={i18n.t} screen={onboarding} loginAvailable={loginAvailable}
    loginFailed={loginFailed} onRetry={readOnboarding} onContinue={async () => {
      await onboardingSettings.complete();
      setOnboarding('ready');
    }} />;
  return <Workbench key={accountKey} {...i18n} accountGeneration={accountGeneration}
    resumeEducationPlugin={resumeEducationPlugin} onEducationSignIn={signInForEducation} />;
}

export { App };
