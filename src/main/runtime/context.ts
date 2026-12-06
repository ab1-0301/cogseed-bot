import type { ImageContent, Message, TextContent } from '@earendil-works/pi-ai';
import { AppError } from '../infra/errors';
import { clipTokens, estimatedTokens } from '../infra/text';

export type HistoryMessage = Message & { messageId?: string; summaryPrefix?: true; steering?: true };
const opening = '<conversation_summary>\n', closing = '\n</conversation_summary>';
export const summaryMessage = (summary: string): HistoryMessage => ({
  role: 'user', content: opening + summary + closing, timestamp: 0, summaryPrefix: true
});

export function textOf(m: Message) {
  if (typeof m.content === 'string') return m.content;
  return m.content.map(p => p.type === 'image' ? '[image]' : p.type === 'text' ? p.text :
    p.type === 'thinking' ? p.thinking : p.name + ' ' + JSON.stringify(p.arguments)).join('\n');
}
export function tokens(m: Message) {
  return 16 + estimatedTokens(textOf(m)) + (typeof m.content === 'string' ? 0 : m.content.filter(p => p.type === 'image').length * 1024);
}
function shorten(m: HistoryMessage, cap: number): HistoryMessage {
  const trimPart = (p: TextContent | ImageContent) => p.type === 'text' ? { ...p, text: clipTokens(p.text, cap) } : p;
  if (m.role === 'user') return { ...m, content: typeof m.content === 'string' ? clipTokens(m.content, cap) : m.content.map(trimPart) };
  if (m.role === 'assistant') return { ...m, content: m.content.map(p => {
    if (p.type === 'thinking') return estimatedTokens(p.thinking) > cap ? { type: 'thinking', thinking: clipTokens(p.thinking, cap) } : p;
    if (p.type === 'toolCall') return estimatedTokens(JSON.stringify(p.arguments)) > cap
      ? { ...p, arguments: { truncated: clipTokens(JSON.stringify(p.arguments), Math.max(0, cap - 16)) } } : p;
    return { ...p, text: clipTokens(p.text, cap) };
  }) };
  return { ...m, content: m.content.map(trimPart) };
}
function turnEnd(m: HistoryMessage) {
  return m.role === 'assistant' && m.stopReason === 'stop' && !m.content.some(p => p.type === 'toolCall');
}
export function microCompact(messages: HistoryMessage[], keepRecentTools = 4, minChars = 1500) {
  let older = messages.filter(m => m.role === 'toolResult').length - keepRecentTools;
  return messages.map(m => {
    if (m.role !== 'toolResult' || older-- <= 0) return m;
    const chars = m.content.reduce((n, p) => n + (p.type === 'text' ? p.text.length : 0), 0);
    if (chars < minChars) return m;
    const text = '[earlier ' + m.toolName + ' output omitted (' + chars + ' chars); re-run if needed]';
    return { ...m, content: [{ type: 'text' as const, text }, ...m.content.filter(p => p.type === 'image')] };
  });
}
function fit(messages: HistoryMessage[], budget: number, force: boolean, summaryCap: number) {
  const weights = messages.map(tokens), total = weights.reduce((sum, weight) => sum + weight, 0);
  const tools: HistoryMessage[] = [];
  if (!force && total <= budget) return { kept: messages, tools, carried: '', room: budget - total, anchorIndex: -1 };
  const offset = Number(!!messages[0]?.summaryPrefix), prefix = offset ? messages[0] : undefined;
  const carried = prefix ? textOf(prefix).slice(opening.length, -closing.length) : '';
  const reserve = Math.min(summaryCap + 32, Math.floor(budget / 4));
  let through = offset, remaining = total - (offset ? weights[0]! : 0);
  if (force) {
    through = Math.max(offset, messages.findLastIndex(m => !!m.messageId && turnEnd(m)) + 1);
  } else {
    let evicted = 0;
    for (let i = offset; i < messages.length && remaining > budget - (prefix || through > offset ? reserve : 0); i++) {
      evicted += weights[i]!;
      const next = messages[i + 1];
      if (turnEnd(messages[i]!) && next?.role === 'user' && !next.steering) {
        through = i + 1;
        remaining -= evicted;
        evicted = 0;
      }
    }
  }
  const kept = messages.slice(through), anchorIndex = through > offset ? through - 1 : -1;
  const size = () => kept.reduce((sum, m) => sum + tokens(m), 0);
  // Drop older tool groups only as complete call/result pairs.
  while (size() > budget && kept[1]?.role === 'assistant') {
    const calls = kept[1].content.filter(p => p.type === 'toolCall');
    if (!calls.length || !kept.slice(2 + calls.length).some(m => m.role === 'toolResult') || !calls.every((c, i) => {
      const result = kept[2 + i];
      return result?.role === 'toolResult' && result.toolCallId === c.id;
    })) break;
    tools.push(...kept.splice(1, 1 + calls.length));
  }
  const original = [...kept];
  const target = size() > budget && (anchorIndex >= 0 || tools.length || prefix) ? budget - reserve : budget;
  for (let cap = 32768; cap >= 8 && size() > target; cap = Math.floor(cap / 2)) {
    for (let i = 0; i < kept.length; i++) kept[i] = shorten(original[i]!, cap);
  }
  if (size() > budget) throw new AppError('E_CONTEXT_WINDOW', 'Current request and required tool calls exceed the model context window');
  return { kept, tools, carried, room: budget - size(), anchorIndex };
}
function digest(messages: Message[]) {
  const recent = messages.slice(-32);
  const select = (re: RegExp) => recent.flatMap(m => textOf(m).split('\n').filter(s => re.test(s))).slice(-3).map(s => clipTokens(s, 40)).join(' | ');
  return [
    'Goals: ' + recent.filter(m => m.role === 'user').slice(-2).map(m => clipTokens(textOf(m), 54)).join(' | '),
    'Decisions: ' + select(/decid|chosen|agreed|决定|确认/i),
    'Files: ' + select(/[/\\][\w.-]+|\b[\w-]+\.\w{1,6}\b/u),
    'Blockers: ' + select(/block|error|fail|pending|待|失败/i),
    'Tool findings: ' + recent.filter(m => m.role === 'toolResult').slice(-3).map(m => clipTokens(textOf(m), 40)).join(' | ')
  ].join('\n');
}
export type Summarize = (evicted: Message[], budget: number) => Promise<string>;
export async function summarizeCompact(messages: HistoryMessage[], budget: number, summarize?: Summarize, force = false) {
  if (!force && messages.reduce((sum, m) => sum + tokens(m), 0) <= budget) return { messages };
  const summaryCap = Math.min(2048, Math.max(512, Math.floor(budget * 0.06)));
  const { kept, tools, carried, room, anchorIndex } = fit(force ? messages : microCompact(messages), budget, force, summaryCap);
  if (room < 32 || !(anchorIndex >= 0 || tools.length || carried)) return { messages: kept };
  const historical = messages.slice(Number(!!messages[0]?.summaryPrefix), anchorIndex + 1);
  const evicted: Message[] = [...(carried ? [summaryMessage(carried)] : []), ...historical];
  const allowance = Math.min(summaryCap, room - 32);
  const modelSummary = summarize && historical.length && allowance >= 32
    ? await summarize(evicted, allowance).catch(() => undefined) : undefined;
  const clean = modelSummary?.replace(/<\/?conversation_summary>/gi, '').trim();
  let summary = carried;
  if (historical.length) {
    const remaining = allowance - (carried ? estimatedTokens(carried + '\n') : 0);
    summary = clean && estimatedTokens(clean) <= allowance ? clean :
      [clipTokens(carried, allowance), remaining > 0 ? clipTokens(digest(historical), remaining) : ''].filter(Boolean).join('\n');
  }
  const block = clipTokens([summary, ...(tools.length ? [digest(tools)] : [])].filter(Boolean).join('\n'), room - 32);
  return {
    messages: block ? [summaryMessage(block), ...kept] : kept,
    ...(historical.length && summary ? { compacted: { summary, anchorIndex, tokenEstimate: tokens(summaryMessage(summary)) } } : {})
  };
}
