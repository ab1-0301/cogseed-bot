import { isAbsolute } from 'node:path';
import { z } from 'zod';

const contract = z.strictObject({
  status: z.enum(['completed', 'partial', 'failed']), summary: z.string().max(2000),
  files: z.array(z.string().refine(isAbsolute)).max(20), open_questions: z.array(z.string().max(500)).max(10),
  next_step: z.string().max(500).optional(),
});
export const childInstructions = [
  'End your final reply with exactly one host result block. Use completed, partial or failed for status.',
  '```cogseed-result', '{"status":"completed","summary":"…","files":[],"open_questions":[]}', '```',
].join('\n');

export function childResult(raw: string) {
  let open: { fence: string; result: boolean; start: number; body: number } | undefined;
  const blocks: { start: number; end: number; body?: string }[] = [];
  for (const match of raw.matchAll(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)\r?$/gm)) {
    const fence = match[1]!, label = match[2]!.trim();
    if (!open) {
      open = { fence, result: fence === '```' && label.toLowerCase() === 'cogseed-result', start: match.index, body: match.index + match[0].length };
    } else if (!label && fence.startsWith(open.fence)) {
      if (open.result) blocks.push({ start: open.start, end: match.index + match[0].length, body: raw.slice(open.body, match.index) });
      open = undefined;
    }
  }
  if (open?.result) blocks.push({ start: open.start, end: raw.length });
  if (!blocks.length) return { reply: raw.trim(), structuredError: 'missing' };
  let cursor = 0, visible = '';
  for (const block of blocks) {
    visible += raw.slice(cursor, block.start);
    cursor = block.end;
  }
  const trailing = raw.slice(cursor), reply = (visible + trailing).trim(), body = blocks[0]!.body;
  if (blocks.length !== 1 || trailing.trim() || body === undefined || body.length > 16_000) return { reply, structuredError: 'invalid_block' };
  let json: unknown;
  try { json = JSON.parse(body); }
  catch (err) {
    if (err instanceof SyntaxError) return { reply, structuredError: 'invalid_json' };
    throw err;
  }
  const result = contract.safeParse(json);
  return result.success ? { reply, structured: result.data } : { reply, structuredError: 'invalid_shape' };
}
