import type { UserContext } from '../app/container';
import { ok, type Routes, type Streams } from './types';
export function speechRoutes({ stt }: UserContext) {
  return {
    'stt.start': () => stt.start(), 'stt.pushAudio': p => {
      stt.push(p.sessionId, p.chunk);
      return ok;
    }, 'stt.stop': p => stt.stop(p.sessionId),
    'stt.cancel': p => {
      stt.cancel(p.sessionId);
      return ok;
    }
  } satisfies Partial<Routes>;
}
export function speechStreams({ stt }: UserContext) {
  return { 'stt.results': (p, signal) => stt.results(p.sessionId, signal) } satisfies Partial<Streams>;
}
