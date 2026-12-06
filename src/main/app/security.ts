import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { WebContents, WebPreferences } from 'electron';
import { assertSafeExternalHttpUrl } from '../infra/http';
import { AppError } from '../infra/errors';

export function rendererOrigins(appRoot: string, development: boolean, devUrl?: string) {
  const files = ['dist/renderer/index.html'].map(file => pathToFileURL(path.join(appRoot, file)).href);
  let dev: URL | undefined;
  if (development && devUrl) {
    dev = new URL(devUrl);
    if (dev.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(dev.hostname) || dev.username || dev.password) {
      throw new AppError('E_DEV_ORIGIN', 'Renderer development server must use loopback HTTP');
    }
  }
  return { files, dev };
}

type Origins = ReturnType<typeof rendererOrigins>;

export function allowInAppNavigation(rawUrl: string, allowed: Origins): boolean {
  const url = URL.parse(rawUrl);
  if (!url || url.username || url.password) return false;
  if (allowed.dev && url.protocol === 'http:' && url.origin === allowed.dev.origin) return true;
  url.hash = '';
  url.search = '';
  return allowed.files.includes(url.href);
}

export function isTrustedIpcSender(sender: Pick<WebContents, 'getURL'>, allowedOrigins: Origins): boolean {
  return allowInAppNavigation(sender.getURL(), allowedOrigins);
}

export function hardenedWebPreferences(preload?: string): WebPreferences {
  return {
    ...(preload && { preload }), sandbox: true, contextIsolation: true, nodeIntegration: false,
    nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false, webSecurity: true,
    webviewTag: false, allowRunningInsecureContent: false, navigateOnDragDrop: false,
  };
}

export function guardNavigation(contents: WebContents, allowed: Origins, openExternal: (url: string) => void) {
  const external = (raw: string) => {
    const url = URL.parse(raw);
    if (url?.protocol === 'https:' && !url.username && !url.password) openExternal(assertSafeExternalHttpUrl(raw).href);
  };
  contents.setWindowOpenHandler(({ url }) => {
    external(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', event => {
    if (allowInAppNavigation(event.url, allowed)) return;
    event.preventDefault();
    external(event.url);
  });
  contents.on('will-redirect', event => {
    if (event.isMainFrame && !allowInAppNavigation(event.url, allowed)) event.preventDefault();
  });
  contents.on('will-attach-webview', event => event.preventDefault());
}
