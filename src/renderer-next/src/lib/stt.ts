import { useEffect, useRef, useState } from 'react';
import workletUrl from './pcm-worklet.js?worker&url';
import { speech } from '@/api/speech';
import type { StreamHandle } from '@/api/types';

type VoiceState = 'idle' | 'starting' | 'recording' | 'stopping';
interface Recording {
  receive: (text: string) => void;
  media?: MediaStream;
  audio?: AudioContext;
  node?: AudioWorkletNode;
  id?: string;
  results?: StreamHandle;
  pushes: Promise<void>;
  flushed?: () => void;
}

export function useStt() {
  const [state, setState] = useState<VoiceState>('idle');
  const [error, setError] = useState('');
  const active = useRef<Recording | null>(null);
  const take = useRef(0);
  const mounted = useRef(true);

  function release(r: Recording) {
    r.media?.getTracks().forEach(track => track.stop());
    r.media = undefined;
    r.node?.disconnect();
    r.node?.port.close();
    r.node = undefined;
    if (r.audio && r.audio.state !== 'closed') void r.audio.close();
    r.audio = undefined;
    r.flushed?.();
    r.flushed = undefined;
  }

  function cancel() {
    const r = active.current;
    if (!r) return;
    active.current = null;
    release(r);
    r.results?.cancel();
    if (r.id) {
      const cancelledTake = take.current;
      void speech.cancel(r.id).catch(e => {
        if (mounted.current && take.current === cancelledTake) setError(e.message);
      });
    }
    if (mounted.current) setState('idle');
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancel();
    };
  }, []);

  function fail(r: Recording, cause: Error) {
    if (active.current !== r) return;
    setError(cause.message);
    cancel();
  }

  async function start(receive: (text: string) => void) {
    if (active.current) return;
    take.current++;
    const r: Recording = { receive, pushes: Promise.resolve() };
    active.current = r;
    setError('');
    setState('starting');
    try {
      const media = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
      if (active.current !== r) { media.getTracks().forEach(track => track.stop()); return; }
      r.media = media;
      const audio = new AudioContext({ sampleRate: 16000 });
      r.audio = audio;
      await audio.audioWorklet.addModule(workletUrl);
      if (active.current !== r) return;
      const { sessionId } = await speech.start();
      if (active.current !== r) { await speech.cancel(sessionId); return; }
      r.id = sessionId;
      r.results = speech.results(sessionId, text => { if (active.current === r) receive(text); });
      void r.results.promise.catch(e => fail(r, e));
      const node = new AudioWorkletNode(audio, 'mono-pcm', { channelCount: 1, channelCountMode: 'explicit' });
      r.node = node;
      node.port.onmessage = ({ data }: MessageEvent<ArrayBuffer | null>) => {
        if (active.current !== r) return;
        if (data === null) { r.flushed?.(); return; }
        const chunk = btoa(String.fromCharCode(...new Uint8Array(data)));
        r.pushes = r.pushes.then(async () => {
          if (active.current === r) await speech.push(sessionId, chunk);
        }).catch(e => fail(r, e));
      };
      audio.createMediaStreamSource(media).connect(node).connect(audio.destination);
      node.onprocessorerror = () => fail(r, new Error('Audio processor stopped'));
      media.getAudioTracks()[0]!.onended = () => { if (active.current === r) cancel(); };
      await audio.resume();
      if (active.current === r) setState('recording');
    } catch (cause) { fail(r, cause as Error); }
  }

  async function stop() {
    const r = active.current;
    if (!r?.node || !r.id) return;
    setState('stopping');
    try {
      await new Promise<void>(resolve => { r.flushed = resolve; r.node!.port.postMessage('flush'); });
      if (active.current !== r) return;
      release(r);
      await r.pushes;
      if (active.current !== r) return;
      const { text } = await speech.stop(r.id);
      if (active.current !== r) return;
      active.current = null;
      r.results?.cancel();
      r.receive(text);
      setState('idle');
    } catch (cause) { fail(r, cause as Error); }
  }

  return { state, error, available: speech.available(), start, stop, cancel };
}
