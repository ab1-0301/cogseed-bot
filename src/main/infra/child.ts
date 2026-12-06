import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import type { Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { AppError } from './errors';
import { buildSanitizedEnv, killProcessTree } from './sandbox';
import { createLogger } from './logger';

export function startChild(cmd: string, args: string[], cwd: string, signal: AbortSignal, opts: { env?: Record<string, string>; host?: unknown; trusted?: boolean } = {}) {
  signal.throwIfAborted();
  const child = spawn(cmd, args, {
    cwd, env: buildSanitizedEnv(opts.env, opts.trusted === true), detached: process.platform !== 'win32', windowsHide: true,
    stdio: opts.host ? ['pipe', 'pipe', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe']
  });
  const log = createLogger('child-process');
  const kill = () => { if (child.pid) void killProcessTree(child.pid).catch(err => log.warn('Process tree termination failed', { err })); };
  signal.addEventListener('abort', kill, { once: true });
  // Listen before returning so even short-lived processes have an observable exit.
  const closed = once(child, 'close').then(([code, term]) => ({ code: code as number | null, term: term as string | null }))
    .finally(() => signal.removeEventListener('abort', kill));
  void closed.catch(err => log.warn('Child launch failed', { err }));
  if (opts.host) (child.stdio[3] as Writable).end(JSON.stringify(opts.host));
  return { child, closed, kill };
}
export type OutputChunk = (stream: 'stdout' | 'stderr', text: string) => void;
const headLimit = 32 * 1024, tailLimit = 96 * 1024;

type Spill = (chunks: AsyncIterable<Uint8Array>, signal: AbortSignal) => Promise<string>;
async function collect(stream: NonNullable<ChildProcess['stdout']>, name: 'stdout' | 'stderr', signal: AbortSignal, onChunk?: OutputChunk, spill?: Spill) {
  const head: Buffer[] = [], tail: Buffer[] = [], decoder = new StringDecoder('utf8');
  let size = 0, tailSize = 0, boundaryByte = 0;
  function retain(chunk: Buffer) {
    if (onChunk) {
      const text = decoder.write(chunk);
      if (text) onChunk(name, text);
    }
    const take = Math.min(chunk.length, Math.max(0, headLimit - size));
    if (take) head.push(chunk.subarray(0, take));
    if (size <= headLimit && take < chunk.length) boundaryByte = chunk[take]!;
    size += chunk.length;
    if (take < chunk.length) {
      tail.push(chunk.subarray(take));
      tailSize += chunk.length - take;
      while (tailSize - tail[0]!.length >= tailLimit) tailSize -= tail.shift()!.length;
    }
  }
  const chunks = stream[Symbol.asyncIterator]() as AsyncIterableIterator<Buffer>;
  let path: string | undefined;
  for await (const chunk of chunks) {
    if (spill && size + chunk.length > headLimit + tailLimit) {
      // Start disk I/O only at overflow. The iterator applies backpressure to the child.
      async function* fullStream() {
        yield* head; yield* tail;
        retain(chunk); yield chunk;
        for await (const next of chunks) { retain(next); yield next; }
      }
      path = await spill(fullStream(), signal);
      break;
    }
    retain(chunk);
  }
  const last = decoder.end();
  if (last) onChunk?.(name, last);
  if (size <= headLimit + tailLimit) return { text: Buffer.concat([...head, ...tail]).toString('utf8') };
  const prefix = Buffer.concat(head), bytes = Buffer.concat(tail);
  let end = prefix.length, start = bytes.length - tailLimit;
  while (end > 0 && (boundaryByte & 0xc0) === 0x80) boundaryByte = prefix[--end]!;
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++;
  const omitted = size - end - (bytes.length - start);
  return { text: prefix.toString('utf8', 0, end) + '\n...[' + omitted + ' bytes omitted]...\n' + bytes.subarray(start).toString('utf8'), path };
}
export async function capture(cmd: string, args: string[], cwd: string, signal: AbortSignal, host?: unknown,
  env?: Record<string, string>, onChunk?: OutputChunk, spill?: Spill) {
  const { child, closed, kill } = startChild(cmd, args, cwd, signal, { host, ...(env && { env }) });
  child.stdin!.end();
  const [stdout, stderr, { code, term }] = await Promise.all([
    collect(child.stdout!, 'stdout', signal, onChunk, spill), collect(child.stderr!, 'stderr', signal, onChunk, spill), closed
  ]).catch(err => { kill(); throw err; });
  signal.throwIfAborted();
  const output = { stdout: stdout.text, stderr: stderr.text, exitCode: code, signal: term,
    ...(stdout.path && { stdoutPath: stdout.path }), ...(stderr.path && { stderrPath: stderr.path }) };
  if (code !== 0) throw new AppError('E_PROCESS_EXIT', 'Process failed (' + (term ?? code) + ')', false, output);
  return output;
}
