import type { ImageContent, UserMessage } from '@earendil-works/pi-ai';
import { summaryMessage, type HistoryMessage } from './context';

export type HistoryRow = {
  id: string; role: string; text: string; metadata: string | null; created_at: string | null;
};
type MessageMetadata = { runId?: string; steering?: boolean; modelText?: string; attachments?: { attachmentId?: string; path?: string }[] };
const emptyUsage = { input: 0, output: 0, totalTokens: 0, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

function replay(from: HistoryMessage[], through: number, sequence: HistoryMessage[]) {
  for (let i = 0; i < through; i++) {
    const m = from[i]!;
    if (m.role === 'user') {
      if (!m.messageId) sequence.push(m); // A model continuation, not a persisted steering message.
      continue;
    }
    if (m.role !== 'assistant' || m.stopReason === 'error' || m.stopReason === 'aborted') continue;
    const calls = m.content.filter(c => c.type === 'toolCall');
    if (!calls.length) {
      if (i + 1 < from.length) sequence.push(m); // The terminal reply comes from the conversation row.
      continue;
    }
    if (i + calls.length < through && calls.every((call, n) => {
      const result = from[i + 1 + n];
      return result?.role === 'toolResult' && result.toolCallId === call.id;
    })) {
      sequence.push(...from.slice(i, i + calls.length + 1));
      i += calls.length;
    }
  }
}

export async function projectHistory(rows: HistoryRow[], steps: (runId: string) => HistoryMessage[], summary?: string,
  loadImage?: (id: string) => Promise<ImageContent | undefined>) {
  const sequence: HistoryMessage[] = summary === undefined ? [] : [summaryMessage(summary)];
  const pendingSteps = new Map<string, HistoryMessage[]>();
  for (const row of rows) {
    const meta: MessageMetadata = JSON.parse(row.metadata ?? '{}');
    const timestamp = row.created_at ? Date.parse(row.created_at) : 0;
    if (row.role === 'assistant') {
      if (meta.runId) {
        const history = pendingSteps.get(meta.runId) ?? steps(meta.runId);
        replay(history, history.length, sequence);
        pendingSteps.delete(meta.runId);
      }
      sequence.push({ role: 'assistant', content: [{ type: 'text', text: row.text }], model: 'history', provider: 'history',
        api: 'openai-completions', timestamp, stopReason: 'stop', usage: emptyUsage, messageId: row.id });
      continue;
    }
    if (meta.steering && meta.runId) {
      const history = pendingSteps.get(meta.runId) ?? steps(meta.runId);
      const at = history.findIndex(message => message.role === 'user' && message.messageId === row.id);
      if (at < 0) continue; // Returned to the caller before the model consumed it.
      replay(history, at, sequence);
      pendingSteps.set(meta.runId, history.slice(at + 1));
    }
    let content: UserMessage['content'] = meta.modelText ?? row.text;
    if (loadImage && Array.isArray(meta.attachments)) {
      const images = await Promise.all(meta.attachments.flatMap(file => {
        const ref = file?.attachmentId ?? file?.path;
        return ref ? [loadImage(ref)] : [];
      }));
      const parts = images.filter((image): image is ImageContent => !!image);
      if (parts.length) content = [{ type: 'text', text: content }, ...parts];
    }
    const previous = sequence.at(-1);
    if (previous?.role === 'user' && !previous.summaryPrefix && !previous.steering && !meta.steering) {
      const parts = (c: UserMessage['content']) => typeof c === 'string' ? [{ type: 'text' as const, text: c }] : c;
      sequence[sequence.length - 1] = { ...previous, messageId: row.id, content: [...parts(previous.content), { type: 'text', text: '\n' }, ...parts(content)] };
    } else sequence.push({ role: 'user', content, timestamp, messageId: row.id, ...(meta.steering && { steering: true }) });
  }
  return sequence;
}
