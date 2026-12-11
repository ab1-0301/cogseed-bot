const { app, BrowserWindow, ipcMain, session, shell } = require('electron');
const { createServer } = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '../../..');
const entry = path.resolve(process.argv[2]);
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-react-login-'));
process.env.COGSEED_WORKSPACE_ROOT = path.join(temporary, 'data');
process.env.COGSEED_VARIANT_BASE_DIR = path.join(temporary, 'variants');
process.env.COGSEED_HUB_ENABLED = 'true';
process.env.NODE_ENV = 'test';
app.setPath('userData', path.join(temporary, 'electron'));
require('tsx/cjs');
require('tsx/esm/api').register();
const load = file => require(path.join(root, 'src/main', file));
const uid = 'react-bot-login-fixture';
const opened = [];
const tables = Object.fromEntries(['zh', 'en'].map(lang => [lang,
  JSON.parse(fs.readFileSync(path.join(root, `src/renderer/locales/${lang}.json`), 'utf8'))]));
shell.openExternal = async url => { opened.push(url); };
let window;
let server;

async function startHub() {
  const expiry = new Date(Date.now() + 120_000).toISOString();
  server = createServer(async (req, res) => {
    const route = new URL(req.url, 'http://127.0.0.1').pathname;
    const state = 'isolated-state';
    const result = data => res.end(JSON.stringify({ ok: true, data }));
    res.setHeader('Content-Type', 'application/json');
    if (route === '/api/v1/auth/login') return result({ authorize_url: `${process.env.COGSEED_HUB_API_BASE}/sign-in`, state });
    if (route === '/api/v1/auth/callback') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (body.code !== 'isolated-code' || body.state !== state) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ ok: false, error: { code: 'TEST_BAD_CALLBACK' } }));
      }
      return result({
        account: { account_id: 'isolated-hub-user', auth_provider: 'web', status: 'active', created_at: expiry },
        is_new_account: false,
        session: { session_id: 'isolated-session', access_token: 'isolated-access', refresh_token: 'isolated-refresh',
          access_expires_at: expiry, refresh_expires_at: expiry },
      });
    }
    if (route === '/api/v1/auth/logout') return result({ signed_out: true });
    res.statusCode = 404;
    res.end(JSON.stringify({ ok: false }));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  process.env.COGSEED_HUB_API_BASE = `http://127.0.0.1:${server.address().port}`;
  process.env.EDUSEED_PLATFORM_BASE_URL = process.env.COGSEED_HUB_API_BASE;
}

app.whenReady().then(async () => {
  await startHub();
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] },
    (_details, callback) => callback({ cancel: true }));
  load('features/users.ts').activateUser(uid);
  load('ipc/index.ts').register({ requireBotLogin: true });
  ipcMain.handle('cogseed.env', () => ({ ok: true, requiresHubAccount: true }));
  ipcMain.on('cogseed:bootI18n', event => { event.returnValue = { ok: true, lang: 'zh', tables }; });
  window = new BrowserWindow({ show: false, width: 960, height: 720,
    webPreferences: { sandbox: true, contextIsolation: true, preload: path.join(root, 'src/main/preload.js') },
  });
  load('ipc/security.ts').bindMainRendererIpc(window.webContents, entry);
  const run = code => window.webContents.executeJavaScript(code, true);
  async function check(label, condition) {
    for (let attempts = 0; attempts < 200; attempts++) {
      if (await condition()) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(label);
  }
  const screen = state => run(`document.querySelector('[data-bot-login]')?.dataset.botLogin === ${JSON.stringify(state)}`);
  const click = id => run(`document.querySelector('[data-bot-login-action="${id}"]').click()`);
  const privateRead = () => run("window.cogseed.invoke('spaces.list', {})");
  await window.loadFile(entry);
  await check('signed-out screen visible', () => screen('signed_out'));
  await check('main IPC rejects private reads before login', async () => (await privateRead()).code === 'E_BOT_LOGIN_REQUIRED');
  await click('terms');
  await check('terms opened with the approved fixed destination', () => opened.some(url => new URL(url).hash === '#view=terms'));
  await click('privacy');
  await check('privacy opened with the approved fixed destination', () => opened.some(url => new URL(url).hash === '#view=privacy'));
  await click('login');
  await check('uses original login API and hands off to a browser', () => opened.includes(`${process.env.COGSEED_HUB_API_BASE}/sign-in`));
  await check('starting sign-in alone does not unlock the workbench', () => screen('signed_out'));
  const outcome = await load('features/hub_account/index.ts')
    .handleAccountCallbackUrl('cogseed://account/callback?code=isolated-code&state=isolated-state');
  if (!outcome.ok) throw new Error(`callback failed: ${outcome.error}`);
  await check('successful callback opens the BOT workbench', () => run("Boolean(document.querySelector('#bot-account-menu-trigger'))"));
  await check('authenticated main IPC admits reads', async () => (await privateRead()).ok);
  const logout = await run("window.cogseed.invoke('hub-account.logout', {})");
  if (!logout.signed_out) throw new Error('logout failed');
  await check('main IPC denies post-logout reads and the UI relocks', async () =>
    await screen('signed_out') && (await privateRead()).code === 'E_BOT_LOGIN_REQUIRED');
  console.log(JSON.stringify({ login: 'passed', legalLinks: 2, authenticatedAccount: outcome.account_id }));
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
app.on('will-quit', () => {
  server?.close();
  fs.rmSync(temporary, { recursive: true, force: true });
});
