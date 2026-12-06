import { hasElectronBridge, ipcInvoke, ipcStream } from './bridge';

type SpeechEvent = { type: 'error'; text: string } |
  { type: 'event'; event: { partial: string } | { final: string } };

export const speech = {
  available: () => hasElectronBridge() && !!navigator.mediaDevices?.getUserMedia,
  start: () => ipcInvoke<{ sessionId: string }>('stt.start'),
  push: (sessionId: string, chunk: string) => ipcInvoke('stt.pushAudio', { sessionId, chunk }),
  stop: (sessionId: string) => ipcInvoke<{ text: string }>('stt.stop', { sessionId }),
  cancel: (sessionId: string) => ipcInvoke('stt.cancel', { sessionId }),
  results: (sessionId: string, receive: (text: string) => void) => ipcStream<SpeechEvent>('stt.results', { sessionId }, ev => {
    if (ev.type === 'error') throw new Error(ev.text);
    receive('final' in ev.event ? ev.event.final : ev.event.partial);
  }),
};
