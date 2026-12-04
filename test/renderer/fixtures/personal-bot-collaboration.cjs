// Real preload/index/classic Renderer, synthetic read-only IPC, temporary
// Electron profile and blocked network. No application backend or model starts.
const { app, BrowserWindow, ipcMain, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '../../..');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-collaboration-'));
app.setPath('userData', path.join(temporary, 'electron'));
const table = require('../../../src/renderer/locales/en.json');
const cid = 'collaboration-fixture-a';
const otherCid = 'collaboration-fixture-b';
const ordinaryCid = 'collaboration-fixture-ordinary';
const rootId = 'cogseed-task-fixture-root';
const childId = 'cogseed-task-fixture-policy';
const grandchildId = 'cogseed-task-fixture-tool';
const defaultUpgradeOnly = process.env.COGSEED_DEFAULT_UPGRADE_ONLY === '1';
const bot = { agent_id: 'expense-fixture', name: 'Expense Review Assistant', source: 'custom', enabled: true,
  icon: 'squirrel-round-glasses', color: 'mint' };
const conversations = [
  { conversation_id: cid, title: 'Synthetic expense review', personal_bot_agent_id: bot.agent_id, commander_in_chat: true },
  { conversation_id: otherCid, title: 'Separate synthetic task', personal_bot_agent_id: bot.agent_id, commander_in_chat: true },
  { conversation_id: ordinaryCid, title: 'Ordinary synthetic chat', kind: 'normal' },
];
if (defaultUpgradeOnly) conversations.push(
  {conversation_id:'old-finance',title:'Old finance conversation',kind:'normal',space_id:'finance-fixture'},
  {conversation_id:'old-group',title:'Existing group conversation',kind:'group',agent_ids:['one','two']},
  {conversation_id:'old-channel',title:'Existing channel conversation',kind:'normal',channel_platform:'feishu_lark'});
const actors = [{ id: bot.agent_id, kind: 'agent', name: bot.name },
  { id: 'policy-fixture', kind: 'agent', name: 'Policy Assistant' }];
const reads = [];
const writes = [];
const failures = [];
const streams = [];
const screenshots = [];
const cancelledWatches = [];
const widths = [1290, 390];
let revision = 0;
const currentRunOnly = process.env.COGSEED_CURRENT_RUN_ONLY === '1';
const frontendAlignmentOnly = process.env.COGSEED_FRONTEND_ALIGNMENT_ONLY === '1';
let inspectorStatus = 'running';
let inspectorEmpty = false;
let inspectorOutputs = true;
let inspectorGenericTitle = false;
let failTaskDetailsNative = false;
const collectionOutputs = [
  ['failed', undefined], ['timeout', undefined], ['skipped', 'not_indexable'], ['skipped', undefined],
].map(([status, reason], index) => ({ name: `collection-${index}.md`, receiptRef: `collection-${index}`,
  snapshotPath: `/synthetic-snapshots/version-${index}/collection-${index}.md`, version: String(index).repeat(64),
  collection: { status, ...(reason ? { reason } : {}) } }));
let holdEvidence = false;
const pendingEvidence = [];
let completeBoot;
const boot = new Promise(resolve => { completeBoot = resolve; });
const report = { failures, writes, widths, screenshots, cancelledWatches };

function projection(conversationId) {
  const common = { conversationId, outputs: [], sessionId: 'cogseed-session-fixture',
    createdAt: '2026-11-27T10:00:00Z', updatedAt: '2026-11-27T10:01:00Z' };
  if (conversationId === otherCid || conversationId === ordinaryCid) {
    const taskId = conversationId === ordinaryCid ? 'cogseed-task-fixture-ordinary' : 'cogseed-task-fixture-other';
    const task = { ...common, taskId, rootTaskId: taskId,
      title: 'Separate conversation result', status: 'completed', agentId: bot.agent_id, executionKind: 'cogseed-native', children: [], actions: {} };
    return { ok: true, conversationId, tasks: [task], roots: [task] };
  }
  assert.equal(conversationId, cid);
  if (inspectorEmpty) return { ok: true, conversationId, tasks: [], roots: [] };
  const child = { ...common, taskId: childId, rootTaskId: rootId, parentTaskId: rootId, agentId: 'policy-fixture',
    title: 'Confirm the policy exception', status: 'waiting_user', updatedAt: '2026-11-27T10:09:00Z', actions: { abort: true } };
  const grandchild = { ...common, taskId: grandchildId, rootTaskId: rootId, parentTaskId: childId, agentId: 'codex-fixture',
    title: 'Read the synthetic policy', status: 'completed', updatedAt: '2026-11-27T10:08:00Z', actions: {} };
  const task = { ...common, taskId: rootId, rootTaskId: rootId, title: inspectorGenericTitle ? 'Conversation task' : 'Reconcile the synthetic expenses',
    titleKey: 'run_center.task_kind_agent_conversation', status: inspectorStatus,
    actions: inspectorStatus === 'failed' ? { retry: true, recoverResult: true } : inspectorStatus === 'completed' ? {} : { abort: true },
    ...(inspectorStatus === 'failed' ? { resultDeliveryState: 'pending-recovery' } : {}),
    children: inspectorStatus === 'running' ? [child, grandchild] : [], childrenTruncated: false,
    outputs: inspectorOutputs ? collectionOutputs : [],
    ...(inspectorOutputs ? { publication: { status: 'published', requested: 4, delivered: 4 } } : {}) };
  const olderRootId = 'cogseed-task-fixture-older';
  const olderChildren = ['one', 'two'].map(suffix => ({ ...common, taskId: 'older-child-' + suffix,
    rootTaskId: olderRootId, parentTaskId: olderRootId, agentId: 'policy-fixture', status: 'completed',
    title: 'Older policy check ' + suffix, actions: {} }));
  const older = { ...common, taskId: olderRootId, rootTaskId: olderRootId, title: 'Earlier synthetic review',
    status: currentRunOnly ? 'waiting_user' : 'completed', actions: {}, children: olderChildren, childrenTruncated: false,
    createdAt: '2026-11-26T10:00:00Z' };
  // Compatibility rows deliberately put the newer child first.
  return { ok: true, conversationId, tasks: [child, grandchild, task, older, ...olderChildren], roots: [task, older] };
}

function evidence() {
  return { ok: true, taskId: childId, pages: [{ url: `https://example.test/policy-${revision}`, at: '2026-11-27T10:10:00Z' }],
    snapshots: [], publishes: [], assets: [] };
}

ipcMain.handle('cogseed.env', () => ({ ok: true, platform: process.platform, isDev: true }));
ipcMain.handle('cogseed.ping', () => ({ ok: true }));
ipcMain.on('cogseed:bootI18n', event => { event.returnValue = { ok: true, lang: 'en', tables: { en: table } }; });
ipcMain.on('cogseed.streamStart', (event, request) => {
  if (/(send|startTask|resume|cancel)/i.test(request.channel)) writes.push({ stream: request.channel });
  streams.push({ ...request, sender: event.sender, cancelled: false });
});
ipcMain.on('cogseed.streamCancel', (_event, requestId) => {
  const stream = streams.find(item => item.requestId === requestId);
  if (stream) stream.cancelled = true;
  // Deliberately withhold `done`: the real preload can still deliver a late
  // callback during cancellation, so the page's own guards are exercised.
});
ipcMain.handle('cogseed.invoke', async (_event, { channel, payload }) => {
  reads.push({ channel, payload });
  if (channel === 'cogseed.task.action' || /(?:\.create|\.update|\.delete|\.runNow|\.send|\.resume|personal_bot\.open)$/.test(channel)) {
    writes.push({ channel, payload });
    return { ok: false, error: 'No business mutations in the isolated fixture' };
  }
  switch (channel) {
    case 'log.record':
      if (payload?.module === 'boot' && /^boot total/.test(payload.message)) completeBoot();
      return { ok: true };
    case 'prefs.getOnboarding': return { ok: true, completed: true };
    case 'user.init': return { ok: true, user_id: 'collaboration-synthetic-user' };
    case 'config.getLanguage': return { ok: true, language: 'en' };
    case 'config.getUiLanguage': return { ok: true, uiLanguage: 'en' };
    case 'config.setUiLanguage': return { ok: true, uiLanguage: payload.uiLanguage };
    case 'config.getLocales': return { ok: true, tables: { en: table, zh: require('../../../src/renderer/locales/zh.json') } };
    case 'avatars.getCatalog': return { ok: true, catalog: require('../../../src/main/data/avatars.json') };
    case 'agents.list': return { ok: true, agents: [bot,
      { agent_id: actors[1].id, name: actors[1].name, source: 'custom', enabled: true,
        icon: bot.icon, color: bot.color },
      ...(frontendAlignmentOnly ? [{agent_id:'external-codex-fixture',name:'Codex',source:'custom',enabled:false,
        runtime:{kind:'cli',cli:'codex'},icon:bot.icon,color:bot.color}] : [])] };
    case 'personal_bot.list_bots': return { ok: true, bots: [bot] };
    case 'conversations.list': return { ok: true, conversations };
    case 'spaces.list': return { ok: true, spaces: frontendAlignmentOnly ? [{space_id:'unrelated-old-draft-space',name:'Other draft space'}] : defaultUpgradeOnly ? [{space_id:'finance-fixture',name:'Finance'}] : [] };
    case 'autoTasks.list': return {ok:true,tasks:defaultUpgradeOnly ? [
      {id:'legacy-auto',title:'Existing daily schedule',content:'Synthetic schedule',enabled:false,schedule:{type:'daily',time:'09:00'},recipient:{kind:'commander'}},
      {id:'native-auto',title:'Assistant schedule',content:'Native',enabled:false,schedule:{type:'daily',time:'10:00'},personal_bot:{agentId:bot.agent_id},recipient:{kind:'agent',id:bot.agent_id}},
      {id:'external-auto',title:'Other agent schedule',content:'Other',enabled:false,schedule:{type:'daily',time:'11:00'},recipient:{kind:'agent',id:'policy-fixture'}}] : []};
    case 'personal_bot.list_sessions': return { ok: true, groups: [{ space_id: null, space_name: null, total: 2,
      next_offset: null, sessions: conversations.slice(0, 2) }] };
    case 'workspace.statPath': return { ok: true, exists: true, isFile: true, path: payload.path };
    case 'groupChat.listMembers': return { ok: true, actors: defaultUpgradeOnly && ![cid,otherCid].includes(payload.cid) ? [] : actors };
    case 'conversations.history': return { ok: true, conversation: conversations.find(row => row.conversation_id === payload.cid),
      history: [{ id: 'synthetic-message', from: 'user', text: 'Review the synthetic expense file and ask about policy exceptions.',
        ts: '2026-11-27T10:00:00Z' }], next_cursor: null };
    case 'personal_bot.binding': return { ok: true, binding: payload.cid === ordinaryCid || (defaultUpgradeOnly && ![cid,otherCid].includes(payload.cid)) ? null
      : { agentId: bot.agent_id, bot, spaceId: null, availability: { canSend: true } } };
    case 'personal_bot.list_rules': return { ok: true, rules: [] };
    case 'personal_bot.routines': return { ok: true, routines: [] };
    case 'personal_bot.delegation_peers': return { ok: true, peers: [{ agentId: 'codex-fixture', displayName: 'Local Codex fixture' }] };
    case 'cogseed.task.list': return { ok: true, tasks: [] };
    case 'p3394.execution.list': return { ok: true, executions: currentRunOnly ? [{ conversationId: cid, taskId: rootId,
      executionId: 'inspector-cli-receipt', receiptId: 'recorded-receipt', kind: 'codex', status: inspectorStatus,
      contextId: 'inspector-context-id', permissionMode: 'read-only', startedAt: '2026-11-27T10:00:00Z' }] : [] };
    case 'cogseed.task.conversation':
      if (defaultUpgradeOnly && ![cid,otherCid].includes(payload.conversationId)) return {ok:true,tasks:[],roots:[]};
      if (failTaskDetailsNative) return { ok: false, error: 'Synthetic native read unavailable' };
      return projection(payload.conversationId);
    case 'cogseed.session.read': {
      if (!payload.taskId) return { ok: true, session: null, collaboration: null };
      const target = payload.taskId === rootId ? cid
        : payload.taskId === 'cogseed-task-fixture-ordinary' ? ordinaryCid : otherCid;
      const page = projection(target);
      assert.equal(payload.taskId, page.roots[0].taskId, 'session.read must select a root, never its newer child');
      return { ok: true, collaboration: { task: page.roots[0], tasks: page.tasks,
        actors: [{ actorId: 'policy-fixture', displayName: 'Policy Assistant', taskId: childId, status: 'waiting_user' },
          { actorId: 'codex-fixture', displayName: 'Local Codex fixture', taskId: grandchildId, status: 'completed' }],
        lastProgress: { taskId: page.roots[0].taskId, eventId: `fixture-event-${revision}`, labelKey: 'run_center.progress_tool_finished',
          toolName: revision ? 'publish_outputs' : 'read_file', createdAt: '2026-11-27T10:10:00Z' } } };
    }
    case 'cogseed.task.evidence':
      assert.ok(payload.taskId === childId || (currentRunOnly && payload.taskId === 'cogseed-task-fixture-older'));
      if (holdEvidence) return new Promise(resolve => { pendingEvidence.push(resolve); });
      return evidence();
    default: return { ok: true };
  }
});

const count = channel => reads.filter(item => item.channel === channel).length;
const event = stream => stream.sender.send(`stream:${stream.requestId}`, {
  type: 'change', change: { taskId: childId, sessionId: 'cogseed-session-fixture', revision: revision + 1, domains: ['tasks', 'collaboration'] },
});
const done = stream => stream.sender.send(`stream:${stream.requestId}`, { type: 'done' });

app.whenReady().then(async () => {
  let win;
  try {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (_details, callback) => callback({ cancel: true }));
    win = new BrowserWindow({ show: false, width: 1290, height: 900, webPreferences: {
      sandbox: true, contextIsolation: true, backgroundThrottling: false, preload: path.join(root, 'src/main/preload.js'),
    } });
    const web = win.webContents;
    const run = async code => {
      try { return await web.executeJavaScript(code, true); }
      catch (error) { throw new Error('Renderer: ' + code + '\n' + error.stack); }
    };
    const wait = async (label, condition) => {
      const until = Date.now() + 6000;
      while (!await condition()) {
        if (Date.now() >= until) throw new Error('Timed out: ' + label);
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    };
    const domWait = (label, expression) => wait(label, () => run(expression));
    const select = async target => {
      await run(`(async () => { setView('conversation', ${JSON.stringify(target)}); await syncPersonalBotWorkbench(${JSON.stringify(target)}); })()`);
      await domWait('conversation settled', `currentCid === ${JSON.stringify(target)} && !_personalBotPane.loading`);
    };
    const openTasks = async () => {
      await run("if (!isSideHostOpen() || activeSidePane() !== 'workbench') document.querySelector('[data-personal-bot-show-details]').click()");
      await domWait('root workbench', `!document.querySelector('#chat-side-host').hidden && !_personalBotPane.loading
        && !!document.querySelector('[data-personal-bot-child="${childId}"]')`);
      await domWait('operations navigation settled', "document.querySelector('[data-run-context-pane=proof]')?.hidden === false");
      await run("(() => { const host = document.querySelector('[data-personal-bot-disclosure=operations]'); if (host && !host.querySelector('details').open) host.querySelector('summary').click(); })()");
      await domWait('operations ready', "document.querySelector('[data-personal-bot-disclosure=operations] details')?.open");
    };
    const latestWatch = () => streams.filter(item => item.channel === 'cogseed.dashboard.watch' && !item.cancelled).at(-1);
    await win.loadFile(path.join(root, 'src/renderer/index.html'));
    await Promise.race([boot, new Promise((_, reject) => { setTimeout(() => reject(new Error('Renderer boot timeout')), 10000).unref(); })]);
    await run('loadConversations()');
    await select(cid);
    await wait('personal dashboard subscription', () => latestWatch());
    const firstWatch = latestWatch();

    if (defaultUpgradeOnly) {
      web.debugger.attach();
      const before=JSON.stringify(conversations);
      await run("navigatePersonalBot('commander')");
      await domWait('legacy default conversation restored', `currentCid==='${ordinaryCid}'&&!_personalBotPane.loading`);
      const home=await run(`({defaultActive:document.querySelector('[data-assistant-shell-id="commander"]')?.getAttribute('aria-pressed'),
        defaultHistory:document.querySelector('#conversation-list').textContent,
        compatibilityButton:!!document.querySelector('#personal-bot-choices [data-personal-bot-start-general]')})`);
      assert.equal(home.defaultActive,'true');assert.equal(home.compatibilityButton,false);
      assert.ok(home.defaultHistory.includes('Ordinary synthetic chat'));
      assert.ok(home.defaultHistory.includes('Old finance conversation'));
      assert.ok(!home.defaultHistory.includes('Existing group conversation'));
      assert.ok(!home.defaultHistory.includes('Existing channel conversation'));
      assert.ok(!home.defaultHistory.includes('Synthetic expense review'));
      await run("document.querySelector('#chat-recipient-chip').click()");
      await domWait('fixed default member', `!!document.querySelector('#agent-picker-list [data-composer-member-fixed="commander"]')`);
      const member=await run(`(()=>{const el=document.querySelector('#agent-picker-list [data-composer-member-fixed="commander"]');return {checked:el.querySelector('input').checked,disabled:el.querySelector('input').disabled,selectable:!!el.dataset.composerMember}})()`);
      assert.deepEqual(member,{checked:true,disabled:true,selectable:false});
      const memberShot=await web.debugger.sendCommand('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(root,'docs/superpowers/evidence/2026-12-02-default-assistant-upgrade/default-member-picker.png'),Buffer.from(memberShot.data,'base64'));
      await run('_closeAgentPicker()');
      await run("document.querySelector('#conversation-list [data-personal-bot-directory-all]').click()");
      assert.ok(await run("document.querySelector('#conversation-list').textContent.includes('Existing group conversation')"));
      await select('old-finance');
      await run("setView('connections');activateConnectionsTab('skills')");
      await run("useSkill('synthetic-review','Synthetic review skill')");
      await domWait('default assistant scoped draft', "currentView==='new-chat'&&getChatRecipient('new-chat').kind==='commander'&&getNewChatSpaceId()==='finance-fixture'");
      assert.equal(await run('getNewTaskAssistant()'),null);
      await run(`composerMembers.addMember('new-chat',{kind:'agent',id:'${bot.agent_id}',name:'${bot.name}'})`);
      assert.equal(await run("getChatRecipient('new-chat').kind"),'commander','choosing a collaborator must not replace the default owner');
      assert.equal(await run("document.querySelector('#new-chat-recipient-name').textContent"),'CogSeed');
      await run("setView('auto')");
      await domWait('default schedules loaded', "typeof _autoLoadedOnce!=='undefined'&&_autoLoadedOnce&&_autoTasks.length===1&&_autoTasks[0].id==='legacy-auto'");
      await run('openAutoTaskDialog({})');
      assert.deepEqual(await run('({personal:_autoPersonalDraft,recipient:_autoCurrentRecipient.kind})'),{personal:null,recipient:'commander'});
      await run('_hideAutoDialog()');
      await run(`navigatePersonalBot('${bot.agent_id}')`);
      await domWait('native schedules restored', "_autoTasks.length===1&&_autoTasks[0].id==='native-auto'");
      await select(cid);
      assert.equal(await run(`getPersonalBotConversationBinding('${cid}').agentId`),bot.agent_id);
      const evidence=path.join(root,'docs/superpowers/evidence/2026-12-02-default-assistant-upgrade');
      report.upgradeLayouts=[];
      for(const width of widths){
        await web.debugger.sendCommand('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
        await run('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
        const layout=await run(`({width:innerWidth,overflow:document.documentElement.scrollWidth>innerWidth+1,defaultRail:document.querySelector('[data-assistant-shell-id="commander"]').getBoundingClientRect().right<=innerWidth})`);
        assert.equal(!layout.overflow&&layout.defaultRail,true,JSON.stringify(layout));report.upgradeLayouts.push(layout);
        const shot=await web.debugger.sendCommand('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(evidence,'upgrade-'+width+'.png'),Buffer.from(shot.data,'base64'));
      }
      assert.equal(JSON.stringify(conversations),before,'navigation does not rewrite historical metadata');
      assert.ok(!reads.some(item=>item.channel.startsWith('personal_bot.')&&item.payload?.agentId==='commander'));
      assert.deepEqual(writes,[]);
      report.defaultUpgrade={home,member,spaceRetained:true,defaultAutomationRetained:true,nativeAutomationSeparate:true,metadataUnchanged:true,modelsCalled:false};
      return;
    }

    if (frontendAlignmentOnly) {
      web.debugger.attach();
      await run("setView('connections'); activateConnectionsTab('agents')");
      await domWait('assistant resource page', `!!document.querySelector('#agents-grid [data-id="${bot.agent_id}"]')
        && !!document.querySelector('#agents-grid [data-id="external-codex-fixture"]')`);
      await run("_setAgentsSubView('home')");
      const home = await run(`(() => {
        const grid=document.querySelector('#agents-grid');
        const owner=grid.querySelector('[data-id="${bot.agent_id}"]'),external=grid.querySelector('[data-id="external-codex-fixture"]'),legacy=grid.querySelector('[data-id="commander"]');
        const disclosure=legacy?.closest('details');
        return {ownerFirst:!!(owner.compareDocumentPosition(external)&Node.DOCUMENT_POSITION_FOLLOWING),
          externalBeforeLegacy:!!(external.compareDocumentPosition(legacy)&Node.DOCUMENT_POSITION_FOLLOWING),
          defaultVisible:!disclosure, legacyAction:!!legacy.querySelector('[data-agent-use]'),
          externalDisabled:external.querySelector('[data-agent-use]').disabled,
          primaryGroupGone:!grid.textContent.includes('Main agent'),title:document.querySelector('#connections-page-header').textContent};
      })()`);
      assert.equal(home.ownerFirst&&home.externalBeforeLegacy&&home.defaultVisible&&home.legacyAction&&home.externalDisabled&&home.primaryGroupGone,true,JSON.stringify(home));
      assert.equal(home.title.includes('Assistants and agents'),true);
      await run(`document.querySelector('#agents-search-input').value='Expense';document.querySelector('#agents-search-input').dispatchEvent(new Event('input',{bubbles:true}))`);
      await domWait('home search includes native assistants', `!!document.querySelector('#agents-grid [data-id="${bot.agent_id}"]')&&!document.querySelector('#agents-grid [data-id="external-codex-fixture"]')`);
      await run(`document.querySelector('#agents-search-input').value='';document.querySelector('#agents-search-input').dispatchEvent(new Event('input',{bubbles:true}))`);
      await domWait('home search restored', `!!document.querySelector('#agents-grid [data-id="external-codex-fixture"]')`);
      await domWait('resource navigation and refresh settled', "!_sidebarNavTokens.has('connections-tab-load') && !_agentsLoadInFlight");
      const evidence=path.join(root,'docs/superpowers/evidence/2026-12-02-frontend-architecture-alignment');
      report.resourceLayouts=[];
      for(const width of widths){
        await web.debugger.sendCommand('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
        await run('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
        // At phone width the existing connections sidebar is user-collapsible.
        // Exercise that production control; do not manufacture a test-only shell.
        if (width < 640) {
          await run("document.querySelector('#sidebar-collapse-btn').click()");
          await domWait('resource sidebar collapsed', "document.body.classList.contains('sidebar-collapsed') && document.querySelector('.sidebar').getBoundingClientRect().width < 1");
        }
        const layout=await run(`(()=>{const grid=document.querySelector('#agents-grid');return {width:innerWidth,
          sidebarCollapsed:document.body.classList.contains('sidebar-collapsed'),
          overflow:document.documentElement.scrollWidth>innerWidth+1,
          cardsFit:[...grid.querySelectorAll('.agent-card')].filter(el=>el.closest('details')?.open!==false).every(el=>el.getBoundingClientRect().right<=innerWidth+1),
          bounds:[...grid.querySelectorAll('.agent-card')].slice(0,3).map(el=>({id:el.dataset.id,left:el.getBoundingClientRect().left,right:el.getBoundingClientRect().right,width:el.getBoundingClientRect().width})),grid:grid.getBoundingClientRect().toJSON()}})()`);
        const shot=await web.debugger.sendCommand('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(evidence,'resource-home-'+width+'.png'),Buffer.from(shot.data,'base64'));
        assert.equal(!layout.overflow&&layout.cardsFit,true,JSON.stringify(layout));report.resourceLayouts.push(layout);
      }
      // Leave an older scoped draft mounted, then visit a default-space
      // assistant conversation before opening resources. Null must stay null.
      await run(`prepareTaskConversation('${bot.agent_id}','unrelated-old-draft-space')`);
      await select(cid);
      assert.equal(await run('getNewChatSpaceId()'),'unrelated-old-draft-space');
      await run("setView('connections'); activateConnectionsTab('agents')");
      assert.deepEqual(await run('getPersonalBotResourceContext()'),{agentId:bot.agent_id,spaceId:null});
      await run(`useSkill('synthetic-review','Synthetic review skill')`);
      await domWait('skill retains assistant draft', `currentView==='new-chat'&&getChatRecipient('new-chat').id==='${bot.agent_id}'`);
      assert.equal(await run(`window.getNewTaskAssistant()?.agent_id`),bot.agent_id);
      assert.equal(await run('getNewChatSpaceId()'),'','default-space resource action must not inherit the older scoped draft');
      report.frontendAlignment={home,searchNative:true,defaultAssistantVisible:true,skillOwnerRetained:true,resourceSpaceRetained:true,modelsCalled:false};
      assert.deepEqual(writes,[]);
      return;
    }

    if (currentRunOnly) {
      web.debugger.attach();
      assert.equal(await run("document.querySelector('#chat-side-host').hidden"), true, 'inspector stays on demand');
      await run("document.querySelector('[data-personal-bot-show-details]').click()");
      await domWait('manual inspector entry', `!document.querySelector('#chat-side-host').hidden
        && document.querySelector('[data-personal-bot-task-id="${rootId}"]') && !_personalBotPane.loading`);
      assert.equal(await run("document.querySelector('#personal-bot-details-navigation [data-ui-tab=tasks]') === null"), true, 'remove duplicate current-run tab');
      const current = '[data-personal-bot-task-id="' + rootId + '"]';
      const history = '[data-personal-bot-disclosure="history"]';
      const visible = selector => run(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && !el.closest('[hidden]')
          && ![...document.querySelectorAll('details:not([open])')].some(details =>
            details.contains(el) && !details.querySelector(':scope > summary')?.contains(el));
      })()`);
      const inspect = () => run(`(() => {
        const body = document.querySelector('#chat-side-workbench-body');
        return { text: body.innerText, cards: [...body.querySelectorAll('[data-personal-bot-task-id]')]
          .filter(el => !el.closest('details:not([open])')).map(el => el.dataset.personalBotTaskId),
          defaultDetails: [...body.querySelectorAll('details')].filter(el => el.open).length };
      })()`);
      assert.deepEqual(await run("[...document.querySelectorAll('#personal-bot-details-navigation [data-ui-tab]')].map(el=>el.dataset.uiTab)"), ['agents','source','assets','terminal']);
      await domWait('default collaboration view', "document.querySelector('[data-run-context-pane=proof]')?.hidden === false");
      assert.equal(await visible(current), false, 'task cards start inside closed operations');
      assert.equal(await run("document.querySelector('[data-personal-bot-disclosure=operations] details').open"), false);
      await run("document.querySelector('[data-personal-bot-disclosure=operations] summary').click()");
      await domWait('task operations expansion', "document.querySelector('[data-personal-bot-disclosure=operations] details').open");
      const primary = await inspect();
      assert.deepEqual(primary.cards, [rootId]);
      assert.equal(primary.defaultDetails, 1);
      assert.ok(!primary.text.includes(table['personal_bot.default_space']));
      assert.ok(!primary.text.includes(table['personal_bot.binding_ready']));
      assert.ok(!primary.text.includes(table['personal_bot.outputs_empty']));
      assert.ok(primary.text.includes('Policy Assistant'));
      assert.ok(primary.text.includes('read_file'));
      assert.ok(primary.text.includes('Reconcile the synthetic expenses'));
      assert.ok(!primary.text.includes('personal_bot.execution_details'));
      assert.ok(!primary.text.includes('personal_bot.task_history'));
      assert.equal(await run("document.querySelector('[data-personal-bot-disclosure=history] summary').textContent.includes('Earlier tasks')"), true);
      assert.equal(await run(`document.querySelector('[data-personal-bot-disclosure="execution:${rootId}"] summary').textContent.includes('Execution details')`), true);
      assert.equal(await visible('[data-personal-bot-reply="' + childId + '"]'), true);
      assert.equal(await visible('[data-personal-bot-task-action="abort"][data-personal-bot-task="' + rootId + '"]'), true);
      assert.equal(await visible('[data-personal-bot-delegation-message]'), false);
      assert.equal(await visible(history + ' summary'), true);
      assert.equal(await run("document.querySelectorAll('#conversation-info-body [data-run-context-pane=runs] .conversation-info-carried-run').length"), 0);
      assert.equal(await run("document.querySelector('#conversation-info-body [data-run-context-pane=runs]').textContent.includes('inspector-context-id')"), false);
      // Existing history, reply and evidence are reachable through native disclosure.
      await run(`document.querySelector('${history} summary').focus()`);
      web.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
      web.sendInputEvent({ type: 'char', keyCode: '\r' });
      web.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
      await domWait('history keyboard expansion', `document.querySelector('${history} details').open`);
      assert.equal(await visible('[data-personal-bot-reply="cogseed-task-fixture-older"]'), true);
      await run("document.querySelector('[data-personal-bot-evidence=\"cogseed-task-fixture-older\"]').click()");
      await domWait('history evidence preserved after repaint', `document.querySelector('${history} details').open
        && document.querySelector('[data-personal-bot-evidence-body="cogseed-task-fixture-older"]').textContent.includes('policy-0')`);
      await run(`document.querySelector('${history} summary').click()`);
      // The original proof tab owns the recorded CLI receipt and permission detail.
      await run("document.querySelector('#personal-bot-details-navigation [data-ui-tab=agents]').click()");
      await domWait('proof view', "document.querySelector('#conversation-info-body [data-run-context-pane=proof]')?.hidden === false");
      assert.equal(await visible('[data-receipt-execution-id="inspector-cli-receipt"]'), true);
      assert.equal(await run("document.querySelector('[data-run-context-pane=proof]').textContent.includes('inspector-context-id')"), true);
      await run("personalBotNavigation.open('tasks')");
      await domWait('returned inspector', "!document.querySelector('#chat-side-workbench-body').hidden && !_personalBotPane.loading");
      const screenshotDir = process.env.COGSEED_COLLABORATION_SCREENSHOT_DIR
        || fs.mkdtempSync(path.join(os.tmpdir(), 'pb-current-run-screenshots-'));
      const capture = async (name, width) => {
        const shot = await web.debugger.sendCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
        const file = path.join(screenshotDir, `current-run-${name}-${width}.png`);
        fs.writeFileSync(file, Buffer.from(shot.data, 'base64')); screenshots.push(file);
      };
      for (const width of widths) {
        await web.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
        await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
        const bounds = await run(`(() => {
          const body = document.querySelector('#chat-side-workbench-body');
          const task = document.querySelector('${current}');
          return { width: innerWidth, overflow: document.documentElement.scrollWidth > innerWidth + 1 || body.scrollWidth > body.clientWidth + 1,
            readable: task.getBoundingClientRect().width > 0 && task.scrollWidth <= task.clientWidth + 1 };
        })()`);
        assert.deepEqual(bounds, { width, overflow: false, readable: true });
        await capture('running', width);
      }
      for (const status of ['completed', 'waiting_user', 'failed']) {
        inspectorStatus = status; inspectorOutputs = false; inspectorGenericTitle = true;
        await run("refreshPersonalBotWorkbench({ refreshBinding: false })");
        await domWait('status ' + status, `!_personalBotPane.loading && document.querySelector('${current}').innerText.includes(${JSON.stringify(table['personal_bot.status.' + status])})`);
        const view = await inspect();
        assert.deepEqual(view.cards, [rootId]);
        assert.ok(view.text.includes('Current task'));
        assert.ok(!view.text.includes('Conversation task'));
        assert.ok(!view.text.includes(table['personal_bot.outputs_empty']));
        if (status === 'waiting_user') assert.equal(await visible('[data-personal-bot-reply="' + rootId + '"]'), true);
        if (status === 'failed') {
          assert.equal(await visible('[data-personal-bot-task-action="retry"][data-personal-bot-task="' + rootId + '"]'), true);
          assert.equal(await visible('[data-personal-bot-task-action="recover-result"][data-personal-bot-task="' + rootId + '"]'), true);
        }
        await capture(status, 390);
      }
      await run("setLang('zh')");
      await domWait('real Chinese dictionary rerender', `document.querySelector('${current} .chat-side-workbench-task-title')?.textContent === '当前任务'`);
      assert.equal(await run(`document.querySelector('[data-personal-bot-disclosure="execution:${rootId}"] summary').textContent.includes('执行详情')`), true);
      assert.equal(await run("document.querySelector('[data-personal-bot-disclosure=history] summary').textContent.includes('历史任务')"), true);
      await capture('localized-zh', 390);
      await run("setLang('en')");
      inspectorEmpty = true;
      await run("refreshPersonalBotWorkbench({ refreshBinding: false })");
      await domWait('empty inspector', "!_personalBotPane.loading && !_personalBotPane.tasks.length");
      const empty = await inspect();
      assert.equal(empty.text.trim(), '');
      assert.ok(!empty.text.includes(table['personal_bot.default_space']));
      assert.equal(await visible('[data-personal-bot-delegation-message]'), false);
      assert.deepEqual(writes, []);
      report.currentRunInspector = { onDemand: true, latestRootOnly: true, historyKeyboard: true,
        actionsReachable: true, noDuplicateRuns: true, proofReachable: true,
        states: ['running', 'completed', 'waiting_user', 'failed', 'empty'], widths,
        loadedLocales: ['en', 'zh'], genericTitleFallback: true, removedCurrentRun: true, defaultView: 'agents', operationsCollapsed: true };
      return;
    }

    // Restore the existing COM-PV-001 entry inside COG-PV-029/032/033.
    // Real production DOM/event wiring; only the actor directory is synthetic.
    web.debugger.attach();
    const identityExpression = `(() => {
      const row = conversations.find(item => item.conversation_id === currentCid);
      return { cid: currentCid, view: currentView, owner: row.personal_bot_agent_id,
        space: row.space_id ?? null, binding: _personalBotPane.binding,
        title: document.querySelector('#chat-header-title').textContent,
        header: document.querySelector('#chat-header-meta').innerHTML,
        workspace: document.querySelector('.personal-bot-header-space').textContent };
    })()`;
    await domWait('bound assistant header', `document.querySelector('#chat-header-meta').textContent.includes(${JSON.stringify(bot.name)})`);
    const identityBefore = await run(identityExpression);
    assert.equal(identityBefore.cid, cid);
    assert.equal(identityBefore.owner, bot.agent_id);
    assert.equal(identityBefore.binding.agentId, bot.agent_id);
    assert.equal(await run("document.querySelector('#chat-recipient-name').textContent"), bot.name, 'empty bound composer names its actual owner');
    assert.equal(await run("getChatRecipient('conversation').id"), bot.agent_id, 'binding event pins actual recipient to owner');
    await run(`window.composerMembers.setMembers('conversation', [{ kind:'agent',id:'policy-fixture',name:'Policy Assistant' }])`);
    assert.equal(await run("getChatRecipient('conversation').id"), bot.agent_id, 'one collaborator does not replace root owner');
    assert.equal(await run("document.querySelector('#chat-recipient-name').textContent"), bot.name, 'collaborator selection keeps owner visible');
    await run("window.composerMembers.clearMembers('conversation')");
    assert.equal(await run("document.querySelectorAll('#chat-header-meta .chat-header-meta-member').length"), 1);
    const composerBefore = await run(`({ text: document.querySelector('#chat-input').value,
      selection: window.composerMembers.draftSelectionSnapshot('conversation') })`);
    const key = keyCode => {
      web.sendInputEvent({ type: 'keyDown', keyCode });
      if (keyCode === 'Enter') web.sendInputEvent({ type: 'char', keyCode: '\r' });
      web.sendInputEvent({ type: 'keyUp', keyCode });
    };
    const click = async selector => {
      const point = await run(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        const rect = el.getBoundingClientRect();
        const x = Math.round(rect.x + rect.width / 2), y = Math.round(rect.y + rect.height / 2);
        return { x, y, hit: el.contains(document.elementFromPoint(x, y)) };
      })()`);
      assert.equal(point.hit, true, 'production control is reachable: ' + selector);
      web.sendInputEvent({ type: 'mouseDown', x: point.x, y: point.y, button: 'left', clickCount: 1 });
      web.sendInputEvent({ type: 'mouseUp', x: point.x, y: point.y, button: 'left', clickCount: 1 });
    };
    const entryLayout = () => run(`(() => {
      const el = document.querySelector('#chat-recipient-chip');
      const rect = el.getBoundingClientRect(), css = getComputedStyle(el);
      return { width: innerWidth, button: el.matches('button[type=button]'),
        visible: css.display !== 'none' && css.visibility === 'visible' && rect.width > 0 && rect.height > 0,
        named: !!(el.getAttribute('aria-label') || el.title || el.textContent).trim(),
        fits: rect.width > 0 && rect.left >= 0 && rect.right <= innerWidth + 1
          && rect.top >= 0 && rect.bottom <= innerHeight + 1,
        overflow: document.documentElement.scrollWidth > innerWidth + 1 };
    })()`);
    report.composerMembers = [];
    try {
      for (const [index, width] of widths.entries()) {
        await web.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
        await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
        assert.equal(await run("!document.querySelector('#personal-bot-workspace-tabs').hidden"), true);
        const layout = await entryLayout();
        assert.equal(layout.visible, true, `personal @ member button must be visible at ${width}px: ${JSON.stringify(layout)}`);
        assert.deepEqual(layout, { width, button: true, visible: true, named: true, fits: true, overflow: false });
        await run(`(() => {
          // Historical actors already seed both members. Temporarily deselect
          // Policy only in this draft; restore the full baseline afterwards.
          const baseline = ${JSON.stringify(composerBefore.selection)};
          baseline.members = baseline.members.filter(member => member.id !== 'policy-fixture');
          baseline.mentions = baseline.mentions.filter(mention => mention.id !== 'policy-fixture');
          window.composerMembers.restoreDraftSnapshot('conversation', baseline);
          const input = document.querySelector('#chat-input');
          input.value = 'Synthetic draft stays in the expense conversation. ';
          syncChatRichComposerFromTextarea(input, { force: true });
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        if (index === 0) await click('#chat-recipient-chip');
        else {
          await run("document.querySelector('#chat-recipient-chip').focus()");
          assert.equal(await run("document.activeElement.id"), 'chat-recipient-chip');
          key('Enter');
        }
        await domWait('existing member chooser', `(() => {
          const picker = document.querySelector('#agent-picker');
          return getComputedStyle(picker).display !== 'none' && picker.dataset.anchorId === 'chat-recipient-chip'
            && picker.dataset.composerMode === 'members'
            && !!picker.querySelector('[data-composer-member="policy-fixture"]');
        })()`);
        const fixedOwner = await run(`(() => {
          const row = document.querySelector('#agent-picker-list [data-composer-member-fixed="${bot.agent_id}"]');
          const before = JSON.stringify(window.composerMembers.getMembers('conversation'));
          row?.click();
          const count = document.querySelector('#agent-picker .composer-members-count').textContent;
          const selected = window.composerMembers.getMembers('conversation').filter(member=>member.id!=='${bot.agent_id}'&&member.kind!=='commander').length+1;
          return { present:!!row, checked:row?.querySelector('input')?.checked, disabled:row?.querySelector('input')?.disabled,
            selectable:!!document.querySelector('#agent-picker-list [data-composer-member="${bot.agent_id}"]'),
            commander:!!document.querySelector('#agent-picker-list [data-composer-member="commander"]'),
            unchanged:JSON.stringify(window.composerMembers.getMembers('conversation'))===before,
            countCorrect:count.includes(String(selected)), groups:[...document.querySelectorAll('#agent-picker-list .skill-picker-group-label')].map(el=>el.textContent) };
        })()`);
        assert.equal(fixedOwner.present && fixedOwner.checked && fixedOwner.disabled && fixedOwner.unchanged && fixedOwner.countCorrect, true, JSON.stringify(fixedOwner));
        assert.equal(fixedOwner.selectable || fixedOwner.commander, false, 'personal picker cannot replace/remove its root or choose Commander');
        assert.equal(fixedOwner.groups.includes('Task Agents'), false, 'personal picker uses assistant vocabulary');
        const pickerFits = await run(`(() => {
          const picker = document.querySelector('#agent-picker');
          const rect = picker.getBoundingClientRect();
          return rect.width > 0 && rect.left >= -1 && rect.right <= innerWidth + 1
            && rect.top >= -1 && rect.bottom <= innerHeight + 1
            && picker.scrollWidth <= picker.clientWidth + 1;
        })()`);
        assert.equal(pickerFits, true, `existing member chooser fits ${width}px`);
        const policyRow = await run(`(() => {
          const row = document.querySelector('[data-composer-member="policy-fixture"]');
          return { html: row.outerHTML, selected: window.composerMembers.isMember('conversation', 'policy-fixture'),
            selection: window.composerMembers.draftSelectionSnapshot('conversation') };
        })()`);
        assert.equal(await run(`!!document.querySelector('[data-composer-member="policy-fixture"] input[type=checkbox]:not(:checked)')`), true, JSON.stringify(policyRow));
        if (index === 0) await click('[data-composer-member="policy-fixture"]');
        else {
          await domWait('member search focus', "document.activeElement.id === 'agent-picker-search'");
          await run(`(() => { const search = document.querySelector('#agent-picker-search');
            search.value = 'Policy Assistant'; search.dispatchEvent(new Event('input', { bubbles: true })); })()`);
          assert.equal(await run("document.querySelectorAll('#agent-picker-list [data-composer-member]').length"), 1);
          key('Enter');
        }
        await domWait('second native member selected', `!!document.querySelector('[data-composer-member="policy-fixture"] input:checked')
          && window.composerMembers.isMember('conversation', 'policy-fixture')`);
        assert.equal(await run(`document.querySelector('#chat-input').value.includes('Synthetic draft stays in the expense conversation.')
          && window.composerMembers.mentionSidecarSnapshot('conversation').some(item => item.id === 'policy-fixture')`), true);
        await click('#agent-picker [data-composer-members-done]');
        await domWait('picker closed with composer focus', `getComputedStyle(document.querySelector('#agent-picker')).display === 'none'
          && document.activeElement.matches('.chat-rich-editor, #chat-input')`);
        assert.deepEqual(await run(identityExpression), identityBefore, 'member choice cannot rebind or rename the personal conversation');
        assert.deepEqual(writes, [], 'choosing a draft member must not dispatch, create, or rebind');
        report.composerMembers.push({ width, openedBy: index === 0 ? 'click' : 'keyboard',
          secondNativeSelected: true, pickerFits, identityUnchanged: true, draftPreserved: true });
        await run(`(() => {
          window.composerMembers.restoreDraftSnapshot('conversation', ${JSON.stringify(composerBefore.selection)});
          const input = document.querySelector('#chat-input'); input.value = ${JSON.stringify(composerBefore.text)};
          syncChatRichComposerFromTextarea(input, { force: true });
          input.dispatchEvent(new Event('input', { bubbles: true }));
          const search = document.querySelector('#agent-picker-search'); search.value = '';
          search.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        assert.deepEqual(await run(`({ text: document.querySelector('#chat-input').value,
          selection: window.composerMembers.draftSelectionSnapshot('conversation') })`), composerBefore);
      }
    } finally {
      await run(`(() => {
        _closeAgentPicker();
        window.composerMembers.restoreDraftSnapshot('conversation', ${JSON.stringify(composerBefore.selection)});
        const input = document.querySelector('#chat-input'); input.value = ${JSON.stringify(composerBefore.text)};
        syncChatRichComposerFromTextarea(input, { force: true }); input.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('#agent-picker-search').value = '';
      })()`);
      await web.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: 1290, height: 900, deviceScaleFactor: 1, mobile: false });
    }
    await openTasks();

    assert.equal(await run('_personalBotPane.tasks[0].taskId'), childId);
    assert.equal(await run("document.querySelector('.personal-bot-focus-status').textContent.trim()"), table['personal_bot.status.running']);
    const taskReads = reads.filter(item => item.channel === 'cogseed.session.read' && item.payload.taskId);
    assert.ok(taskReads.length > 0 && taskReads.every(item => item.payload.taskId === rootId));
    // The proof view also reads the active conversation's existing session;
    // it must not be mistaken for a task-root request or another conversation.
    assert.ok(reads.filter(item => item.channel === 'cogseed.session.read' && !item.payload.taskId)
      .every(item => item.payload.sessionId === 'gconv-' + cid));
    assert.equal(await run("document.querySelector('[data-personal-bot-task-action=abort]').dataset.personalBotTask"), rootId);
    assert.equal(await run("document.querySelector('[data-personal-bot-delegate]').dataset.personalBotDelegate"), rootId);
    report.rootFocusId = rootId;
    assert.equal(await run("document.querySelectorAll('[data-personal-bot-child]').length"), 4);
    assert.equal(await run("[...document.querySelectorAll('[data-personal-bot-child] details')].every(el => !el.open)"), true);
    assert.equal(await run(`document.querySelector('[data-personal-bot-child="${childId}"] summary').textContent.includes('Policy Assistant')`), true);

    // The original cards/actions remain reachable, but neither history nor
    // the execution/dispatch detail is expanded in the current inspector.
    assert.equal(await run("document.querySelector('[data-personal-bot-disclosure=history] details').open"), false);
    assert.equal(await run("document.querySelector('[data-personal-bot-disclosure=delegation] details').open"), false);
    await run(`document.querySelector('[data-personal-bot-disclosure="execution:${rootId}"] summary').click()`);
    await run("document.querySelector('[data-personal-bot-disclosure=history] summary').click()");
    assert.equal(await run("document.querySelector('[data-personal-bot-task-id=cogseed-task-fixture-older]').getBoundingClientRect().height > 0"), true);

    // Names must resolve on first chat entry, including non-focus roots and
    // two tasks sharing one actor, before ever opening full Agent management.
    await domWait('non-focus directory names', `[...document.querySelectorAll('[data-personal-bot-child^="older-child-"] summary')]
      .every(el => el.textContent.includes('Policy Assistant'))`);
    assert.equal(await run(`document.querySelectorAll('[data-personal-bot-child^="older-child-"]').length`), 2);
    const collectionKeys = ['failed', 'timeout', 'not_indexable', 'skipped'];
    for (const [index, kind] of collectionKeys.entries()) {
      const label = table['personal_bot.collection_' + kind];
      assert.equal(await run(`document.querySelector('[data-personal-bot-output="collection-${index}"]').closest('li').textContent.includes(${JSON.stringify(label)})`), true);
    }
    const filePresentation = await run(`(() => {
      const task = document.querySelector('[data-personal-bot-output="collection-0"]').closest('.chat-side-workbench-task');
      return task.textContent;
    })()`);
    assert.ok(!filePresentation.includes('published successfully'));
    // Exercise production output lookup/access handling, with a viewer spy so
    // no filesystem reader or synthetic business write is needed.
    const openedSnapshot = await run(`(async () => {
      const original = window.openChatFileViewer;
      let result = null;
      window.openChatFileViewer = (path, name, options) => { result = { path, name, options }; };
      try {
        document.querySelector('[data-personal-bot-output="collection-0"]').click();
        for (let i = 0; i < 40 && !result; i++) await new Promise(resolve => setTimeout(resolve, 10));
        return result;
      } finally { window.openChatFileViewer = original; }
    })()`);
    assert.deepEqual(openedSnapshot, { path: collectionOutputs[0].snapshotPath, name: collectionOutputs[0].name,
      options: { cid, readOnly: true } });
    report.collectionProjection = { readable: 4, statuses: collectionKeys, snapshotReadOnly: true };
    report.nonFocusRepeatedActorNames = true;

    // Native summary disclosure, then the real page evidence click handler.
    await run(`document.querySelector('[data-personal-bot-child="${childId}"] summary').click()`);
    await run(`document.querySelector('[data-personal-bot-evidence="${childId}"]').click()`);
    await domWait('initial child evidence', `document.querySelector('[data-personal-bot-evidence-body="${childId}"]').textContent.includes('policy-0')`);
    assert.equal(await run(`document.querySelector('[data-personal-bot-child="${childId}"] details').open`), true);
    const beforeProjection = count('cogseed.task.conversation');
    const beforeEvidence = count('cogseed.task.evidence');
    revision = 1;
    holdEvidence = true;
    event(firstWatch);
    event(firstWatch);
    await domWait('stale evidence removed', `!document.querySelector('[data-personal-bot-evidence-body="${childId}"]').textContent.includes('policy-0')`);
    await wait('debounced evidence reload', () => pendingEvidence.length === 1);
    await domWait('latest real process projection', "document.querySelector('#chat-side-workbench-body').textContent.includes('publish_outputs')");
    assert.equal(count('cogseed.task.conversation') - beforeProjection, 1);
    assert.equal(count('cogseed.task.evidence') - beforeEvidence, 1);
    holdEvidence = false;
    pendingEvidence.shift()(evidence());
    await domWait('new child evidence', `!_personalBotPane.loading && document.querySelector('[data-personal-bot-evidence-body="${childId}"]').textContent.includes('policy-1')`);
    report.refresh = { projectionDelta: 1, evidenceDelta: 1, progressTool: 'publish_outputs' };

    // Returning for input keeps the original waiting task's affordance and
    // conversation, with no resume/approve/cancel IPC or new conversation.
    assert.equal(await run(`document.querySelector('[data-personal-bot-child="${childId}"] [data-personal-bot-reply]').closest('[data-personal-bot-child]').dataset.personalBotChild`), childId);
    assert.equal(await run(`!!document.querySelector('[data-personal-bot-child] [data-personal-bot-task-action]')`), false);
    await run(`document.querySelector('[data-personal-bot-reply="${childId}"]').click()`);
    assert.equal(await run('currentCid'), cid);
    assert.equal(await run("document.querySelector('#chat-side-host').hidden && _personalBotPane.section === 'chat'"), true);
    assert.equal(await run("document.activeElement.matches('.chat-rich-editor, #chat-input')"), true);
    report.childReplyTaskId = childId;

    // Real preload cancellation does not suppress callbacks until done arrives.
    // Queue a refresh before switching, then send another callback afterwards.
    event(firstWatch);
    await select(otherCid);
    await wait('old watch cancelled', () => firstWatch.cancelled);
    cancelledWatches.push(firstWatch.requestId);
    const stateB = await run('JSON.stringify({ cid: _personalBotPane.cid, version: _personalBotPane.refreshVersion, process: _personalBotPane.process, evidence: _personalBotPane.evidence })');
    const beforeStale = count('cogseed.task.conversation');
    event(firstWatch);
    await run('new Promise(resolve => setTimeout(resolve, 500))');
    assert.equal(count('cogseed.task.conversation'), beforeStale, 'old callback or queued refresh cannot re-read the new conversation');
    assert.equal(await run('JSON.stringify({ cid: _personalBotPane.cid, version: _personalBotPane.refreshVersion, process: _personalBotPane.process, evidence: _personalBotPane.evidence })'), stateB);
    done(firstWatch);
    report.staleSwitchIgnored = true;
    const secondWatch = latestWatch();
    assert.notEqual(secondWatch.requestId, firstWatch.requestId);
    await select(ordinaryCid);
    report.ordinaryComposerEntry = await entryLayout();
    assert.deepEqual(report.ordinaryComposerEntry, { width: 1290, button: true, visible: true, named: true, fits: true, overflow: false });
    await wait('unbound conversation disposes watch', () => secondWatch.cancelled);
    cancelledWatches.push(secondWatch.requestId);
    const beforeDispose = count('cogseed.task.conversation');
    event(secondWatch);
    await run('new Promise(resolve => setTimeout(resolve, 500))');
    assert.equal(count('cogseed.task.conversation'), beforeDispose);
    assert.equal(await run('_personalBotPane.binding === null && _personalBotPane.process === null && _personalBotPane.tasks.length === 0'), true);
    done(secondWatch);
    report.staleDisposeIgnored = true;

    // Exercise the real setView broadcast (which precedes currentCid update),
    // rather than only switching between two conversation ids.
    report.navigationViews = [];
    for (const view of ['agents', 'personal-bots']) {
      await select(cid);
      const navigationWatch = latestWatch();
      assert.ok(navigationWatch && !navigationWatch.cancelled);
      await run(`setView(${JSON.stringify(view)})`);
      await wait('navigation disposes personal watch: ' + view, () => navigationWatch.cancelled);
      // The established agents deep link normalizes to Connections before
      // cogseed:view-changed is emitted; keep that production route intact.
      assert.equal(await run('currentView'), view === 'agents' ? 'connections' : view);
      const beforeNavigationCallback = count('cogseed.task.conversation');
      event(navigationWatch);
      // Outlast the production 400ms debounce to prove no off-screen read.
      await run('new Promise(resolve => setTimeout(resolve, 500))');
      assert.equal(count('cogseed.task.conversation'), beforeNavigationCallback);
      done(navigationWatch);
      await select(cid);
      assert.notEqual(latestWatch().requestId, navigationWatch.requestId);
      assert.equal(await run('_personalBotPane.process.task.taskId'), rootId);
      report.navigationViews.push(view);
    }

    await select(cid);
    const screenshotDir = process.env.COGSEED_COLLABORATION_SCREENSHOT_DIR
      || fs.mkdtempSync(path.join(os.tmpdir(), 'pb-collaboration-screenshots-'));
    fs.mkdirSync(screenshotDir, { recursive: true });
    const stamp = Date.now();
    for (const width of widths) {
      await web.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
      await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      await openTasks();
      const layout = await run(`(() => {
        const pane = document.querySelector('#chat-side-workbench-body');
        const summaries = [...pane.querySelectorAll('[data-personal-bot-child] summary')];
        return { width: innerWidth, overflow: document.documentElement.scrollWidth > innerWidth + 1 || pane.scrollWidth > pane.clientWidth + 1,
          compact: summaries.every(el => el.getBoundingClientRect().height <= 64),
          children: summaries.length, stopTask: pane.querySelector('[data-personal-bot-task-action=abort]').dataset.personalBotTask,
          replyTask: pane.querySelector('[data-personal-bot-reply]').dataset.personalBotReply };
      })()`);
      assert.deepEqual(layout, { width, overflow: false, compact: true, children: 4, stopTask: rootId, replyTask: childId });
      await run(`(() => {
        for (const key of ['execution:${rootId}', 'history']) {
          const details = document.querySelector('[data-personal-bot-disclosure="' + key + '"] details');
          if (!details.open) details.querySelector('summary').click();
        }
      })()`);
      // Use the native accordion keyboard path at both widths.
      await run(`(() => { const host = document.querySelector('[data-personal-bot-child="${childId}"]');
        const summary = host.querySelector('summary'); if (host.querySelector('details').open) summary.click(); summary.focus(); })()`);
      assert.equal(await run(`document.activeElement === document.querySelector('[data-personal-bot-child="${childId}"] summary')`), true,
        await run(`JSON.stringify({ active: document.activeElement?.outerHTML?.slice(0,200), parents: [...document.querySelector('[data-personal-bot-child="${childId}"] summary').closest('[data-personal-bot-task-id]').parentElement.closest('details').querySelectorAll('details')].map(el=>el.open) })`));
      web.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
      web.sendInputEvent({ type: 'char', keyCode: '\r' });
      web.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
      await domWait('keyboard child disclosure', `document.querySelector('[data-personal-bot-child="${childId}"] details').open`);
      const shot = await web.debugger.sendCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const file = path.join(screenshotDir, `personal-bot-collaboration-${width}-${stamp}.png`);
      fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
      screenshots.push(file);
      await run(`document.querySelector('[data-personal-bot-child="${childId}"] summary').click()`);
    }
    // Run after every layout assertion/screenshot: only exercise production
    // slow-card DOM mounting/clearance, without waiting for or firing a timer.
    report.slowSwitchDom = await run(`(async () => {
      const previousAgents = _agentsCache;
      const actorId = 'slow-switch-dom-fixture';
      const turnId = 'slow-switch-dom-turn';
      const targetCid = currentCid;
      const slowSwitchScope = _captureSlowSwitchEventScope();
      const hostSelector = '#panel-conversation .chat-slow-switch-host';
      const cardSelector = '#panel-conversation .chat-slow-switch';
      const result = {};
      try {
        _agentsCache = [...(Array.isArray(previousAgents) ? previousAgents : []),
          { agent_id: actorId, name: 'Synthetic external actor', runtime: { kind: 'cli', cli: 'codex' } }];
        document.querySelector('#chat-side-close').click();
        _armSlowSwitch(targetCid, actorId, turnId, 'Synthetic external actor');
        await _showSlowSwitchCard(targetCid, actorId, turnId, 'Synthetic external actor', { slowSwitchScope });
        const card = document.querySelector(cardSelector);
        result.shown = !!(card?.isConnected && card.dataset.actorId === actorId
          && card.dataset.turnId === turnId && card.closest(hostSelector)?.isConnected);
        // Same correlated clearance used by the first-output event path.
        _clearSlowSwitch(targetCid, actorId, turnId, { slowSwitchScope });
        result.outputCleared = !document.querySelector(cardSelector) && !document.querySelector(hostSelector);
        _clearSlowSwitch(targetCid, actorId, turnId, { terminal: true, slowSwitchScope });
        await _showSlowSwitchCard(targetCid, actorId, turnId, 'Synthetic external actor',
          { reason: 'failed', detail: 'Synthetic failure explanation', slowSwitchScope });
        const failed = document.querySelector(cardSelector);
        _clearSlowSwitch(targetCid, actorId, turnId, { slowSwitchScope });
        result.failureRetained = !!(failed?.isConnected && failed.dataset.reason === 'failed'
          && failed.textContent.includes('Synthetic failure explanation') && document.querySelector(cardSelector) === failed);
      } finally {
        try { _cleanupSlowSwitchForCid(targetCid); }
        finally { _agentsCache = previousAgents; }
      }
      result.cleaned = !document.querySelector(cardSelector) && !document.querySelector(hostSelector);
      return result;
    })()`);
    assert.deepEqual(report.slowSwitchDom, { shown: true, outputCleared: true, failureRetained: true, cleaned: true });

    // W2: the same production task-details panel, cold native-only completed task.
    // Keep this after the existing watch/count/layout scenarios so their assertions
    // retain their original scope. No runtime, model or receipt writes are involved.
    await select(ordinaryCid);
    await run(`(async () => {
      window.ConversationInfo.bind(${JSON.stringify(ordinaryCid)});
      window.ConversationInfo.openAndSetTab('runs');
    })()`);
    await domWait('native-only completed task details', `(() => {
      const body = document.querySelector('#conversation-info-body');
      return body.textContent.includes('Separate conversation result')
        && body.querySelector('.conversation-info-carried-run-status.is-completed');
    })()`);
    assert.equal(await run(`document.querySelector('#conversation-info-body').textContent.includes(${JSON.stringify(table['conversation_info.carried.runs_empty'])})`), false);
    assert.equal(await run("document.querySelectorAll('#conversation-info-body [data-receipt-execution-id]').length"), 0);
    assert.equal(await run(`document.querySelector('#conversation-info-body').textContent.includes(${JSON.stringify(table['conversation_info.native.permission_unknown'])})`), true);
    assert.equal(await run(`document.querySelector('#conversation-info-body').textContent.includes(${JSON.stringify(table['conversation_info.native.evidence_unavailable'])})`), true);
    const detailsWidths = [];
    for (const width of widths) {
      await web.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
      await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      const layout = await run(`(() => {
        const panel = document.querySelector('#conversation-info-body');
        return { width: innerWidth, overflow: panel.scrollWidth > panel.clientWidth + 1,
          completed: !!panel.querySelector('.conversation-info-carried-run-status.is-completed') };
      })()`);
      assert.deepEqual(layout, { width, overflow: false, completed: true });
      // Check real content bounds too: ancestor clipping must not hide a
      // card whose implicit grid track still pushes its header/status out.
      const bounds = await run(`(() => {
        const panel = document.querySelector('#conversation-info-body');
        const content = (el) => {
          const rect = el.getBoundingClientRect();
          const css = getComputedStyle(el);
          const left = rect.left + el.clientLeft;
          return { left: left + parseFloat(css.paddingLeft),
            right: left + el.clientWidth - parseFloat(css.paddingRight) };
        };
        const fits = (rect, container) => rect.width > 0
          && rect.left >= container.left - 1 && rect.right <= container.right + 1;
        const panelContent = content(panel);
        const cards = [...panel.querySelectorAll('[data-run-context-pane="runs"] .conversation-info-carried-run')];
        return { width: innerWidth, panelClientWidth: panel.clientWidth, panelScrollWidth: panel.scrollWidth,
          cards: cards.map(card => {
            const cardRect = card.getBoundingClientRect();
            const cardContent = content(card);
            const head = card.querySelector('.conversation-info-carried-run-head');
            const status = head.querySelector('.conversation-info-carried-run-status');
            const name = head.querySelector('.conversation-info-carried-run-agent-name');
            const headRect = head.getBoundingClientRect();
            const statusRect = status.getBoundingClientRect();
            return { cardWidth: cardRect.width, headerWidth: headRect.width, statusWidth: statusRect.width,
              cardFits: fits(cardRect, panelContent), headerFits: fits(headRect, cardContent),
              statusFits: fits(statusRect, cardContent) && fits(statusRect, content(head)),
              statusReadable: !!status.textContent.trim() && status.scrollWidth <= status.clientWidth + 1,
              nameVisible: !!name.textContent.trim() && name.getBoundingClientRect().width > 0 };
          }) };
      })()`);
      assert.ok(bounds.cards.length > 0, `native task card exists at ${width}px`);
      for (const card of bounds.cards) {
        for (const key of ['cardFits', 'headerFits', 'statusFits', 'statusReadable', 'nameVisible']) {
          assert.equal(card[key], true, `${width}px ${key}: ${JSON.stringify(bounds)}`);
        }
      }
      if (!report.nativeTaskDetailsBounds) report.nativeTaskDetailsBounds = [];
      report.nativeTaskDetailsBounds.push(bounds);
      detailsWidths.push(width);
    }
    failTaskDetailsNative = true;
    await run(`window.ConversationInfo.bind(${JSON.stringify(ordinaryCid)}); window.ConversationInfo.openAndSetTab('runs')`);
    await domWait('native read failure is distinct from empty', `!!document.querySelector('#conversation-info-body [data-native-runs-retry]')`);
    assert.equal(await run(`document.querySelector('#conversation-info-body').textContent.includes(${JSON.stringify(table['conversation_info.native.partial_error'])})`), true);
    assert.equal(await run(`document.querySelector('#conversation-info-body').textContent.includes(${JSON.stringify(table['conversation_info.carried.runs_empty'])})`), false);
    failTaskDetailsNative = false;
    await run("document.querySelector('#conversation-info-body [data-native-runs-retry]').click()");
    await domWait('native task details retry recovers', `!!document.querySelector('#conversation-info-body .conversation-info-carried-run-status.is-completed')
      && !document.querySelector('#conversation-info-body [data-native-runs-retry]')`);
    report.nativeTaskDetails = { completedWithoutLegacy: true, failedReadDistinct: true, retryRecovered: true,
      noFakeReceipt: true, permissionUnknown: true, widths: detailsWidths };
    await run('window.ConversationInfo.close()');

    assert.deepEqual(writes, [], 'all interaction is read-only; no execution or continuation was requested');
  } catch (error) {
    failures.push(error.stack || String(error));
  } finally {
    for (const release of pendingEvidence.splice(0)) release(evidence());
    if (win && !win.isDestroyed()) win.destroy();
    fs.rmSync(temporary, { recursive: true, force: true });
    process.stdout.write(JSON.stringify(report) + '\n', () => app.exit(failures.length ? 1 : 0));
  }
});
