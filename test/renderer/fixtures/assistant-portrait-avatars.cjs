// Production Renderer with isolated, synthetic, read-only IPC. No user data.
const { app, BrowserWindow, ipcMain } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname, '../../..');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'assistant-avatars-'));
app.setPath('userData', path.join(temporary, 'electron'));
const table = require('../../../src/renderer/locales/zh.json');
const bots = [{ agent_id: 'expense', name: '报销测试助手', enabled: true, icon: 'squirrel-round-glasses', color: 'mint' },
  { agent_id: 'policy', name: '制度测试助手', enabled: true, icon: 'squirrel-round-glasses', color: 'mint' }];
const unusedAgent = { agent_id:'unused-installed', name:'未使用的已安装助手', source:'marketplace', enabled:true, icon:'squirrel-classic',color:'mint' };
const shelfAdds = [];
const tasks = [
  { id: 'expense-task', title: '报销例程', content: '核对报销', recipient: { kind: 'agent', id: 'expense', name: '旧名字' } },
  { id: 'policy-task', title: '制度例程', content: '核对制度', recipient: { kind: 'agent', id: 'policy' } },
  { id: 'ordinary-task', title: '普通例程', content: '整理', recipient: { kind: 'commander' } },
  { id: 'explicit-owner-task', title: '绑定制度例程', content: '核对绑定', personal_bot: { agentId: 'policy' }, recipient: { kind: 'agent', id: 'expense' } },
].map(t => ({ ...t, schedule: { type: 'daily', hour: 9, minute: 0 }, enabled: false, created_at: '2026-11-25T00:00:00Z' }));
for (let index = 0; index < 30; index++) tasks.push({ ...tasks[1], id: 'policy-more-' + index, title: '制度历史例程 ' + index });
const writes = [];
const submitCalls = [];
const mockConversations = [];
// F2 uses the real production history -> widget -> mark -> sendStream seams.
// Only IPC endpoints are synthetic. All pre-existing F1 checks stay intact.
const f2Calls = [];
const f2Scenarios = [];
let f2 = null;
const ordinaryCalls = [];
const ordinaryScenarios = [];
let ordinary = null;
function ordinaryHistory() {
  return [{id:ordinary.msgId,from:'policy',to:['user'],run_id:ordinary.sourceRun,text:'普通会话待填写表单',ts:'2026-11-28T00:00:00Z',form:{
    form_id:ordinary.formId,agent_id:'policy',fields:[
      {id:'period',label:'报销月份',type:'text',required:true},
      {id:'note',label:'说明',type:'textarea'},
      {id:'proofs',label:'凭据',type:'file',multiple:true,default:['same.txt','same.txt','other.txt']},
    ],...(ordinary.confirmed ? {submitted:true,values:ordinary.values,submit_request_id:ordinary.key,submission_text:ordinary.text,continuation_pending:false} : {}),
  }}];
}
function f2History() {
  const form = { form_id: f2.formId, agent_id: 'policy', fields: [
    { id:'period',label:'报销月份',type:'text',required:true },
    { id:'note',label:'已确认说明',type:'textarea' },
  ], submitted:true,values:{period:'2026-11',note:'synthetic confirmed values'},submitted_at:'2026-11-28T00:00:00Z',
  submit_request_id:f2.key,submission_text:f2.text,continuation_pending:!f2.accepted&&!f2.stopped };
  const records = [
    {id:f2.msgId,from:'policy',to:['user'],run_id:f2.runId,text:'已确认，等待继续。',ts:'2026-11-28T00:00:00Z',form},
    {id:'f2-accepted',from:'policy',to:['user'],run_id:f2.runId,text:'已接受的表单',ts:'2026-11-28T00:00:01Z',form:{...form,form_id:'f2-accepted-form',continuation_pending:false}},
    {id:'f2-legacy',from:'policy',to:['user'],text:'历史只读表单',ts:'2026-11-28T00:00:02Z',form:{form_id:'f2-legacy-form',agent_id:'policy',fields:form.fields,submitted:true,values:form.values}},
  ];
  if (f2.newerCount) return [records[0],...Array.from({length:f2.newerCount},(_,index)=>({
    id:'f2-newer-'+index,from:'policy',to:['user'],text:'已挂载的较新记录 '+index,ts:'2026-11-28T00:01:'+String(index).padStart(2,'0')+'Z',
  }))];
  return records;
}

// Mirror the host readMessages cursor/limit contract, including a pending form
// reachable only by the production older-history loader.
function f2ReadMessages(payload) {
  const records = f2History();
  const end = payload.before == null ? records.length : Number(payload.before);
  const start = Math.max(0, end - Number(payload.limit || 10));
  return {history:records.slice(start,end),next_cursor:start || null};
}

let submitPhase = false;
const failures = [];
const delayedLists = [];
let delayList = false;
let createAttempts = 0;
let completeBoot;
const boot = new Promise(resolve => { completeBoot = resolve; });
ipcMain.handle('cogseed.env', () => ({ ok: true, platform: process.platform, isDev: true }));
ipcMain.handle('cogseed.ping', () => ({ ok: true }));
ipcMain.on('cogseed:bootI18n', e => { e.returnValue = { ok: true, lang: 'zh', tables: { zh: table, en: require('../../../src/renderer/locales/en.json') } }; });
ipcMain.on('cogseed.streamStart', (event, request) => {
  if (request.channel !== 'conversations.sendStream') return;
  if (ordinary && request.payload.cid === ordinary.cid) {
    ordinaryCalls.push({channel:request.channel,payload:request.payload});
    ordinary.attempts++;
    const send = value => event.sender.send(`stream:${request.requestId}`, value);
    if (ordinary.attempts === 1) send({type:'error',text:'synthetic ordinary send failure',failureKind:'validation'});
    else {
      send({type:'accepted',accepted:true,cid:ordinary.cid,submit_request_id:ordinary.key,run_id:'ordinary-new-run-'+ordinary.width});
    }
    send({type:'done'});
    return;
  }
  if (f2 && request.payload.cid === f2.cid) {
    f2Calls.push({channel:request.channel,payload:request.payload});
    f2.attempts++;
    const send = value => event.sender.send(`stream:${request.requestId}`, value);
    if (f2.attempts === 1) send({type:'error',text:'synthetic form send failure',failureKind:'validation'});
    else {
      f2.accepted = true;
      send({type:'accepted',accepted:true,cid:f2.cid,submit_request_id:f2.key});
      // Electron can transfer BigInt, but SSE encoding cannot. This faults the
      // real ReadableStream reader after the exact receipt without replacing
      // production callbacks or making any model request.
      send({type:'fixture-read-fault',value:1n});
    }
    send({type:'done'});
    return;
  }
  submitCalls.push({ channel: request.channel, payload: request.payload });
  const send = value => event.sender.send(`stream:${request.requestId}`, value);
  send({ type:'accepted', accepted:true, cid:request.payload.cid, submit_request_id:request.payload.submit_request_id });
  send({ type:'done' });
});
ipcMain.handle('cogseed.invoke', async (_event, { channel, payload }) => {
  if (ordinary && payload?.cid === ordinary.cid) {
    if (channel === 'conversations.history') {
      ordinaryCalls.push({channel,payload});
      return {ok:true,conversation:{...mockConversations[1],processing:false,backend_active:false,in_flight:[],active_turns:[]},history:ordinaryHistory(),next_cursor:null};
    }
    if (channel === 'groupChat.listMembers') return {ok:true,actors:bots.filter(bot=>['expense','policy'].includes(bot.agent_id)).map(bot=>({kind:'agent',id:bot.agent_id,name:bot.name}))};
    if (channel === 'groupChat.runtimeStatus') return {ok:true,processing:false,backend_active:false,in_flight:[],active_turns:[]};
    if (channel === 'groupChat.markFormSubmitted') {
      ordinaryCalls.push({channel,payload});
      assert.equal(payload.msgId,ordinary.msgId);
      assert.equal(payload.formId,ordinary.formId);
      if (!ordinary.markRejected) { ordinary.markRejected=true;return {ok:false,error:'synthetic mark rejection'}; }
      assert.deepEqual(payload.values,ordinary.values,'ordinary host only accepts the frozen values');
      ordinary.confirmed=true;
      return {ok:true,submission:{text:ordinary.text,agent_id:'policy',submit_request_id:ordinary.key,continuation_pending:false}};
    }
  }
  if (f2 && payload?.cid === f2.cid) {
    if (channel === 'conversations.history') {
      const page = f2ReadMessages(payload);
      f2Calls.push({channel,payload,returnedIds:page.history.map(row=>row.id),next_cursor:page.next_cursor});
      return {ok:true,conversation:{...mockConversations[0],conversation_id:f2.cid,processing:false,backend_active:false,in_flight:[],active_turns:[],active_recipient:'policy'},...page};
    }
    if (channel === 'groupChat.listMembers') return {ok:true,actors:bots.filter(bot=>['expense','policy'].includes(bot.agent_id)).map(bot=>({kind:'agent',id:bot.agent_id,name:bot.name}))};
    if (channel === 'groupChat.runtimeStatus') return {ok:true,processing:false,backend_active:false,in_flight:[],active_turns:[]};
    if (channel === 'groupChat.abort') {
      f2Calls.push({channel,payload});
      if (f2.stopMode === 'reject') return {ok:false};
      if (f2.stopMode === 'unacknowledged') return {};
      if (f2.stopMode === 'throw') throw new Error('synthetic Stop failure');
      if (f2.stopMode === 'delayed') {
        const stopping = f2;
        return new Promise(resolve=>{stopping.releaseAbort=()=>{stopping.stopped=true;resolve({ok:true});};});
      }
      f2.stopped=true;return {ok:true};
    }
    if (channel === 'groupChat.markFormSubmitted') {
      f2Calls.push({channel,payload});
      assert.equal(payload.msgId,f2.msgId);
      assert.equal(payload.formId,f2.formId);
      assert.deepEqual(payload.values,{period:'2026-11',note:'synthetic confirmed values'});
      return {ok:true,submission:{text:f2.text,agent_id:'policy',submit_request_id:f2.key,continuation_pending:true}};
    }
  }

  if (submitPhase && ['personal_bot.open','conversations.create','conversations.attachments.adopt'].includes(channel)) {
    submitCalls.push({channel,payload});
    if (channel === 'conversations.attachments.adopt') return {ok:true};
    const conversation = { conversation_id:'f1-cid-'+(mockConversations.length+1), kind:'normal',
      ...(payload.spaceId ? {space_id:payload.spaceId} : {}),
      ...(channel === 'personal_bot.open' ? {personal_bot_agent_id:payload.agentId} : {}) };
    mockConversations.push(conversation);
    return {ok:true, conversation, conversation_id:conversation.conversation_id};
  }
  if (channel === 'agents.update') { const bot=bots.find(b=>b.agent_id===payload.agent_id);Object.assign(bot,payload.updates);writes.push({channel,payload});return {ok:true,agent:{...bot,source:'custom'}}; }
  if (/(?:\.create|\.update|\.delete|\.runNow|\.send|personal_bot\.open)$/.test(channel)) {
    writes.push(channel); return { ok: false };
  }
  if (channel === 'agents.create_personal_assistant') {
    writes.push({channel,payload});
    if (++createAttempts === 1) return {ok:false, code:'E_AGENT_NAME_TAKEN'};
    const agent = { agent_id:'created-helper', ...payload, enabled:true };
    bots.push(agent);
    return {ok:true, agent};
  }
  switch (channel) {
    case 'log.record':
      if (payload?.module === 'boot' && /^boot total/.test(payload.message)) completeBoot();
      return { ok: true };
    case 'prefs.getOnboarding': return { ok: true, completed: true };
    case 'user.init': return { ok: true, user_id: 'assistant-shell-fixture' };
    case 'config.getLanguage': return { ok: true, language: 'zh' };
    case 'agents.list': return { ok: true, agents: [...bots, unusedAgent] };
    case 'agents.get': return { ok:true, agent: payload.agent_id === unusedAgent.agent_id ? unusedAgent : bots.find(bot=>bot.agent_id===payload.agent_id) };
    case 'personal_bot.add_to_shelf':
      shelfAdds.push(payload.agentId);
      if(payload.agentId===unusedAgent.agent_id&&!bots.some(bot=>bot.agent_id===unusedAgent.agent_id)) bots.push(unusedAgent);
      return {ok:true,bot:bots.find(bot=>bot.agent_id===payload.agentId)};
    case 'personal_bot.list_bots': return { ok: true, bots };
    case 'personal_bot.list_sessions': return { ok: true, groups: [{ space_id: null, space_name: null, total: 0, sessions: [], next_offset: null }] };
    case 'conversations.list': return { ok: true, conversations: mockConversations };
    case 'conversations.get': return {ok:true, conversation:mockConversations.find(row=>row.conversation_id===payload.cid), history:[]};
    case 'auth.hasConfiguredModel': return {ok:true,configured:true};
    case 'spaces.list': return { ok: true, spaces: [] };
    case 'autoTasks.list':
      if (delayList) return new Promise(resolve => { delayedLists.push(resolve); });
      return { ok: true, tasks };
    case 'fixture.delayLists': delayList = true; return { ok: true };
    case 'fixture.releaseLists': {
      delayList = false;
      for (const release of delayedLists.splice(0)) release({ ok: true, tasks });
      return { ok: true };
    }
    case 'autoTasks.currentDevice': return { ok: true, device: { id: 'fixture-device', name: 'Test' } };
    case 'avatars.getCatalog': return { ok: true, catalog: require('../../../src/main/data/avatars.json') };
    case 'hub-account.status': return { ok: true, status: { signed_in: false, hub_reachable: false } };
    case 'catalog.list': return { ok: true, items: [] };
    default: return { ok: true };
  }
});
app.whenReady().then(async () => {
  let win;
  try {
    win = new BrowserWindow({show:false,width:1290,height:900,webPreferences:{sandbox:true,contextIsolation:true,preload:path.join(root,'src/main/preload.js')}});
    const run = code => win.webContents.executeJavaScript(code,true);
    await win.loadFile(path.join(root,'src/renderer/index.html'));
    await Promise.race([boot,new Promise((_,reject)=>setTimeout(()=>reject(new Error('boot timeout')),10000))]);
    await run('(async()=>{setView("new-chat"); window.switchNewTaskDraftContext("expense", "draft-space"); document.querySelector("#new-chat-input").value="原助手未发送草稿"; setExecOverride("new-chat",{model:"original-model"}); setView("personal-bots");await loadPersonalBotDirectory();})()');
    assert.equal(await run('document.querySelectorAll("#assistant-shell-shortcuts .avatar-img").length'),2);
    assert.equal(await run('!!document.querySelector("[data-assistant-shell-id=unused-installed]")'),false,'installed but unused Agent stays out of the rail');
    const beforeUsingExisting = writes.length;
    await run('window.navigatePersonalBot("policy")');
    assert.equal(await run('getNewTaskAssistant().agent_id'),'policy','an existing native agent is used with its own identity');
    assert.equal(writes.length,beforeUsingExisting,'using existing agent does not copy or create another agent');
    await run('(async()=>{setView("personal-bots");await loadPersonalBotDirectory();})()');

    await run('document.querySelector("[data-assistant-shell-directory]").click()');
    assert.equal(await run('!!document.querySelector("#personal-bot-create-avatar")'),true,'creation offers portrait selection');
    assert.equal(await run('document.querySelector("[data-ui-form-submit]").textContent.trim()'), table['personal_bot.create_assistant']);
    assert.equal(await run('document.querySelectorAll("[data-personal-bot-create-template]").length'),0,'existing agents are used directly, without imitation capability templates');
    assert.ok(await run('!!document.querySelector("#personal-bot-create-instructions")'),'work instructions are separate from the introduction');
    await run('document.querySelector("#personal-bot-create-name").value="头像测试助手"; document.querySelector("#personal-bot-create-purpose").value="核对报销材料"; document.querySelector("#personal-bot-create-instructions").value="核对我给的报销材料，输出待补件清单；需要审批时先问我。"');
    await run('setLang("en")');
    assert.equal(await run('document.querySelector(".ui-form-modal .ui-modal__title").textContent'),'New assistant','open modal relocalizes');
    assert.equal(await run('document.querySelector("#personal-bot-create-name").value'),'头像测试助手','language change preserves entered data');
    await run('setLang("zh")');

    for (const width of [1290,390]) {
      win.setSize(width,900);
      await run('new Promise(requestAnimationFrame)');
      assert.ok(await run('(() => {const dialog=document.querySelector(".ui-form-modal");const r=dialog.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&dialog.scrollWidth<=dialog.clientWidth+1})()'),width+'px creation modal fits');
      assert.ok(await run('(() => {const b=document.querySelector("[data-ui-form-submit]");const r=b.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest("button")===b})()'),width+'px submit is reachable');
    }
    win.setSize(1290,900);
    await run('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');

    await run('document.querySelector("#personal-bot-create-avatar").click()');
    assert.equal(await run('document.querySelectorAll("#avatar-picker [data-icon]").length'),12);
    assert.equal(await run('document.querySelector("#avatar-picker [data-role=color-section]").hidden'),true);
    assert.equal(await run('getComputedStyle(document.querySelector("#avatar-picker [data-role=color-section]")).display'),'none');
    assert.equal(await run('!!document.querySelector("[role=dialog] #avatar-picker")'),true,'picker belongs to modal focus scope');
    await run('document.querySelector("#avatar-picker [data-icon=squirrel-headset]").click()');
    assert.equal(await run('document.activeElement.dataset.icon'),'squirrel-headset','selection preserves focus: '+await run('JSON.stringify({active:document.activeElement.outerHTML,hidden:document.querySelector("#avatar-picker").hidden})'));
    await run('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
    assert.equal(await run('!!document.querySelector("#personal-bot-create-name")'),true,'first Escape keeps creation modal open');
    assert.equal(await run('document.activeElement.id'),'personal-bot-create-avatar');
    await run('document.querySelector("#personal-bot-create-name").value="头像测试助手";document.querySelector("#personal-bot-create-name").closest("form").dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}))');
    await run('new Promise(requestAnimationFrame)');
    assert.equal(writes[0]?.payload?.icon,'squirrel-headset');
    assert.equal(writes[0]?.payload?.color,'mint');
    assert.equal(writes[0]?.payload?.description,'核对报销材料');
    assert.equal(writes[0]?.payload?.instructions,'核对我给的报销材料，输出待补件清单；需要审批时先问我。','real work instructions travel through the existing creation route');

    assert.equal(await run('document.querySelector("#personal-bot-create-name").value'),'头像测试助手','failure preserves name');
    assert.equal(await run('document.querySelector("#personal-bot-create-purpose").value'),'核对报销材料','failure preserves introduction');
    assert.match(await run('document.querySelector(".ui-form-modal__feedback").textContent'),new RegExp(table['agents.name_taken'].replace(/[.*+?^${}()|[\]\\]/g,'\\$&')),'duplicate name has a localized error');

    await run('document.querySelector("#personal-bot-create-avatar").click()');
    for (const width of [1290,390]) {
      win.setSize(width,900);
      await run('new Promise(requestAnimationFrame)');
      if(await run('document.querySelector("#avatar-picker").hidden'))await run('document.querySelector("#personal-bot-create-avatar").click()');
      const bounds=await run('(()=>{const r=document.querySelector("#avatar-picker").getBoundingClientRect();return {left:r.left,right:r.right,width:innerWidth}})()');
      assert.ok(bounds.left>=0&&bounds.right<=bounds.width+1,JSON.stringify(bounds));
    }
    assert.equal(await run('(async()=>{const imgs=[...document.querySelectorAll("#avatar-picker img")];await Promise.all(imgs.map(i=>i.decode()));return imgs.every(i=>i.naturalWidth>0)})()'),true);
    await run('closeAvatarPicker(); window.__fixtureDraftSwitch=window.switchNewTaskDraftContext; window.switchNewTaskDraftContext=()=>{throw new Error("synthetic navigation failure")}; document.querySelector("#personal-bot-create-name").closest("form").requestSubmit()');
    await run('(async()=>{for(let i=0;i<120;i++){if(document.querySelector("#personal-bot-create-name")?.readOnly)return;await new Promise(requestAnimationFrame)}throw new Error("saved receipt state not reached")})()');
    assert.equal(createAttempts,2,'only one successful create after the rejected name');
    assert.equal(await run('document.querySelector("#personal-bot-create-avatar").disabled'),true,'saved identity is locked for retry');
    assert.equal(await run('document.querySelector("[data-ui-form-submit]").textContent.trim()'),table['personal_bot.create_continue']);
    await run('window.switchNewTaskDraftContext=window.__fixtureDraftSwitch; document.querySelector("#personal-bot-create-name").closest("form").requestSubmit()');
    await run('(async()=>{for(let i=0;i<120;i++){if(!document.querySelector("#personal-bot-create-name"))return;await new Promise(requestAnimationFrame)}throw new Error("creation modal did not close")})()');
    assert.equal(createAttempts,2,'retry opening uses the saved receipt without another creation');
    assert.equal(await run('currentView'),'new-chat','successful create prepares a task');
    assert.equal(await run('currentCid'),null,'creating an assistant does not create a conversation');
    assert.equal(await run('getNewTaskAssistant().agent_id'),'created-helper');
    assert.equal(await run('getChatRecipient("new-chat").id'),'created-helper');
    assert.equal(await run('document.querySelector("#new-chat-recipient-name").textContent'),'头像测试助手','new recipient has a display name');
    assert.equal(await run('window.getNewChatSpaceId()'),'','new assistant starts in default space');
    assert.equal(await run('document.querySelector("#new-chat-input").value'),'','new assistant does not inherit the prior draft');
    assert.ok(await run('!!document.querySelector("[data-assistant-shell-id=created-helper]")'),'created assistant appears in rail');
    assert.ok(shelfAdds.includes('created-helper'),'explicit creation durably adds the saved identity');
    // Keep both registries cold for the newly created identity: exercise the
    // production creator -> directory -> recipient/draft seams before Agents.
    const coldState = 'JSON.stringify({legacy:typeof agents!=="undefined"&&Array.isArray(agents)?agents.map(a=>a.agent_id):[],registry:Array.isArray(_agentsCache)?_agentsCache.map(a=>a.agent_id):[]})';
    const coldBefore = JSON.parse(await run(coldState));
    assert.ok(!coldBefore.legacy.includes('created-helper')&&!coldBefore.registry.includes('created-helper'),'created identity is absent from both old registries');
    await run('document.querySelector("#new-chat-input").value="新助手自己的未发送草稿";setExecOverride("new-chat",{model:"created-model",effort:"low"})');
    for (const id of ['expense','policy','created-helper']) {
      await run('window.navigatePersonalBot('+JSON.stringify(id)+')');
      const identity = JSON.parse(await run('JSON.stringify({recipient:getChatRecipient("new-chat"),sourceOwner:getNewTaskAssistant(),label:document.querySelector("#new-chat-recipient-name").textContent})'));
      const expectedName = id === 'created-helper' ? '头像测试助手' : id === 'expense' ? '报销测试助手' : '制度测试助手';
      assert.equal(identity.recipient.id,id,'cold switch preserves the selected recipient');
      assert.equal(identity.sourceOwner.agent_id,id,'submission uses the mounted draft owner');
      assert.equal(identity.label,expectedName,'actual production chip shows a name while registry remains old');
    }
    assert.deepEqual(JSON.parse(await run(coldState)),coldBefore,'switching does not warm either registry');
    assert.equal(await run('document.querySelector("#new-chat-input").value'),'新助手自己的未发送草稿','cold A/B/back restores the created assistant draft');
    assert.equal(await run('getExecOverride("new-chat").model'),'created-model');
    assert.equal(await run('window.getNewChatSpaceId()'),'');
    assert.equal(createAttempts,2,'cold switching never duplicates the saved Agent');
    assert.match(await run('document.querySelector("[data-assistant-shell-id=created-helper] img").src'),/squirrel-headset/,'cold identity forwarding preserves its portrait');
    // A persisted same-id member has its own stale name. Keep its snapshot
    // untouched while exercising the real chip's display precedence.
    await run(`(() => {
      window.composerMembers.restoreDraftSnapshot('new-chat', {
        members: [{kind:'agent',id:'created-helper',name:'created-helper'}],
        sourceConfigs: {internal:{provider:'fixture',model:'member-source'}},
        mentions: [{kind:'agent',id:'created-helper',name:'头像测试助手',start:0,text:'@头像测试助手 '}],
      });
      const input = document.querySelector('#new-chat-input');
      input.value = '@头像测试助手 保留成员草稿';
      syncChatRichComposerFromTextarea(input, {force:true});
      setExecOverride('new-chat',{model:'member-model',effort:'low'});
      _chatAttachSet(DRAFT_CID,[{name:'member-draft.txt',kind:'text',status:'ready'}]);
      _quotesByCid.set(DRAFT_CID,[{fromActor:'fixture',fromName:'来源',msgId:'fixture-quote',text:'保留引用'}]);
    })()`);
    const memberAtoms = 'JSON.stringify({text:document.querySelector("#new-chat-input").value,space:window.getNewChatSpaceId(),recipient:getChatRecipient("new-chat"),composer:window.composerMembers.draftSelectionSnapshot("new-chat"),exec:getExecOverride("new-chat"),attachments:_chatAttachList(DRAFT_CID),quotes:_getQuotes(DRAFT_CID)})';
    const savedMember = JSON.parse(await run(memberAtoms));
    assert.equal(savedMember.composer.members[0].name,'created-helper','fixture contains a stale saved member name');
    await run('window.navigatePersonalBot("expense")');
    await run('window.navigatePersonalBot("created-helper")');
    assert.equal(await run('document.querySelector("#new-chat-recipient-name").textContent'),'头像测试助手','populated restored draft resolves the cold identity');
    assert.deepEqual(JSON.parse(await run(memberAtoms)),{...savedMember,recipient:{...savedMember.recipient,name:'头像测试助手'}},'restoring repairs display identity without changing draft atoms or stored members');
    assert.deepEqual(JSON.parse(await run(coldState)),coldBefore,'populated restoration also keeps both registries cold');
    const beforeRefresh = JSON.parse(await run(memberAtoms));
    const selection = 'JSON.stringify((()=>{const i=document.querySelector("#new-chat-input");return [i.selectionStart,i.selectionEnd,i.selectionDirection]})())';
    const beforeSelection = await run(selection);
    await run('window.switchNewTaskDraftContext("created-helper",null,{agent_id:"created-helper",name:"同上下文新名称",userId:currentUserId})');
    assert.equal(await run('document.querySelector("#new-chat-recipient-name").textContent'),'同上下文新名称','mounted populated chip refreshes its name');
    assert.deepEqual(JSON.parse(await run(memberAtoms)),{...beforeRefresh,recipient:{...beforeRefresh.recipient,name:'同上下文新名称'}},'same-context refresh leaves every other draft atom unchanged');
    assert.equal(await run(selection),beforeSelection,'same-context refresh preserves selection');
    const beforeRename = JSON.parse(await run(memberAtoms));
    await run('(async()=>{await window.cogseed.invoke("agents.update",{agent_id:"created-helper",updates:{name:"最新注册名称"}});await loadAgents(true,{summary:true});_renderRecipientChip("new-chat")})()');
    assert.equal(await run('document.querySelector("#new-chat-recipient-name").textContent'),'最新注册名称','loaded registry name wins over both stored names in the actual DOM');
    assert.match(await run('document.querySelector("#new-chat-recipient-name").closest(".chat-recipient-chip").title'),/最新注册名称/,'tooltip follows the same display identity');
    assert.deepEqual(JSON.parse(await run(memberAtoms)),beforeRename,'registry display resolution does not mutate the draft');
    assert.equal(await run('getChatRecipient("new-chat").id'),'created-helper');
    assert.equal(await run('getNewTaskAssistant().agent_id'),'created-helper','populated draft keeps its source owner');
    assert.equal(createAttempts,2,'populated member recovery creates no duplicate Agent');
    await run('window.switchNewTaskDraftContext("expense","draft-space")');
    assert.equal(await run('document.querySelector("#new-chat-input").value'),'原助手未发送草稿','previous assistant draft survives creation');
    assert.equal(await run('getExecOverride("new-chat").model'),'original-model');
    assert.ok(!writes.some(w=>typeof w==='string'),'creation never opens a conversation or runs a model');

    await run('closeAvatarPicker();document.querySelector("[data-ui-modal-close]")?.click();setView("agents")');
    await run('(async()=>{for(let i=0;i<180;i++){if(typeof _renderAgentDetailAvatar==="function")return;await new Promise(requestAnimationFrame)}throw new Error("agents not loaded")})()');
    await run('_renderAgentDetailAvatar({agent_id:"expense",name:"Expense",source:"custom",icon:"squirrel-classic",color:"mint"})');
    await run('document.querySelector("#agent-detail-avatar-trigger").click();document.querySelector("#avatar-picker [data-icon=squirrel-magnifier]").click()');
    await run('new Promise(requestAnimationFrame)');
    assert.equal(writes.find(w=>w.channel==='agents.update'&&w.payload.agent_id==='expense')?.payload?.updates?.icon,'squirrel-magnifier');
    assert.match(await run('document.querySelector("[data-assistant-shell-id=expense] img").src'),/squirrel-magnifier/,'edited identity refreshes rail');
    await run('closeAvatarPicker()');
    await run('_renderAgentDetailAvatar({agent_id:"local",name:"Hermes",source:"custom",icon:"external-hermes",color:"sky",runtime:{kind:"cli",cli:"hermes"}})');
    assert.equal(await run('!!document.querySelector("#agents-detail-avatar .is-clickable")'),false,'local identity is read-only');
    assert.match(await run('document.querySelector("#agents-detail-avatar img").src'),/external\/hermes\.png/);
    await run('document.querySelector("#agents-detail-avatar img").decode()');
    // Real external selector and shared avatars, with synthetic detection data only.
    await run('_extCliCards=["claude","codex","openclaw","opencode","hermes","workbuddy"].map(type=>({type,name:type,available:type!=="hermes",boundNames:[],entry:{type}}));_renderExternalCliCards(document.querySelector("#agent-ext-pick"))');
    assert.equal(await run('document.querySelectorAll("#agent-ext-pick .avatar-img").length'),6);
    assert.equal(await run('document.querySelectorAll("#agent-ext-pick .avatar-letter").length'),0);
    assert.equal(await run('(async()=>{const imgs=[...document.querySelectorAll("#agent-ext-pick img")];await Promise.all(imgs.map(i=>i.decode()));return imgs.every(i=>i.naturalWidth>0)})()'),true,'all original companion assets decode in production Renderer');
    assert.equal(await run('document.querySelector("[data-ext-cli=hermes]").getAttribute("aria-disabled")'),'true','logo does not change availability');
    await run('_extCliCards.find(card=>card.type==="codex").boundNames=["ExistingCodex"];_extCliValue=EXT_CLI_NONE;_renderExternalCliCards(document.querySelector("#agent-ext-pick"))');
    assert.equal(await run('document.querySelector("[data-ext-cli=codex]").getAttribute("aria-disabled")'),'true','an existing CLI binding cannot be selected again');
    await run('document.querySelector("[data-ext-cli=codex]").click()');
    assert.equal(await run('getExternalCliValue()'),null);
    assert.equal(await run('document.querySelector("#agent-ext-missing-hint").textContent'),table['agents.cli_taken']);
    await run('document.querySelector("[data-ext-cli=claude]").click();document.querySelector("[data-ext-cli=claude]").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true}))');
    assert.equal(await run('getExternalCliValue()'),'openclaw','keyboard skips the already-connected CLI');
    const writesBeforeUse = writes.length;
    await run('useAgent("unused-installed", "agent_card")');
    assert.ok(shelfAdds.includes('unused-installed'),'Use in the full Agent catalog registers the existing identity');
    assert.equal(await run('!!document.querySelector("[data-assistant-shell-id=unused-installed]")'),true,'first use adds only that Agent to the rail');
    assert.equal(await run('getChatRecipient("new-chat").id'),'unused-installed');
    assert.equal(writes.length,writesBeforeUse,'Use prepares a draft without creating an Agent or conversation');
    await run('loadPersonalBotDirectory()');
    assert.equal(await run('document.querySelectorAll("[data-assistant-shell-id=unused-installed]").length'),1,'reload retains one shelf entry');
    // F1: original member picker -> production first-submit controller ->
    // original stream IPC (the standard Renderer entry into groupChat.send).
    // All host receipts are synthetic; no Main business code or model runs.
    submitPhase = true;
    await run('window.prepareTaskConversation("expense","f1-space");document.querySelector("#new-chat-input").value="核对验收资料";setExecOverride("new-chat",{model:"f1-model",effort:"low"});_chatAttachSet(DRAFT_CID,[{name:"f1.txt",kind:"text",status:"ready"}]);_quotesByCid.set(DRAFT_CID,[{fromActor:"fixture",fromName:"来源",sourceCid:"f1-source",msgId:"f1-quote",text:"核验依据"}])');
    await run('document.querySelector("#new-chat-recipient-chip").click()');
    const waitForRows = async () => run('(async()=>{for(let i=0;i<120;i++){if(document.querySelector("#agent-picker [data-composer-member=policy]"))return;await new Promise(requestAnimationFrame)}throw new Error("F1 picker rows not ready")})()');
    await waitForRows();
    assert.equal(await run('document.querySelector("#agent-picker [data-composer-member=expense] input").checked'),true,'F1: prepared owner is checked on the original picker');
    assert.equal(await run('document.querySelector("#new-chat-input").value'),'核对验收资料','opening picker does not insert a preparation mention');
    await run('document.querySelector("#agent-picker [data-composer-member=policy]").click();document.querySelector("#agent-picker [data-composer-member=created-helper]").click();_closeAgentPicker();composerMembers.setSourceConfig("new-chat","internal",{provider:"fixture",model:"f1-model",effort:"low"})');
    assert.equal(await run('getNewTaskAssistant()?.agent_id'),'expense','F1: adding B/C keeps A as owner');
    assert.equal(await run('getPersonalBotShellContext().selected?.agent_id'),'expense','directory stays on A');
    const atoms = 'JSON.stringify({text:document.querySelector("#new-chat-input").value,space:getNewChatSpaceId(),recipient:getChatRecipient("new-chat"),composer:composerMembers.draftSelectionSnapshot("new-chat"),exec:getExecOverride("new-chat"),attachments:_chatAttachList(DRAFT_CID),quotes:_getQuotes(DRAFT_CID)})';
    const saved = JSON.parse(await run(atoms));
    assert.deepEqual(saved.composer.members.map(row=>row.id),['expense','policy','created-helper']);
    assert.equal(saved.exec.model,'f1-model'); assert.equal(saved.composer.mentions.length,2);
    await run('window.prepareTaskConversation("policy","f1-space");document.querySelector("#new-chat-input").value="B的独立草稿";window.prepareTaskConversation("expense","f1-space")');
    assert.deepEqual(JSON.parse(await run(atoms)),saved,'F1: A/B/back retains text, tokens, source config, execution, attachments, quotes and space');
    assert.deepEqual(submitCalls,[],'F1: preparation and picker need no extra create/send');
    await run('handleNewChatSubmit()');
    const opens = submitCalls.filter(call=>call.channel==='personal_bot.open');
    const sends = submitCalls.filter(call=>call.channel==='conversations.sendStream');
    assert.deepEqual(opens,[{channel:'personal_bot.open',payload:{agentId:'expense',mode:'new',spaceId:'f1-space'}}]);
    assert.equal(submitCalls.filter(call=>call.channel==='conversations.create').length,0,'F1: no ordinary conversation for native A');
    assert.equal(sends.length,1,'F1: one actual production send');
    assert.equal(sends[0].payload.cid,mockConversations[0].conversation_id);
    assert.deepEqual(sends[0].payload.member_agent_ids,['expense','policy','created-helper']);
    assert.deepEqual(sends[0].payload.mention_agent_ids,['policy','created-helper']);
    assert.deepEqual(sends[0].payload.attachments,['f1.txt']);
    assert.equal(sends[0].payload.references[0].text,'核验依据');
    assert.equal(sends[0].payload.execution_config.model,'f1-model');
    assert.equal(sends[0].payload.recipient_agent_id,undefined,'structured member dispatch has no competing single-recipient field');
    assert.equal(mockConversations[0].space_id,'f1-space');
    assert.equal(await run('currentCid'),mockConversations[0].conversation_id);
    assert.ok(submitCalls.indexOf(opens[0])<submitCalls.indexOf(sends[0]),'binding precedes the one user send');
    // Editing next-turn members cannot rewrite a persisted owner.
    await run('composerMembers.setMembers("conversation",[{kind:"agent",id:"policy",name:"制度测试助手"}])');
    assert.equal(await run('conversations.find(row=>row.conversation_id===currentCid).personal_bot_agent_id'),'expense');
    assert.equal(mockConversations[0].personal_bot_agent_id,'expense');

    // newtask2 starts ordinary. Selecting multiple native collaborators together
    // must keep that ordinary draft and use the existing normal creation route.
    await run('window.prepareTaskConversation(null,"f1-ordinary-space");document.querySelector("#new-chat-input").value="newtask2核验";composerMembers.setMembers("new-chat",[{kind:"agent",id:"expense",name:"报销测试助手"},{kind:"agent",id:"policy",name:"制度测试助手"}])');
    // Preserve the existing batch case above, then reproduce the diagnosed
    // ordinary path with real original-picker clicks, including close/reopen.
    assert.equal(await run('getNewTaskAssistant()'),null);
    await run('composerMembers.clearMembers("new-chat");document.querySelector("#new-chat-recipient-chip").click()');
    await waitForRows();
    assert.equal(await run('document.querySelector("#agent-picker [data-composer-member=expense] input").checked'),false,'ordinary preparation has no implicit native owner');
    await run('document.querySelector("#agent-picker [data-composer-member=expense]").click()');
    assert.equal(await run('getChatRecipient("new-chat").id'),'expense','ordinary single-agent behavior remains');
    await run('_closeAgentPicker();document.querySelector("#new-chat-recipient-chip").click()');
    await waitForRows();
    assert.equal(await run('document.querySelector("#agent-picker [data-composer-member=expense] input").checked'),true,'reopened picker retains the actual single selection');
    await run('document.querySelector("#agent-picker [data-composer-member=policy]").click();_closeAgentPicker()');
    assert.equal(await run('getChatRecipient("new-chat").kind'),'commander','ordinary A then B must not become a personal draft');
    assert.equal(await run('getNewTaskAssistant()'),null);
    await run('handleNewChatSubmit()');
    assert.equal(submitCalls.filter(call=>call.channel==='personal_bot.open').length,1);
    assert.equal(submitCalls.filter(call=>call.channel==='conversations.create').length,1);
    const ordinarySend = submitCalls.filter(call=>call.channel==='conversations.sendStream')[1];
    assert.equal(ordinarySend.payload.cid,mockConversations[1].conversation_id);
    assert.deepEqual(ordinarySend.payload.member_agent_ids,['expense','policy']);
    assert.equal(mockConversations[1].personal_bot_agent_id,undefined);
    assert.equal(mockConversations[1].space_id,'f1-ordinary-space');

    // Explicitly uncheck A, then choose only B through the same picker.
    await run('window.prepareTaskConversation("expense","f1-retarget-space");document.querySelector("#new-chat-input").value="主动切换接收者";document.querySelector("#new-chat-recipient-chip").click()');
    await waitForRows();
    await run('document.querySelector("#agent-picker [data-composer-member=expense]").click()');
    assert.equal(await run('document.querySelector("#agent-picker [data-composer-member=expense] input").checked'),false,'unchecking A is not undone by picker repaint');
    await run('document.querySelector("#agent-picker [data-composer-member=policy]").click();_closeAgentPicker()');
    assert.equal(await run('getNewTaskAssistant()?.agent_id'),'policy','intentional single B selection keeps the old retarget contract');
    assert.equal(await run('getNewChatSpaceId()'),'f1-retarget-space');
    assert.equal(submitCalls.filter(call=>call.channel==='conversations.sendStream').length,2,'retarget preparation never sends');

    // F1 marker lifetime: a generic empty entry after explicit preparation
    // must not reactivate A when the same A is selected as an ordinary member.
    await run('window.prepareTaskConversation("expense","f1-reset-space");onEnterNewChatView();document.querySelector("#new-chat-input").value="重置后的普通任务";document.querySelector("#new-chat-recipient-chip").click()');
    await waitForRows();
    assert.equal(await run('document.querySelector("#agent-picker [data-composer-member=expense] input").checked'),false,'generic reset drops the prepared selection');
    await run('document.querySelector("#agent-picker [data-composer-member=expense]").click();document.querySelector("#agent-picker [data-composer-member=policy]").click();_closeAgentPicker()');
    assert.equal(await run('getChatRecipient("new-chat").kind'),'commander','generic reset expires A preparation before ordinary sequential picks');
    assert.equal(await run('getNewTaskAssistant()'),null);
    assert.equal(submitCalls.filter(call=>call.channel==='conversations.sendStream').length,2,'lifetime regression setup never sends');

    // F2 visible action integration; no function replacements or shortcut
    // renderer callbacks. History DTOs are host-projected synthetic records.
    const f2OwnerBefore = JSON.parse(JSON.stringify(mockConversations[0]));
    const f2AgentsBefore = bots.length;
    const f2CreatesBefore = createAttempts;
    const f2WritesBefore = writes.length;
    const f2Button = () => `document.querySelector('[data-msg-id="${f2.msgId}"] .chat-input-form .ui-button')`;
    const f2Wait = async (expression, label) => {
      try {
        await run(`(async()=>{for(let i=0;i<180;i++){if(${expression})return;await new Promise(requestAnimationFrame)}throw new Error(${JSON.stringify(label)})})()`);
      } catch (error) {
        const ui=await run(`({cid:currentCid,pending:isConvPending(currentCid),focus:document.activeElement?.outerHTML,forms:[...document.querySelectorAll('.chat-input-form')].map(el=>({text:el.textContent,pending:el.dataset.formContinuationPending,buttons:[...el.querySelectorAll('button')].map(b=>({text:b.textContent,disabled:b.disabled}))}))})`);
        throw new Error(label+' '+JSON.stringify({fixture:f2,requests:f2Calls.filter(c=>c.channel!=='conversations.history'),ui,cause:error.message}));
      }
    };
    for (const width of [1290,390]) {
      f2 = {cid:mockConversations[0].conversation_id,msgId:'f2-original-'+width,formId:'f2-form-'+width,
        runId:'f2-original-run-'+width,key:'form_fixture-'+width,accepted:false,attempts:0};
      f2.text = '@制度测试助手\n- 报销月份：2026-11\n- 已确认说明：synthetic confirmed values\n\n<agent-input-submission form_id="'+f2.formId+'" agent_id="policy">\n'+JSON.stringify({period:'2026-11',note:'synthetic confirmed values'})+'\n</agent-input-submission>';
      win.setSize(width,900);
      await run(`(async()=>{setView('conversation',${JSON.stringify(f2.cid)},{skipLoad:true});await loadConversationHistory(${JSON.stringify(f2.cid)});})()`);
      await f2Wait(`${f2Button()} && ${f2Button()}.getBoundingClientRect().width>0`,'F2 pending Continue must mount from production history');
      const marksBefore = f2Calls.filter(call=>call.channel==='groupChat.markFormSubmitted').length;
      const sendsBefore = f2Calls.filter(call=>call.channel==='conversations.sendStream').length;
      await run(`(async()=>{await loadConversationHistory(${JSON.stringify(f2.cid)});})()`);
      assert.equal(f2Calls.filter(call=>call.channel==='groupChat.markFormSubmitted').length,marksBefore,'F2 history never marks automatically');
      assert.equal(f2Calls.filter(call=>call.channel==='conversations.sendStream').length,sendsBefore,'F2 history never sends automatically');
      assert.equal(await run(`document.querySelectorAll('[data-msg-id="f2-accepted"] .chat-input-form button,[data-msg-id="f2-legacy"] .chat-input-form button').length`),0,'accepted and legacy submitted forms have no Continue');
      const headerBefore = await run('document.querySelector("#chat-header-meta").textContent');
      assert.ok(await run('document.querySelector("#chat-header-meta").hasAttribute("data-personal-bot")'),'F2 header retains the personal owner');
      const checkValues = async () => {
        assert.deepEqual(await run(`Array.from(document.querySelectorAll('[data-msg-id="${f2.msgId}"] .chat-input-form input,[data-msg-id="${f2.msgId}"] .chat-input-form textarea')).map(el=>({value:el.value,disabled:el.disabled}))`),
          [{value:'2026-11',disabled:true},{value:'synthetic confirmed values',disabled:true}],'F2 confirmed values stay readonly');
      };
      await checkValues();
      await run(`${f2Button()}.scrollIntoView({block:'center',behavior:'instant'});`);
      await run('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
      await f2Wait(`(()=>{const b=${f2Button()},r=b.getBoundingClientRect();return r.y>=0&&r.bottom<=innerHeight&&document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('button')===b})()`,'F2 Continue must settle inside the hit-tested viewport');
      const rect = await run(`(()=>{const b=${f2Button()},r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,left:r.left,right:r.right,width:innerWidth,label:b.textContent.trim(),hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('button')===b,formFits:b.closest('.chat-input-form').scrollWidth<=b.closest('.chat-input-form').clientWidth+1}})()`);
      assert.equal(rect.label,table['common.continue']);
      assert.ok(rect.left>=0&&rect.right<=rect.width+1&&rect.hit&&rect.formFits,JSON.stringify(rect));
      // Real Chromium pointer activation reaches the original mounted callback.
      win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,x:Math.round(rect.x),y:Math.round(rect.y)});
      win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,x:Math.round(rect.x),y:Math.round(rect.y)});
      await f2Wait(`${f2Button()} && !${f2Button()}.disabled && !isConvPending(${JSON.stringify(f2.cid)}) && document.querySelector('[data-msg-id="${f2.msgId}"] .form-error')?.textContent`,'F2 failed send unlocks Continue with feedback');
      assert.equal(f2.attempts,1,'F2 failed send never auto-retries');
      await checkValues();
      // Native keyboard activation: focus the real enabled button, then Enter.
      win.webContents.focus();
      // Focus and inspect the same DOM node synchronously. A second IPC query
      // would observe a later UI update rather than this keyboard gesture.
      const focusState = await run(`(()=>{const button=${f2Button()};button.focus();return {focused:document.activeElement===button,active:document.activeElement?.outerHTML,button:button.outerHTML,connected:button.isConnected}})()`);
      assert.equal(focusState.focused,true,'F2 Continue is keyboard focusable: '+JSON.stringify(focusState));
      win.webContents.sendInputEvent({type:'keyDown',keyCode:'Enter'});
      win.webContents.sendInputEvent({type:'char',keyCode:'\r'});
      win.webContents.sendInputEvent({type:'keyUp',keyCode:'Enter'});
      await f2Wait(`!isConvPending(${JSON.stringify(f2.cid)}) && !${f2Button()}`,'F2 exact acceptance suppresses Continue despite stream read failure');
      assert.equal(f2.attempts,2,'F2 only the explicit retry sends a second transport request');
      const exact = f2Calls.filter(call=>call.channel==='conversations.sendStream'&&call.payload.submit_request_id===f2.key);
      assert.equal(exact.length,2);
      for (const call of exact) {
        assert.equal(call.payload.cid,f2.cid);
        assert.equal(call.payload.content,f2.text,'F2 original mount sends the exact host text');
        assert.equal(call.payload.recipient_agent_id,'policy');
        assert.equal(call.payload.recipient_origin,'user_selection');
        assert.equal(call.payload.submit_request_id,f2.key);
      }
      assert.equal(f2Calls.filter(call=>call.channel==='groupChat.markFormSubmitted'&&call.payload.msgId===f2.msgId).length,2);
      await run(`loadConversationHistory(${JSON.stringify(f2.cid)})`);
      assert.equal(await run(`${f2Button()}===null`),true,'accepted reopen removes Continue');
      await checkValues();
      assert.equal(await run('document.querySelector("#chat-header-meta").textContent'),headerBefore,'F2 owner header never retargets to form actor');
      assert.deepEqual(mockConversations[0],f2OwnerBefore,'F2 cid/owner/space remain unchanged');
      // Actual pagination: twelve newer records push this form out of latest10.
      // Mount it through the existing older-page loader before attempting Stop.
      f2.msgId='f2-stop-'+width;f2.formId='f2-stop-form-'+width;f2.key='form_fixture-stop-'+width;
      f2.accepted=false;f2.stopped=false;f2.attempts=0;f2.newerCount=12;
      await run(`loadConversationHistory(${JSON.stringify(f2.cid)})`);
      assert.equal(await run(`${f2Button()}===null`),true,'F2 latest10 excludes the old pending form');
      const latestPage=f2Calls.filter(call=>call.channel==='conversations.history').at(-1);
      assert.equal(latestPage.returnedIds.length,10);
      assert.equal(latestPage.returnedIds.includes(f2.msgId),false);
      assert.ok(latestPage.next_cursor>0,'F2 host provides a real older-page cursor');
      await run(`_loadOlderConversationHistory(${JSON.stringify(f2.cid)},${latestPage.next_cursor})`);
      await f2Wait(`${f2Button()} && !${f2Button()}.disabled`,'F2 older-page loader mounts pending Continue');
      assert.ok(f2Calls.some(call=>call.channel==='conversations.history'&&Number(call.payload.before)===latestPage.next_cursor&&call.returnedIds.includes(f2.msgId)),'F2 old form came from the cursor request');
      assert.equal(await run(`document.querySelectorAll('#chat-history .chat-message[data-msg-id^="f2-newer-"]').length`),12,'F2 old form has more than ten newer mounted rows');
      // A genuine disclosure in a retained message must survive the repair.
      await run(`(()=>{const row=document.querySelector('[data-msg-id="f2-newer-0"]');row.insertAdjacentHTML('beforeend','<details open><summary>Fixture disclosure</summary>Retained detail</details>');const h=document.querySelector('#chat-history');h.scrollTop=180;window.__f2StopRows=[...h.querySelectorAll('.chat-message')];window.__f2StopSource=document.querySelector('[data-msg-id="${f2.msgId}"]');window.__f2StopDetails=row.querySelector('details');window.__f2StopScroll=h.scrollTop;})()`);
      const beforeStopSends=f2Calls.filter(call=>call.channel==='conversations.sendStream').length;
      for (const mode of ['reject','unacknowledged','throw']) {
        f2.stopMode=mode;
        assert.equal(await run(`abortConvStream(${JSON.stringify(f2.cid)})`),false,'F2 failed/unacknowledged Stop reports failure: '+mode);
        assert.equal(await run(`${f2Button()}!==null && !${f2Button()}.disabled`),true,'F2 failed Stop preserves eligible Continue: '+mode);
        assert.equal(await run(`!conversationStopRequests.has(${JSON.stringify(f2.cid)}) && unconfirmedConversationStops.has(${JSON.stringify(f2.cid)})`),true,'F2 failed Stop remains retryable: '+mode);
      }
      f2.stopMode='confirmed';
      const beforeAckHistory=f2Calls.filter(call=>call.channel==='conversations.history').length;
      assert.equal(await run(`abortConvStream(${JSON.stringify(f2.cid)})`),true);
      await f2Wait(`!${f2Button()}`,'F2 confirmed Stop clears older-page Continue absent from latest10');
      await f2Wait(`window.__f2StopSource.querySelector('.chat-input-form')?.dataset.formContinuationPending==='0'`,'F2 stopped form pending state is cleared');
      // Allow the existing bounded reconciliation to settle as well.
      await run('new Promise(resolve=>setTimeout(resolve,160))');
      const ackHistory=f2Calls.filter(call=>call.channel==='conversations.history').slice(beforeAckHistory);
      assert.ok(ackHistory.length>0,'F2 keeps useful host reconciliation after acknowledgement');
      assert.ok(ackHistory.every(call=>call.payload.before==null&&call.returnedIds.length===10&&!call.returnedIds.includes(f2.msgId)),'F2 Stop fetches only latest10, never scans older pages');
      assert.equal(f2Calls.filter(call=>call.channel==='conversations.sendStream').length,beforeStopSends,'Stop never replays the form');
      await checkValues();
      assert.equal(await run(`window.__f2StopSource===document.querySelector('[data-msg-id="${f2.msgId}"]') && window.__f2StopRows.length===document.querySelectorAll('#chat-history .chat-message').length && window.__f2StopRows.every((row,index)=>row===document.querySelectorAll('#chat-history .chat-message')[index])`),true,'F2 Stop preserves every mounted message node');
      assert.equal(await run(`window.__f2StopDetails.isConnected && window.__f2StopDetails.open && document.querySelector('#chat-history').scrollTop===window.__f2StopScroll`),true,'F2 Stop retains disclosure and scroll');

      // Hold an old-cid Stop in IPC, then display an eligible form in another
      // cid with the SAME message/form ids. Only the original cid was aborted.
      f2.stopped=false;f2.stopMode='delayed';
      await run(`window.__f2LateStop=abortConvStream(${JSON.stringify(f2.cid)});void 0;`);
      for(let i=0;i<120&&!f2.releaseAbort;i++) await run('new Promise(requestAnimationFrame)');
      assert.equal(typeof f2.releaseAbort,'function','F2 old-cid Stop awaits its actual IPC response');
      const oldF2=f2;
      f2={...oldF2,cid:mockConversations[1].conversation_id,stopMode:'confirmed',releaseAbort:undefined,newerCount:0};
      await run(`(async()=>{setView('conversation',${JSON.stringify(f2.cid)},{skipLoad:true});await loadConversationHistory(${JSON.stringify(f2.cid)});window.__f2NewSource=document.querySelector('[data-msg-id="${f2.msgId}"]');})()`);
      await f2Wait(`${f2Button()} && !${f2Button()}.disabled`,'F2 new cid has eligible Continue before late acknowledgement');
      oldF2.releaseAbort();
      assert.equal(await run('window.__f2LateStop'),true);
      await run('new Promise(resolve=>setTimeout(resolve,160))');
      assert.equal(await run(`currentCid===${JSON.stringify(f2.cid)} && window.__f2NewSource===document.querySelector('[data-msg-id="${f2.msgId}"]') && ${f2Button()}!==null && !${f2Button()}.disabled`),true,'F2 late old-cid Stop cannot clear new-cid Continue');
      assert.equal(f2Calls.filter(call=>call.channel==='conversations.sendStream').length,beforeStopSends,'F2 failed, confirmed and late Stops never send');
      f2Scenarios.push({width,readonly:true,exactReplay:true,pointer:true,keyboard:true,failedThenAccepted:true,acceptedReadFailure:true,stopReconciled:true,olderFormReconciled:true,paginatedStop:true,failedStopRetryable:true,lateStopCidGuard:true});
    }
    assert.equal(bots.length,f2AgentsBefore,'F2 creates no extra agents');
    assert.equal(createAttempts,f2CreatesBefore);
    assert.equal(writes.length,f2WritesBefore,'F2 performs no account/config/agent writes');
    f2 = null;

    // Ordinary forms use the same original mount and existing send route.
    // Rejection before confirmation is editable; after confirmation only the
    // explicit shared Submit retry may resend the frozen host payload.
    const ordinaryOwnerBefore = JSON.parse(JSON.stringify(mockConversations[1]));
    for (const width of [1290,390]) {
      ordinary = {width,cid:mockConversations[1].conversation_id,msgId:'ordinary-form-message-'+width,formId:'ordinary-form-'+width,
        sourceRun:'ordinary-source-run-'+width,key:'form_ordinary-'+width,attempts:0,markRejected:false,confirmed:false,
        values:{period:'2026-11',note:'ordinary <frozen> & exact',proofs:['same.txt','same.txt','other.txt']}};
      ordinary.text = '@制度测试助手\nHOST frozen ordinary submission\n\n<agent-input-submission form_id="'+ordinary.formId+'" agent_id="policy">\n'+JSON.stringify(ordinary.values)+'\n</agent-input-submission>';
      const formSelector = `[data-msg-id="${ordinary.msgId}"] .chat-input-form`;
      const form = `document.querySelector(${JSON.stringify(formSelector)})`;
      const retry = `${form}?.querySelector('.form-actions button[data-i18n="chat.form.submit"]')`;
      const wait = async (expression,label) => run(`(async()=>{for(let i=0;i<180;i++){if(${expression})return;await new Promise(requestAnimationFrame)}throw new Error(${JSON.stringify(label)})})()`);
      win.setSize(width,900);
      await run(`(async()=>{setView('conversation',${JSON.stringify(ordinary.cid)},{skipLoad:true});await loadConversationHistory(${JSON.stringify(ordinary.cid)});})()`);
      await wait(`${retry} && !${retry}.disabled`,'ordinary unconfirmed form mounts');
      const count = channel => ordinaryCalls.filter(call=>call.channel===channel&&call.payload.cid===ordinary.cid&&
        (channel!=='groupChat.markFormSubmitted'||call.payload.msgId===ordinary.msgId));
      const sendsBefore = count('conversations.sendStream').length;
      assert.equal(count('groupChat.markFormSubmitted').length,0,'ordinary history never confirms');
      assert.equal(await run(`${form}.querySelector('input').disabled`),false);
      await run(`${form}.querySelector('input').value='before rejected mark';${retry}.click()`);
      await wait(`${form}.querySelector('.form-error')?.textContent && !${retry}.disabled`,'ordinary failed mark returns to editable state');
      assert.equal(await run(`${form}.querySelector('input').disabled`),false,'ordinary mark rejection stays editable');
      assert.equal(count('conversations.sendStream').length,sendsBefore,'rejected mark never sends');
      await run(`${form}.querySelector('input').value='2026-11';${form}.querySelector('textarea').value='ordinary <frozen> & exact';window.__ordinarySource=${form}.closest('[data-msg-id]');${retry}.click()`);
      await wait(`${form}?.classList.contains('is-submitted') && ${retry} && !${retry}.disabled && !isConvPending(${JSON.stringify(ordinary.cid)}) && ${form}.querySelector('.form-error')?.textContent`,'ordinary confirmed send failure exposes readonly retry');
      assert.equal(ordinary.attempts,1,'ordinary failure never dispatches automatically');
      const readonly = await run(`({fields:[...${form}.querySelectorAll('input,textarea')].map(el=>({value:el.value,disabled:el.disabled})),reset:!!${form}.querySelector('[data-i18n="chat.form.reset"]'),skip:!!${form}.querySelector('[data-i18n="chat.form.skip"]'),shared:${retry}.classList.contains('ui-button')})`);
      assert.deepEqual(readonly,{fields:[{value:'2026-11',disabled:true},{value:'ordinary <frozen> & exact',disabled:true}],reset:false,skip:false,shared:true});
      assert.equal(await run(`${form}.dataset.formContinuationPending`),'0','ordinary retry never becomes a personal continuation');
      // A native edit cannot target disabled fields. Even injected DOM changes
      // and input events cannot alter the values used by the retry callback.
      const edit = await run(`(()=>{const input=${form}.querySelector('input');${retry}.focus();input.focus();return {focused:document.activeElement===input,value:input.value}})()`);
      assert.equal(edit.focused,false,'ordinary frozen input rejects user focus/edit');
      await run(`${form}.querySelector('input').value='';${form}.querySelector('input').dispatchEvent(new Event('input',{bubbles:true}));${form}.querySelector('textarea').value='injected edit';${form}.querySelector('textarea').dispatchEvent(new Event('input',{bubbles:true}));${retry}.scrollIntoView({block:'center',behavior:'instant'})`);
      await wait(`(()=>{const b=${retry},r=b.getBoundingClientRect();return r.y>=0&&r.bottom<=innerHeight&&document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('button')===b})()`,'ordinary retry is reachable');
      assert.ok(await run(`${form}.scrollWidth<=${form}.clientWidth+1`),width+'px ordinary retry fits');
      if (width===1290) {
        const rect = await run(`(()=>{const r=${retry}.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
        win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,x:Math.round(rect.x),y:Math.round(rect.y)});
        win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,x:Math.round(rect.x),y:Math.round(rect.y)});
      } else {
        assert.equal(await run(`(()=>{${retry}.focus();return document.activeElement===${retry}})()`),true,'ordinary retry is keyboard focusable');
        win.webContents.focus();
        win.webContents.sendInputEvent({type:'keyDown',keyCode:'Enter'});
        win.webContents.sendInputEvent({type:'char',keyCode:'\r'});
        win.webContents.sendInputEvent({type:'keyUp',keyCode:'Enter'});
      }
      await wait(`!isConvPending(${JSON.stringify(ordinary.cid)}) && !${retry}`,'ordinary exact retry finishes');
      assert.equal(ordinary.attempts,2,'only explicit ordinary retry sends again');
      assert.equal(await run(`window.__ordinarySource===${form}.closest('[data-msg-id]')`),true,'ordinary retry uses the original mounted message');
      const marks = count('groupChat.markFormSubmitted');
      assert.equal(marks.length,3,'one rejected mark, then original confirmation and retry');
      assert.deepEqual(marks[1].payload,marks[2].payload,'ordinary host submit identity and values are identical');
      const sends = count('conversations.sendStream').slice(sendsBefore);
      assert.equal(sends.length,2);
      assert.deepEqual(sends[0].payload,sends[1].payload,'ordinary retry preserves the entire transport payload');
      for (const {payload} of sends) {
        assert.equal(payload.content,ordinary.text,'ordinary mount sends exact host encoded text');
        assert.deepEqual(payload.attachments,['same.txt','other.txt'],'ordinary attachment names stay deduplicated');
        assert.equal(payload.submit_request_id,ordinary.key,'ordinary retries keep the host stable submit identity');
        assert.equal(payload.recipient_agent_id,'policy');
        assert.equal(payload.recipient_origin,'user_selection');
        assert.equal(payload.run_id,undefined,'ordinary send never forces the source personal run');
        assert.equal(payload.resume_run_id,undefined);
      }
      await run(`loadConversationHistory(${JSON.stringify(ordinary.cid)})`);
      assert.equal(await run(`${retry}==null`),true,'ordinary persisted reopen has no transient retry');
      assert.equal(ordinary.attempts,2,'ordinary read/reopen never dispatches');
      assert.deepEqual(mockConversations[1],ordinaryOwnerBefore,'ordinary cid, space and absence of personal binding stay unchanged');
      ordinaryScenarios.push({width,readonly:true,unconfirmedEditable:true,exactRetry:true,dedupAttachments:true,stableHostIdentity:true,noForcedRun:true,noReopenDispatch:true,nativeRetry:width===1290?'pointer':'keyboard'});
    }
    ordinary=null;
    assert.equal(bots.length,f2AgentsBefore,'ordinary form creates no agent');
    assert.equal(createAttempts,f2CreatesBefore);
    assert.equal(writes.length,f2WritesBefore,'ordinary form writes no account/config/agent data');

    await win.loadFile(path.join(root,'src/renderer/component-gallery.html'));
    await run('(async()=>{for(let i=0;i<180;i++){if(document.querySelector("#gallery-avatar-trigger"))return;await new Promise(requestAnimationFrame)}throw new Error("gallery portrait not ready")})()');
    await run('document.querySelector("#gallery-avatar-trigger").click()');
    assert.equal(await run('document.querySelectorAll("#avatar-picker [data-icon]").length'),12,'gallery uses same production catalog and picker');
    assert.equal(await run('document.querySelectorAll("#assistant-avatar-specimens .gallery-specimen:last-child img").length'),6,'gallery renders original companions through the shared helper');
    console.log(JSON.stringify({failures:[],createIcon:writes[0].payload.icon,portraits:12,coldRecipientRoundTrip:true,populatedMemberChip:true,nativeCollaboratorFirstSubmit:true,f2Continuation:f2Scenarios,ordinaryFreeze:ordinaryScenarios,widths:[1290,390]}));
    app.exit(0);
  } catch(error) {console.error(error.stack);app.exit(1)}
  finally {try{if(win&&!win.isDestroyed())win.destroy();fs.rmSync(temporary,{recursive:true,force:true})}catch{}}
});
