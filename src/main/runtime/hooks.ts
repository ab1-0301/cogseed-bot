import type { ImageContent } from '@earendil-works/pi-ai';
import type { OutputChunk } from '../infra/child';
import type { Ask } from '../infra/permissions';
import type { LocalExecMode } from '../domains/settings';
import type { Run } from './run-store';

export interface ToolContext {
  runId: string; cid: string; botId: string; spaceId: string | null; workspace: string; attachmentFiles: readonly string[];
  protectedRoots: readonly string[]; readRoots?: readonly string[]; mode: LocalExecMode; commander: boolean; signal: AbortSignal; ask: Ask;
  allowedDomains?: readonly string[];
  outputDir?: string; onOutput?: OutputChunk;
}
export type ToolResult = { text: string; isError: boolean; images?: ImageContent[] };
type Call = { name: string; input: unknown };
type FinishedCall = Call & { result: ToolResult; durationMs: number };
export type ModelCall = { model: string; purpose: 'reply' | 'compaction' };
export type TurnEnd = {
  run: Run; status: 'completed' | 'aborted' | 'failed'; workspace: string; content?: string; spaceId?: string | null;
};

export interface RuntimeHooks {
  beforeModelCall?(call: ModelCall, ctx: ToolContext): Promise<void>;
  beforeToolCall?(call: Call, ctx: ToolContext): Promise<void>;
  afterToolCall?(call: FinishedCall, ctx: ToolContext): Promise<void>;
  onTurnEnd?(info: TurnEnd): Promise<void>;
}

export class HookRunner implements RuntimeHooks {
  constructor(private readonly hooks: readonly RuntimeHooks[] = []) {}
  get observesModel() { return this.hooks.some(hook => hook.beforeModelCall); }
  async beforeModelCall(call: ModelCall, ctx: ToolContext) {
    for (const hook of this.hooks) await hook.beforeModelCall?.(call, ctx);
  }
  async beforeToolCall(call: Call, ctx: ToolContext) {
    for (const hook of this.hooks) await hook.beforeToolCall?.(call, ctx);
  }
  async afterToolCall(call: FinishedCall, ctx: ToolContext) {
    for (const hook of this.hooks) await hook.afterToolCall?.(call, ctx);
  }
  async onTurnEnd(info: TurnEnd) {
    for (const hook of this.hooks) await hook.onTurnEnd?.(info);
  }
}
