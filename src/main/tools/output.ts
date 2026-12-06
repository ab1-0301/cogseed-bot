import { randomUUID } from 'node:crypto';
import { opendir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicWrite } from '../infra/files';
import { hasErrno } from '../infra/errors';
import { createLogger } from '../infra/logger';
import { safePathSegment } from '../infra/paths';
import { utf8Prefix, utf8Suffix } from '../infra/text';
import type { ToolContext } from '../runtime/hooks';

const retentionMs = 24 * 60 * 60 * 1000;
const log = createLogger('tool-outputs');
const spillName = /-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\.txt$/i;

export async function pruneOutputs(dir: string) {
  const cutoff = Date.now() - retentionMs;
  try {
    for await (const entry of await opendir(dir)) {
      if (!entry.isFile() || !spillName.test(entry.name)) continue;
      const file = join(dir, entry.name);
      const info = await stat(file).catch(err => { if (!hasErrno(err, 'ENOENT')) throw err; });
      if (info && info.mtimeMs < cutoff) await rm(file, { force: true });
    }
  } catch (err) { log.warn('Tool output pruning failed', { err }); }
}

export function outputSpill({ outputDir, runId }: ToolContext) {
  if (!outputDir) return;
  return async (content: string | AsyncIterable<Uint8Array>, signal: AbortSignal) => {
    const file = join(outputDir, safePathSegment(runId) + '-' + randomUUID() + '.txt');
    await atomicWrite(file, content, 0o600, signal);
    await pruneOutputs(outputDir);
    return file;
  };
}

export function outputPreview(first: string, last: string, bytes: number, cap: number, headLimit: number, file?: string) {
  if (bytes <= cap) return last;
  const saved = file ? '; saved to ' + file : '';
  const notice = (omitted: number) => '\n...[' + omitted + ' bytes omitted' + saved + ']...\n';
  // Reserve the longest possible byte count before fitting either UTF-8 boundary.
  const room = cap - Buffer.byteLength(notice(bytes));
  if (room <= 0) return utf8Prefix(notice(bytes), cap);
  const head = utf8Prefix(first, room > headLimit ? headLimit : Math.floor(room / 2));
  const headBytes = Buffer.byteLength(head);
  const tail = utf8Suffix(last, room - headBytes);
  return head + notice(bytes - headBytes - Buffer.byteLength(tail)) + tail;
}

export async function limitOutput(text: string, cap: number, ctx: ToolContext) {
  const bytes = Buffer.byteLength(text);
  if (bytes <= cap) return text;
  const file = await outputSpill(ctx)?.(text, ctx.signal);
  return outputPreview(text, text, bytes, cap, 16 * 1024, file);
}
