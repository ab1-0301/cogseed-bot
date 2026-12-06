import { AppError } from './errors';
import type { pushChannels, PushEvent } from '../../shared/ipc-contract';

export type Push = <C extends keyof typeof pushChannels>(channel: C, payload: PushEvent<C>) => void;

// Producers deliver directly to waiting consumers. A stalled subscriber is disconnected at the bound.
export class EventBus<T> {
  private readonly listeners = new Set<(value: T) => void>();

  emit(value: T) { for (const listener of this.listeners) listener(value); }

  async *watch(signal: AbortSignal): AsyncGenerator<T> {
    signal.throwIfAborted();
    const queue: T[] = [];
    let resume: (() => void) | undefined;
    let overflow = false;
    const wake = () => resume?.();
    const listener = (value: T) => {
      if (queue.length >= 128) overflow = true;
      else queue.push(value);
      wake();
    };
    this.listeners.add(listener);
    signal.addEventListener('abort', wake, { once: true });
    try {
      while (!signal.aborted) {
        if (overflow) throw new AppError('E_STREAM_BACKPRESSURE', 'Stream consumer fell behind');
        if (!queue.length) await new Promise<void>(resolve => { resume = resolve; });
        else yield queue.shift()!;
      }
    } finally {
      signal.removeEventListener('abort', wake);
      this.listeners.delete(listener);
    }
  }
}

// Unlike Promise.race with a permanent event listener, each completed operation releases its waiter.
export function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
