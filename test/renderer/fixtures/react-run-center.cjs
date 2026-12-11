const { app, BrowserWindow, ipcMain, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openBotModule } = require('./bot-workbench-nav.cjs');

const root = path.resolve(__dirname, '../../..');
const candidate = path.resolve(process.argv[2]);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-run-center-'));
process.env.COGSEED_WORKSPACE_ROOT = path.join(profile, 'data');
process.env.COGSEED_VARIANT_BASE_DIR = path.join(profile, 'variants');
process.env.NODE_ENV = 'test';
app.setPath('userData', path.join(profile, 'electron'));
require('tsx/cjs');
require('tsx/esm/api').register();
const load = file => require(path.join(root, 'src/main', file));
const tables = Object.fromEntries(['zh', 'en'].map(lang => [lang,
  JSON.parse(fs.readFileSync(path.join(root, `src/renderer/locales/${lang}.json`), 'utf8'))]));
const uid = 'run-center-fixture';
let window;

async function waitFor(label, check) {
  const deadline = Date.now() + 4000;
  do {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 30));
  } while (Date.now() < deadline);
  throw new Error(`Expected ${label}`);
}

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, done) => done({ cancel: true }));
  globalThis.fetch = async () => { throw new Error('Network is disabled in the Run Center fixture'); };
  load('features/users.ts').activateUser(uid);
  load('features/onboarding_state.ts').setOnboardingCompleted(true);
  const { agent_id: agentId } = await load('features/agents.ts').createPersonalAssistantForUser(uid, {
    name: '运行验收助手', instructions: '隔离测试',
  });
  await load('features/personal_bot.ts').addPersonalBotToShelf(uid, agentId);
  const { conversation_id: cid } = await load('features/chats.ts').createConversation(uid, { agentId });
  const store = load('features/cogseed_backend/task-store.ts');
  const lifecycle = load('features/cogseed_backend/lifecycle.ts');
  const createTask = async (key, input = {}, terminal) => {
    const { task } = await store.createCogSeedTask(uid, { requestId: `req-fixture-${key}`, task: key, ...input });
    if (terminal) {
      for (const status of ['queued', 'running', terminal]) await lifecycle.transitionCogSeedTask(uid, task.taskId, status);
    }
    return task.taskId;
  };

  const runRecord = await load('features/group_chat/run_store.ts').createRun({
    uid, cid, submittedText: 'Synthetic assistant run', memberAgentIds: [agentId], mentionAgentIds: [agentId],
  });
  assert.ok(runRecord);
  const conversationRun = await createTask('synthetic-assistant-run', {
    agentId, conversationId: cid, executionKind: 'group-chat', groupChatRunId: runRecord.run_id,
  });
  const planned = await createTask('saved-task', { initialStatus: 'planned' });
  const failed = await createTask('failed-task', {}, 'failed');
  const cancelled = await createTask('cancelled-task', {}, 'cancelled');
  const history = [];
  for (let index = 0; index < 7; index++) {
    const id = await createTask(`completed-run-${index}`, {}, 'completed');
    const updatedAt = new Date(Date.UTC(2026, 10, 12 + index)).toISOString();
    await store.updateCogSeedTask(uid, id, task => ({ ...task, updatedAt }));
    history.push(id);
  }
  const archived = await createTask('archived-task', {}, 'completed');
  await lifecycle.archiveCogSeedTask(uid, archived);

  const { cogseedIpcService } = load('features/cogseed_backend/ipc-service.ts');
  const nativeBoard = await cogseedIpcService.board(uid);
  const projectedRun = nativeBoard.tasks.find(task => task.taskId === conversationRun);
  assert.equal(projectedRun.titleKey, 'run_center.task_kind_agent_conversation');
  assert.equal(projectedRun.title, 'Agent conversation');

  window = new BrowserWindow({ show: false, width: 1200, height: 800, webPreferences: {
    sandbox: true, contextIsolation: true, backgroundThrottling: false, preload: path.join(root, 'src/main/preload.js'),
  } });
  load('ipc/security.ts').bindMainRendererIpc(window.webContents, candidate);
  load('ipc/index.ts').register();
  ipcMain.on('cogseed:bootI18n', event => { event.returnValue = { ok: true, lang: 'zh', tables }; });
  await window.loadFile(candidate);
  const run = code => window.webContents.executeJavaScript(code, true);
  const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const task = id => query(`[data-run-center-task-id="${id}"]`);
  const title = JSON.stringify(tables.zh[projectedRun.titleKey]);
  const detail = query('[data-run-center-detail]');
  const selectWidth = async width => {
    window.setContentSize(width, 760);
    await waitFor(`window width ${width}`, () => run(`innerWidth === ${width}`));
  };
  const search = async value => run(`(() => {
    const input = document.querySelector('#run-center-panel-tasks input[type="search"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);

  await waitFor('BOT account menu', () => run(`Boolean(${query('#bot-account-menu-trigger')})`));
  await openBotModule(run, 'run-center');
  await waitFor('task overview with real Runtime state', () => run(`Boolean(${task(conversationRun)} && ${query('[data-run-center-runtime]')})`));
  await waitFor('translated task title and registered assistant name', () => run(
    `${task(conversationRun)}.querySelector('.run-center-task-title').textContent === ${title}
      && ${task(conversationRun)}.textContent.includes('运行验收助手')`));
  assert.equal(await run(`${task(conversationRun)}.textContent.includes(${JSON.stringify(tables.zh['run_center.source_agent-conversation'])})
    && ${task(conversationRun)}.querySelector('time[datetime]').dateTime === ${JSON.stringify(projectedRun.updatedAt)}`), true);
  assert.equal(await run(`${task(planned)}.querySelector('.run-center-task-action').textContent`), tables.zh['run_center.start_planned']);
  assert.equal(await run(`Boolean(${task(failed)}.closest('[data-run-center-column="attention"]'))`), true);
  assert.equal(await run(`document.querySelectorAll('[data-run-center-column="completed"] [data-run-center-task-id]').length`), 6);
  assert.equal(await run(`Boolean(${task(history[0])})`), false, 'oldest completion is hidden');
  assert.equal(await run(`Boolean(${task(cancelled)})`), false, 'cancelled task is hidden');
  assert.equal(await run(`Boolean(${task(archived)})`), false, 'archived task is hidden');

  await search(tables.zh[projectedRun.titleKey]);
  await waitFor('Chinese search matches visible translated titles', () => run(`Boolean(${task(conversationRun)} && !${task(planned)})`));
  await selectWidth(520);
  assert.equal(await run(`(() => {
    const columns = document.querySelector('.run-center-columns');
    const toolbar = document.querySelector('.run-center-toolbar');
    return getComputedStyle(columns).gridTemplateColumns.split(' ').length === 1
      && columns.scrollWidth <= columns.clientWidth && toolbar.scrollWidth <= toolbar.clientWidth;
  })()`), true);
  await run(`${task(conversationRun)}.focus(); ${task(conversationRun)}.click()`);
  await waitFor('same translated title in detail', () => run(`${detail}?.querySelector('h3')?.textContent === ${title}`));
  assert.equal(await run(`${detail}.textContent.includes(${JSON.stringify(conversationRun)})`), true);
  const back = query('#run-center-panel-tasks .run-center-back');
  await waitFor('narrow detail focuses Back', () => run(`document.activeElement === ${back}`));
  await run(`${back}.click()`);
  await waitFor('Back restores focus to the same task', () => run(`document.activeElement === ${task(conversationRun)}`));
  await search(history[0]);
  await waitFor('search can find older terminal runs', () => run(`Boolean(${task(history[0])})`));
  await search('');

  await run(`${query('[data-run-center-mode="queue"]')}.click()`);
  await waitFor('full queue includes older and cancelled runs', () => run(`Boolean(${task(history[0])} && ${task(cancelled)})`));
  assert.equal(await run(`Boolean(${task(archived)})`), false);
  await run(`${query('[data-run-center-archive-scope]')}.click()`);
  await waitFor('archive toggle includes archived run', () => run(`Boolean(${task(archived)})`));
}).then(() => finish(0), error => {
  process.stderr.write(String(error.stack || error) + '\n');
  finish(1);
});

function finish(code) {
  if (window && !window.isDestroyed()) window.destroy();
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  app.exit(code);
}
