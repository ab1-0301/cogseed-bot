import { shell } from 'electron';
import type { UserContext } from '../app/container';
import { ok, type Routes } from './types';
export function updateRoutes({ updater: u }: UserContext) {
  const action = async (work: Promise<void>) => {
    await work;
    return { ...ok, status: u.status() };
  };
  return {
    'updates.getState': () => u.state(), 'updates.autoStatus': () => ({ status: u.status() }), 'updates.check': p => action(u.check(p.manual)),
    'updates.download': () => action(u.startDownload()), 'updates.resumeDownload': () => action(u.startDownload(true)),
    'updates.pauseDownload': () => action(u.pause()), 'updates.install': () => action(u.install()), 'updates.open': () => action(u.reveal(file => shell.showItemInFolder(file))),
    'updates.autoInstall': () => action(u.install(true))
  } satisfies Partial<Routes>;
}
