import { app, type WebContents } from 'electron';
import { rename, writeFile } from 'node:fs/promises';
import type { InvokeChannel, InvokeInput, InvokeOutput, StreamEvent } from '../../shared/ipc-contract';

type SmokeBridge = {
  invoke<C extends InvokeChannel>(name: C, input: InvokeInput<C>): Promise<InvokeOutput<C>>;
  stream(name: 'stt.results', input: { sessionId: string }, receive: (event: StreamEvent<'stt.results'>) => void): { promise: Promise<void>; cancel(): void };
};

// This self-contained function runs in the loaded renderer using its ordinary preload API.
async function captureSpeech(api: SmokeBridge) {
  const metrics = { audioTrackLive: false, sampleCount: 0, nonZeroSampleCount: 0, rms: 0,
    pushAcknowledgements: 0, sessionCreated: false, stopAcknowledged: false, finalEventObserved: false,
    finalTextLength: 0, failureCount: 0, failureStage: 'get_user_media' };
  let media: MediaStream | undefined, audio: AudioContext | undefined, sessionId: string | undefined;
  let results: ReturnType<SmokeBridge['stream']> | undefined;
  try {
    media = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, sampleRate: 16000, echoCancellation: false, noiseSuppression: false } });
    metrics.audioTrackLive = media.getAudioTracks().some(track => track.readyState === 'live');
    metrics.failureStage = 'audio_capture';
    audio = new AudioContext({ sampleRate: 16000 });
    await audio.resume();
    const source = audio.createMediaStreamSource(media), processor = audio.createScriptProcessor(4096, 1, 1);
    const chunks: string[] = [];
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Audio capture timed out')), 15_000);
      processor.onaudioprocess = event => {
        const samples = event.inputBuffer.getChannelData(0).subarray(0, 89784 - metrics.sampleCount);
        const pcm = Int16Array.from(samples, sample => Math.max(-1, Math.min(1, sample)) * (sample < 0 ? 32768 : 32767));
        chunks.push(btoa(String.fromCharCode(...new Uint8Array(pcm.buffer))));
        for (const sample of samples) {
          if (sample) metrics.nonZeroSampleCount++;
          metrics.rms += sample * sample;
        }
        metrics.sampleCount += samples.length;
        if (metrics.sampleCount === 89784) {
          processor.onaudioprocess = null;
          clearTimeout(timer);
          resolve();
        }
      };
      source.connect(processor);
      processor.connect(audio!.destination);
    });
    metrics.rms = Math.sqrt(metrics.rms / metrics.sampleCount);
    metrics.failureStage = 'stt_start';
    ({ sessionId } = await api.invoke('stt.start', {}));
    metrics.sessionCreated = true;
    results = api.stream('stt.results', { sessionId }, frame => {
      if (frame.type === 'event' && 'final' in frame.event) {
        metrics.finalEventObserved = true;
        metrics.finalTextLength = frame.event.final.length;
      }
    });
    const finished = Promise.allSettled([results.promise]);
    metrics.failureStage = 'stt_push_audio';
    for (const chunk of chunks) {
      await api.invoke('stt.pushAudio', { sessionId, chunk });
      metrics.pushAcknowledgements++;
    }
    metrics.failureStage = 'stt_stop';
    await api.invoke('stt.stop', { sessionId });
    metrics.stopAcknowledged = true;
    metrics.failureStage = 'stt_result';
    const expiry = setTimeout(() => results?.cancel(), 15_000);
    try { if ((await finished)[0].status === 'rejected') throw new Error('Speech stream failed'); }
    finally { clearTimeout(expiry); }
    metrics.failureStage = 'complete';
  } catch { metrics.failureCount++; }
  finally {
    results?.cancel();
    if (sessionId && !metrics.stopAcknowledged) await api.invoke('stt.cancel', { sessionId }).catch(() => metrics.failureCount++);
    media?.getTracks().forEach(track => track.stop());
    await audio?.close().catch(() => metrics.failureCount++);
  }
  return metrics;
}

export function speechSmoke() {
  return app.isPackaged && process.platform === 'win32' && process.env.COGSEED_PACKAGED_STT_SMOKE_FILE
    ? { file: process.env.COGSEED_PACKAGED_STT_SMOKE_FILE, permissionCheckCount: 0, permissionRequestCount: 0 } : undefined;
}

export async function packagedSmoke(contents: WebContents, root: string, speech: ReturnType<typeof speechSmoke>) {
  const file = speech?.file ?? process.env.COGSEED_PACKAGED_LAUNCH_SMOKE_FILE;
  if (!app.isPackaged || !file) return;
  const ping = await contents.executeJavaScript('window.cogseed.ping()');
  const marker = speech ? { ...await contents.executeJavaScript('(' + captureSpeech.toString() + ')(window.cogseed)', true),
    schemaErrorCode: 0, appIsPackaged: true, permissionRequestCount: speech.permissionRequestCount, permissionCheckCount: speech.permissionCheckCount }
    : { status: 'ready', appIsPackaged: true, appAsar: root.endsWith('app.asar'), preloadLoaded: ping?.ok === true,
      rendererLoaded: true, ipcPing: ping?.pong === true ? 'pong' : null };
  await writeFile(file + '.tmp', JSON.stringify(marker));
  await rename(file + '.tmp', file);
}
