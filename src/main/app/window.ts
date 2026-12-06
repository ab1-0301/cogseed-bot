import { BrowserWindow, dialog, nativeTheme, screen, session, shell } from 'electron';
import { realpath } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import type { InvokeInput } from '../../shared/ipc-contract';
import type { Attachments } from '../domains/attachments';
import type { Artifacts } from '../domains/artifacts';
import type { Spaces } from '../domains/spaces';
import type { Conversations } from '../orchestration/conversations';
import { AppError } from '../infra/errors';
import { allowedPath } from '../infra/files';
import type { Settings } from '../domains/settings';
import { createLogger } from '../infra/logger';
import { allowInAppNavigation, guardNavigation, hardenedWebPreferences, isTrustedIpcSender, type rendererOrigins } from './security';
import { packagedSmoke, speechSmoke } from './package-smoke';

export async function openAuthorization(start: Promise<string>) {
  const authorizationUrl = await start;
  await shell.openExternal(authorizationUrl);
  return { authorizationUrl };
}

export class AppWindow {
  current: BrowserWindow | undefined;
  private quitting = false;
  private opening: Promise<void> | undefined;
  private readonly log = createLogger('window');
  private readonly speech = speechSmoke();
  constructor(private readonly root: string, readonly origins: ReturnType<typeof rendererOrigins>, private readonly local: Settings,
    private readonly closeToTray: () => boolean) { }
  get contents() { return this.current && !this.current.isDestroyed() ? this.current.webContents : undefined; }
  permissions() {
    const ses = session.defaultSession;
    ses.webRequest.onHeadersReceived((details, done) => {
      if (details.resourceType !== 'mainFrame' || !allowInAppNavigation(details.url, this.origins)) return done({});
      const dev = this.origins.dev?.origin === URL.parse(details.url)?.origin;
      const headers = Object.fromEntries(Object.entries(details.responseHeaders ?? {}).filter(([k]) => k.toLowerCase() !== 'content-security-policy'));
      headers['Content-Security-Policy'] = [`default-src 'self'; script-src 'self'${dev ? " 'unsafe-inline'" : ''}; style-src 'self'${dev ? " 'unsafe-inline'" : ''}; img-src 'self' data: blob:; connect-src 'self' https:${dev ? ' ws:' : ''}; object-src 'none'; base-uri 'none'; form-action 'none'`];
      done({ responseHeaders: headers });
    });
    ses.setPermissionRequestHandler((sender, permission, reply, details) => {
      const media = 'mediaTypes' in details ? details.mediaTypes : undefined;
      const allowed = sender === this.contents && isTrustedIpcSender(sender, this.origins) && details.isMainFrame && permission === 'media' &&
        media?.length === 1 && media[0] === 'audio';
      if (allowed && this.speech) this.speech.permissionRequestCount++;
      reply(allowed);
    });
    ses.setPermissionCheckHandler((sender, permission, origin, details) => {
      const allowed = sender !== null && sender === this.contents && isTrustedIpcSender(sender, this.origins) && details.isMainFrame &&
        permission === 'media' && details.mediaType === 'audio' && (origin === 'file://' || origin === 'file:///' || origin === this.origins.dev?.origin);
      if (allowed && this.speech) this.speech.permissionCheckCount++;
      return allowed;
    });
  }
  async show() {
    if (this.opening) return this.opening;
    if (this.current) {
      if (this.current.isMinimized()) this.current.restore();
      this.current.show();
      this.current.focus();
      return;
    }
    this.opening = this.open().finally(() => { this.opening = undefined; });
    return this.opening;
  }
  private async open() {
    const bounds = this.local.read<Electron.Rectangle>('window.bounds');
    const area = screen.getDisplayMatching(bounds ?? screen.getPrimaryDisplay().bounds).workArea;
    const width = Math.min(bounds?.width ?? 1280, area.width), height = Math.min(bounds?.height ?? 850, area.height);
    const win = new BrowserWindow({
      width, height, show: false, ...(bounds && {
        x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)),
        y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height))
      }), ...(process.platform === 'darwin' && {
        titleBarStyle: 'hiddenInset',
        trafficLightPosition: { x: 14, y: 15 },
        vibrancy: 'sidebar',
        visualEffectState: 'active',
      }),
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#0a0c0e' : '#f2f4f7',
      icon: join(this.root, 'src/resources/icons/icon.png'), webPreferences: hardenedWebPreferences(join(__dirname, 'preload.js'))
    });
    this.current = win;
    guardNavigation(win.webContents, this.origins, url => { void shell.openExternal(url).catch(err => this.log.warn('External navigation failed', { err })); });
    win.once('ready-to-show', () => win.show());
    win.on('close', event => {
      this.local.write('window.bounds', win.getNormalBounds());
      if (!this.quitting && this.closeToTray()) {
        event.preventDefault();
        win.hide();
      }
    });
    win.once('closed', () => { this.current = undefined; });
    if (this.origins.dev) await win.loadURL(this.origins.dev.href);
    else await win.loadFile(join(this.root, 'dist/renderer/index.html'));
    if (isTrustedIpcSender(win.webContents, this.origins)) await packagedSmoke(win.webContents, this.root, this.speech);
  }
  async pickDraft(attachments: Attachments, input: InvokeInput<'personal_bot.thread_draft_pick'>) {
    attachments.validate(input);
    const { filePaths } = await dialog.showOpenDialog({
      properties: [input.kind === 'file' ? 'openFile' : 'openDirectory', 'multiSelections'],
    });
    return attachments.import(input.draftCid, filePaths.map(path => ({ path, name: basename(path) })), input);
  }
  async openFile({ threads, spaces, artifacts, attachments }: {
    threads: Conversations; spaces: Spaces; artifacts: Artifacts; attachments: Attachments;
  }, { cid, path }: InvokeInput<'workspace.openFile'>) {
    const workspace = spaces.workspace(threads.get(cid).space_id);
    const file = await realpath(resolve(workspace, path));
    await allowedPath(file, [workspace, ...artifacts.entries(cid), ...attachments.files(cid).map(f => f.path)]);
    const url = await artifacts.urlForEntry(cid, file);
    if (url) return this.openArtifact(url);
    const error = await shell.openPath(file);
    if (error) throw new AppError('E_OPEN_FILE', error);
  }
  private async openArtifact(url: string) {
    const parent = this.current, origin = new URL(url);
    const preview = new BrowserWindow({ width: 1000, height: 750, show: false, ...(parent && { parent }), webPreferences: hardenedWebPreferences() });
    preview.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    preview.webContents.on('will-navigate', event => {
      let next: URL;
      try { next = new URL(event.url); } catch { event.preventDefault(); return; }
      if (next.protocol !== origin.protocol || next.host !== origin.host) event.preventDefault();
    });
    preview.webContents.on('will-attach-webview', event => event.preventDefault());
    preview.once('ready-to-show', () => preview.show());
    try { await preview.loadURL(url); } catch (err) {
      preview.destroy();
      throw err;
    }
  }
  dispose() {
    this.quitting = true;
    if (this.current) {
      this.local.write('window.bounds', this.current.getNormalBounds());
      this.current.destroy();
    }
    session.defaultSession.webRequest.onHeadersReceived(null);
    session.defaultSession.setPermissionRequestHandler(null);
    session.defaultSession.setPermissionCheckHandler(null);
  }
}
