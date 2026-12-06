import type { Api, Model, Tool } from '@earendil-works/pi-ai';
import type { HistoryMessage } from './context';
import type { RunEvent, TurnMessage } from './events';
import type { TurnInput } from './kernel';
import type { ModelCall } from './hooks';

export interface KernelStart {
  initialSteers?: TurnMessage[];
  observeModel?: boolean;
  prompt: string; messages: HistoryMessage[]; config: TurnInput['config']; ctx: Omit<TurnInput['ctx'], 'ask' | 'signal' | 'onOutput'>;
  model: Model<Api>; tools: { tool: Tool; readOnly: boolean }[];
}
export type Operation = { kind: 'keys' } | { kind: 'token'; id: string } | { kind: 'success'; id: string } | { kind: 'cooldown'; id: string; retryAfterMs: number }
  | { kind: 'tool'; toolCallId: string; name: string; input: unknown } | { kind: 'step'; message: HistoryMessage } | { kind: 'beforeModel'; call: ModelCall }
  | { kind: 'compact'; anchorMessageId: string; summary: string; tokenEstimate: number };
export type WorkerFrame = { type: 'event'; event: RunEvent } | { type: 'request'; id: number; op: Operation }
  | { type: 'complete'; text: string } | { type: 'error'; message: string; code: string; retryable: boolean; details?: Readonly<Record<string, unknown>> };
export type HostFrame = { id: number; ok: true; value: unknown }
  | { id: number; ok: false; message: string; code: string; retryable: boolean; details?: Readonly<Record<string, unknown>> }
  | { type: 'abort' } | ({ type: 'steer' } & TurnMessage);
