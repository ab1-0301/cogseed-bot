import type { StreamEvent } from '../../shared/ipc-contract';
import type { UserContext } from '../app/container';
import type { RunEvent } from '../runtime/events';
import { ok, type Routes, type Streams } from './types';

function group(event: RunEvent): StreamEvent<'groupChat.events'> | undefined {
  switch (event.type) {
    case 'tool.output': return event;
    case 'text.delta': case 'thinking.delta': return { type: 'process', data: { type: event.type === 'text.delta' ? 'delta' : 'progress', text: event.text } };
    case 'message.final': return { type: 'message', turn_end: true, msg: { text: event.text } };
    case 'turn.failed': return { type: 'error', text: event.error };
    case 'tool.start': case 'tool.result': return {
      type: 'process', data: {
        type: 'tool', event: {
          stream: 'tool', data: {
            id: event.id, ...(event.actorId && { actorId: event.actorId }), name: event.name, phase: event.type === 'tool.start' ? 'start' : 'end', ...(event.type === 'tool.result' && { isError: event.isError })
          }
        }
      }
    };
  }
}
export function chatRoutes({ turns, threads }: UserContext) {
  return {
    'groupChat.send': (input, signal) => ({ ...ok, run_id: turns.send(input, { signal, replayEvents: true }).id }), 'groupChat.abort': ({ cid }) => {
      turns.abort(cid);
      return ok;
    },
    'conversations.steer': ({ cid, content }) => turns.steer(cid, content),
    'conversations.followUp': ({ cid, content }) => turns.followUp(cid, content),
    'conversations.branches': ({ cid }) => threads.branches(cid),
    'conversations.checkout': ({ cid, messageId }) => turns.checkout(cid, messageId),
    'conversations.compact': ({ cid }) => turns.compact(cid),
  } satisfies Partial<Routes>;
}
export function chatStreams({ turns }: UserContext) {
  return {
    'groupChat.events': async function*(p, signal) {
      for await (const update of turns.watch(p.cid, p.untilIdle ?? false, signal)) {
        const data = group(update.event);
        if (data) yield data;
      }
    },
    'conversations.sendStream': async function*(p, signal, lifetime) {
      for await (const event of turns.stream(p, signal, lifetime)) {
        if (event.type === 'accepted' || event.type === 'tool.output') yield event;
        else {
          const data = group(event);
          if (data) yield { type: 'event', event: { stream: 'group', data } };
        }
      }
    },
    'cogseed.dashboard.watch': async function*(_, signal) {
      for await (const revision of turns.dashboard.watch(signal)) yield { type: 'change', revision };
    },
  } satisfies Partial<Streams>;
}
