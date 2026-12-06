import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';

type Bridge = {
  stream(channel: string, payload: object, listener: (event: unknown) => void): { promise: Promise<void>; cancel(): void };
};

it('delivers the final event even when Electron settles invoke before the stream topic arrives', async () => {
  const bus = new EventEmitter(), exposed = new Map<string, unknown>();
  let id = '', cancelled: string | undefined;
  const ipcRenderer = Object.assign(bus, {
    invoke: async (_name: string, input: { requestId: string }) => {
      id = input.requestId;
      return { ok: true, value: undefined };
    },
    send: (name: string, requestId: string) => { if (name === 'cogseed.streamCancel') cancelled = requestId; },
    sendSync: () => ({ ok: true, value: {} }),
  });
  const mainFrame = Object.getOwnPropertyDescriptor(process, 'isMainFrame');
  Object.defineProperty(process, 'isMainFrame', { configurable: true, value: true });
  vi.doMock('electron', () => ({ ipcRenderer, contextBridge: { exposeInMainWorld: (name: string, value: unknown) => exposed.set(name, value) } }));
  try {
    await import('../../src/main/preload');
    const c = exposed.get('cogseed') as Bridge, received: unknown[] = [];
    const stream = c.stream('groupChat.events', { cid: 'thread' }, event => received.push(event));
    const topic = 'stream:' + id, final = { type: 'message', turn_end: true, msg: { text: 'final' } };
    let settled = false;
    const outcome = stream.promise.then(() => { settled = true; });
    await setImmediate();
    expect(settled).toBe(false);
    bus.emit(topic, {}, final);
    bus.emit(topic, {});
    await outcome;
    expect(received).toEqual([final]);
    expect(bus.listenerCount(topic)).toBe(0);

    const pending = c.stream('cogseed.dashboard.watch', {}, () => {});
    pending.cancel();
    await expect(pending.promise).rejects.toMatchObject({ name: 'AbortError' });
    expect(cancelled).toBe(id);
    expect(bus.listenerCount('stream:' + id)).toBe(0);
  } finally {
    vi.doUnmock('electron');
    if (mainFrame) Object.defineProperty(process, 'isMainFrame', mainFrame);
    else Reflect.deleteProperty(process, 'isMainFrame');
  }
});
