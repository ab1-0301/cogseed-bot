// Exercise the production conversation route, preload, shell, and workbench
// using synthetic read-only IPC. Run this entry directly with stock Electron.
const { app, BrowserWindow, ipcMain, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '../../..');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'personal-bot-layout-'));
app.setPath('userData', path.join(temporary, 'electron'));
const table = require('../../../src/renderer/locales/en.json');
const cid = 'personal-bot-layout-fixture';
const groupCid = 'group-layout-fixture';
const ordinaryCid = 'ordinary-layout-fixture';
const marketingCid = 'marketing-layout-fixture';
const engineeringCid = 'engineering-layout-fixture';
const spaces = [{ space_id: 'sp_marketing', name: 'Marketing' }, { space_id: 'sp_engineering', name: 'Engineering' }];
const personalBotOpens = [];
const ordinaryCreates = [];
const taskActions = [];
let resultRecovered = false;
const bot = { agent_id: 'fixture-bot', name: 'Community Event Assistant', enabled: true, icon: 'bot', color: 'blue' };
const cachedBot = { ...bot, name: 'Cached assistant name' };
const anotherAgent = { agent_id: 'another-agent', name: 'Another Agent', icon: 'bot', color: 'gold' };
const actors = [
  { id: 'commander', kind: 'commander', name: 'Commander' },
  { id: bot.agent_id, kind: 'agent', name: bot.name },
  { id: anotherAgent.agent_id, kind: 'agent', name: anotherAgent.name },
];
const conversations = [
  { conversation_id: cid, title: 'Event planning', personal_bot_agent_id: bot.agent_id, commander_in_chat: true },
  { conversation_id: groupCid, title: 'Group chat', commander_in_chat: true },
  { conversation_id: ordinaryCid, title: 'Ordinary chat', kind: 'normal' },
  { conversation_id: marketingCid, title: 'Event expenses', personal_bot_agent_id: bot.agent_id, space_id: 'sp_marketing' },
  { conversation_id: engineeringCid, title: 'Equipment expenses', personal_bot_agent_id: bot.agent_id, space_id: 'sp_engineering' },
];
const delegationPeer = { agentId: 'fixture-peer', displayName: 'Event reviewer' };
let botBindingGate;
const output = { name: 'community-plan.html', receiptRef: 'publish-1', realPath: path.join(temporary, 'community-plan.html') };
const failures = [];
let terminalCreates = 0;
let releaseReceipt;
const widths = [1290, 1024, 768, 600, 390];
const passiveStreams = new Set(['sessionImport.events', 'cogseed.dashboard.watch', 'autoTasks.events', 'terminal.stream']);
let completeBoot;
const bootReady = new Promise(resolve => { completeBoot = resolve; });

ipcMain.handle('cogseed.env', () => ({ ok: true, platform: process.platform, isDev: true }));
ipcMain.handle('cogseed.ping', () => ({ ok: true, pong: 'pong' }));
ipcMain.on('cogseed:bootI18n', event => {
  event.returnValue = { ok: true, lang: 'en', tables: { en: table } };
});
ipcMain.on('cogseed.streamStart', (_event, { channel }) => {
  if (!passiveStreams.has(channel)) failures.push('Unexpected stream: ' + channel);
});
ipcMain.handle('cogseed.invoke', async (_event, { channel, payload }) => {
  switch (channel) {
    case 'terminal.create': return { ok: true, session: { session_id: 'navigation-terminal-' + (++terminalCreates) } };
    case 'terminal.resize': return { ok: true };
    case 'prefs.getOnboarding': return { ok: true, completed: true };
    case 'user.init': return { ok: true, user_id: cid };
    case 'config.getLanguage': return { ok: true, language: 'en' };
    case 'agents.list': return { ok: true, agents: [cachedBot, anotherAgent] };
    case 'avatars.getCatalog': return { ok: true, catalog: {
      icons: [{ id: 'bot' }], colors: [{ id: 'blue', bg: '#112233' }, { id: 'gold', bg: '#332211' }],
    } };
    case 'log.record':
      if (payload?.module === 'boot' && /^boot total/.test(payload.message)) completeBoot();
      if (payload?.module === 'layout-release-receipt') releaseReceipt?.(payload?.data?.empty ? { ok: true, receipt: null } : undefined);
      return { ok: true };
    case 'conversations.list': return { ok: true, conversations };
    case 'conversations.create': {
      ordinaryCreates.push(payload);
      const created = { conversation_id: 'created-ordinary-' + ordinaryCreates.length, kind: 'normal',
        ...(payload.spaceId ? { space_id: payload.spaceId } : {}) };
      conversations.push(created);
      return { ok: true, conversation: created };
    }
    case 'spaces.list': return { ok: true, spaces };
    case 'spaces.delete': {
      const index = spaces.findIndex(space => space.space_id === payload.spaceId);
      if (index >= 0) spaces.splice(index, 1);
      for (const conversation of conversations) {
        if (conversation.space_id === payload.spaceId && !conversation.personal_bot_agent_id) delete conversation.space_id;
      }
      return { ok: true };
    }
    case 'personal_bot.list_bots': return { ok: true, bots: [bot] };
    case 'personal_bot.list_sessions': return { ok: true, groups: [null, ...spaces.map(space => space.space_id)].map(spaceId => {
      const rows = conversations.filter(row => row.personal_bot_agent_id === bot.agent_id && (row.space_id || null) === spaceId);
      return { space_id: spaceId, space_name: spaces.find(space => space.space_id === spaceId)?.name || null,
        total: rows.length, next_offset: null, sessions: rows };
    }) };
    case 'personal_bot.open': {
      personalBotOpens.push(payload);
      const created = { conversation_id: 'created-space-fixture-' + personalBotOpens.length, title: 'New scoped chat',
        personal_bot_agent_id: bot.agent_id, ...(payload.spaceId ? { space_id: payload.spaceId } : {}) };
      conversations.push(created);
      return { ok: true, conversation_id: created.conversation_id, created: true, bot };
    }
    case 'groupChat.listMembers': return { ok: true, actors };
    case 'conversations.history':
      return { ok: true, conversation: conversations.find((row) => row.conversation_id === payload.cid), history: [
        { id: 'previous-message', from: 'user', text: 'Plan the community event.', ts: '2026-11-24T10:00:00.000Z' },
      ], next_cursor: null };
    case 'personal_bot.binding': {
      if (!conversations.find(row => row.conversation_id === payload.cid)?.personal_bot_agent_id) return { ok: true, binding: null };
      await botBindingGate;
      const spaceId = conversations.find(row => row.conversation_id === payload.cid)?.space_id || null;
      const space = spaces.find(item => item.space_id === spaceId);
      return { ok: true, binding: { agentId: bot.agent_id, bot,
        spaceId, spaceName: space?.name || null,
        availability: spaceId && !space ? { canSend: false, reason: 'space_unavailable' } : { canSend: true } } };
    }
    case 'cogseed.task.conversation': {
      const tasks = [
        { taskId: 'task-1', title: 'Community plan', status: 'completed', outputs: [output] },
        { taskId: 'task-2', title: 'Review plan', status: 'failed', outputs: [],
          publication: { status: 'failed', requested: 1, delivered: 0 },
          resultDeliveryState: resultRecovered ? 'delivered' : 'pending-recovery',
          actions: { recoverResult: !resultRecovered, retry: true } },
        { taskId: 'task-3', title: 'Confirm the plan', status: 'waiting_user', outputs: [], actions: { abort: true } },
      ].map(task => ({ ...task, rootTaskId: task.taskId, conversationId: payload.conversationId || cid,
        agentId: bot.agent_id, executionKind: 'cogseed-native', children: [] }));
      return { ok: true, conversationId: payload.conversationId || cid, tasks, roots: tasks };
    }
    case 'p3394.execution.list': return { ok: true, executions: [{
      executionId: 'legacy-proof', conversationId: cid, cli: 'codex', kind: 'local-agent',
      receiptId: 'receipt-proof',
      status: 'completed', title: 'Independent CLI receipt', permissionMode: 'read-only',
      startedAt: '2026-11-24T10:00:00Z',
    }, { executionId: 'matched-proof', taskId: 'task-1', conversationId: cid,
      receiptId: 'matched-receipt', status: 'completed', permissionMode: 'read-only',
      startedAt: '2026-11-24T10:00:00Z' }] };
    case 'p3394.contextReuseReceipt.read': return new Promise(resolve => {
      releaseReceipt = response => resolve(response || { ok: true, receipt: { sourceSessionId: 'Preserved CLI receipt', permissionMode: 'read-only' } });
    });
    case 'conversations.files.list': return { ok: true, root: temporary, rootExists: true,
      items: [{ name: output.name, path: output.realPath, type: 'file' }] };
    case 'cogseed.task.action':
      taskActions.push(payload);
      assert.equal(payload.action, 'recover-result');
      assert.equal(payload.taskId, 'task-2');
      resultRecovered = true;
      return { ok: true };
    case 'cogseed.task.evidence':
      return { ok: true, ...(payload.taskId === 'task-2' ? {
        delegation: { peerId: delegationPeer.agentId, state: 'awaiting_reconciliation' },
      } : {}) };
    case 'personal_bot.routines': return { ok: true, routines: [] };
    case 'personal_bot.list_rules': return { ok: true, rules: [] };
    case 'personal_bot.delegation_peers': return { ok: true, peers: [delegationPeer] };
    case 'personal_bot.background': return { ok: true, scheduling: true };
    case 'workspace.statPath':
      return payload.cid === cid && payload.path === output.realPath
        ? { ok: true, exists: true, isFile: true, path: output.realPath }
        : { ok: false };
    default: return { ok: false, error: 'unavailable in isolated layout fixture' };
  }
});

async function exercise(width, botName) {
  const failures = [];
  const query = selector => document.querySelector(selector);
  const tab = value => '#personal-bot-details-navigation [data-ui-tab="' + value + '"]';
  const host = '#chat-side-host';
  const output = '#chat-side-workbench [data-personal-bot-output]';
  const nextFrame = () => new Promise(requestAnimationFrame);
  const waitFor = async (predicate, label) => {
    for (let frame = 0; frame < 120; frame++) {
      if (predicate()) return;
      await nextFrame();
    }
    throw new Error(width + 'px: timed out waiting for ' + label);
  };
  const check = (condition, label) => {
    if (!condition) failures.push(width + 'px: ' + label);
  };
  const reachable = (selector, state) => {
    const el = query(selector);
    const rect = el?.getBoundingClientRect();
    const atCenter = rect && document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    const hit = rect && rect.width > 0 && rect.height > 0
      && rect.left >= -1 && rect.right <= innerWidth + 1
      && el.contains(atCenter);
    check(hit, state + ' must expose ' + selector + (rect
      ? ` (x=${Math.round(rect.left)}, width=${Math.round(rect.width)}, hit=${atCenter?.className})` : ''));
    return el;
  };
  const checkChat = state => {
    reachable('#panel-conversation .chat-rich-editor, #chat-input:not(.chat-rich-source)', state);
    reachable('#chat-send-btn', state);
    reachable('[data-personal-bot-show-details]', state);
  };

  check(innerWidth === width, 'fixture must apply the requested viewport');
  check(!!query('[data-personal-bot-assistant-menu]'), 'approved assistant menu must exist');
  check(query('#personal-bot-workspace-tabs').textContent.trim() === '', 'retired navigation must not repeat chat/task/rule/routine entries');
  const assistantAvatar = reachable('#chat-header-meta .chat-header-meta-member', 'personal assistant header');
  reachable('#chat-header-meta .chat-header-meta-text', 'personal assistant header');
  check(assistantAvatar?.style.getPropertyValue('--avatar-bg') === '#112233', 'header uses the bound avatar');
  check(query('#chat-header-meta .chat-header-meta-text').textContent.trim() === botName, 'header shows only the bound assistant name');
  check(document.querySelectorAll('#chat-header-meta .chat-header-meta-member').length === 1, 'personal assistant header has one avatar');
  checkChat('chat');
  check(!query('[data-personal-bot-new-session]'), 'header does not repeat the sidebar new-task entry');
  if (width <= 600) {
    const expand = '#task-nav-btn';
    const expandButton = reachable(expand, 'compact shell');
    if (expandButton?.getClientRects().length) {
      expandButton.click();
      reachable('[data-assistant-shell-directory]', 'expanded sidebar');
      reachable('#new-chat-btn', 'expanded sidebar');
      reachable('#task-nav-btn', 'expanded sidebar').click();
      check(document.activeElement === query(expand), 'sidebar close returns focus to expand');
      checkChat('chat after closing the sidebar');
    }
  }

  reachable('[data-personal-bot-show-details]', 'chat').click();
  await waitFor(() => !query('#chat-side-workbench').hidden && query(output), 'task deliverable');
  checkChat('open tasks');
  reachable('#chat-side-close', 'open tasks');
  check(query('#personal-bot-details-navigation').querySelectorAll('[role="tab"]').length === 5,
    'details use one row of the five original destinations at every width');
  for (const [value, pane] of [['source', 'source'], ['agents', 'proof'], ['assets', 'assets'], ['tasks', 'runs']]) {
    reachable(tab(value), 'single-level details').click();
    await waitFor(() => query('[data-run-context-pane="' + pane + '"]') && !query('[data-run-context-pane="' + pane + '"]').hidden, pane + ' destination');
    check(!query('#conversation-info-body [data-run-context-tab]'), 'no nested navigation in ' + value);
    check(getComputedStyle(query('.chat-side-workbench-bar')).display === 'none', 'no redundant current-conversation bar');
  }
  check(query('#personal-bot-details-content').contains(query('#chat-side-workbench-body'))
    && query('#personal-bot-details-content').contains(query('#conversation-info-panel')), 'task and context share a single scroll host');
  check(!query('#conversation-info-body').textContent.includes('Community plan'), 'native task already shown in the workbench must not repeat in run context');
  check(!!query('#conversation-info-body [data-receipt-container="legacy-proof"]'), 'deduplication keeps independent CLI receipts reachable');
  check(!!query('#conversation-info-body [data-receipt-container="matched-proof"]'), 'deduplication keeps a linked receipt even when its legacy cli field is absent');
  if (width === 1290) {
    await ConversationInfo.refresh(currentCid);
    await waitFor(() => !!query('[data-receipt-execution-id="legacy-proof"]'), 'original CLI receipt control');
    const receipt = query('[data-receipt-container="legacy-proof"]');
    const receiptToggle = query('[data-receipt-execution-id="legacy-proof"]');
    receiptToggle.click();
    await nextFrame();
    _pbRenderPane();
    check(query('[data-receipt-container="legacy-proof"]') === receipt,
      'background task repaint preserves the mounted pending receipt node');
    await window.cogseed.invoke('log.record', { module: 'layout-release-receipt', level: 'info', message: 'release synthetic receipt' });
    await waitFor(() => receipt.dataset.loaded === '1', 'receipt response');
    check(!receipt.hidden && receipt.isConnected && receipt.textContent.includes('Preserved CLI receipt'), 'pending receipt response remains visible after repaint');
    check(!receiptToggle.disabled, 'resolved receipt toggle is enabled for collapse and reopen');
    _pbRenderPane();
    check(query('[data-receipt-container="legacy-proof"]') === receipt && !receipt.hidden, 'loaded receipt remains expanded on background repaint');
    const originalT = t;
    try {
      // Replace the translation boundary, then use the public presentation seam.
      // No settings are written by this isolated locale-change scenario.
      t = (key, vars) => key === 'conversation_info.carried.receipt_hide' ? 'Translated receipt toggle'
        : key === 'conversation_info.carried.receipt_permission' ? 'Translated receipt permission' : originalT(key, vars);
      ConversationInfo.refreshPresentation();
      check(receiptToggle.textContent === 'Translated receipt toggle' && receipt.textContent.includes('Translated receipt permission'),
        'cached receipt and toggle retranslate in place without losing node identity');
    } finally { t = originalT; ConversationInfo.refreshPresentation(); }
    const emptyToggle = query('[data-receipt-execution-id="matched-proof"]');
    emptyToggle.click();
    await nextFrame();
    await window.cogseed.invoke('log.record', { module: 'layout-release-receipt', level: 'info', message: 'release empty receipt', data: { empty: true } });
    await waitFor(() => !emptyToggle.disabled, 'empty receipt remains retryable');
    ConversationInfo.refreshPresentation();
    check(!query('[data-receipt-execution-id="matched-proof"]').disabled, 'refresh does not permanently cache a disabled failed receipt control');
    reachable(tab('source'), 'file source').click();
    await waitFor(() => !!query('#conversation-info-body .conversation-info-file-menu-btn'), 'source file menu');
    await ConversationInfo.refresh(currentCid);
    await nextFrame();
    query('#conversation-info-body .conversation-info-file-menu-btn').click();
    const fileMenu = query('.conversation-info-file-menu');
    check(fileMenu?.style.display !== 'none', 'source file menu opens');
    query('#personal-bot-details-content').dispatchEvent(new Event('scroll'));
    check(fileMenu?.style.display === 'none', 'shared content scrolling closes the file menu');
    reachable(tab('tasks'), 'return to task').click();
    await nextFrame();
    // Exercise host chrome before a file preview/ask-aside has ever called
    // bindSideHost. The workbench must initialize its own hosting dependency.
    const wasWide = query(host).classList.contains('is-wide');
    reachable('#chat-side-wide', 'first workbench open').click();
    check(query(host).classList.contains('is-wide') !== wasWide, 'first-open width action must work before any file preview');
    reachable('#chat-side-wide', 'restore workbench width').click();
    reachable('#chat-side-close', 'first workbench open').click();
    await nextFrame();
    check(query(host).hidden, 'first-open close must work before any file preview');
    reachable('[data-personal-bot-show-details]', 'reopen workbench').click();
    await waitFor(() => !query('#chat-side-workbench').hidden, 'reopened first workbench');
    const chat = query('.chat-main-pane').getBoundingClientRect();
    const pane = query(host).getBoundingClientRect();
    check(Math.abs(chat.right - pane.left) < 1, 'desktop keeps chat and workbench side by side');
    const evidenceBody = (taskId) => query('[data-personal-bot-evidence-body="' + taskId + '"]');
    query('[data-personal-bot-evidence="task-1"]').click();
    await waitFor(() => evidenceBody('task-1').textContent.includes('This task has no evidence to show'), 'non-delegated task evidence');
    query('[data-personal-bot-evidence="task-2"]').click();
    await waitFor(() => evidenceBody('task-2').textContent.includes('Event reviewer'), 'delegated task evidence');
    check(evidenceBody('task-2').textContent.includes('Result unconfirmed'), 'delegated task does not overstate receipt status');
    check(!evidenceBody('task-1').textContent.includes('Event reviewer'), 'peer is absent from the non-delegated task');
    query('[data-personal-bot-evidence="task-2"]').click();
    query('[data-personal-bot-evidence="task-1"]').click();
    reachable(tab('agents'), 'details').click();
    await waitFor(() => !query('#conversation-info-panel').hidden, 'existing Agent view');
    check(query('#personal-bot-details-navigation').querySelectorAll('[role="tab"]').length === 5,
      'task details must expose the five original destinations in a single navigation row');
    check(!query('#conversation-info-body [data-run-context-tab]'),
      'hosted details must not repeat a second run/source/proof/assets navigation row');
    check(query('#chat-side-workbench').contains(query('#conversation-info-panel')), 'Agent view reuses the original panel inside the same host');
    check(query('#chat-side-workbench-body').hidden, 'Agent view hides task contents without duplicating them');
    check(getComputedStyle(query('#chat-side-workbench-body')).display === 'none', 'task contents must actually leave layout in Agent view');
    reachable(tab('terminal'), 'details').click();
    await waitFor(() => !query('#terminal-panel').hidden, 'existing terminal');
    check(query('#chat-side-workbench').contains(query('#terminal-panel')), 'terminal reuses its original DOM');
    check(query('#conversation-info-panel').hidden, 'switching to terminal hides Agent view');
    reachable(tab('tasks'), 'details').click();
    await waitFor(() => !query('#chat-side-workbench-body').hidden, 'return to task contents');
    check(query('#terminal-panel').hidden, 'terminal is hidden on switch, not disposed');
    reachable(tab('terminal'), 'details').click();
    await waitFor(() => !query('#terminal-panel').hidden, 'reopen terminal');
    reachable(tab('tasks'), 'details').click();
    ConversationInfo.openAndSetTab('source');
    await waitFor(() => query('[data-run-context-pane="source"]') && !query('[data-run-context-pane="source"]').hidden, 'external source landing');
    check(!query('#conversation-info-panel').hidden && !query('#chat-side-host').hidden,
      'existing source entry must remain open in the shared host');
    check(!query('[data-run-context-pane="source"]').hidden, 'existing source entry must keep its requested landing');
    ConversationInfo.openAndSetTab('runs');
    await waitFor(() => query('[data-run-context-pane="runs"]') && !query('[data-run-context-pane="runs"]').hidden, 'external runs landing');
    check(!query('[data-run-context-pane="runs"]').hidden, 'resume/runs entry must keep its requested landing');
    reachable(tab('tasks'), 'details').click();
    await nextFrame();
    query(tab('tasks')).focus();
    for (const expected of ['source', 'agents', 'assets', 'terminal', 'tasks']) {
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      await nextFrame();
      await nextFrame();
      check(document.activeElement?.dataset.uiTab === expected, 'keyboard cycle stays on ' + expected + ' after async layout callbacks');
    }
    reachable(tab('tasks'), 'details').click();
  }
  // The constrained lower pane scrolls independently; the whole task card is
  // not expected to fit above its fold, but its original output stays usable.
  query(output).scrollIntoView({ block: 'nearest' });
  await nextFrame();
  reachable(output, 'open tasks').click();
  await waitFor(() => !query('#chat-side-browser').hidden, 'deliverable preview');
  check(query('#chat-side-browser-name').textContent === 'community-plan.html', 'opens the selected deliverable');
  reachable('#chat-side-close', 'deliverable preview').click();
  await waitFor(() => query(host).hidden, 'closed preview');
  checkChat('chat after closing preview');

  for (const name of ['rules', 'routines']) {
    reachable('[data-personal-bot-assistant-menu] > summary', 'assistant menu').click();
    await nextFrame();
    reachable('[data-personal-bot-navigation="' + name + '"]', 'assistant menu').click();
    await waitFor(() => !query('#chat-side-workbench').hidden, name + ' pane');
    check(query('#personal-bot-details-navigation').hidden, name + ' belongs to the assistant rather than task tabs');
    checkChat('open ' + name);
  }
  reachable('#chat-side-close', 'assistant view').click();
  await waitFor(() => query(host).hidden, 'close returns to chat');
  return failures;
}

app.whenReady().then(async () => {
  let window;
  try {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] },
      (_details, callback) => callback({ cancel: true }));
    window = new BrowserWindow({ show: false, width: 1290, height: 800, webPreferences: {
      sandbox: true, contextIsolation: true, backgroundThrottling: false,
      preload: path.join(root, 'src/main/preload.js'),
    } });
    await window.loadFile(path.join(root, 'src/renderer/index.html'));
    await Promise.race([bootReady, new Promise((_, reject) => {
      setTimeout(() => reject(new Error('Renderer boot timeout')), 10000).unref();
    })]);
    const web = window.webContents;
    const run = async code => {
      try { return await web.executeJavaScript(code); }
      catch (error) { throw new Error('Renderer execution failed: ' + code + '\n' + error.stack); }
    };
    const view = target => `setView('conversation', ${JSON.stringify(target)});`;
    const header = `({
      title: document.querySelector('#chat-header-title').textContent,
      name: document.querySelector('#chat-header-meta .chat-header-meta-text')?.textContent.trim() || '',
      avatars: document.querySelectorAll('#chat-header-meta .chat-header-meta-member').length
    })`;
    await run(`(async () => {
      await loadConversations();
      await loadAgents(false, { summary: true });
      ${view(groupCid)}
    })()`);
    const groupHeader = await run(`(async () => {
      for (let frame = 0; frame < 120; frame++) {
        if (${header}.avatars === 3) break;
        await new Promise(requestAnimationFrame);
      }
      return ${header};
    })()`);
    assert.deepEqual(groupHeader, { title: 'Group chat', name: '2 agents', avatars: 3 });
    let releaseBinding;
    botBindingGate = new Promise(resolve => { releaseBinding = resolve; });
    assert.deepEqual(await run(`${view(cid)} ${header}`), {
      title: 'Event planning', name: cachedBot.name, avatars: 1,
    });
    assert.deepEqual(await run(`${view(groupCid)} ${header}`), groupHeader);
    releaseBinding();
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    assert.deepEqual(await run(header), groupHeader, 'late Bot binding stays out of the group header');
    await run(`(async () => {
      ${view(cid)}
      await syncPersonalBotWorkbench(${JSON.stringify(cid)});
    })()`);
    const sidebarPreference = "localStorage.getItem('cogseed:sidebar-collapsed')";
    const preferredCollapsed = await run(sidebarPreference);
    web.debugger.attach();
    for (const width of widths) {
      await web.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
        width, height: width === 390 ? 600 : 800, deviceScaleFactor: 1, mobile: false,
      });
      // At 768px exercise a wide saved sidebar, as applied by sidebar-resize.js.
      await run(width === 768
        ? "document.documentElement.style.setProperty('--sidebar-width', '480px')"
        : "document.documentElement.style.removeProperty('--sidebar-width')");
      await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      failures.push(...await run(`(${exercise.toString()})(${width}, ${JSON.stringify(bot.name)})`));
    }
    await web.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
    assert.equal(await run(sidebarPreference), preferredCollapsed,
      'compact navigation should preserve the desktop sidebar preference');
    assert.ok(await run("document.querySelector('.sidebar').getBoundingClientRect().width > 0"),
      'restoring desktop width should restore the expanded sidebar');
    for (const width of widths) {
      await web.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
        width, height: 800, deviceScaleFactor: 1, mobile: false,
      });
      const before = personalBotOpens.length;
      const grouped = await run(`(async () => {
        setView('personal-bots');
        await loadPersonalBotDirectory(${JSON.stringify(bot.agent_id)});
        const body = document.querySelector('#personal-bot-directory-body');
        return {
          labels: Array.from(body.querySelectorAll('.ui-accordion__title')).map(node => node.textContent),
          chats: Array.from(body.querySelectorAll('[data-personal-bot-directory-session]')).map(node => node.getAttribute('data-personal-bot-directory-session')),
          overflow: body.scrollWidth > body.clientWidth + 1,
        };
      })()`);
      assert.deepEqual(grouped.labels, ['Default space', 'Marketing', 'Engineering']);
      assert.deepEqual(grouped.chats, [cid, marketingCid, engineeringCid]);
      assert.equal(grouped.overflow, false, width + 'px grouped history does not overflow');
      assert.equal(personalBotOpens.length, before, 'browsing grouped history does not open or create a chat');
      const unified = await run(`(async () => {
        document.querySelector('#task-nav-btn').click();
        document.querySelector('#new-chat-btn').click();
        const list = document.querySelector('#conversation-list');
        const labels = () => Array.from(list.querySelectorAll('.ui-accordion__title')).map(node => node.textContent);
        const allLabels = labels();
        const allChats = Array.from(list.querySelectorAll('.conv-item')).map(node => node.dataset.cid);
        await navigatePersonalBot('${bot.agent_id}');
        document.querySelector('#new-chat-btn').click();
        for (let frame = 0; frame < 120; frame++) {
          if (list.querySelector('.conv-item')) break;
          await new Promise(requestAnimationFrame);
        }
        const assistantLabels = labels();
        const assistantChats = Array.from(list.querySelectorAll('.conv-item')).map(node => node.dataset.cid);
        const assistant = getNewTaskAssistant();
        const view = currentView;
        const recipient = getChatRecipient('new-chat');
        const duplicatePicker = !!document.querySelector('#personal-bot-task-assistant');
        const styleOf = selector => getComputedStyle(document.querySelector(selector));
        const titleStyle = styleOf('#conversation-list .ui-accordion__title');
        const choices = document.querySelector('#personal-bot-choices');
        const choiceButtons = Array.from(choices.querySelectorAll('.ui-button'));
        const squirrel = document.querySelector('.new-chat-input-area .chat-input-squirrel').getBoundingClientRect();
        const typography = {
          pageTitle: styleOf('#panel-new-chat .ui-page-header__title').fontSize,
          greeting: styleOf('.new-chat-greeting').fontSize,
          spaceTitle: titleStyle.fontSize,
          spaceWeight: titleStyle.fontWeight,
          chevron: styleOf('#conversation-list .ui-accordion__chevron').width,
          summaryHeight: document.querySelector('#conversation-list summary').getBoundingClientRect().height,
          countEdges: Array.from(list.querySelectorAll('.ui-accordion__meta')).map(node => Math.round(node.getBoundingClientRect().right)),
          count: styleOf('#conversation-list .ui-accordion__meta').fontSize,
          composer: ['.new-chat-input-area textarea', '.new-chat-input-area .chat-rich-editor']
            .map(selector => ({ size: styleOf(selector).fontSize, line: styleOf(selector).lineHeight })),
          actionFonts: choiceButtons.map(button => getComputedStyle(button).fontSize),
          actionHeights: choiceButtons.map(button => button.getBoundingClientRect().height),
          overlapsDecoration: choiceButtons.some(button => {
            const rect = button.getBoundingClientRect();
            return rect.left < squirrel.right && rect.right > squirrel.left && rect.top < squirrel.bottom && rect.bottom > squirrel.top;
          }),
        };
        const overflow = document.querySelector('#panel-new-chat').scrollWidth > document.querySelector('#panel-new-chat').clientWidth + 1;
        setChatRecipient('new-chat', { kind: 'commander' });
        setChatRecipient('new-chat', { kind: 'agent', id: '${bot.agent_id}' });
        for (let frame = 0; frame < 120; frame++) {
          if (list.querySelector('.conv-item')) break;
          await new Promise(requestAnimationFrame);
        }
        const composerAssistant = getNewTaskAssistant()?.agent_id;
        setChatRecipient('new-chat', { kind: 'agent', id: '${anotherAgent.id}' });
        const ordinaryRecipientPreserved = getNewTaskAssistant() === null && getChatRecipient('new-chat').id === '${anotherAgent.id}';
        setChatRecipient('new-chat', { kind: 'commander' });
        return { allLabels, allChats, assistantLabels, assistantChats, assistant, view, recipient, duplicatePicker,
          composerAssistant, ordinaryRecipientPreserved, typography, overflow,
          cleared: getNewTaskAssistant() === null,
          groupRestored: !!list.querySelector('[data-cid="${groupCid}"]') };
      })()`);
      assert.deepEqual(unified.allLabels, ['Default space', 'Marketing', 'Engineering']);
      assert.deepEqual(unified.assistantLabels, unified.allLabels, 'both entrances use the same space classification');
      assert.ok(unified.allChats.includes(groupCid) && unified.allChats.includes(ordinaryCid), 'ordinary and group histories remain accessible');
      assert.deepEqual(unified.assistantChats, [cid, marketingCid, engineeringCid]);
      assert.equal(unified.assistant.agent_id, bot.agent_id);
      assert.equal(unified.view, 'new-chat', 'assistant and new task open the same preparation page');
      assert.equal(unified.duplicatePicker, false, 'new task has no duplicate assistant dropdown above the composer');
      assert.equal(unified.recipient.kind, 'agent');
      assert.equal(unified.recipient.id, bot.agent_id);
      assert.equal(unified.composerAssistant, bot.agent_id, 'composer selection binds the same personal assistant');
      assert.equal(unified.ordinaryRecipientPreserved, true, 'ordinary agents retain their existing route');
      assert.equal(unified.typography.pageTitle, '15px');
      assert.equal(unified.typography.greeting, '22px', 'greeting uses the existing heading token, not display size');
      assert.equal(unified.typography.spaceTitle, '13px', 'space groups match the established sidebar density');
      assert.equal(unified.typography.spaceWeight, '400', 'space labels do not compete with the page title');
      assert.equal(unified.typography.chevron, '8px', 'sidebar disclosure uses a compact navigation arrow');
      if (width > 600) assert.equal(unified.typography.summaryHeight, 28, 'space headers keep compact navigation height');
      if (width > 600) assert.equal(new Set(unified.typography.countEdges).size, 1, 'default and named spaces share aligned count and action columns');
      assert.equal(unified.typography.count, '12px', 'metadata remains readable');
      assert.ok(unified.typography.composer.every(style => style.size === '15px'), 'source and rich editor use body typography');
      assert.equal(new Set(unified.typography.composer.map(style => style.line)).size, 1, 'composer layers retain matching glyph layout');
      assert.ok(unified.typography.actionFonts.every(size => size === '13px'));
      assert.ok(unified.typography.actionHeights.every(height => height === 28));
      assert.equal(unified.typography.overlapsDecoration, false, width + 'px actions must not overlap the squirrel');
      assert.equal(unified.cleared && unified.groupRestored, true, 'clearing assistant restores the shared history');
      assert.equal(unified.overflow, false, width + 'px task preparation does not overflow');
      assert.equal(personalBotOpens.length, before, 'assistant selection does not create a conversation');
      const emptySpace = await run(`(() => {
        const original = _sidebarSpaces;
        _sidebarSpaces = [...original, { space_id: 'empty-layout-space', name: 'A very long independent space name that should remain on one line' }];
        const list = document.querySelector('#conversation-list');
        renderTaskConversationList(list);
        const group = Array.from(list.querySelectorAll('.ui-accordion__item')).at(-1);
        const empty = getComputedStyle(group.querySelector('.personal-bot-space-empty'));
        const actions = group.querySelector('.personal-bot-space-actions');
        const createButton = actions.querySelector('[data-personal-bot-directory-new]');
        const create = createButton.getBoundingClientRect();
        const menu = actions.querySelector('[data-conv-space-more]').getBoundingClientRect();
        const result = { size: empty.fontSize, line: empty.lineHeight,
          menuLabel: actions.querySelector('[data-conv-space-more]').getAttribute('aria-label'),
          createLabel: createButton.getAttribute('aria-label'),
          actionsInHeader: !!actions.closest('summary'),
          groupHeight: group.getBoundingClientRect().height,
          actionsAligned: Math.abs(create.top - menu.top) < 1,
          overflow: list.scrollWidth > list.clientWidth + 1 };
        const wasOpen = group.open;
        createButton.click();
        result.actionPreservesDisclosure = group.open === wasOpen;
        result.preparedSpace = getNewChatSpaceId();
        _sidebarSpaces = original;
        renderTaskConversationList(list);
        return result;
      })()`);
      assert.equal(emptySpace.size, '12px', 'empty-space text is metadata, not a body heading');
      assert.equal(emptySpace.line, '19.2px');
      assert.ok(emptySpace.menuLabel, 'the compact space action retains its accessible name');
      assert.ok(emptySpace.createLabel, 'the header new-conversation action retains its accessible name');
      assert.equal(emptySpace.actionsInHeader, true, 'space actions do not occupy a separate body row');
      assert.equal(emptySpace.actionPreservesDisclosure, true, 'header actions do not toggle the containing space');
      assert.equal(emptySpace.preparedSpace, 'empty-layout-space', 'header creation keeps the selected space without creating a conversation');
      assert.equal(personalBotOpens.length, before, 'header new action only prepares a conversation');
      if (width > 600) assert.ok(emptySpace.groupHeight <= 56, 'expanded empty spaces remain compact');
      assert.equal(emptySpace.actionsAligned, true, 'space actions share one baseline');
      assert.equal(emptySpace.overflow, false, width + 'px long space names do not widen the sidebar');
      await run(`(async () => { setView('personal-bots'); await loadPersonalBotDirectory(${JSON.stringify(bot.agent_id)}); })()`);
    }
    await run("document.querySelector('#personal-bot-directory-body .ui-accordion__item summary').focus()");
    web.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
    web.sendInputEvent({ type: 'char', keyCode: '\r' });
    web.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
    await run('new Promise(resolve => requestAnimationFrame(resolve))');
    assert.equal(await run("document.querySelector('#personal-bot-directory-body .ui-accordion__item').open"), false,
      'space groups support native keyboard disclosure');
    await run(`document.querySelector('#personal-bot-directory-body [data-personal-bot-directory-session="${marketingCid}"]').click()`);
    assert.equal(await run('currentCid'), marketingCid, 'explicit selection opens the original scoped conversation');
    await run(`(async () => { setView('personal-bots'); await loadPersonalBotDirectory(${JSON.stringify(bot.agent_id)}); })()`);
    await run("document.querySelector('#personal-bot-directory-body [data-personal-bot-directory-new=\"sp_marketing\"]').click()");
    assert.equal(await run('currentView'), 'new-chat');
    assert.equal(await run('getNewChatSpaceId()'), 'sp_marketing');
    assert.equal(personalBotOpens.length, 0, 'space new action only prepares a conversation');
    await run(`(async () => {
      ensureModelConfigured = () => true;
      sendInCurrentConversation = async (content, extra) => {
        window.__fixtureLastSend = { cid: currentCid, content, extra };
        return { started: true, aborted: false, errored: false, result: 'success' };
      };
      document.querySelector('#new-chat-input').value = 'Prepare a community event plan';
      await handleNewChatSubmit();
    })()`);
    assert.equal(await run('currentCid'), 'created-space-fixture-1', 'submission creates the assistant conversation');
    assert.deepEqual(personalBotOpens.at(-1), { agentId: bot.agent_id, mode: 'new', spaceId: 'sp_marketing' });
    assert.equal(await run('window.__fixtureLastSend.cid'), 'created-space-fixture-1');
    assert.equal(await run('window.__fixtureLastSend.extra.recipient_agent_id'), bot.agent_id);
    await run('syncPersonalBotWorkbench(currentCid)');
    await run("document.querySelector('#new-chat-btn').click()");
    assert.equal(await run('currentView'), 'new-chat');
    assert.equal(await run('getNewChatSpaceId()'), 'sp_marketing');
    assert.equal(personalBotOpens.length, 1, 'sidebar new task waits for submission');
    await run(`(async () => {
      document.querySelector('#new-chat-input').value = 'Continue another event plan';
      await handleNewChatSubmit();
    })()`);
    assert.equal(await run('currentCid'), 'created-space-fixture-2');
    assert.deepEqual(personalBotOpens.at(-1), { agentId: bot.agent_id, mode: 'new', spaceId: 'sp_marketing' });
    await run(`(async () => {
      document.querySelector('#task-nav-btn').click();
      document.querySelector('#new-chat-btn').click();
      if (getNewTaskAssistant() !== null) throw new Error('new task leaked the previous assistant');
      document.querySelector('#new-chat-input').value = 'Start an ordinary conversation';
      await handleNewChatSubmit();
    })()`);
    assert.equal(await run('currentCid'), 'created-ordinary-1');
    assert.equal(terminalCreates, 1, 'switching views reuses the existing shell rather than creating another PTY');
    assert.equal(await run("document.querySelector('#terminal-panel').parentNode.classList.contains('chat-main-pane')"), true,
      'ordinary chat restores the original terminal location');
    assert.equal(await run("document.querySelector('#conversation-info-panel').parentNode.classList.contains('chat-container')"), true,
      'ordinary chat restores the original info-panel location');
    assert.equal(await run("document.querySelector('#panel-conversation').classList.contains('has-personal-bot-navigation')"), false,
      'ordinary chat retains the original navigation');
    assert.equal(personalBotOpens.length, 2, 'ordinary submission does not reuse the previous assistant');
    assert.equal(ordinaryCreates.length, 1);
    await run(`(async () => {
      setView('conversation', 'created-space-fixture-2');
      await syncPersonalBotWorkbench(currentCid);
      await openPersonalBotWorkbenchPane(currentCid);
      document.querySelector('[data-personal-bot-reply="task-3"]').click();
    })()`);
    assert.equal(await run('_personalBotPane.section'), 'chat', 'confirmation returns to the existing chat');
    assert.equal(await run("document.querySelector('#chat-side-host').hidden"), true, 'confirmation closes the details pane');
    assert.equal(await run("document.activeElement.matches('.chat-rich-editor, #chat-input')"), true,
      'confirmation focuses the composer without submitting or approving');
    await run("runPersonalBotTaskAction('task-2', 'recover-result')");
    assert.deepEqual(taskActions, [{ taskId: 'task-2', action: 'recover-result' }], 'redelivery does not retry execution');
    assert.equal(await run("!!document.querySelector('[data-personal-bot-task-action=\"recover-result\"]')"), false,
      'delivery recovery re-reads the recorded state');
    await run(`(async () => {
      uiConfirm = async () => true;
      await _deleteSpaceWithConfirm('sp_marketing');
    })()`);
    assert.equal(await run('getPersonalBotConversationBinding(currentCid).spaceId'), 'sp_marketing');
    assert.equal(await run('getPersonalBotConversationBinding(currentCid).availability.canSend'), false);
    assert.equal(await run("document.querySelector('[data-personal-bot-new-session]')"), null);
    assert.equal(await run("document.querySelector('[data-personal-bot-task-action=\"retry\"]').disabled"), true);
    assert.equal(await run("document.querySelector('#chat-side-workbench-body').textContent.includes(t('personal_bot.binding_space_unavailable'))"), true);
    assert.equal(await run("Array.from(document.querySelectorAll('#chat-side-workbench-body .ui-status-pill')).every(element => element.scrollWidth <= element.clientWidth + 1)"), true,
      'long permission explanations do not overflow non-wrapping status pills');
    assert.equal(await run('document.documentElement.scrollWidth > innerWidth'), false, 'the unavailable state fits the narrow viewport');
    const sentBefore = await run('JSON.stringify(window.__fixtureLastSend)');
    await run(`(async () => {
      uiAlert = async message => { window.__fixtureAlert = message; };
      document.querySelector('#chat-input').value = 'Do not execute in a deleted space';
      await handleChatSubmit();
    })()`);
    assert.equal(await run('JSON.stringify(window.__fixtureLastSend)'), sentBefore, 'an unavailable binding cannot submit');
    assert.equal(await run('window.__fixtureAlert'), table['personal_bot.binding_unavailable']);
    assert.equal(personalBotOpens.length, 2, 'confirmation, redelivery and deletion never create another conversation');
  } catch (error) {
    failures.push(error.stack || String(error));
  } finally {
    window?.destroy();
    fs.rmSync(temporary, { recursive: true, force: true });
    process.stdout.write(JSON.stringify({ widths, failures }) + '\n', () => app.exit(failures.length ? 1 : 0));
  }
});
