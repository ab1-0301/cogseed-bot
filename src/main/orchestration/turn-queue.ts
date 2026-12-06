import { randomUUID } from 'node:crypto';
import type { Push } from '../infra/events';
import type { Run, RunStore } from '../runtime/run-store';
import type { RunEvent, TurnMessage } from '../runtime/events';
import type { KernelHost } from '../runtime/kernel-host';

export type TurnControl = {
  kind: string; phase: 'queued' | 'starting' | 'running' | 'finishing';
  pending: Map<string, TurnMessage>; buffer: TurnMessage[]; followUp?: TurnMessage;
};
type ControlEvent = Extract<RunEvent, { type: 'turn.steered' | 'turn.unconsumed' }>;

export class TurnQueue {
  private readonly followUps = new Map<string, TurnMessage[]>();
  constructor(private readonly runs: RunStore, private readonly push: Push,
    private readonly emit: (run: Run, event: ControlEvent) => void) {}
  private publish(run: Run, event: ControlEvent) {
    this.runs.event(run.id, event);
    this.push('conversations:turn-control', { ...event, cid: run.cid, runId: run.id });
    this.emit(run, event);
  }
  steer(run: Run, control: TurnControl, content: string, deliver?: KernelHost['steer']) {
    const id = randomUUID(), message = { id, content };
    if (deliver && !deliver(run.id, id, content)) return;
    if (!deliver) control.buffer.push(message);
    control.pending.set(id, message);
    return { mode: 'steered' as const, runId: run.id, messageId: id };
  }
  consumed(run: Run, control: TurnControl, event: Extract<RunEvent, { type: 'turn.steered' }>) {
    const message = control.pending.get(event.id);
    if (!message) return;
    this.runs.steer(run, message.id, message.content);
    control.pending.delete(event.id);
    this.push('conversations:updated', { cid: run.cid });
    this.publish(run, event);
  }
  enqueue(run: Run, content: string) {
    const id = randomUUID(), queue = this.followUps.get(run.id) ?? [];
    queue.push({ id, content });
    this.followUps.set(run.id, queue);
    return { mode: 'queued' as const, runId: run.id, id };
  }
  finish(run: Run, control: TurnControl, dispatch?: (item: TurnMessage) => string | undefined) {
    const queue = this.followUps.get(run.id) ?? [];
    this.followUps.delete(run.id);
    const [next, ...remaining] = queue;
    const successor = next && dispatch?.(next);
    if (successor && remaining.length) this.followUps.set(successor, remaining);
    const followUps = successor ? [] : [...(control.followUp ? [control.followUp] : []), ...queue];
    if (control.pending.size || followUps.length)
      this.publish(run, { type: 'turn.unconsumed', steering: [...control.pending.values()], followUps });
  }
}
