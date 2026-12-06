import type { ExecutionConfig } from '../llm/gateway';
import { AppError } from '../infra/errors';
import type { LocalCliExecutor } from '../runtime/executors/cli';
import type { PeerExecutor } from '../runtime/executors/peer';
import type { Emit } from '../runtime/events';
import type { Run, RunStore } from '../runtime/run-store';
import type { ToolContext } from '../tools/registry';
import type { Conversations } from './conversations';

export class ExternalTurn {
  constructor(private readonly threads: Conversations, private readonly runs: RunStore,
    private readonly cli: Pick<LocalCliExecutor, 'run'>, private readonly peers: Pick<PeerExecutor, 'run'>) {}
  async run(kind: string, run: Run, prompt: string, text: string, config: ExecutionConfig | undefined, ctx: ToolContext, emit: Emit, parent?: Run) {
    if (kind === 'peer') {
      this.runs.externalStep(run.id, config?.model ?? run.bot);
      const reply = await this.peers.run(run.bot, parent?.bot ?? 'user', run.cid, run.id, prompt + '\n\n' + text, ctx.signal, emit);
      emit({ type: 'message.final', text: reply });
      return;
    }
    if (kind !== 'claude' && kind !== 'codex' && kind !== 'hermes' && kind !== 'opencode')
      throw new AppError('E_EXECUTOR', 'Unsupported bot runtime ' + kind);
    const sessionId = this.threads.cliSession(run.cid, run.bot, kind);
    let streamed = false;
    const execute = async (resume?: string) => {
      this.runs.externalStep(run.id, config?.model ?? kind);
      for await (const event of this.cli.run(kind, resume ? text : prompt + '\n\n' + text, ctx, config?.model, resume, session => {
        this.threads.setCliSession(run.cid, run.bot, kind, session);
        this.runs.cliSession(run.id, session);
      })) {
        streamed = true;
        emit(event);
      }
    };
    try { await execute(sessionId); }
    catch (err) {
      if (streamed || !sessionId || !(err instanceof AppError) || !['E_CLI_EXIT', 'E_CLI'].includes(err.code)) throw err;
      this.threads.clearCliSession(run.cid, run.bot, kind);
      await execute();
    }
  }
}
