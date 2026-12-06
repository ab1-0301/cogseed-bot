import { resolve, win32 } from 'node:path';
import { z } from 'zod/v4';
import { assessBashRisk, canonicalTarget, isPathAllowed, wrapOsSandbox } from '../infra/sandbox';
import { AppError } from '../infra/errors';
import { capture, type OutputChunk } from '../infra/child';
import { withSandboxNetwork } from '../infra/sandbox-network';
import { utf8Prefix, utf8Suffix } from '../infra/text';
import { tool } from './registry';
import { outputPreview, outputSpill } from './output';

function batchOutput(emit: OutputChunk) {
  const empty = () => ({ head: '', tail: '', bytes: 0 });
  const pending = { stdout: empty(), stderr: empty() }, limit = 4096, headLimit = 1024;
  let timer: NodeJS.Timeout | undefined;
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    for (const stream of ['stdout', 'stderr'] as const) {
      const { head, tail, bytes } = pending[stream];
      if (bytes) emit(stream, outputPreview(head, tail, bytes, limit, headLimit));
      pending[stream] = empty();
    }
  }
  const write: OutputChunk = (stream, text) => {
    const window = pending[stream];
    if (window.bytes < headLimit) window.head += utf8Prefix(text, headLimit - window.bytes);
    window.tail = utf8Suffix(window.tail + text, limit);
    window.bytes += Buffer.byteLength(text);
    timer ??= setTimeout(flush, 150);
  };
  return { write, flush };
}

export const bashTool = tool({
  name: 'bash', description: 'Execute a shell command in the active workspace.', readOnly: false, risk: 'elevated', timeoutMs: 300_000,
  input: z.strictObject({ command: z.string().min(1).max(32768), timeoutMs: z.number().int().min(1000).max(300_000).optional(), cwd: z.string().min(1).optional() }), execute: async ({ command, timeoutMs, cwd }, ctx) => {
    const working = await canonicalTarget(resolve(ctx.workspace, cwd ?? '.'));
    if (!await isPathAllowed(working, [ctx.workspace])) throw new AppError('E_PATH_DENIED', 'Working directory is outside the workspace');
    const windows = process.platform === 'win32';
    if (windows && ctx.allowedDomains?.length) throw new AppError('E_SANDBOX_NETWORK_UNAVAILABLE', 'Windows cannot enforce a domain fence');
    const risk = assessBashRisk(command);
    const approval = await ctx.ask({ interactive: windows, kind: 'bash', command, cwd: working, reason: risk.reasons.join(', ') }, ctx.signal,
      windows || risk.risky && ctx.mode !== 'all_files_auto' ? 'ask' : 'allow');
    if (windows && approval !== 'approved') throw new AppError('E_APPROVAL_DENIED', 'Local shell execution requires confirmation');
    const timer = new AbortController(), timeout = setTimeout(() => timer.abort(), timeoutMs ?? 120_000);
    const output = ctx.onOutput && batchOutput(ctx.onOutput);
    try {
      const signal = AbortSignal.any([ctx.signal, timer.signal]);
      return await withSandboxNetwork(ctx.allowedDomains ?? [], signal, async (proxyPort, env) => {
        const shell = windows ? win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe') : '/bin/sh';
        const wrapped = await wrapOsSandbox(shell, windows ? ['-NoProfile', '-NonInteractive', '-Command', command] : ['-c', command],
          { ...(windows && { windowsPolicy: 'approved-unsandboxed' }), cwd: working, writeRoots: [ctx.workspace], ...(proxyPort !== undefined && { proxyPort }) });
        return capture(wrapped.cmd, wrapped.args, wrapped.cwd, signal, undefined, env, output?.write, outputSpill(ctx));
      });
    } catch (err) {
      if (timer.signal.aborted && !ctx.signal.aborted) throw new AppError('E_BASH_TIMEOUT', 'Shell command exceeded its time limit', true);
      if (err instanceof AppError && err.code === 'E_PROCESS_EXIT' && err.details) {
        const { exitCode, stdout, stderr, stdoutPath, stderrPath } = err.details;
        return { exitCode, stdout, stderr, stdoutPath, stderrPath };
      }
      throw err;
    }
    finally { clearTimeout(timeout); output?.flush(); }
  }
});
