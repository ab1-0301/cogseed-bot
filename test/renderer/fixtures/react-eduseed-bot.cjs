const { openBotModule } = require('./bot-workbench-nav.cjs');
const { app, BrowserWindow, ipcMain, session } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '../../..');
const candidate = path.resolve(process.argv[2]);
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-react-eduseed-bot-'));
process.env.COGSEED_WORKSPACE_ROOT = path.join(temporary, 'data');
process.env.EDUSEED_PLATFORM_BASE_URL = 'https://eduseed-bot-fixture.invalid/edu';
process.env.NODE_ENV = 'test';
app.setPath('userData', path.join(temporary, 'electron'));
require('tsx/cjs');
require('tsx/esm/api').register();

const load = file => require(path.join(root, 'src/main', file));
const uid = 'react-eduseed-fixture';
const packageName = 'eduseed-course-client';
const tables = Object.fromEntries(['zh', 'en'].map(lang => [lang,
  JSON.parse(fs.readFileSync(path.join(root, `src/renderer/locales/${lang}.json`), 'utf8'))]));
const invoked = { confirms: 0, reads: 0 };
let window;

async function installFixture() {
  const source = path.join(temporary, packageName);
  for (const skill of ['eduseed-student-submit', 'eduseed-teacher-publish']) {
    const directory = path.join(source, 'skills', skill);
    fs.mkdirSync(path.join(directory, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(directory, 'SKILL.md'), `---\nname: ${skill}\ndescription: Fixture skill\n---\n`);
    fs.writeFileSync(path.join(directory, 'scripts', 'runtime.js'), `
      module.exports = async ({ args }) => {
        if (process.env.EDUSEED_API_KEY !== 'fixture-student-access') throw new Error('expected fixture OAuth');
        if (args[0] === 'list-challenges') return { ok: true, challenges: [{ challenge_id: 'challenge-1', title: '合成挑战' }] };
        if (args[0] === 'submit-project') {
          const form = JSON.parse(args[1]);
          if (form.challengeId !== 'challenge-1' || form.isPublic !== false) throw new Error('preview mismatch');
          return { ok: true, submission_id: 'eduseed-submission-fixture' };
        }
        throw new Error('unexpected fixture command');
      };
    `);
  }
  fs.mkdirSync(path.join(source, 'ui'));
  fs.writeFileSync(path.join(source, 'ui', 'index.html'), '<!doctype html><title>EduSeed fixture</title>');
  fs.writeFileSync(path.join(source, 'manifest.json'), JSON.stringify({
    manifest_version: '1.0', kind: 'eduseed-course-plugin', name: { zh: 'EduSeed', en: 'EduSeed' },
    version: '0.5.5', skill_roots: ['skills'], ui: { entry: 'ui/index.html', commands: ['list-challenges', 'submit-project'] },
  }));
  const installed = await load('features/packages.ts').runPackageInstall(uid, { source, name: packageName });
  if (!installed.ok) throw new Error(`fixture package installation failed: ${installed.error}`);
}

ipcMain.handle('cogseed.env', () => ({ ok: true, platform: process.platform, isDev: true }));
ipcMain.handle('cogseed.ping', () => ({ ok: true }));
ipcMain.on('cogseed:bootI18n', event => { event.returnValue = { ok: true, lang: 'zh', tables }; });
ipcMain.handle('cogseed.invoke', async (event, { channel, payload = {} }) => {
  if (event.sender !== window?.webContents) throw new Error('unexpected sender');
  if (channel === 'personal_bot.list_bots') return { ok: true, bots: [], hidden_agent_ids: [] };
  if (channel === 'spaces.list') return { ok: true, spaces: [] };
  if (channel === 'config.getUiLanguage') return { ok: true, uiLanguage: 'zh' };
  if (channel === 'prefs.getOnboarding') return { ok: true, completed: true };
  if (channel === 'log.record') return { ok: true };
  const handler = load('ipc/eduseed-bot.ts').eduSeedBotHandlers[channel];
  if (!handler) return { ok: false, error: 'unsupported fixture channel' };
  try {
    const result = await handler(payload, { userId: uid });
    if (channel === 'eduseed.bot.confirm') invoked.confirms++;
    if (channel === 'eduseed.bot.read') invoked.reads++;
    return { ok: true, ...result };
  } catch (error) {
    return { ok: false, error: error.message, code: error.code };
  }
});

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] },
    (_details, callback) => callback({ cancel: true }));
  load('features/users.ts').activateUser(uid);
  const expires = new Date(Date.now() + 3_600_000).toISOString();
  load('features/hub_account/tokens.ts').saveHubSession(uid, {
    session_id: 'fixture-hub-session', access_token: 'fixture-hub-access', refresh_token: 'fixture-hub-refresh',
    access_expires_at: expires, refresh_expires_at: expires,
  });
  await installFixture();
  window = new BrowserWindow({ show: false, width: 960, height: 720, webPreferences: {
    sandbox: true, contextIsolation: true, preload: path.join(root, 'src/main/preload.js'),
  } });
  const run = code => window.webContents.executeJavaScript(code, true);
  const node = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const click = selector => run(`${node(selector)}.click()`);
  const check = async (label, predicate) => {
    for (let attempt = 0; attempt < 240; attempt++) {
      if (await predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(label);
  };

  await window.loadFile(candidate);
  await check('account menu visible', () => run(`Boolean(${node('#bot-account-menu-trigger')})`));
  await openBotModule(run, 'eduseed');
  await check('education workbench shows unconnected state', () => run(`Boolean(${node('[data-eduseed-connect]')})`));
  const denied = await run("window.cogseed.invoke('eduseed.bot.read', { action: 'list-challenges' })");
  if (denied.code !== 'E_EDUSEED_AUTH_REQUIRED') throw new Error('connected course data without OAuth');

  const store = load('features/plugin_oauth_store.ts');
  const linked = store.writePluginOAuth(uid, packageName, {
    server_url: process.env.EDUSEED_PLATFORM_BASE_URL,
    tokens: {
      access_token: 'fixture-student-access', refresh_token: 'fixture-student-refresh',
      access_expires_at: expires, refresh_expires_at: expires, binding: { role: 'student', person_id: 'fixture-student' },
    },
  });
  if (!linked.ok) throw new Error('fixture OAuth store unavailable');
  await click('[data-eduseed-bot] .ui-button--ghost');
  await check('student buttons available', () => run(`Boolean(${node('[data-eduseed-draft="submit-project"]')})`));
  if (await run(`Boolean(${node('[data-eduseed-draft="publish-challenge"]')})`)) throw new Error('teacher controls visible for a student');
  await click('[data-eduseed-read="challenges"]');
  await check('read came from installed package', () => run(`${node('[data-eduseed-result]')}?.textContent.includes('合成挑战')`));

  await click('[data-eduseed-draft="submit-project"]');
  for (const [key, value] of Object.entries({
    challengeId: 'challenge-1', githubRepoUrl: 'https://github.com/selected/fixture',
    projectTitle: '课堂验证', aarText: '测试材料已完成。', selfEvaluationText: '已复核提交内容。',
  })) {
    await run(`(() => {
      const field = ${node(`[data-eduseed-field="${key}"]`)};
      field.value = ${JSON.stringify(value)};
      field.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
  }
  await click('[data-eduseed-preview]');
  await check('review preview visible', () => run(`Boolean(${node('[data-eduseed-confirm]')})`));
  if (invoked.confirms !== 0) throw new Error('write occurred before the confirmation');
  await click('[data-eduseed-confirm]');
  await check('real IPC receipt visible', () => run(`${node('[data-eduseed-receipt]')}?.textContent.includes('eduseed-submission-fixture')`));
  if (invoked.confirms !== 1 || invoked.reads !== 1) throw new Error('unexpected calls');
  console.log(JSON.stringify({ eduseed: 'passed', ...invoked }));
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
app.on('will-quit', () => fs.rmSync(temporary, { recursive: true, force: true }));
