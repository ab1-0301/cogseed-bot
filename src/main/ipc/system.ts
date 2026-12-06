import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { walkFiles } from '../infra/files';
import { hasErrno } from '../infra/errors';
import { app } from 'electron';
import type { AppContainer } from '../app/container';
import { createLogger } from '../infra/logger';
import { ok, type Routes } from './types';
async function mainSourceStale() {
  if (app.isPackaged) return false;
  const root = app.getAppPath(), built = await stat(join(root, 'dist/main/index.js')).catch(err => { if (!hasErrno(err, 'ENOENT')) throw err; });
  if (!built) return true;
  for await (const { file } of walkFiles(join(root, 'src/main'), 10_000)) {
    if (file.endsWith('.ts') && (await stat(file)).mtimeMs > built.mtimeMs) return true;
  }
  return false;
}
export function systemRoutes(c: AppContainer) {
  const { settings, uid } = c.user, log = createLogger('renderer');
  return {
    'system.ping': () => ({ ok: true, pong: true, ts: Date.now() }),
    'system.env': async () => ({ mainSourceStale: await mainSourceStale(), isDev: !app.isPackaged, version: app.getVersion(), platform: process.platform }),
    'system.relaunch': () => {
      app.relaunch();
      setImmediate(() => app.quit());
      return ok;
    },
    'system.userActivity': () => {
      c.userActivity();
      return ok;
    },
    'user.init': () => ({ user_id: uid, ...Object.fromEntries(['name','email','avatar'].flatMap(key => {
      const value = settings.read<string>('user.' + key) ?? settings.get(key);
      return typeof value === 'string' ? [[key, value]] : [];
    })) }),
    'config.getLanguage': () => ({ language: settings.language() }),
    'config.setLanguage': ({ language }) => {
      settings.set('language', language);
      return { language };
    },
    'config.getUiLanguage': () => ({ language: settings.language(true), uiLanguage: settings.language(true) }),
    'config.setUiLanguage': ({ uiLanguage }) => {
      settings.set('uiLanguage', uiLanguage);
      c.refreshTray();
      return { ...ok, uiLanguage };
    },
    'config.getLocales': () => ({ tables: c.locales }),
    'settings.get': ({ key }) => ({ value: settings.get(key) }),
    'settings.set': ({ key, value }) => {
      settings.set(key, value);
      return ok;
    },
    'log.record': ({ level, module, message, data }) => {
      log[level](message, { module, data });
      return ok;
    },
  } satisfies Partial<Routes>;
}
