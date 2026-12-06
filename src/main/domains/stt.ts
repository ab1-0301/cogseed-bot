import { randomUUID } from 'node:crypto';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import type { OnlineRecognizer, OnlineStream } from 'sherpa-onnx-node';
import type { StreamEvent } from '../../shared/ipc-contract';
import { EventBus } from '../infra/events';
import { AppError } from '../infra/errors';
import { required } from '../infra/records';

type Event = StreamEvent<'stt.results'>;
interface Session { stream?: OnlineStream; bus: EventBus<Event>; expires: number; completed: string; partial: string; final: boolean }
export class Stt {
  private readonly sessions = new Map<string, Session>();
  private loading: Promise<OnlineRecognizer> | undefined;
  private model: OnlineRecognizer | undefined;
  private readonly stopSignal = new AbortController();
  private readonly timer: NodeJS.Timeout;
  constructor(private readonly dir: string) {
    this.timer = setInterval(() => { for (const [id, s] of this.sessions) if (Date.now() >= s.expires) this.cancel(id); }, 15_000).unref();
  }
  private async load() {
    const transducer = {
      encoder: join(this.dir, 'encoder-epoch-99-avg-1.onnx'), decoder: join(this.dir, 'decoder-epoch-99-avg-1.onnx'),
      joiner: join(this.dir, 'joiner-epoch-99-avg-1.onnx')
    }, tokens = join(this.dir, 'tokens.txt');
    try { await Promise.all([...Object.values(transducer), tokens].map(p => access(p))); }
    catch (err) { throw new AppError('E_STT_MODEL_MISSING', 'Speech model files are unavailable', false, { cause: err instanceof Error ? err.message : String(err) }); }
    const { OnlineRecognizer } = await import('sherpa-onnx-node');
    this.stopSignal.signal.throwIfAborted();
    return new OnlineRecognizer({
      featConfig: { sampleRate: 16000, featureDim: 80 }, modelConfig: {
        transducer, tokens, numThreads: 2,
        provider: 'cpu', modelType: 'zipformer'
      }, decodingMethod: 'greedy_search', enableEndpoint: true
    });
  }
  async start() {
    if (!this.model) {
      this.loading ??= this.load().finally(() => { this.loading = undefined; });
      this.model = await this.loading;
    }
    this.stopSignal.signal.throwIfAborted();
    if (this.sessions.size >= 32) throw new AppError('E_STT_LIMIT', 'Too many speech sessions');
    const id = randomUUID();
    this.sessions.set(id, { stream: this.model.createStream(), bus: new EventBus(), expires: Date.now() + 120_000, completed: '', partial: '', final: false });
    return { sessionId: id };
  }
  private decode(s: Session) {
    const model = this.model!, stream = s.stream!;
    while (model.isReady(stream)) model.decode(stream);
    const text = model.getResult(stream).text;
    if (s.partial !== text) {
      s.partial = text;
      s.bus.emit({ type: 'event', event: { partial: s.completed + text } });
    }
    if (model.isEndpoint(stream)) {
      s.completed += text;
      s.partial = '';
      model.reset(stream);
    }
  }
  push(id: string, encoded: string) {
    const s = required(this.sessions.get(id), 'Speech session');
    if (s.final) throw new AppError('E_STT_CLOSED', 'Speech input is closed');
    const data = Buffer.from(encoded, 'base64');
    if (data.length % 2 || data.length > 65536) throw new AppError('E_STT_AUDIO', 'Invalid PCM16 audio frame');
    const samples = new Float32Array(data.length / 2);
    for (let i = 0; i < samples.length; i++) samples[i] = data.readInt16LE(i * 2) / 32768;
    s.stream!.acceptWaveform({ sampleRate: 16000, samples });
    s.expires = Date.now() + 120_000;
    this.decode(s);
  }
  stop(id: string) {
    const s = required(this.sessions.get(id), 'Speech session');
    if (!s.final) {
      s.stream!.acceptWaveform({ sampleRate: 16000, samples: new Float32Array(6400) });
      s.stream!.inputFinished();
      this.decode(s);
      s.completed += s.partial;
      s.partial = '';
      s.final = true;
      delete s.stream;
      s.expires = Date.now() + 30_000;
      s.bus.emit({ type: 'event', event: { final: s.completed } });
    }
    return { text: s.completed };
  }
  async *results(id: string, signal: AbortSignal) {
    const s = required(this.sessions.get(id), 'Speech session');
    if (s.final) {
      yield { type: 'event' as const, event: { final: s.completed } };
      return;
    }
    for await (const event of s.bus.watch(signal)) {
      yield event;
      if (event.type === 'error' || 'final' in event.event) return;
    }
  }
  cancel(id: string) {
    const s = this.sessions.get(id);
    if (s && !s.final) s.bus.emit({ type: 'error', text: 'Speech session closed' });
    this.sessions.delete(id);
  }
  dispose() {
    clearInterval(this.timer);
    this.stopSignal.abort();
    for (const id of this.sessions.keys()) this.cancel(id);
    this.model = undefined;
  }
}
