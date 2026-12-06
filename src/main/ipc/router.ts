import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { z } from 'zod';
import {
  hasChannel, invokeChannels, streamChannels, isFileChannel, type InvokeChannel, type InvokeInput,
  type StreamChannel, type StreamInput
} from '../../shared/ipc-contract';
import type { AppContainer } from '../app/container';
import { isTrustedIpcSender } from '../app/security';
import { AppError, toErrorEnvelope } from '../infra/errors';
import { createLogger } from '../infra/logger';
import type { Routes, Streams } from './types';
import { systemRoutes } from './system';
import { botRoutes } from './bots';
import { threadRoutes } from './thread';
import { chatRoutes, chatStreams } from './chat';
import { routineRoutes } from './routines';
import { capabilityRoutes } from './capabilities';
import { knowledgeRoutes } from './knowledge';
import { libraryRoutes } from './library';
import { connectorRoutes } from './connectors';
import { approvalRoutes } from './approvals';
import { speechRoutes, speechStreams } from './stt';
import { updateRoutes } from './updates';
import { StreamBatch } from './batching';

const envelope = z.strictObject({ channel: z.string(), payload: z.record(z.unknown()) });
const streamEnvelope = envelope.extend({ requestId: z.string().uuid() });
type Owner = { lifetime: AbortController; active: Map<string, AbortController>; detach: () => void };
function failure(err: unknown) {
  return toErrorEnvelope(err instanceof z.ZodError ? new AppError('E_IPC_REQUEST', 'Invalid IPC payload', false,
    { fields: err.issues.map(issue => issue.path.join('.')) }) : err);
}
export function registerRouter(c: AppContainer) {
  const u = c.user, owners = new Map<WebContents, Owner>(), inflight = new Set<Promise<unknown>>();
  const routes: Routes = {
    ...systemRoutes(c), ...botRoutes(u), ...threadRoutes(c), ...chatRoutes(u), ...routineRoutes(c), ...capabilityRoutes(u),
    ...knowledgeRoutes(u), ...libraryRoutes(u), ...connectorRoutes(u), ...approvalRoutes(u), ...speechRoutes(u), ...updateRoutes(u)
  };
  const streams: Streams = { ...chatStreams(u), ...speechStreams(u) };
  function authorize(e: IpcMainInvokeEvent | IpcMainEvent) {
    if (e.sender !== c.window.contents || e.senderFrame !== e.sender.mainFrame || !isTrustedIpcSender(e.sender, c.window.origins))
      throw new AppError('E_IPC_SENDER', 'Untrusted renderer frame');
  }
  function owner(sender: WebContents) {
    const existing = owners.get(sender);
    if (existing) return existing;
    const active = new Map<string, AbortController>(), lifetime = new AbortController();
    const detach = () => {
      owners.delete(sender);
      sender.off('destroyed', abort);
      sender.off('render-process-gone', abort);
      sender.off('did-start-navigation', navigation);
    };
    const abort = () => {
      lifetime.abort();
      for (const controller of active.values()) controller.abort();
      detach();
    };
    const navigation = (event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) => {
      if (event.isMainFrame && !event.isSameDocument) abort();
    };
    sender.once('destroyed', abort);
    sender.once('render-process-gone', abort);
    sender.on('did-start-navigation', navigation);
    const item = { active, lifetime, detach };
    owners.set(sender, item);
    return item;
  }
  function invoke<C extends InvokeChannel>(channel: C, payload: unknown, signal: AbortSignal) {
    return routes[channel](invokeChannels[channel].input.parse(payload) as InvokeInput<C>, signal);
  }
  function iterate<C extends StreamChannel>(channel: C, payload: unknown, signal: AbortSignal, lifetime: AbortSignal) {
    return streams[channel](streamChannels[channel].input.parse(payload) as StreamInput<C>, signal, lifetime);
  }
  function track<T>(work: Promise<T>) {
    inflight.add(work);
    return work.finally(() => inflight.delete(work));
  }
  const handler = (transport: 'invoke' | 'files' | 'import') => (event: IpcMainInvokeEvent, raw: unknown) => track((async () => {
    try {
      authorize(event);
      const { channel, payload } = envelope.parse(raw);
      if (!hasChannel(invokeChannels, channel) || (transport === 'invoke') === isFileChannel(channel) || (transport === 'import' && channel !== 'library.import'))
        throw new AppError('E_IPC_CHANNEL', 'Unavailable channel on this transport');
      return { ok: true, value: invokeChannels[channel].output.parse(await invoke(channel, payload, owner(event.sender).lifetime.signal)) };
    } catch (err) { return failure(err); }
  })());
  ipcMain.handle('cogseed.invoke', handler('invoke'));
  ipcMain.handle('cogseed.files', handler('files'));
  ipcMain.handle('cogseed.importLocalFiles', handler('import'));
  ipcMain.handle('cogseed.stream', (event, raw: unknown) => track((async () => {
    try {
      authorize(event);
      const { channel, payload, requestId } = streamEnvelope.parse(raw);
      if (!hasChannel(streamChannels, channel)) throw new AppError('E_IPC_CHANNEL', 'Unknown stream');
      const { sender } = event, scope = owner(sender);
      if (scope.active.has(requestId)) throw new AppError('E_STREAM_ID', 'Duplicate active stream ID');
      const controller = new AbortController();
      scope.active.set(requestId, controller);
      const topic = 'stream:' + requestId;
      const batch = new StreamBatch(ev => {
        if (!controller.signal.aborted && !sender.isDestroyed()) sender.send(topic, ev);
      });
      try {
        for await (const ev of iterate(channel, payload, controller.signal, scope.lifetime.signal)) {
          if (controller.signal.aborted) break;
          batch.write(ev);
        }
      } finally {
        scope.active.delete(requestId);
        batch.flush();
      }
      // send() and the invoke reply use different IPC paths. Mark the end on the same FIFO as the data.
      if (!sender.isDestroyed() && !scope.lifetime.signal.aborted) sender.send(topic);
      return { ok: true, value: undefined };
    } catch (err) { return failure(err); }
  })()));
  const cancel = (e: IpcMainEvent, id: unknown) => { if (e.sender === c.window.contents && isTrustedIpcSender(e.sender, c.window.origins) && e.senderFrame === e.sender.mainFrame && typeof id === 'string') owners.get(e.sender)?.active.get(id)?.abort(); };
  const activity = (e: IpcMainEvent) => {
    try {
      authorize(e);
      c.userActivity();
    } catch (err) { createLogger('ipc').warn('Rejected user activity event', { err }); }
  };
  const boot = (e: IpcMainEvent) => {
    try {
      authorize(e);
      const lang = u.settings.language(true);
      e.returnValue = { ok: true, value: { lang, tables: { [lang]: c.locales[lang], en: c.locales.en } } };
    } catch (err) { e.returnValue = failure(err); }
  };
  ipcMain.on('cogseed:bootI18n', boot);
  ipcMain.on('cogseed.streamCancel', cancel);
  ipcMain.on('cogseed.userActivity', activity);
  return () => {
    for (const entry of owners.values()) {
      entry.lifetime.abort();
      for (const controller of entry.active.values()) controller.abort();
      entry.detach();
    }
    ipcMain.off('cogseed:bootI18n', boot);
    ipcMain.off('cogseed.streamCancel', cancel);
    ipcMain.off('cogseed.userActivity', activity);
    for (const name of ['cogseed.invoke', 'cogseed.files', 'cogseed.importLocalFiles', 'cogseed.stream']) ipcMain.removeHandler(name);
    return Promise.allSettled(inflight);
  };
}
