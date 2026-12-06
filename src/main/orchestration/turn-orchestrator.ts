import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type Database from 'better-sqlite3';
import type { InvokeInput, StreamInput } from '../../shared/ipc-contract';
import { EventBus, abortable, type Push } from '../infra/events';
import { canonicalTarget, pathKey } from '../infra/sandbox';
import { Semaphore } from '../infra/semaphore';
import { AppError } from '../infra/errors';
import type { Bots } from '../domains/bots';
import type { Spaces } from '../domains/spaces';
import type { Settings } from '../domains/settings';
import type { ExecutionKernel } from '../runtime/kernel';
import type { KernelHost } from '../runtime/kernel-host';
import { RunStore, type Run } from '../runtime/run-store';
import { childInstructions, childResult } from '../runtime/child-result';
import { isTerminal, type RunEvent } from '../runtime/events';
import type { LocalCliExecutor } from '../runtime/executors/cli';
import type { PeerExecutor } from '../runtime/executors/peer';
import type { ApprovalBroker } from './approval-broker';
import type { Conversations } from './conversations';
import type { ToolContext } from '../tools/registry';
import { withTurnContext, type ContextAssembler } from './context-assembler';
import type { HookRunner } from '../runtime/hooks';
import { createLogger } from '../infra/logger';
import { TurnQueue, type TurnControl } from './turn-queue';
import { ExternalTurn } from './external-turn';

type Input = StreamInput<'conversations.sendStream'>;
type SendOptions = { parent?: Run; signal?: AbortSignal | undefined; followUpSignal?: AbortSignal | undefined; shareSlot?: boolean; workspace?: string; remote?: boolean; replayEvents?: boolean; followUp?: string };
type Active = { workspace: Promise<string>; run: Run; control: TurnControl; controller: AbortController; signal: AbortSignal; result: Promise<string> };
type Delivery = { cid: string; id: string; event: RunEvent };
const started = (runId: string) => ({ mode: 'started' as const, runId });
export class TurnOrchestrator {
  readonly events = new EventBus<Delivery>();
  readonly dashboard = new EventBus<number>();
  private readonly slots = new Semaphore(4);
  private readonly active = new Map<string, Active>();
  private readonly queue: TurnQueue;
  private readonly external: ExternalTurn;
  private readonly workspaceMaintenance = new Set<string>();
  private readonly maintenance = new Set<string>();
  private readonly tails = new Map<string, Promise<void>>();
  private readonly stop = new AbortController();
  private readonly log = createLogger('turn-orchestrator');
  private revision = 0;
  readonly runs: RunStore;
  constructor(private readonly db: Database, private readonly threads: Conversations, private readonly bots: Bots, private readonly spaces: Spaces,
    private readonly settings: Settings, private readonly approvals: ApprovalBroker, private readonly native: Pick<ExecutionKernel, 'run'> & Partial<Pick<KernelHost, 'steer'>>,
    cli: Pick<LocalCliExecutor, 'run'>, peers: Pick<PeerExecutor, 'run'>, private readonly dataRoot: string, private readonly push: Push, private readonly context?: ContextAssembler,
    private readonly readRoots: readonly string[] = [], private readonly hooks?: HookRunner, private readonly outputDir?: string) {
    this.runs = new RunStore(db);
    this.runs.recover();
    this.external = new ExternalTurn(threads, this.runs, cli, peers);
    this.queue = new TurnQueue(this.runs, push, (run, event) => this.events.emit({ cid: run.cid, id: run.id, event }));
  }
  private live(cid: string) { return [...this.active.values()].find(item => item.run.cid === cid); }
  steer(cid: string, content: string) {
    const item = this.live(cid);
    if (item && !item.signal.aborted && item.control.kind === 'native' && (item.control.phase === 'starting' || item.control.phase === 'running')) {
      const result = this.queue.steer(item.run, item.control, content,
        item.control.phase === 'running' ? this.native.steer?.bind(this.native) : undefined);
      if (result) return result;
    }
    return started(this.send({ cid, content }).id);
  }
  followUp(cid: string, content: string) {
    const item = this.live(cid);
    return item && !item.signal.aborted ? this.queue.enqueue(item.run, content) : started(this.send({ cid, content }).id);
  }
  whileIdle<T>(cid: string, work: () => Promise<T>): Promise<T> {
    this.requireIdle(cid);
    this.maintenance.add(cid);
    return Promise.resolve().then(work).finally(() => this.maintenance.delete(cid));
  }
  async whileWorkspaceIdle<T>(workspace: string, work: () => Promise<T>) {
    const key = pathKey(await canonicalTarget(workspace));
    const busy = () => new AppError('E_THREAD_BUSY', 'Workspace is busy');
    if (this.workspaceMaintenance.has(key)) throw busy();
    this.workspaceMaintenance.add(key);
    try {
      const active = await Promise.all([...this.active.values()].map(item => item.workspace));
      if (active.some(path => pathKey(path) === key)) throw busy();
      return await work();
    } finally { this.workspaceMaintenance.delete(key); }
  }
  private requireIdle(cid: string) {
    if (this.live(cid) || this.maintenance.has(cid)) throw new AppError('E_THREAD_BUSY', 'Conversation is busy');
  }
  checkout(cid: string, messageId: string) {
    this.requireIdle(cid);
    const result = this.threads.checkout(cid, messageId);
    this.push('conversations:updated', { cid });
    return result;
  }
  compact(cid: string) {
    return this.whileIdle(cid, () => this.threads.compact(cid, this.runs));
  }
  changed() { this.dashboard.emit(++this.revision); }
  private activity(run: Run, event: Extract<RunEvent, { type: 'tool.start' | 'tool.output' | 'tool.result' | 'approval.requested' }>) {
    // Forward before the child's terminal event. Every ancestor sees the original actor and order.
    if (event.type !== 'tool.output') this.runs.event(run.id, event);
    this.events.emit({ cid: run.cid, id: run.id, event });
    if (run.parent) this.activity(this.runs.get(run.parent), { ...event, actorId: event.actorId ?? run.bot });
    else if (event.type !== 'tool.output') this.changed();
  }
  approvalRequested(runId: string, requestId: string) {
    this.activity(this.runs.get(runId), { type: 'approval.requested', requestId });
  }
  send(input: Input, opts: SendOptions = {}) {
    this.stop.signal.throwIfAborted();
    opts.signal?.throwIfAborted();
    const conversation = this.threads.get(input.cid), bot = this.bots.dispatchable(conversation.assistant_id);
    const targetBot = input.recipient_agent_id ? this.bots.dispatchable(input.recipient_agent_id) : bot;
    if (this.maintenance.has(input.cid)) throw new AppError('E_THREAD_BUSY', 'Conversation is busy');
    const id = randomUUID(), messageId = opts.followUp ?? randomUUID(), request = input.personal_bot_thread_request_id ?? input.submit_request_id;
    if (request && input.submit_request_id && request !== input.submit_request_id) throw new AppError('E_THREAD_CLAIM', 'Request identifiers differ');
    const runId = this.db.transaction(() => {
      const selected = request ? this.threads.claim(request, input, input.execution_config, id, messageId) : id;
      if (selected === id) this.runs.reserve(id, input.cid, targetBot.agent_id, opts.parent, targetBot.runtime?.kind ?? 'native');
      return selected;
    }).immediate();
    if (runId !== id) {
      const existing = this.active.get(runId), result = this.runs.result(runId);
      if (existing) return { id: runId, result: existing.result };
      if (result === undefined) throw new AppError('E_RUN_TERMINAL', 'Accepted run ended without a final message');
      if (opts.replayEvents) {
        this.events.emit({ cid: input.cid, id: runId, event: { type: 'message.final', text: result } });
        this.events.emit({ cid: input.cid, id: runId, event: { type: 'turn.completed' } });
      }
      return { id: runId, result: Promise.resolve(result) };
    }
    const run = this.runs.get(id), controller = new AbortController();
    const control: TurnControl = { kind: targetBot.runtime?.kind ?? 'native', phase: 'queued', pending: new Map(), buffer: [],
      ...(opts.followUp && { followUp: { id: messageId, content: input.content } }) };
    const signal = AbortSignal.any([controller.signal, this.stop.signal, ...(opts.signal ? [opts.signal] : [])]);
    const preceding = this.tails.get(input.cid) ?? Promise.resolve();
    const requestedWorkspace = opts.workspace ?? this.spaces.workspace(conversation.space_id);
    const workspacePath = canonicalTarget(requestedWorkspace);
    const operation = (async () => {
      let workspace = requestedWorkspace;
      let terminal: Extract<RunEvent, { type: 'turn.completed' | 'turn.aborted' | 'turn.failed' }> = { type: 'turn.completed' };
      let release: (() => void) | undefined;
      let final: Extract<RunEvent, { type: 'message.final' }> | undefined;
      const emit = (event: RunEvent) => {
        if (signal.aborted && event.type !== 'tool.result' && event.type !== 'tool.start') return;
        if (event.type === 'message.final') {
          final = event;
          return;
        }
        if (event.type === 'turn.steered') {
          this.queue.consumed(run, control, event);
          return;
        }
        if (event.type === 'tool.start' || event.type === 'tool.output' || event.type === 'tool.result' || event.type === 'approval.requested') {
          this.activity(run, event);
          return;
        }
        this.events.emit({ cid: input.cid, id, event });
      };
      try {
        workspace = await workspacePath;
        if (this.workspaceMaintenance.has(pathKey(workspace))) throw new AppError('E_THREAD_BUSY', 'Workspace is busy');
        await abortable(preceding, signal);
        if (!opts.shareSlot) release = await this.slots.acquire(signal);
        signal.throwIfAborted();
        const files = this.threads.attachments.files(input.cid, input.attachments ?? []);
        const modelText = input.content + (files.length ? '\n\nAttached files:\n' + files.map(f => f.name + ' — ' + f.path).join('\n') : '');
        this.runs.start(run, messageId, input.content, modelText, files);
        delete control.followUp;
        control.phase = 'starting';
        this.changed();
        const ctx: ToolContext = {
          runId: id, cid: input.cid, botId: targetBot.agent_id, spaceId: conversation.space_id, signal,
          commander: run.depth < 3 && !opts.remote && targetBot.agent_id === bot.agent_id, mode: opts.remote ? 'workspace_approval' : this.settings.localExecMode, workspace,
          attachmentFiles: files.map(f => f.path), readRoots: this.readRoots, protectedRoots: [this.dataRoot, join(homedir(), '.ssh'), join(homedir(), '.aws')],
          allowedDomains: this.settings.allowedDomains, ...(this.outputDir && { outputDir: this.outputDir }),
          ask: (req, s, fallback) => this.approvals.request({
            runId: id, cid: input.cid, botId: targetBot.agent_id, botName: targetBot.name, spaceId: conversation.space_id
          }, req, s, { unattended: opts.remote === true, ...(fallback && { fallback }), onPrompt: waiting => this.runs.waiting(id, waiting) })
        };
        const { kind } = control;
        const rules = this.bots.rules(targetBot.agent_id).filter(rule => !rule.revokedAt);
        const { system, dynamicContext } = this.context ? await this.context.build({ prompt: input.content, botId: targetBot.agent_id, spaceId: conversation.space_id,
          mode: ctx.mode, workspace: ctx.workspace, locale: this.settings.language(), commander: !opts.parent && ['commander', 'personal-assistant'].includes(targetBot.agent_id) && ctx.commander }) : { system: targetBot.system_prompt ?? 'Assist the user with their request.' };
        const prompt = [system, ...rules.map(rule => rule.purpose), ...(opts.parent ? [childInstructions] : [])].join('\n');
        if (kind === 'native') {
          const messages = await this.runs.history(input.cid, id, this.threads.attachments.imageLoader(input.cid, signal));
          control.phase = 'running';
          await this.native.run({ prompt, messages: withTurnContext(messages, messageId, dynamicContext), config: input.execution_config ?? {}, ctx, drainSteer: () => control.buffer.splice(0),
            ...(this.hooks?.observesModel && { beforeModelCall: call => this.hooks!.beforeModelCall(call, ctx) }),
            onCompact: async (anchor, summary, tokens) => this.runs.recordCompaction(input.cid, anchor, summary, tokens)
          }, emit, m => this.runs.step(id, m));
        } else await this.external.run(kind, run, prompt, [dynamicContext, modelText].filter(Boolean).join('\n\n'), input.execution_config, ctx, emit, opts.parent);
        control.phase = 'finishing';
        signal.throwIfAborted();
        if (!final) throw new AppError('E_RUN_FINAL', 'Executor ended without a final message');
        const raw = final.text;
        if (opts.parent) final = { ...final, text: childResult(raw).reply };
        this.runs.finish(run, terminal, final);
        return raw;
      } catch (err) {
        terminal = signal.aborted ? { type: 'turn.aborted' as const } : { type: 'turn.failed' as const,
          error: err instanceof Error ? err.message : String(err), ...(err instanceof AppError ? { code: err.code } : {}) };
        this.runs.finish(run, terminal);
        throw err;
      } finally {
        control.phase = 'finishing';
        const status = terminal.type === 'turn.completed' ? 'completed' : terminal.type === 'turn.aborted' ? 'aborted' : 'failed';
        try { await this.hooks?.onTurnEnd({ run, status, workspace, content: input.content, spaceId: conversation.space_id }); }
        catch (err) { this.log.warn('Post-turn hook failed', { runId: id, err }); }
        if (status === 'completed' && final) this.events.emit({ cid: run.cid, id, event: final });
        this.events.emit({ cid: run.cid, id, event: terminal });
        release?.();
        this.approvals.cancel(id);
        this.active.delete(id);
        this.queue.finish(run, control, status === 'completed' && !this.stop.signal.aborted ? ({ id: messageId, content }) => {
          try {
            return this.send({ cid: input.cid, content, recipient_agent_id: input.recipient_agent_id, execution_config: input.execution_config }, {
              ...opts, followUp: messageId, signal: opts.followUpSignal ?? opts.signal
            }).id;
          } catch (err) {
            this.log.warn('Follow-up dispatch failed', { runId: run.id, err });
          }
        } : undefined);
        this.changed();
        this.push('conversations:updated', { cid: input.cid });
      }
    })();
    // A cancelled queue member must not release successors before its predecessor has settled.
    const settled = Promise.allSettled([preceding, operation]).then(() => { if (this.tails.get(run.cid) === settled) this.tails.delete(run.cid); });
    this.tails.set(run.cid, settled);
    this.active.set(id, { workspace: workspacePath, run, control, controller, signal, result: operation });
    void operation.catch(err => this.log.debug('Turn ended with an error', { runId: id, code: err instanceof AppError ? err.code : 'E_RUN' }));
    this.changed();
    return { id: runId, result: operation };
  }
  async *watch(cid: string, untilIdle: boolean, signal: AbortSignal) {
    for await (const update of this.events.watch(signal)) {
      if (update.cid !== cid) continue;
      yield update;
      if (untilIdle && isTerminal(update.event) && !this.live(cid)) return;
    }
  }
  async *stream(input: Input, signal: AbortSignal, followUpSignal?: AbortSignal) {
    const local = new AbortController(), combined = AbortSignal.any([signal, local.signal]);
    const watch = this.events.watch(combined);
    let next = watch.next();
    try {
      const run = this.send(input, { signal, followUpSignal }), active = this.active.has(run.id);
      yield { type: 'accepted' as const };
      if (!active) {
        yield { type: 'message.final' as const, text: await run.result };
        return;
      }
      while (!signal.aborted) {
        const item = await next;
        if (item.done) break;
        const { id, event } = item.value;
        if (id === run.id) {
          yield event;
          if (isTerminal(event)) break;
        }
        next = watch.next();
      }
      await run.result;
    } finally {
      local.abort();
      await Promise.allSettled([next, watch.return(undefined)]);
    }
  }
  async delegate(input: InvokeInput<'personal_bot.delegate'>, signal?: AbortSignal, shareSlot = false, attachmentFiles: readonly string[] = []) {
    const parent = this.runs.get(input.parentTaskId);
    if (parent.depth >= 3) throw new AppError('E_DELEGATION_SCOPE', 'Delegation depth limit reached');
    const ancestors = new Set<string>();
    let ancestor: Run | undefined = parent;
    while (ancestor) {
      ancestors.add(ancestor.bot);
      ancestor = ancestor.parent ? this.runs.get(ancestor.parent) : undefined;
    }
    const running = this.active.get(parent.id);
    const outcome = await this.bots.delegate(input, async (peer, brief, _parent, delegationId) => {
      if (ancestors.has(peer)) throw new AppError('E_DELEGATION_LOOP', 'Delegation cycle detected');
      const spaceId = this.threads.get(parent.cid).space_id, cid = this.threads.create(peer, spaceId, input.purpose);
      const attachments = this.threads.attachments.share(parent.cid, cid, attachmentFiles);
      const contextualBrief = [brief, 'Continue in the active workspace.', ...(attachments.length ? ['Relevant attached files: ' + attachments.join(', ')] : [])].join('\n\n');
      const combined = AbortSignal.any([this.stop.signal, ...(running ? [running.signal] : []), ...(signal ? [signal] : [])]);
      const child = this.send({ cid, content: contextualBrief, attachments }, { parent, signal: combined, shareSlot: !!running && shareSlot });
      this.db.prepare("UPDATE delegations SET metadata=json_set(metadata,'$.childRunId',?) WHERE id=?").run(child.id, delegationId);
      return child.result;
    });
    this.changed();
    return { protocolTaskId: outcome.protocolTaskId, ...childResult(outcome.reply) };
  }
  abort(cid: string) { for (const item of this.active.values()) if (item.run.cid === cid) item.controller.abort(new AppError('E_ABORT', 'Conversation stopped')); }
  async dispose() {
    this.stop.abort();
    await Promise.allSettled([...this.active.values()].map(item => item.result));
  }
}
