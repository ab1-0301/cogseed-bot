// Synthetic Markdown-first ontology workspace fixture. No real account, no
// service, no network: docs and history are written by the real Markdown owner
// into a temporary workspace; only the skill deep link is projected in memory.
const { openBotModule } = require('./bot-workbench-nav.cjs');
const { app, BrowserWindow, ipcMain, session } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '../../..');
const candidate = path.resolve(process.argv[2]);
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-react-ontology-md-'));
process.env.COGSEED_WORKSPACE_ROOT = path.join(temporary, 'data');
process.env.NODE_ENV = 'test';
app.setPath('userData', path.join(temporary, 'electron'));
require('tsx/cjs');
require('tsx/esm/api').register();
const load = file => require(path.join(root, 'src/main', file));
const uid = 'react-ontology-md-fixture';
const tables = Object.fromEntries(['zh', 'en'].map(lang => [lang,
  JSON.parse(fs.readFileSync(path.join(root, `src/renderer/locales/${lang}.json`), 'utf8'))]));
let window;

const store = load('features/cognition/ontology-md/store.ts');
const personalRaw = `---
id: fixture-personal
title: 个人本体
description: 合成夹具：概念边界、交付规则与来源登记。
scope: personal
access: task
status: active
version: 2
created_at: 2026-12-10T08:00:00.000Z
updated_at: 2026-12-10T09:00:00.000Z
---

# 个人本体

## 概念与边界
| 概念 | 说明 | 边界提醒 |
| --- | --- | --- |
| 交付物 | 可以验收的结果 | 不是过程记录 |

## 实体与关系
### [[交付物]] \`结果\`
交付必须可核对，并通过 [[skill:fixture-skill]] 关联技能。
- **使用** → [[skill:fixture-skill]] [S1]

## 规则
### 先核对来源
输出报告前先核对来源，再写结论。[S1]
> 例外：用户明确只要一句话结论

## 来源登记
- **[S1]** 用户确认 · 2026-12-10
`;
const projectRaw = `# 项目本体

## 概念与边界
项目临时知识只在项目内生效。
`;
const archivedRaw = `# 已停用本体

## 规则
保留历史。
`;

async function seedUser() {
  const agents = load('features/agents.ts');
  await agents.createPersonalAssistantForUser(uid, { name: 'Ontology fixture assistant', instructions: 'Synthetic only.' });
  // Use the real Markdown owner in a temporary workspace. The first save
  // creates the v2 snapshot used by the UI version/rollback path.
  await store.createOntologyMd(uid, {
    id: 'fixture-personal', title: '个人本体', description: '合成夹具：概念边界、交付规则与来源登记。',
    scope: 'personal', access: 'task', markdown: personalRaw,
  });
  await store.saveOntologyMd(uid, 'fixture-personal', personalRaw, { summary: '补充规则' });
  await store.createOntologyMd(uid, {
    id: 'fixture-project', title: '项目本体', description: '项目演示文档。',
    scope: 'project', scopeId: 'fixture-project-scope', access: 'task', markdown: projectRaw,
  });
  await store.createOntologyMd(uid, {
    id: 'fixture-archived', title: '已停用本体', description: '', scope: 'personal', access: 'task', markdown: archivedRaw,
  });
  await store.setOntologyMdStatus(uid, 'fixture-archived', 'archived');
}

ipcMain.handle('cogseed.env', () => ({ ok: true, platform: process.platform, isDev: true }));
ipcMain.handle('cogseed.ping', () => ({ ok: true }));
ipcMain.on('cogseed:bootI18n', event => { event.returnValue = { ok: true, lang: 'zh', tables }; });
ipcMain.handle('cogseed.invoke', async (event, { channel, payload = {} }) => {
  if (event.sender !== window?.webContents) throw new Error('unexpected sender');
  if (channel === 'personal_bot.list_bots') return { ok: true, bots: [
    { agent_id: 'fixture-assistant', name: 'Ontology fixture assistant', description: 'Synthetic only.', enabled: true },
  ], hidden_agent_ids: [] };
  if (channel === 'spaces.list') return { ok: true, spaces: [] };
  if (channel === 'config.getUiLanguage') return { ok: true, uiLanguage: 'zh' };
  if (channel === 'prefs.getOnboarding') return { ok: true, completed: true };
  if (channel === 'log.record') return { ok: true };
  if (channel === 'cognition.ontology.snapshot') return { ontology: { records: {} } };
  if (channel === 'cognition.twoHomes.read' && payload.home === 'skill') return { ok: true, result: { items: [
    { id: 'fixture-skill', title: 'Fixture delivery skill', description: 'Synthetic skill for the ontology deep link.',
      version: '1', status: 'active', reference: { id: 'md-rule:fixture-personal:先核对来源' } },
  ] } };
  if (channel.startsWith('cognition.ontologyMd.')) {
    const handler = load('ipc/cognition.ts').invokeHandlers[channel];
    if (!handler) throw new Error(`unknown ontology handler: ${channel}`);
    try {
      return { ok: true, ...await handler(payload, { userId: uid }) };
    } catch (error) {
      return { ok: false, error: error.message || String(error), code: error.code };
    }
  }
  if (channel === 'kstar.nightly.status') {
    return { ok: true, settings: { enabled: false, nightlyStart: '02:00', nightlyEnd: '06:00' },
      window: { state: 'idle' }, runtime: { running: false, stopRequested: false, done: 0, total: 0 }, recentRuns: [] };
  }
  return { ok: false, error: `unsupported isolated channel: ${channel}` };
});

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, callback) => callback({ cancel: true }));
  load('features/users.ts').activateUser(uid);
  await seedUser();
  window = new BrowserWindow({ show: false, width: 1280, height: 860, webPreferences: {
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
  const setInput = async (selector, value) => run(`(() => {
    const input = ${query(selector)};
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const report = { failed: [], passes: [] };
  const pass = (label, condition) => { if (condition) report.passes.push(label); else report.failed.push({ label }); };
  try {
    await window.loadFile(candidate);
    await waitFor('account menu', () => run(`Boolean(${query('#bot-account-menu-trigger')})`));
    await openBotModule(run, 'recall');
    await waitFor('cognition tabs', () => run(`Boolean(${query('[data-cognition-tab="ontology"]')})`));
    await click('[data-cognition-tab="ontology"]');
    await waitFor('ontology list', () => run(`Boolean(${query('[data-ontology-md-id="fixture-personal"]')})`));
    pass('full list exposes active and archived counts', await run(`Boolean(${query('[data-ontology-md-filter="all"]')}) && ${query('[data-ontology-md-filter="archived"]')}.textContent.includes('1')`));
    await click('[data-ontology-md-id="fixture-personal"]');
    await waitFor('personal document', () => run(`${query('[data-ontology-md-paper] h3')}?.textContent === '个人本体'`));
    pass('Markdown read view renders headings, table and wikilinks', await run(`Boolean(${query('[data-ontology-ontmd-prose] h2')}) &&
      Boolean(${query('[data-ontology-ontmd-prose] table')}) &&
      Boolean(${query('[data-ontmd-wikilink="skill"]')})`));
    await setInput('[data-ontology-md-search]', '先核对来源');
    await waitFor('search finds a rule inside the document', () => run(`Boolean(${query('[data-ontology-md-id="fixture-personal"]')}) &&
      !${query('[data-ontology-md-id="fixture-project"]')}`));
    pass('full-text IPC search matches the rule body', true);
    await setInput('[data-ontology-md-search]', '');
    await click('[data-ontology-md-relationships] summary');
    await waitFor('graph projection', () => run(`${query('[data-ontology-md-relationships]')}?.textContent.includes('fixture-skill')`));
    pass('graph IPC projects the authored relationship', true);
    await click('[data-ontology-md-edit]');
    await waitFor('editor', () => run(`Boolean(${query('[data-ontology-md-editor-input]')})`));
    const beforeVersion = store.readOntologyMd(uid, 'fixture-personal').parsed.meta.version;
    await setInput('[data-ontology-md-editor-input]', `${personalRaw}\n## 追加\n夹具新增要求。\n`);
    await waitFor('save enabled', () => run(`!${query('[data-ontology-md-save]')}?.disabled`));
    await click('[data-ontology-md-save]');
    await waitFor('save receipt', () => run(`Boolean(${query('[data-ontology-md-notice]')}) && ${query('[data-ontology-md-paper]')}?.textContent.includes('夹具新增要求')`));
    pass('edit saves through the owner and returns a new version', store.readOntologyMd(uid, 'fixture-personal').parsed.meta.version === beforeVersion + 1);
    await click('[data-ontology-md-versions]');
    await waitFor('version history', () => run(`Boolean(${query('[data-ontology-md-version="2"]')})`));
    await click('[data-ontology-md-inspect="2"]');
    await waitFor('version preview', () => run(`Boolean(${query('.cognition-ontology-version-preview')})`));
    pass('version history reads an immutable snapshot', await run(`${query('.cognition-ontology-version-preview')}.textContent.includes('个人本体')`));
    await click('[data-ontology-md-rollback="2"]');
    await waitFor('rollback confirmation', () => run(`Boolean(${query('[data-ontology-md-confirm-action]')})`));
    await click('[data-ontology-md-confirm-action]');
    await waitFor('rollback readback', () => run(`${query('[data-ontology-md-paper] h3')}?.textContent === '个人本体' && !${query('[data-ontology-md-paper]')}?.textContent.includes('夹具新增要求')`));
    const rolled = store.readOntologyMd(uid, 'fixture-personal');
    pass('rollback creates a new version without appending the later edit', rolled.parsed.meta.version === beforeVersion + 2
      && !rolled.parsed.body.includes('夹具新增要求'));
    await click('[data-ontology-md-archive]');
    await waitFor('archive confirmation', () => run(`Boolean(${query('[data-ontology-md-confirm-action]')})`));
    await click('[data-ontology-md-confirm-action]');
    await waitFor('archived banner', () => run(`Boolean(${query('[data-ontology-md-archived]')})`));
    pass('archive is read back from the native status', store.readOntologyMd(uid, 'fixture-personal').parsed.meta.status === 'archived');
    await click('[data-ontology-md-filter="archived"]');
    await waitFor('archived list', () => run(`Boolean(${query('[data-ontology-md-id="fixture-archived"]')})`));
    pass('archived filter keeps inactive ontologies visible', true);
    await click('[data-ontology-md-restore]');
    await waitFor('archive restored', () => run(`!${query('[data-ontology-md-archived]')} &&
      Boolean(${query('[data-ontology-md-edit]')})`));
    pass('restore creates a new active version', store.readOntologyMd(uid, 'fixture-personal').parsed.meta.status === 'active');
    await click('[data-ontology-md-edit]');
    await setInput('[data-ontology-md-editor-input]', `${personalRaw}\n旧草稿内容。\n`);
    const current = store.readOntologyMd(uid, 'fixture-personal');
    fs.writeFileSync(store.ontologyMdFile(uid, 'fixture-personal'), `${current.raw}\n外部编辑。\n`);
    await click('[data-ontology-md-save]');
    await waitFor('same-version byte conflict', () => run(`Boolean(${query('[data-ontology-md-save-error]')})`));
    pass('save preserves a draft after a same-version external edit', await run(`${query('[data-ontology-md-editor-input]')}.value.includes('旧草稿内容')`)
      && store.readOntologyMd(uid, 'fixture-personal').raw.includes('外部编辑'));
    await click('[data-ontology-md-reload]');
    await waitFor('conflict reload', () => run(`${query('[data-ontology-md-paper]')}?.textContent.includes('外部编辑')`));
    await click('[data-ontology-md-create]');
    await setInput('[data-ontology-md-create-title]', '新建验收本体');
    await click('[data-ontology-md-create-submit]');
    await waitFor('new ontology persisted', () => run(`${query('[data-ontology-md-paper] h3')}?.textContent === '新建验收本体'`));
    pass('real create IPC persists a personal owner-only document', store.listOntologiesMd(uid)
      .some(item => item.title === '新建验收本体' && item.scope === 'personal' && item.access === 'owner_only'));
    await click('[data-cognition-tab="skill"]');
    await waitFor('skill list', () => run(`Boolean(${query('[data-cognition-skill-id="fixture-skill"]')})`));
    await click('[data-cognition-skill-ontology]');
    await waitFor('markdown deep link', () => run(`Boolean(${query('#cognition-panel-ontology [data-ontology-md-paper] h3')})`));
    pass('skill ontology reference resolves the Markdown document and anchor', await run(`${query('#cognition-panel-ontology')}.textContent.includes('个人本体')`));

    process.stdout.write(JSON.stringify(report) + '\n');
    app.exit(report.failed.length ? 1 : 0);
  } catch (error) {
    process.stderr.write(String(error.stack || error) + '\n');
    app.exit(1);
  }
}).catch(error => {
  process.stderr.write(String(error.stack || error) + '\n');
  app.exit(1);
});
