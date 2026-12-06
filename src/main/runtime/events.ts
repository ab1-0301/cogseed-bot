import type { AssistantMessage } from '@earendil-works/pi-ai';

export type TurnMessage = { id: string; content: string };
export type TerminalEvent = { type: 'turn.completed' } | { type: 'turn.aborted' } | { type: 'turn.failed'; error: string; code?: string };
export type RunEvent =
  | { type: 'text.delta' | 'thinking.delta'; text: string }
  | { type: 'tool.start'; id: string; actorId?: string; name: string }
  | { type: 'tool.output'; id: string; actorId?: string; name: string; stream: 'stdout' | 'stderr'; text: string }
  | { type: 'tool.result'; id: string; actorId?: string; name: string; text: string; isError: boolean }
  | { type: 'message.final'; text: string; thinking?: string; usage?: AssistantMessage['usage'] }
  | TerminalEvent
  | ({ type: 'turn.steered' } & TurnMessage)
  | { type: 'turn.unconsumed'; steering: TurnMessage[]; followUps: TurnMessage[] }
  | { type: 'approval.requested'; actorId?: string; requestId: string }
  | { type: 'dashboard.changed'; revision: number };
export type Emit = (event: RunEvent) => void;
export function isTerminal(event: RunEvent): event is TerminalEvent {
  return event.type === 'turn.completed' || event.type === 'turn.aborted' || event.type === 'turn.failed';
}
