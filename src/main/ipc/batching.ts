import type { StreamChannel, StreamEvent } from '../../shared/ipc-contract';

type Event = StreamEvent<StreamChannel>;
type Group = StreamEvent<'groupChat.events'>;
function delta(event: Event) {
  const nested = event.type === 'event' && 'stream' in event.event && event.event.stream === 'group' ? event.event.data : undefined;
  const wrapped = nested !== undefined, group = nested ?? event;
  if (group.type !== 'process' || group.data.event || group.data.text === undefined || !['delta', 'progress'].includes(group.data.type)) return;
  return { wrapped, kind: group.data.type, text: group.data.text };
}
export class StreamBatch {
  private pending: ReturnType<typeof delta>;
  private timer: NodeJS.Timeout | undefined;
  constructor(private readonly send: (event: Event) => void) { }
  write(event: Event) {
    const next = delta(event);
    if (!next) {
      this.flush();
      this.send(event);
      return;
    }
    if (this.pending && (next.kind !== this.pending.kind || next.wrapped !== this.pending.wrapped || this.pending.text.length + next.text.length > 8192)) this.flush();
    if (this.pending) this.pending.text += next.text;
    else {
      this.pending = next;
      this.timer = setTimeout(() => this.flush(), 12);
    }
    if (this.pending.text.length >= 8192) this.flush();
  }
  flush() {
    const p = this.pending;
    this.clear();
    if (p) {
      const group: Group = { type: 'process', data: { type: p.kind, text: p.text } };
      this.send(p.wrapped ? { type: 'event', event: { stream: 'group', data: group } } : group);
    }
  }
  clear() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = undefined;
  }
}
