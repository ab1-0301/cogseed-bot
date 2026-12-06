import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import {
  hasChannel, invokeChannels, isFileChannel, pushChannels, streamChannels,
  type InvokeInput, type InvokeOutput, type InvokeChannel, type WireReply,
} from '../shared/ipc-contract';

type Payload = Record<string, unknown>;
type Receive = (event: Payload) => void;

function unwrap<T>(reply: WireReply<T>): T {
  if (reply.ok) return reply.value;
  throw Object.assign(new Error(reply.error.message), reply.error);
}

function call<C extends InvokeChannel>(channel: C, payload: InvokeInput<C>): Promise<InvokeOutput<C>> {
  return ipcRenderer.invoke(isFileChannel(channel) ? 'cogseed.files' : 'cogseed.invoke', { channel, payload }).then(unwrap<InvokeOutput<C>>);
}

function invoke<T>(channel: string, payload: Payload = {}): Promise<T> {
  if (!hasChannel(invokeChannels, channel) || isFileChannel(channel)) throw new Error('Unavailable IPC channel');
  return ipcRenderer.invoke('cogseed.invoke', { channel, payload }).then(unwrap<T>);
}

function stream(channel: string, payload: Payload, receive: Receive) {
  if (!hasChannel(streamChannels, channel)) throw new Error('Unavailable stream channel');
  const requestId = crypto.randomUUID();
  const topic = `stream:${requestId}`;
  const abort = new AbortController();
  let end!: () => void;
  const delivered = new Promise<void>(resolve => { end = resolve; });
  const listener = (_event: IpcRendererEvent, value?: Payload) => {
    if (value === undefined) return end();
    try { receive(value); }
    catch (err) { abort.abort(err); }
  };
  ipcRenderer.on(topic, listener);
  const promise = new Promise<void>((resolve, reject) => {
    abort.signal.addEventListener('abort', () => {
      ipcRenderer.send('cogseed.streamCancel', requestId);
      reject(abort.signal.reason);
    }, { once: true });
    ipcRenderer.invoke('cogseed.stream', { requestId, channel, payload }).then(unwrap).then(() => delivered).then(resolve, reject);
  });
  let active = true;
  return {
    promise: promise.finally(() => { active = false; ipcRenderer.off(topic, listener); }),
    cancel: () => { if (active) abort.abort(); }
  };
}

function onPushEvent(channel: string, receive: Receive) {
  if (!hasChannel(pushChannels, channel)) throw new Error('Unavailable push channel');
  const listener = (_event: IpcRendererEvent, value: Payload) => receive(value);
  ipcRenderer.on(channel, listener);
  return () => { ipcRenderer.off(channel, listener); };
}

function localEntries(files: File[], limit: number) {
  if (files.length > limit) throw new Error('Too many files');
  return Array.from(files, file => ({ path: webUtils.getPathForFile(file), name: file.name, size: file.size })).filter(entry => entry.path);
}

function importLocalFiles(scope: 'contexts' | 'project', files: File[], opts?: { projectId?: string; targetDir?: string }) {
  return ipcRenderer.invoke('cogseed.importLocalFiles', {
    channel: 'library.import', payload: {
      scope, projectId: opts?.projectId, targetDir: opts?.targetDir, entries: localEntries(files, 200),
    }
  }).then(unwrap<InvokeOutput<'library.import'>>);
}

function importDroppedAttachments(cid: string, files: File[], binding?: InvokeInput<'personal_bot.thread_draft_create'> & { draftCid: string; bindingToken: string }) {
  const entries = localEntries(files, 50);
  if (!entries.length) return Promise.resolve({ ok: false as const, error: 'no local paths' });
  return binding ? call('personal_bot.thread_draft_import', { ...binding, entries: entries.map(({ path, name }) => ({ sourcePath: path, name })) })
    : call('conversations.attachments.importDropped', { cid, entries });
}

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('__cogseedI18nBoot', unwrap(ipcRenderer.sendSync('cogseed:bootI18n')));
  contextBridge.exposeInMainWorld('__cogseedIpcBoot', { version: 2 });
  contextBridge.exposeInMainWorld('cogseed', {
    ping: () => call('system.ping', {}), env: () => call('system.env', {}),
    relaunch: async () => { await call('system.relaunch', {}); },
    reportUserActivity: () => ipcRenderer.send('cogseed.userActivity'),
    getLanguage: () => call('config.getLanguage', {}), setLanguage: (language: string) => invoke('config.setLanguage', { language }),
    getUiLanguage: () => call('config.getUiLanguage', {}), setUiLanguage: (uiLanguage: string) => invoke('config.setUiLanguage', { uiLanguage }),
    getLocales: () => call('config.getLocales', {}), log: (record: Payload) => invoke('log.record', record),
    invoke, stream, onPushEvent, importLocalFiles, importDroppedAttachments,
  });
}
