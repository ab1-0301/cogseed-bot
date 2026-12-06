import { app, protocol, session } from 'electron';
import { mkdir } from 'node:fs/promises';
import { AppContainer } from './app/container';
import { desktopProfile } from './app/profile';
import { registerProtocols } from './app/protocols';
import { registerRouter } from './ipc/router';
import { AppError } from './infra/errors';
import { createLogger } from './infra/logger';

protocol.registerSchemesAsPrivileged(['chat-app', 'chat-media', 'kb-file'].map(scheme => ({
  scheme, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
})));

function start() {
  const log = createLogger('desktop');
  let c: AppContainer | undefined, removeIpc: ReturnType<typeof registerRouter> | undefined, removeProtocols: (() => void) | undefined;
  let closing = false;
  const queued: string[] = [];
  const callback = (url: string) => {
    if (!url.startsWith('cogseed://oauth/callback')) return;
    if (!c) {
      if (queued.length < 32) queued.push(url);
      return;
    }
    const user = c.user;
    void user.oauth.complete(url).then(() => {
      user.push('oauth:completed', { ok: true });
      log.info('OAuth authorization completed');
      show();
    }, err => {
      user.push('oauth:completed', { ok: false, code: err instanceof AppError ? err.code : 'E_OAUTH_EXCHANGE' });
      log.warn('OAuth callback rejected', { err });
      show();
    });
  };
  const show = () => { if (!closing && c) void c.window.show().catch(err => log.error('Window failed', { err })); };
  app.on('open-url', (event, url) => {
    event.preventDefault();
    callback(url);
  });
  app.on('second-instance', (_event, argv) => {
    argv.forEach(callback);
    show();
  });
  app.on('activate', show);
  app.on('window-all-closed', () => { if (process.platform !== 'darwin' && !closing) app.quit(); });
  const boot = (async () => {
    const profile = await desktopProfile(app.getAppPath(), app.isPackaged);
    app.setName(profile.name);
    process.env.COGSEED_WORKSPACE_ROOT = profile.data;
    if (profile.userData && !app.commandLine.hasSwitch('user-data-dir')) {
      await mkdir(profile.userData, { recursive: true, mode: 0o700 });
      app.setPath('userData', profile.userData);
    }
    if (!app.requestSingleInstanceLock()) { app.quit(); return; }
    if (profile.ownsProtocol) {
      if (process.defaultApp) app.setAsDefaultProtocolClient('cogseed', process.execPath, [app.getAppPath()]);
      else app.setAsDefaultProtocolClient('cogseed');
    }
    await app.whenReady();
    c = await AppContainer.boot();
    if (closing) return;
    removeIpc = registerRouter(c);
    removeProtocols = registerProtocols(session.defaultSession.protocol, c.user.paths, c.user.media);
    await c.ready();
    [...queued, ...process.argv].forEach(callback);
    queued.length = 0;
  })();
  app.on('before-quit', event => {
    event.preventDefault();
    if (closing) return;
    closing = true;
    const deadline = setTimeout(() => {
      log.error('Shutdown deadline exceeded');
      app.exit(1);
    }, 8000);
    void (async () => {
      const [startup] = await Promise.allSettled([boot]);
      const drain = removeIpc?.();
      try { await c?.dispose(drain); } finally { removeProtocols?.(); }
      clearTimeout(deadline);
      app.exit(startup.status === 'fulfilled' ? 0 : 1);
    })().catch(err => {
      clearTimeout(deadline);
      log.error('Shutdown failed', { err });
      app.exit(1);
    });
  });
  void boot.catch(err => {
    log.error('Startup failed', { err });
    app.quit();
  });
}
start();
