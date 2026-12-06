import { hasElectronBridge, ipcStream } from './bridge';
import { cogseedApi } from './client';
import { appendPreviewMessage } from './preview-thread';
import type { ThreadSubmission } from './thread-types';
import type { StreamHandle, ThreadPinReceipt } from './types';

type ToolStep = { id: string; actorId?: string; name: string; phase: string; isError?: boolean };
type ToolOutput = { type: 'tool.output'; id: string; actorId?: string; name: string; stream: 'stdout' | 'stderr'; text: string };
export type TurnDelta =
  | { kind: 'text' | 'thinking' | 'message'; text: string }
  | { kind: 'tool'; step: ToolStep };

type GroupEvent =
  | ToolOutput
  | { type: 'process'; data: { type: string; text?: string; event?: { stream: string; data: ToolStep } } }
  | { type: 'message'; turn_end?: boolean; msg: { text: string } }
  | { type: 'error'; text: string };

type SendEvent =
  | ToolOutput
  | { type: 'event'; event: { stream: 'group'; data: GroupEvent } | { stream: 'chat' } }
  | { type: 'accepted' }
  | { type: 'error'; text: string };

const stepId = ({ actorId, id }: Pick<ToolStep, 'actorId' | 'id'>) => actorId ? JSON.stringify([actorId, id]) : id;

export function dispatchThread(input: ThreadSubmission, pin: ThreadPinReceipt, receive: (delta: TurnDelta) => void): StreamHandle {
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
      const line = event.text.trimEnd().split(/[\r\n]/).at(-1);
      if (line) receive({ kind: 'tool', step: { id: stepId(event), name: event.name + ' · ' + event.stream + ' · ' + line.slice(-240), phase: 'output' } });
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
    return ipcStream<SendEvent>('conversations.sendStream', {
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
  return { cancel: stream.cancel, promise: Promise.all([sent, stream.promise]).then(() => {}) };
}
