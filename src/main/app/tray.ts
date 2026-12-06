import { app, Menu, nativeImage, Tray } from 'electron';
import { join } from 'node:path';
import type { Settings } from '../domains/settings';

export class AppTray {
  private show: (() => void) | undefined;
  private tray: Tray | undefined;
  constructor(private readonly settings: Settings) { }
  attach(root: string, show: () => void, labels: { show: string; quit: string }) {
    const image = nativeImage.createFromPath(join(root, 'src/resources/icons/icon.png')).resize({ width: 18, height: 18 });
    if (image.isEmpty()) return;
    if (process.platform === 'darwin') image.setTemplateImage(true);
    this.tray = new Tray(image);
    this.show = show;
    this.tray.setToolTip(app.getName());
    this.menu(labels);
    this.tray.on('click', show);
  }
  menu(labels: { show: string; quit: string }) {
    this.tray?.setContextMenu(Menu.buildFromTemplate([{ label: labels.show, click: () => this.show?.() }, { type: 'separator' }, { label: labels.quit, click: () => app.quit() }]));
  }
  background() {
    const closeToTrayEnabled = !!this.tray && this.settings.closeToTray;
    return { trayAvailable: !!this.tray, closeToTrayEnabled, scheduling: process.platform === 'darwin' || closeToTrayEnabled,
      ...(!this.tray ? { code: 'tray_unavailable' } : {}) };
  }
  dispose() {
    this.tray?.destroy();
    this.tray = undefined;
  }
}
