import { hasElectronBridge, ipcStream } from './bridge';
import { cogseedApi } from './client';
import { appendPreviewMessage } from './preview-thread';
import type { ThreadSubmission } from './thread-types';
import type { StreamHandle, ThreadPinReceipt } from './types';
import type { StreamEvent } from '../../../shared/ipc-contract';

type GroupEvent = StreamEvent<'groupChat.events'>;
type ToolStep = NonNullable<Extract<GroupEvent, { type: 'process' }>['data']['event']>['data'];
export type TurnDelta =
  | { kind: 'text' | 'thinking' | 'message'; text: string }
  | { kind: 'tool'; step: ToolStep }
  | { kind: 'tool-output'; id: string; name: string; stream: 'stdout' | 'stderr'; text: string };

const stepId = ({ actorId, id }: Pick<ToolStep, 'actorId' | 'id'>) => actorId ? JSON.stringify([actorId, id]) : id;

// The group event stream spans queued follow-ups. The configured send stream ends with its own run.
export interface TurnHandle extends StreamHandle {
  untilIdle?: StreamHandle;
}

export function dispatchThread(input: ThreadSubmission, pin: ThreadPinReceipt, receive: (delta: TurnDelta) => void): TurnHandle {
  if (!hasElectronBridge()) {
    let cancelled = false;
    const reply = `已收到：${input.content}`;
    const promise = (async () => {
      for (const chunk of reply.match(/.{1,14}/gs) ?? []) {
        await new Promise(resolve => setTimeout(resolve, 22));
        if (cancelled) return;
        receive({ kind: 'text', text: chunk });
      }
      appendPreviewMessage({ ...input, content: reply }, crypto.randomUUID(), true);
    })();
    return { promise, cancel: () => { cancelled = true; } };
  }

  function onGroup(event: GroupEvent) {
    if (event.type === 'error') throw new Error(event.text);
    if (event.type === 'tool.output') {
      receive({ kind: 'tool-output', id: stepId(event), name: event.name, stream: event.stream, text: event.text });
      return;
    }
    if (event.type === 'message' && event.turn_end) receive({ kind: 'message', text: event.msg.text });
    if (event.type !== 'process') return;
    const { type, text, event: detail } = event.data;
    if (type === 'delta' && text) receive({ kind: 'text', text });
    if (type === 'progress' && text) receive({ kind: 'thinking', text });
    if (detail?.stream === 'tool') receive({ kind: 'tool', step: { ...detail.data, id: stepId(detail.data) } });
  }

  // Only the streaming group-chat entry accepts and revalidates execution_config.
  if (input.executionConfig) {
    return ipcStream<StreamEvent<'conversations.sendStream'>>('conversations.sendStream', {
      cid: pin.cid, content: input.content, attachments: pin.attachments,
      submit_request_id: pin.requestId, recipient_agent_id: input.botId, recipient_origin: 'user_selection',
      personal_bot_thread_request_id: pin.requestId, execution_config: input.executionConfig,
    }, event => {
      if (event.type === 'error') throw new Error(event.text);
      if (event.type === 'tool.output') onGroup(event);
      if (event.type === 'event' && event.event.stream === 'group') onGroup(event.event.data);
    });
  }
  const stream = ipcStream<GroupEvent>('groupChat.events', { cid: pin.cid, untilIdle: true }, onGroup);
  const sent = cogseedApi.sendGroupChat({ cid: pin.cid, content: input.content, attachments: pin.attachments,
    submitRequestId: pin.requestId, recipientAgentId: input.botId });
  return { untilIdle: stream, cancel: stream.cancel, promise: Promise.all([sent, stream.promise]).then(() => {}) };
}
