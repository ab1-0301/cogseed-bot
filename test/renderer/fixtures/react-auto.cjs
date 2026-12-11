// Isolated candidate automation read fixture. Real autoTasks and personal-bot
// routine readers are used; no scheduler/model is started and no platform is contacted.
const { openBotRoutines, selectAutoTask } = require('./bot-workbench-nav.cjs');
const { app, BrowserWindow, ipcMain, session } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname, '../../..');
const candidate = path.resolve(process.argv[2]);
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-react-auto-'));
process.env.COGSEED_WORKSPACE_ROOT = path.join(temporary, 'data');
process.env.COGSEED_VARIANT_BASE_DIR = path.join(temporary, 'variants');
process.env.NODE_ENV = 'test';
app.setPath('userData', path.join(temporary, 'electron'));
require('tsx/cjs');
require('tsx/esm/api').register();
const load = file => require(path.join(root, 'src/main', file));
const uid = 'react-auto-fixture';
const otherUid = 'react-auto-other';
let waitId;
let plainId;
let ownerId;
let anotherOwnerId;
let templateTaskId;
const tables = Object.fromEntries(['zh', 'en'].map(lang => [lang,
  JSON.parse(fs.readFileSync(path.join(root, `src/renderer/locales/${lang}.json`), 'utf8'))]));
const calls = { list: 0, device: 0, runs: [], streams: 0, canceled: 0 };
let window;
let streamListener = null;
let holdRunsFor = null;
let releaseRuns = null;
let holdNextList = false;
let releaseList = null;

async function seed() {
  load('util/device.ts')._setDeviceFingerprintForTests({ id: '02:00:00:00:00:10', name: 'Fixture desktop' });
  const auto = load('features/auto_tasks.ts');
  const ledger = load('features/personal_bot_routine_runs.ts');
  const createdAgent = await load('features/agents.ts').createPersonalAssistantForUser(uid, {
    name: 'Routine fixture assistant', instructions: 'Read the synthetic schedule.'
  });
  if (!createdAgent) throw new Error('fixture assistant could not be created');
  ownerId = createdAgent.agent_id;
  const another = await load('features/agents.ts').createPersonalAssistantForUser(uid, {
    name: 'Second assistant', instructions: 'Check a second synthetic schedule.',
  });
  if (!another) throw new Error('fixture second assistant could not be created');
  anotherOwnerId = another.agent_id;
  const wait = await auto.createTask(uid, {
    enabled: false, title: 'Weekday routine', content: 'Read the weekly plan.',
    schedule: { type: 'weekly', weekday: 1, hour: 9, minute: 30 },
    recipient: { kind: 'agent', id: createdAgent.agent_id, name: createdAgent.name },
    personal_bot: { agentId: createdAgent.agent_id, timezone: 'Asia/Shanghai', missed_run_policy: 'run_once' },
  });
  if (!wait.ok) throw new Error(`wait task: ${wait.error}`);
  waitId = wait.task.id;
  const plain = await auto.createTask(uid, {
    enabled: false, title: 'Plain daily', content: 'A plain automation task.',
    schedule: { type: 'daily', hour: 8, minute: 15 },
    recipient: { kind: 'commander' },
  });
  if (!plain.ok) throw new Error(`plain task: ${plain.error}`);
  plainId = plain.task.id;
  const fingerprint = wait.task.personal_bot.control.configFingerprint;
  const plannedAtUtc = '2026-05-20T10:00:00.000Z';
  const trigger = { kind: 'time', plannedAtUtc };
  const runKey = ledger.routineTriggerKey(trigger);
  const reserved = await ledger.reserveRoutineRunV2(uid, {
    schemaVersion: 2, routineId: waitId, trigger, runKey, generation: 1,
    configFingerprint: fingerprint, source: 'normal_schedule', phase: 'reserved', recordedAt: plannedAtUtc,
  });
  if (!reserved.ok) throw new Error(`routine reservation: ${reserved.reason}`);
  await ledger.transitionRoutineRunV2(uid, waitId, runKey, reserved.run.revision, { phase: 'awaiting_reconciliation' });
}
function streamStart(event, request) {
  if (request?.channel !== 'autoTasks.events') return;
  calls.streams += 1;
  const auto = load('features/auto_tasks.ts');
  const off = auto.subscribeUserFires(uid, ev => {
    if (!event.sender.isDestroyed()) event.sender.send(`stream:${request.requestId}`, { type: 'event', event: ev });
  });
  streamListener = { off, sender: event.sender, requestId: request.requestId };
}
ipcMain.handle('cogseed.env', () => ({ ok: true, platform: process.platform, isDev: true }));
ipcMain.handle('cogseed.ping', () => ({ ok: true }));
ipcMain.on('cogseed:bootI18n', event => { event.returnValue = { ok: true, lang: 'zh', tables }; });
ipcMain.on('cogseed.streamStart', streamStart);
ipcMain.on('cogseed.streamCancel', () => {
  calls.canceled += 1;
  streamListener?.off?.();
  streamListener = null;
});
ipcMain.handle('cogseed.invoke', async (event, { channel, payload }) => {
  if (event.sender !== window?.webContents) throw new Error('unexpected sender');
  const activeUser = load('features/users.ts').getActiveUserId();
  if (channel === 'personal_bot.list_bots' && activeUser !== uid) return { ok: true, bots: [], hidden_agent_ids: [] };
  if (channel === 'personal_bot.list_bots') return { ok: true, bots: [
    { agent_id: ownerId, name: 'Routine fixture assistant', description: '', enabled: true },
    { agent_id: anotherOwnerId, name: 'Second assistant', description: '', enabled: true },
  ], hidden_agent_ids: [] };
  if (channel === 'autoTasks.create') {
    calls.create = [...(calls.create || []), payload];
    const result = await load('features/auto_tasks.ts').createTask(uid, payload);
    if (!result.ok) throw new Error(result.error);
    templateTaskId = result.task.id;
    return { task: result.task };
  }
  if (channel === 'spaces.list') return { ok: true, spaces: [] };
  if (channel === 'personal_bot.workspaces_list') {
    const spaces = await load('features/personal_bot_workspace.ts').listPersonalBotWorkspaces(uid, payload.assistantId);
    return { ok: true, spaces };
  }
  if (channel === 'config.getUiLanguage') return { ok: true, uiLanguage: 'zh' };
  if (channel === 'prefs.getOnboarding') return { ok: true, completed: true };
  if (channel === 'log.record') return { ok: true };
  if (channel === 'autoTasks.list') {
    calls.list += 1;
    const hold = holdNextList;
    holdNextList = false;
    const tasks = await load('features/auto_tasks.ts').listTasksForDisplay(activeUser);
    if (hold) await new Promise(resolve => { releaseList = resolve; });
    return { tasks };
  }
  if (channel === 'autoTasks.currentDevice') {
    calls.device += 1;
    const device = load('features/auto_tasks.ts').getCurrentDevice();
    return { device: { id: device.id, name: device.name } };
  }
  if (channel === 'autoTasks.runNow') {
    calls.manual = [...(calls.manual || []), payload];
    throw new Error('synthetic lost manual response');
  }
  if (channel === 'personal_bot.reconcile_routine') {
    calls.reconcile = [...(calls.reconcile || []), payload];
    return { checked: 1, awaiting: 1, resolved: 0 };
  }
  if (channel === 'personal_bot.replay_candidate') {
    return { plannedAtUtc: '2026-05-20T10:00:00.000Z', generation: 1, runKey: 'fixture-replay-key' };
  }
  if (channel === 'personal_bot.replay_routine') {
    calls.replay = [...(calls.replay || []), payload];
    return { ok: false, error: 'stale_replay_candidate' };
  }
  if (channel === 'personal_bot.routine_runs') {
    calls.runs.push(payload);
    const result = await load('features/personal_bot.ts').readPersonalBotRoutineRuns(activeUser, String(payload?.routineId || ''), Number(payload?.limit) || 50);
    if (holdRunsFor && payload?.routineId === holdRunsFor) {
      await new Promise(resolve => { releaseRuns = resolve; });
    }
    return result;
  }
  return { ok: false, error: `unsupported isolated channel: ${channel}` };
});
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, callback) => callback({ cancel: true }));
  load('features/users.ts').activateUser(uid);
  await seed();
  window = new BrowserWindow({ show: false, width: 1280, height: 800, webPreferences: {
    sandbox: true, contextIsolation: true, backgroundThrottling: false, preload: path.join(root, 'src/main/preload.js'),
  } });
  const run = code => window.webContents.executeJavaScript(code, true);
  const waitFor = async (label, condition, timeout = 8000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (await condition()) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(`${label} did not settle`);
  };
  const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const click = selector => run(`${query(selector)}.click()`);
  const report = { failed: [], passes: [], calls };
  const pass = (label, condition) => { if (condition) report.passes.push(label); else report.failed.push({ label }); };
  async function capture(file) {
    const evidence = process.env.COGSEED_AUTO_EVIDENCE_DIR;
    if (!evidence) return;
    fs.mkdirSync(evidence, { recursive: true });
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const image = await window.webContents.capturePage();
    fs.writeFileSync(path.join(evidence, file + '.png'), image.toPNG());
  }
  try {
    await window.loadFile(candidate);
    await waitFor('assistant list', () => run(`Boolean(${query('[data-assistant-shell-id]')})`));
    await openBotRoutines(run, ownerId);
    await waitFor('routine panel', () => run(`Boolean(${query('#assistant-thread-panel [data-auto]')})`));
    await click('[data-auto-scope]');
    await waitFor('auto tasks', () => run(`Boolean(${query(`[data-auto-task-id="${waitId}"]`)}) && Boolean(${query(`[data-auto-task-id="${plainId}"]`)})`));
    pass('auto page reads the real task list and device owner', calls.list > 0 && calls.device > 0);
    pass('the default Commander task is reachable in the explicit all-tasks view', await run(`${query('[data-auto-scope]')}?.textContent.includes('返回当前助手')`));
    await selectAutoTask(run, waitId);
    await waitFor('waiting routine receipt', () => run(`Boolean(${query('[data-auto-awaiting]')} && ${query('[data-auto-receipt-status]')})`));
    pass('repeat rule and timezone are shown', await run(`${query('[data-auto-schedule]')}?.textContent.includes('每周') && ${query('[data-auto-timezone]')}?.textContent.includes('Asia/Shanghai')`));
    pass('assigned device is shown', await run(`${query('[data-auto-device]')}?.textContent.includes('本机')`));
    pass('awaiting reconciliation is not reported as complete', await run(`${query('[data-auto-receipt-status]')}?.textContent.includes('待核对') && Boolean(${query('[data-auto-awaiting]')})`));
    pass('planned UTC and original receipt reference are shown', await run(`${query('[data-auto-planned-utc]')}?.textContent.includes('2026-05-20T10:00:00.000Z') && Boolean(${query('[data-auto-run-ref]')})`));
    await capture('auto-read-macos-desktop');
    await click('[data-auto-run-now]');
    await waitFor('manual confirmation', () => run(`Boolean(${query('[data-auto-execution-confirm]')})`));
    await run(`(() => { const button = ${query('[data-auto-execution-confirm]')}; button.click(); button.click(); })()`);
    await waitFor('manual receipt query', () => run(`Boolean(${query('[data-auto-execution-query="trial"]')})`));
    await click('[data-auto-execution-query="trial"]');
    await waitFor('reconciliation submitted', () => calls.reconcile?.length === 1);
    pass('lost manual receipt queries without a second dispatch', calls.manual?.length === 1
      && calls.manual[0].taskId === waitId && !!calls.manual[0].requestId);
    await waitFor('reconciliation controls idle', () => run(`!${query('[data-auto-prepare-replay]')}?.disabled`));
    await click('[data-auto-prepare-replay]');
    await waitFor('replay confirmation presents original identity', () => run(`Boolean(${query('[data-auto-replay-identity]')})`));
    await click('[data-auto-execution-confirm]');
    await waitFor('stale replay shown without completion', () => run(`Boolean(${query('[data-auto-execution-status="rejected"]')})`));
    pass('replay sends its original occurrence and generation once', calls.replay?.length === 1
      && calls.replay[0].routineId === waitId && calls.replay[0].generation === 1
      && calls.replay[0].runKey === 'fixture-replay-key'
      && calls.replay[0].plannedAtUtc === '2026-05-20T10:00:00.000Z');


    // A delayed detail read for the old selection must not overwrite the new one.
    holdRunsFor = waitId;
    await selectAutoTask(run, waitId);
    await waitFor('held routine detail', () => run(`${query('[data-auto-detail-title]')}?.textContent.includes('Weekday routine')`));
    await waitFor('held routine read started', () => typeof releaseRuns === 'function');
    await selectAutoTask(run, plainId);
    await waitFor('plain task selected while old read is held', () => run(`${query('[data-auto-detail-title]')}?.textContent.includes('Plain daily')`));
    holdRunsFor = null;
    releaseRuns?.();
    releaseRuns = null;
    await new Promise(resolve => setTimeout(resolve, 150));
    pass('late routine read does not replace the selected task', await run(`${query('[data-auto-detail-title]')}?.textContent.includes('Plain daily')`));

    await selectAutoTask(run, waitId);
    await waitFor('waiting detail restored', () => run(`${query('[data-auto-detail-title]')}?.textContent.includes('Weekday routine')`));
    window.setContentSize(760, 720);
    await waitFor('narrow detail back', () => run(`${query('[data-auto-back]')}?.getClientRects().length > 0`));
    await capture('auto-read-macos-narrow');
    await click('[data-auto-back]');
    await waitFor('narrow list restored', () => run(`document.activeElement === ${query(`[data-auto-task-id="${waitId}"]`)}`));
    pass('narrow detail returns to the task list', true);
    window.setContentSize(1280, 800);

    // A declared missing skill causes the original scheduler to emit a skip.
    // The stream should refresh the page without dispatching the task.
    const eventTask = await load('features/auto_tasks.ts').createTask(uid, {
      enabled: true, title: 'Event fixture', content: 'Event refresh only.',
      schedule: { type: 'one_time', at: '2026-05-20T09:00:00.000Z' },
      requirements: { skills: [{ source: 'hub', kind: 'skill', id: 'aaaaaaaaaaa1' }], connector_types: [] },
    });
    if (!eventTask.ok) throw new Error(eventTask.error);
    const eventUserIds = [];
    const stopEvents = load('features/auto_tasks.ts').subscribeFires(event => eventUserIds.push(event.user_id));
    const foreignEvents = [];
    const stopForeignEvents = load('features/auto_tasks.ts').subscribeUserFires(otherUid, event => foreignEvents.push(event));
    const listBeforeEvent = calls.list;
    await load('features/auto_tasks.ts')._onTimerFireForTest(uid, eventTask.task.id);
    await waitFor('event-driven list refresh', () => calls.list > listBeforeEvent);
    stopEvents();
    stopForeignEvents();
    pass('account-owned auto event refreshes the read view', await run(`Boolean(${query('[data-auto]')})`) && eventUserIds.length > 0 && eventUserIds.every(id => id === uid));
    pass('the foreign account subscription receives no active account event', foreignEvents.length === 0);

    await waitFor('visible automation assistant controls', () => run(`${query(`[data-assistant-shell-id="${ownerId}"]`)}?.getClientRects().length > 0`));
    await click('[data-auto-scope]');
    await waitFor('assistant-scoped tasks', () => run(`Boolean(${query(`[data-auto-task-id="${waitId}"]`)}) && !${query(`[data-auto-task-id="${plainId}"]`)}`));
    await selectAutoTask(run, waitId);
    await click(`[data-assistant-shell-id="${anotherOwnerId}"]`);
    await waitFor('second assistant empty view', () => run(`Boolean(${query('[data-auto-status="empty"]')}) && !${query('[data-auto-detail-title]')}`));
    pass('changing assistants keeps automation open and clears the prior detail', await run(`${query('[data-auto]')}?.textContent.includes('Second assistant')`));
    await capture('auto-recommendations-desktop');
    await click('[data-auto-template="tech_news"]');
    await waitFor('template form', () => run(`Boolean(${query('[data-auto-template-form]')})`));
    pass('template opens editable values without a write', !calls.create?.length
      && await run(`${query('[data-auto-template-title]')}?.value === '科技早报' && ${query('[data-auto-template-time]')}?.value === '08:30'`));
    await window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    await waitFor('template dismissed', () => run(`!${query('[data-auto-template-form]')}`));
    pass('Escape closes the template and keeps the routines tab visible',
      await run(`${query('#assistant-thread-panel [data-auto]')}?.getClientRects().length > 0`));
    await click('[data-auto-template="tech_news"]');
    await waitFor('template reopened', () => run(`Boolean(${query('[data-auto-template-submit]')})`));
    await click('[data-auto-template-submit]');
    await waitFor('saved paused task listed', () => templateTaskId && run(`Boolean(${query(`[data-auto-task-id="${templateTaskId}"]`)})`));
    const created = await load('features/auto_tasks.ts').getTask(uid, templateTaskId);
    pass('a saved template belongs to the current assistant and starts paused', calls.create.length === 1
      && created?.personal_bot?.agentId === anotherOwnerId && created?.enabled === false);

    holdRunsFor = templateTaskId;
    await selectAutoTask(run, templateTaskId);
    await waitFor('held second-assistant detail response', () => typeof releaseRuns === 'function');
    holdNextList = true;
    await click('[data-auto-refresh]');
    await waitFor('held second-assistant list response', () => typeof releaseList === 'function');
    const space = await load('features/spaces.ts').createSpace(uid, { name: 'Routine workspace', extra_agents: [ownerId] });
    if (!space.ok) throw new Error(`routine workspace: ${space.error}`);
    const scoped = await load('features/auto_tasks.ts').createTask(uid, {
      enabled: false, title: 'Workspace routine', content: 'Read the workspace plan.',
      schedule: { type: 'daily', hour: 8, minute: 45 },
      recipient: { kind: 'agent', id: ownerId, name: 'Routine fixture assistant' },
      personal_bot: { agentId: ownerId, space_id: space.space.space_id, timezone: 'Asia/Shanghai' },
    });
    if (!scoped.ok) throw new Error(`workspace routine: ${scoped.error}`);
    const scopedRow = query(`[data-auto-task-id="${scoped.task.id}"]`);
    await click(`[data-assistant-shell-id="${ownerId}"]`);
    const firstAssistantRestored = () => run(`Boolean(${query(`[data-auto-task-id="${waitId}"]`)} && ${scopedRow})
      && !${query(`[data-auto-task-id="${templateTaskId}"]`)} && !${query(`[data-auto-task-id="${plainId}"]`)}`);
    await waitFor('first assistant tasks restored', firstAssistantRestored);
    await selectAutoTask(run, waitId);
    await waitFor('first assistant receipt restored', () => run(`Boolean(${query('[data-auto-awaiting]')})`));
    holdRunsFor = null;
    releaseRuns();
    releaseRuns = null;
    releaseList();
    releaseList = null;
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    pass('the first assistant keeps its original detail after the delayed replies',
      await run(`Boolean(${query('[data-auto-awaiting]')}) && ${query('[data-auto-detail-title]')}?.textContent.includes('Weekday routine')`));
    await click('[data-auto-back]');
    pass('the first assistant keeps its restored list after the delayed replies', await firstAssistantRestored());
    const spaceButton = `[data-bot-space-id="${space.space.space_id}"]`;
    await waitFor('first assistant workspace entry', () => run(`Boolean(${query(spaceButton)})`));
    await click(spaceButton);
    await waitFor('workspace routine available', () => run(`Boolean(${scopedRow}) && ${query(spaceButton)}?.getAttribute('aria-current') === 'true'`));
    await selectAutoTask(run, scoped.task.id);
    await waitFor('workspace receipt read', () => run(`Boolean(${query('[data-auto-detail-status="empty"]')})`));
    pass('workspace routine reads its own receipt and switching never starts another execution',
      calls.runs.at(-1)?.routineId === scoped.task.id && calls.manual.length === 1 && calls.replay.length === 1);

    window.setContentSize(640, 740);
    await waitFor('narrow switch assistant button', () => run(`${query('.thread-directory-back')}?.getClientRects().length > 0`));
    await click('.thread-directory-back');
    await waitFor('narrow assistant visible', () => run(`${query(`[data-assistant-shell-id="${anotherOwnerId}"]`)}?.getClientRects().length > 0`));
    await click(`[data-assistant-shell-id="${anotherOwnerId}"]`);
    await waitFor('narrow automation follows selected assistant', () => run(`${query(`[data-auto-task-id="${templateTaskId}"]`)}?.getClientRects().length > 0`));
    pass('narrow assistant picker returns to the selected assistant’s automation', true);
    await capture('auto-recommendations-narrow');
    window.setContentSize(1280, 800);


    await click('[data-bot-detail-tab="tasks"]');
    await waitFor('auto page left', () => run(`!${query('[data-auto]')}`));
    pass('leaving auto cancels the routine event stream', calls.canceled > 0);

    await click('[data-bot-detail-tab="routines"]');
    await waitFor('second assistant tasks before account switch', () => run(`Boolean(${query(`[data-auto-task-id="${templateTaskId}"]`)})`));
    holdRunsFor = templateTaskId;
    await selectAutoTask(run, templateTaskId);
    await waitFor('held old-account detail response', () => typeof releaseRuns === 'function');
    holdNextList = true;
    await click('[data-auto-refresh]');
    await waitFor('held old-account list response', () => typeof releaseList === 'function');
    load('features/users.ts').activateUser(otherUid);
    window.webContents.send('hub-account:login-result', { result: 'success' });
    const accountCleared = () => run(`!${query('[data-auto]')} && !${query('[data-assistant-shell-id]')}`);
    await waitFor('account reset', accountCleared);
    holdRunsFor = null;
    releaseRuns();
    releaseList();
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    pass('late routine responses cannot restore the previous account’s view', await accountCleared());

    window.destroy();
    console.log(JSON.stringify(report));
    process.exit(report.failed.length ? 1 : 0);
  } catch (error) {
    report.failed.push({ label: 'fixture exception', detail: String(error?.stack || error) });
    console.log(JSON.stringify(report));
    window?.destroy();
    process.exit(1);
  }
}).catch(error => { console.error(error); process.exit(1); });
