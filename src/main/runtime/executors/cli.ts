import { readFile, stat } from 'node:fs/promises';
import { delimiter, join, win32 } from 'node:path';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import { AppError, hasErrno } from '../../infra/errors';
import { startChild } from '../../infra/child';
import { cliSearchPath } from '../../infra/sandbox';
import type { ToolContext } from '../../tools/registry';
import type { RunEvent } from '../events';

export type Cli = 'claude' | 'codex' | 'opencode' | 'hermes';
export function stripShimAssignment(token: string) { return token.replace(/^[A-Za-z_]\w*=/, ''); }
export function shimTarget(source: string, dir: string) {
  const tokens = [...source.matchAll(/"([^"\r\n]+)"/g)].map(match => stripShimAssignment(match[1]!)).reverse();
  const target = tokens.find(t => /^(?:%~dp0[\\/]*|%dp0%[\\/]+).*\.(?:c?js|mjs)$/i.test(t))
    ?? tokens.find(t => /^(?:%~dp0[\\/]*|%dp0%[\\/]+).*\.(?:exe|com)$/i.test(t));
  if (!target) throw new AppError('E_CLI_SHIM', 'Unsupported Windows command shim');
  return win32.resolve(dir, target.replace(/^(?:%~dp0[\\/]*|%dp0%[\\/]+)/i, ''));
}
async function command(cli: Cli, node: string, args: string[], searchPath: string) {
  if (process.platform !== 'win32') return { cmd: cli, args };
  for (const dir of searchPath.split(delimiter)) {
    for (const ext of ['.exe', '.cmd']) {
      const file = join(dir, cli + ext);
      const info = await stat(file).catch(err => { if (!hasErrno(err, 'ENOENT')) throw err; });
      if (!info?.isFile()) continue;
      if (ext === '.exe') return { cmd: file, args };
      const target = shimTarget(await readFile(file, 'utf8'), dir);
      if (!(await stat(target)).isFile()) throw new AppError('E_CLI_SHIM', 'Missing shim entry point');
      return /\.(?:c?js|mjs)$/i.test(target) ? { cmd: node, args: [target, ...args] } : { cmd: target, args };
    }
  }
  throw new AppError('E_CLI_MISSING', 'CLI executable was not found');
}

const frame = z.object({
  type: z.string().optional(), id: z.union([z.number(), z.string()]).optional(), method: z.string().optional(),
  thread_id: z.string().optional(), is_error: z.boolean().optional(),
  message: z.object({ content: z.array(z.object({ type: z.string(), id: z.string().optional(), name: z.string().optional(), tool_use_id: z.string().optional(), content: z.unknown(), is_error: z.boolean().optional() })) }).optional(),
  session_id: z.string().optional(), sessionID: z.string().optional(),
  result: z.union([z.string(), z.object({ sessionId: z.string().optional(), session_id: z.string().optional(), sessionID: z.string().optional() }).passthrough()]).optional(),
  error: z.union([z.string(), z.object({ message: z.string().optional(), data: z.object({ message: z.string().optional() }).optional() })]).optional(),
  event: z.object({ type: z.string(), delta: z.object({ text: z.string().optional(), thinking: z.string().optional() }).optional() }).optional(),
  item: z.object({ id: z.string(), type: z.string(), text: z.string().optional(), command: z.string().optional(), aggregated_output: z.string().optional(), output: z.string().optional(), exit_code: z.number().nullish(), tool: z.string().optional(), query: z.string().optional(), status: z.string().optional(), changes: z.unknown(), result: z.unknown() }).optional(),
  part: z.object({ text: z.string().nullish(), tool: z.string().optional(), callID: z.string().optional(), state: z.object({ status: z.string(), output: z.string().nullish(), metadata: z.record(z.unknown()).optional() }).optional() }).optional(),
  params: z.object({
    update: z.object({ sessionUpdate: z.string(), content: z.object({ text: z.string().optional() }).optional() }).optional(),
    toolCall: z.object({ title: z.string().optional() }).optional(), options: z.array(z.object({ kind: z.string(), optionId: z.string() })).optional()
  }).optional()
});
export class LocalCliExecutor {
  constructor(private readonly node: string) { }
  async *run(cli: Cli, prompt: string, ctx: ToolContext, model?: string, sessionId?: string, onSession?: (id: string) => void): AsyncGenerator<RunEvent> {
    const restricted = ctx.mode !== 'all_files_auto';
    const modelArgs = model ? ['--model', model] : [];
    const args = {
      claude: ['--print', '--output-format', 'stream-json', '--include-partial-messages', '--verbose', '--permission-mode',
        restricted ? 'dontAsk' : 'acceptEdits', ...(restricted ? ['--tools', 'Read,Glob,Grep'] : []), ...modelArgs],
      codex: ['exec', ...modelArgs, ...(sessionId ? ['resume', '--json', '--skip-git-repo-check', sessionId] :
        ['--sandbox', restricted ? 'read-only' : 'workspace-write', '--json', '--skip-git-repo-check']), '-'],
      opencode: ['run', '--dir', ctx.workspace, '--format', 'json', ...(sessionId ? ['--session', sessionId] : []), ...modelArgs], hermes: ['acp']
    }[cli];
    if (cli === 'claude' && sessionId) args.splice(0, 0, '--resume', sessionId);
    const env = { PATH: await cliSearchPath() } as Record<string, string>;
    if (cli === 'opencode') env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ permission: restricted ? { '*': 'deny', read: 'allow', glob: 'allow', grep: 'allow' } : { '*': 'allow' } });
    const { cmd, args: argv } = await command(cli, this.node, args, env.PATH!);
    const { child, closed, kill } = startChild(cmd, argv, ctx.workspace, ctx.signal, { env, trusted: true });
    const started = new Map<string, string>();
    let stderr = '', text = '', gotTerminal = false, acpSession = '';
    child.stderr!.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-8192); });
    const rpc = (msg: unknown) => child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', ...msg as object }) + '\n');
    if (cli === 'hermes') rpc({ id: 1, method: 'initialize', params: { protocolVersion: 1, clientInfo: { name: 'CogSeed', version: '2' }, clientCapabilities: {} } });
    else child.stdin!.end(prompt);
    const lines = createInterface({ input: child.stdout!, crlfDelay: Infinity });
    const remember = (value: unknown) => {
      const id = typeof value === 'string' ? value : undefined;
      if (id) onSession?.(id);
    };
    try {
      for await (const line of lines) {
        ctx.signal.throwIfAborted();
        if (!line.trim()) continue;
        let ev: z.infer<typeof frame>;
        try { ev = frame.parse(JSON.parse(line)); } catch { continue; }
        remember(ev.thread_id ?? ev.session_id ?? ev.sessionID ?? (typeof ev.result === 'object' ? ev.result.sessionId ?? ev.result.session_id ?? ev.result.sessionID : undefined));
        if (ev.error) throw new AppError('E_CLI', typeof ev.error === 'string' ? ev.error : ev.error.message ?? ev.error.data?.message ?? 'CLI failed');
        let delta: string | undefined, thinking: string | undefined;
        if (cli === 'claude') {
          if (ev.is_error) throw new AppError('E_CLI', typeof ev.result === 'string' ? ev.result : 'Claude reported a failed turn');
          for (const part of ev.message?.content ?? []) {
            if (part.type === 'tool_use' && part.id && part.name && !started.has(part.id)) {
              started.set(part.id, part.name);
              yield { type: 'tool.start', id: part.id, name: part.name };
            }
            if (part.type === 'tool_result' && part.tool_use_id) yield { type: 'tool.result', id: part.tool_use_id, name: started.get(part.tool_use_id) ?? 'tool',
              text: typeof part.content === 'string' ? part.content : JSON.stringify(part.content ?? ''), isError: !!part.is_error };
          }
          delta = ev.event?.delta?.text;
          thinking = ev.event?.delta?.thinking;
          if (ev.type === 'result') {
            gotTerminal = true;
            if (typeof ev.result === 'string') { if (!text) delta = ev.result; else text = ev.result; }
          }
        } else if (cli === 'codex') {
          if (ev.type === 'item.completed' && ev.item?.type === 'agent_message') delta = ev.item.text;
          if (ev.item?.type === 'reasoning' && ev.type === 'item.completed') thinking = ev.item.text;
          if (ev.item && ['command_execution', 'web_search', 'file_change', 'mcp_tool_call'].includes(ev.item.type)) {
            const { id } = ev.item;
            if (!started.has(id) && (ev.type === 'item.started' || ev.type === 'item.completed')) {
              started.set(id, ev.item.tool ?? ev.item.type);
              yield { type: 'tool.start', id, name: ev.item.tool ?? ev.item.type };
            }
            if (ev.type === 'item.completed') yield { type: 'tool.result', id, name: ev.item.tool ?? ev.item.type, text: ev.item.aggregated_output ?? ev.item.output ?? ev.item.text ?? ev.item.query ?? JSON.stringify(ev.item.result ?? ev.item.changes ?? ''), isError: ev.item.status === 'failed' || (ev.item.exit_code != null && ev.item.exit_code !== 0) };
          }
          if (ev.type === 'turn.completed') gotTerminal = true;
        } else if (cli === 'opencode') {
          if (ev.type === 'text') delta = ev.part?.text ?? undefined;
          if (ev.type === 'reasoning') thinking = ev.part?.text ?? undefined;
          if (ev.type === 'step_finish') gotTerminal = true;
          if (ev.type === 'tool_use' && ev.part?.tool && ev.part.callID) {
            if (!started.has(ev.part.callID)) {
              started.set(ev.part.callID, ev.part.tool);
              yield { type: 'tool.start', id: ev.part.callID, name: ev.part.tool };
            }
            if (['completed', 'error'].includes(ev.part.state?.status ?? 'completed')) yield {
              type: 'tool.result', id: ev.part.callID, name: ev.part.tool,
              text: ev.part.state?.output ?? ev.part.text ?? '', isError: ev.part.state?.status === 'error'
            };
          }
        } else {
          if (ev.id === 1 && !ev.method) rpc({ id: 2, method: sessionId ? 'session/load' : 'session/new', params: { ...(sessionId && { sessionId }), cwd: ctx.workspace, mcpServers: [], ...(model && { model }) } });
          if (ev.id === 2 && typeof ev.result === 'object' && (ev.result.sessionId || sessionId)) {
            acpSession = ev.result.sessionId ?? sessionId!;
            rpc({ id: 3, method: 'session/prompt', params: { sessionId: acpSession, prompt: [{ type: 'text', text: prompt }] } });
          }
          if (ev.method === 'session/request_permission') {
            let allowed = true;
            try { await ctx.ask({ kind: 'action', title: 'Hermes permission', summary: ev.params?.toolCall?.title ?? 'Agent tool call' }, ctx.signal); }
            catch (err) {
              if (!(err instanceof AppError && err.code === 'E_APPROVAL_DENIED')) throw err;
              allowed = false;
            }
            const option = ev.params?.options?.find(o => o.kind === (allowed ? 'allow_once' : 'reject_once'));
            rpc({ id: ev.id, result: { outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } } });
          }
          if (acpSession && ev.params?.update?.sessionUpdate === 'agent_message_chunk') delta = ev.params.update.content?.text;
          if (acpSession && ev.params?.update?.sessionUpdate === 'agent_thought_chunk') thinking = ev.params.update.content?.text;
          if (ev.id === 3 && !ev.method) {
            gotTerminal = true;
            child.stdin!.end();
            break;
          }
        }
        if (thinking) yield { type: 'thinking.delta', text: thinking };
        if (delta) {
          text += delta;
          yield { type: 'text.delta', text: delta };
        }
      }
      if (cli === 'hermes' && gotTerminal) kill();
      const { code } = await closed;
      ctx.signal.throwIfAborted();
      if (!gotTerminal || (code !== 0 && cli !== 'hermes')) throw new AppError('E_CLI_EXIT', stderr || 'CLI ended before completing the turn');
      yield { type: 'message.final', text };
    } finally {
      lines.close();
      if (child.exitCode === null && child.signalCode === null) kill();
      await closed;
    }
  }
}
