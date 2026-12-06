export class Semaphore {
  private readonly waiting = new Set<() => void>();
  constructor(private free: number) { }
  acquire(signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const abort = () => {
        this.waiting.delete(take);
        reject(signal.reason);
      };
      const take = () => {
        this.waiting.delete(take);
        signal.removeEventListener('abort', abort);
        this.free--;
        resolve(() => {
          this.free++;
          this.waiting.values().next().value?.();
        });
      };
      if (this.free) take();
      else {
        this.waiting.add(take);
        signal.addEventListener('abort', abort, { once: true });
      }
    });
  }
}
