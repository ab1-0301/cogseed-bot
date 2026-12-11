const { app, BrowserWindow, dialog, ipcMain, session, shell } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openBotModule } = require('./bot-workbench-nav.cjs');

const root = path.resolve(__dirname, '../../..');
const candidate = path.resolve(process.argv[2]);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-workspace-parity-'));
const projectDir = fs.realpathSync(fs.mkdtempSync(path.join(profile, 'project-')));
process.env.COGSEED_WORKSPACE_ROOT = path.join(profile, 'data');
process.env.COGSEED_VARIANT_BASE_DIR = path.join(profile, 'variants');
process.env.NODE_ENV = 'test';
app.setPath('userData', path.join(profile, 'electron'));
require('tsx/cjs');
require('tsx/esm/api').register();
const load = file => require(path.join(root, 'src/main', file));
const tables = {
  zh: require('../../../src/renderer/locales/zh.json'), en: require('../../../src/renderer/locales/en.json'),
};
const uid = 'react-workspace-parity-fixture';
const marker = name => `[data-workspace-action="${name}"]`;
const button = name => 'button' + marker(name);
const input = '[data-bot-workspace-name]';
const save = button('save-space');
const confirmation = 'dialog[open]:has([data-settings-confirm-cancel])';
const confirm = confirmation + ' .contacts-dialog-actions .primary-button';
const cancel = confirmation + ' [data-settings-confirm-cancel]';
let window;

async function waitFor(label, check, limit = 5000) {
  const end = Date.now() + limit;
  while (Date.now() < end) {
    const result = await check();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 35));
  }
  throw new Error('Expected ' + label);
}

function seedAsset(spaceId, name, statement) {
  const id = 'aa-fixture-' + name;
  const file = load('features/recall/paths.ts').recallJsonRecordPath(uid, 'ability-assets', id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({
    id, schemaVersion: 2, ownerId: uid, spaceId, type: 'rule', title: name, statement,
    scope: 'general', status: 'active', version: '1', activeVersion: '1',
  }));
}

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, done) => done({ cancel: true }));
  const catalogRequests = [];
  const hubSnapshot = {
    content_id: 'fixture-hub-study', template_kind: 'workspace', name: '平台学习模板', summary: '用于隔离验收的模板',
    version: '1.2.3', status: 'published', fill_ins: [{ id: 'topic', label_zh: '学习主题' }],
    config: { suggested_name: '平台学习空间', goal_zh: '明确学习目标', instructions_zh: '本周复盘{{topic}}' },
    references: [{ kind: 'role_template', source: 'builtin', id: 'student', usage: 'primary_role', availability: 'available' }],
  };
  hubSnapshot.config_sha256 = load('features/marketplace/template-catalog.ts').computeTemplateContentSha256(hubSnapshot);
  globalThis.fetch = async (url, options) => {
    const pathname = new URL(String(url)).pathname;
    const route = '/marketplace/workspace-templates/';
    if (!pathname.startsWith(route)) throw new Error('Network disabled in the workspace fixture');
    const action = pathname.slice(route.length);
    const request = JSON.parse(options.body);
    catalogRequests.push({ action, request });
    if (action === 'list') return Response.json({ code: 0, list: [hubSnapshot], total: 1 });
    if (action === 'detail' && request.content_id === hubSnapshot.content_id) return Response.json({ code: 0, ...hubSnapshot });
    if (action === 'content' && request.content_id === hubSnapshot.content_id && request.version === hubSnapshot.version) {
      return Response.json({ code: 0, ...hubSnapshot });
    }
    throw new Error('Unexpected Hub fixture route: ' + pathname);
  };
  const opened = [];
  shell.openPath = async filename => { opened.push(filename); return ''; };
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [projectDir] });

  load('features/users.ts').activateUser(uid);
  load('features/onboarding_state.ts').setOnboardingCompleted(true);
  const spaces = load('features/spaces.ts');
  const bots = load('features/personal_bot.ts');
  const agent = await load('features/agents.ts').createPersonalAssistantForUser(uid, {
    name: '隔离空间助手', instructions: '只用隔离夹具',
  });
  await bots.addPersonalBotToShelf(uid, agent.agent_id);
  const skill = await load('features/skills.ts').createCustomSkillForUser(uid, 'workspace-parity-skill', '仅空间编辑回归');
  assert.ok(skill);
  const other = await spaces.createSpace(uid, { name: '对照空间' });
  assert.ok(other.ok);
  window = new BrowserWindow({ show: false, width: 1200, height: 850, webPreferences: {
    sandbox: true, contextIsolation: true, backgroundThrottling: false, preload: path.join(root, 'src/main/preload.js'),
  } });
  load('ipc/security.ts').bindMainRendererIpc(window.webContents, candidate);
  load('ipc/index.ts').register();
  ipcMain.on('cogseed:bootI18n', event => { event.returnValue = { ok: true, lang: 'zh', tables }; });
  await window.loadFile(candidate);
  const run = code => window.webContents.executeJavaScript(code, true);
  const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const click = async selector => {
    await waitFor('enabled ' + selector, () => run(`Boolean(${query(selector)}?.getClientRects().length && !${query(selector)}.disabled)`));
    await run(`${query(selector)}.focus(); ${query(selector)}.click()`);
  };
  const waitForText = (selector, text) => waitFor(text, () => run(`${query(selector)}?.textContent.includes(${JSON.stringify(text)})`));
  const fill = async (selector, value) => run(`(() => {
    const field = ${query(selector)};
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const choose = async (selector, value) => run(`(() => {
    const select = ${query(selector)};
    select.value = ${JSON.stringify(value)};
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor('workspace navigation', () => run(`Boolean(${query('#bot-account-menu-trigger')})`));
  await openBotModule(run, 'workspace');
  await click(button('from-template'));
  await click(button('scenario-education'));
  assert.equal(await run(`${query(input)}.value`), tables.zh['ws.scenario.education.name']);
  assert.equal(await run(`${query('[data-workspace-role]')}.value`), 'student');
  const supportingRole = '[data-workspace-secondary-role="1"]';
  assert.equal(await run(`${query(supportingRole)}.value`), 'scholar');
  const scholarLabel = tables.zh['ws.role_template.scholar.name'];
  await waitForText('[data-workspace-dependencies]', scholarLabel);
  await choose(supportingRole, '');
  await waitFor('removed supporting role to leave the capability preview', () => run(`!${query('[data-workspace-dependencies]')}?.textContent.includes(${JSON.stringify(scholarLabel)})`));
  await choose(supportingRole, 'scholar');
  await waitForText('[data-workspace-dependencies]', scholarLabel);
  await waitFor('visible local template dependencies', () => run(`Boolean(${query('[data-workspace-dependencies] [data-dependency-state=missing]')})`));
  await fill(input, '模板空间');
  await click(save);
  await click(cancel);
  assert.equal((await spaces.listSpaces(uid)).some(row => row.name === '模板空间'), false);
  assert.equal(await run(`${query(input)}.value`), '模板空间');
  await click(save);
  await click(confirm);
  const created = await waitFor('template dependencies installed and workspace saved', async () => {
    const rows = await spaces.listSpaces(uid);
    const found = rows.find(row => row.name === '模板空间');
    if (!found) {
      const activeError = await run(`${query('dialog[open] p.plugin-install-error')}?.textContent`);
      if (activeError) throw new Error(activeError);
    }
    return found;
  }, 12000);
  const spaceId = created.space_id;
  assert.equal(created.primary_template_id, 'student');
  assert.deepEqual(created.secondary_template_ids, ['scholar']);
  await waitForText('[data-space-detail]', '模板空间');

  await click(button('edit-space'));
  await click(button('pick-directory'));
  await click(confirm);
  await click('dialog[open] .workspace-setup-fields summary');
  await click(`input[name="extra_skills"][value="${skill.id}"]`);
  await click(`input[name="extra_agents"][value="${agent.agent_id}"]`);
  await fill('[data-workspace-instructions]', '空间设置已更新');
  await click(save);
  await waitForText('[data-space-detail]', '空间设置已更新');
  const edited = await spaces.getSpace(uid, spaceId);
  assert.equal(edited.project_dir, projectDir);
  assert.ok(edited.extra_agents.includes(agent.agent_id));
  assert.ok(edited.extra_skills.includes(skill.id));

  const conversation = await load('features/chats.ts').createConversation(uid, {
    agentId: agent.agent_id, personalBotAgentId: agent.agent_id, spaceId, title: '模板空间中的任务',
  });
  const cid = conversation.conversation_id;
  const messagesFile = load('util/project-layout.ts').conversationMessageFile(uid, cid, conversation.project_id ?? null);
  fs.writeFileSync(messagesFile, JSON.stringify({
    id: 'workspace-task-message', ts: '2026-12-01T00:00:00Z', from: 'user', to: [agent.agent_id], text: '只属于此工作空间的历史内容',
  }) + '\n');
  const artifact = path.join(load('paths.ts').spaceContentDir(uid, spaceId), 'imports', 'seed-output.txt');
  fs.mkdirSync(path.dirname(artifact), { recursive: true });
  fs.writeFileSync(artifact, 'Synthetic space artifact');
  seedAsset(spaceId, 'inside', 'Only this space asset belongs here');
  seedAsset(other.space.space_id, 'outside', 'Other space asset must stay out');

  await click(`button[data-space-id="${spaceId}"]`);
  await click(button('open-space-task'));
  await waitForText('dialog[open]', '只属于此工作空间的历史内容');
  await click(button('close-task-history'));
  await click('[data-workspace-tab="artifacts"]');
  await click(button('open-space-artifact'));
  await waitFor('artifact opened through validated host path', () => opened.includes(artifact));
  await click('[data-workspace-tab="assets"]');
  await click(button('open-space-asset'));
  await waitForText('dialog[open]', 'Only this space asset belongs here');
  assert.doesNotMatch(await run(`${query('[data-space-detail]')}.textContent`), /outside/);
  await click(button('close-space-asset'));

  await click(button('start-space-task'));
  await waitFor('scoped assistant choice', () => run(`Boolean(${query('[data-workspace-task-assistant]')}?.querySelector(${JSON.stringify(`option[value="${agent.agent_id}"]`)}))`));
  await choose('[data-workspace-task-assistant]', agent.agent_id);
  await click(button('start-space-task-confirm'));
  await waitFor('exact selected assistant and workspace composer', () => run(`${query('[data-composer-target-space]')}?.value === ${JSON.stringify(spaceId)}
    && ${query('#assistant-thread-title')}?.textContent === '隔离空间助手'`));
  assert.ok((await load('features/personal_bot_workspace.ts').listPersonalBotWorkspaces(uid, agent.agent_id)).some(row => row.space_id === spaceId));
  const composerScope = '[data-composer-target-space]';
  const skillSelect = '[data-composer-workspace-skill]';
  const scopedSkill = `${skillSelect} option[value="${skill.id}"]`;
  const workspaceSkills = await run(`window.cogseed.invoke('personal_bot.workspace_skills', ${JSON.stringify({ assistantId: agent.agent_id, spaceId })})`);
  assert.equal(workspaceSkills.ok, true, workspaceSkills.error);
  assert.ok(workspaceSkills.skills.some(row => row.id === skill.id));
  await waitFor('saved workspace Skill offered in the composer', () => run(`Boolean(${query(scopedSkill)})`));
  await choose(skillSelect, skill.id);
  await choose(composerScope, 'default');
  await waitFor('space-only explicit Skill choice absent in the default scope', () => run(
    `${query(composerScope)}?.value === 'default' && !${query(scopedSkill)}`));
  await choose(composerScope, spaceId);
  await waitFor('original workspace restores its chosen Skill to its draft', () => run(
    `${query(composerScope)}?.value === ${JSON.stringify(spaceId)} && ${query(skillSelect)}?.value === ${JSON.stringify(skill.id)}`));

  await openBotModule(run, 'workspace');
  await click(button('from-template'));
  window.setContentSize(520, 760);
  await waitFor('narrow workspace template viewport', () => run('innerWidth <= 520'));
  assert.equal(await run(`(() => {
    const picker = ${query('.workspace-template-picker')};
    const rect = picker.getBoundingClientRect();
    return picker.scrollWidth <= picker.clientWidth + 1 && rect.left >= 0 && rect.right <= innerWidth;
  })()`), true);
  await click(button('hub-template-' + hubSnapshot.content_id));
  await waitFor('versioned Hub workspace template reviewed', () => run(`Boolean(${query('[data-workspace-dependencies] [data-dependency-state=ready]')})`));
  assert.equal(await run(`${query(input)}.value`), '平台学习空间');
  assert.equal(await run(`${query('[data-workspace-instructions]')}.value`), '本周复盘【学习主题】');
  await click(save);
  await waitForText('[data-space-detail]', '平台学习模板 · 1.2.3');
  const hubSpace = (await spaces.listSpaces(uid)).find(row => row.name === '平台学习空间');
  assert.equal(hubSpace.primary_template_id, 'student');
  assert.deepEqual(catalogRequests.filter(row => row.action !== 'list'), [
    { action: 'detail', request: { content_id: hubSnapshot.content_id } },
    { action: 'content', request: { content_id: hubSnapshot.content_id, version: hubSnapshot.version } },
  ]);
  const origin = await spaces.readSpaceOrigin(uid, hubSpace.space_id);
  assert.equal(origin.template_id, hubSnapshot.content_id);
  assert.equal(origin.version, hubSnapshot.version);
  process.stdout.write('workspace parity passed\n');
}).then(() => finish(0), error => {
  process.stderr.write(String(error.stack || error) + '\n');
  finish(1);
});

function finish(code) {
  if (window && !window.isDestroyed()) window.destroy();
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  app.exit(code);
}
