import { z } from 'zod/v4';
import type { ImageContent, Tool } from '@earendil-works/pi-ai';
import { HookRunner, type ToolContext, type ToolResult } from '../runtime/hooks';
import type { Emit } from '../runtime/events';
export type { ToolContext, ToolResult } from '../runtime/hooks';
import { abortable } from '../infra/events';
import { limitOutput } from './output';
import { AppError } from '../infra/errors';

export interface ToolDef<TInput> {
  name: string; description: string; input: z.ZodType<TInput>; readOnly: boolean; risk: 'safe' | 'workspace' | 'elevated';
  commanderOnly?: boolean; timeoutMs?: number; execute: (input: TInput, ctx: ToolContext) => unknown | Promise<unknown>;
}
export function tool<T>(def: ToolDef<T>, parameters?: Tool['parameters']) {
  const { name, description, input, readOnly, risk, commanderOnly, timeoutMs } = def;
  if (!parameters) {
    const schema = z.toJSONSchema(input, { target: 'draft-7' });
    delete schema.$schema;
    parameters = schema as Tool['parameters'];
  }
  return {
    model: { name, description, parameters }, readOnly, risk, commanderOnly: commanderOnly ?? false, ...(timeoutMs === undefined ? {} : { timeoutMs }),
    run: async (raw: unknown, ctx: ToolContext) => {
      const parsed = input.parse(raw);
      ctx.signal.throwIfAborted();
      return def.execute(parsed, ctx);
    }
  };
}
export type RegisteredTool = ReturnType<typeof tool>;
class RichResult {
  constructor(readonly text: string, readonly images: ImageContent[], readonly isError: boolean) {}
}
export const richResult = (text: string, images: ImageContent[], isError = false) => new RichResult(text, images, isError);
type CallEvents = { id: string; emit: Emit };
export interface TurnTools {
  models(commander: boolean): Tool[];
  readOnly(name: string): boolean;
  execute(name: string, input: unknown, ctx: ToolContext, events: CallEvents): Promise<ToolResult>;
}
export class ToolRegistry {
  private readonly definitions: Map<string, RegisteredTool>;
  constructor(tools: RegisteredTool[], private readonly timeoutMs = 120_000, private readonly cap = 64 * 1024,
    private readonly hooks = new HookRunner(), private readonly dynamic?: (signal: AbortSignal) => Promise<RegisteredTool[]>) {
    this.definitions = new Map(tools.map(t => [t.model.name, t]));
    if (tools.length !== this.definitions.size) throw new AppError('E_TOOL_REGISTRY', 'Duplicate tool name');
  }
  async snapshot(signal: AbortSignal) {
    if (!this.dynamic) return this;
    const additions = await this.dynamic(signal);
    return new ToolRegistry([...this.definitions.values(), ...additions], this.timeoutMs, this.cap, this.hooks);
  }
  models(commander: boolean) { return [...this.definitions.values()].filter(t => commander || !t.commanderOnly).map(t => t.model); }
  readOnly(name: string) { return this.definitions.get(name)?.readOnly === true; }
  async execute(name: string, input: unknown, ctx: ToolContext, events?: CallEvents): Promise<ToolResult> {
    const def = this.definitions.get(name);
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(new AppError('E_RUNTIME_TOOL_TIMEOUT', 'Tool deadline exceeded', true)), Math.min(300_000, def?.timeoutMs ?? this.timeoutMs));
    const signal = AbortSignal.any([ctx.signal, deadline.signal]);
    const call = { name, input }, start = performance.now();
    const context: ToolContext = { ...ctx, signal, ...(events && { onOutput: (stream, text) => {
      if (signal.aborted) return;
      ctx.onOutput?.(stream, text);
      events.emit({ type: 'tool.output', id: events.id, name, stream, text });
    } }) };
    const failure = (err: unknown): ToolResult => {
      const code = err instanceof AppError ? err.code : err instanceof z.ZodError ? 'E_TOOL_INPUT' : 'E_TOOL';
      return { text: JSON.stringify({ code, message: (err instanceof Error ? err.message : String(err)).slice(0, 4096),
        ...(err instanceof AppError && err.details && { details: err.details }) }), isError: true };
    };
    try {
      const execute = async (): Promise<ToolResult> => {
        signal.throwIfAborted();
        if (!def || (def.commanderOnly && !ctx.commander)) throw new AppError('E_TOOL_UNKNOWN', 'Tool is unavailable in this run');
        await this.hooks.beforeToolCall(call, context);
        const value = await def.run(input, context);
        if (value instanceof RichResult) return { ...value };
        return { text: typeof value === 'string' ? value : JSON.stringify(value), isError: false };
      };
      const result = await abortable(execute(), signal).catch(failure);
      signal.throwIfAborted();
      await abortable(this.hooks.afterToolCall({ ...call, result, durationMs: performance.now() - start }, context), signal);
      return { ...result, text: await abortable(limitOutput(result.text, this.cap, context), signal) };
    } catch (err) {
      ctx.signal.throwIfAborted();
      return failure(err);
    } finally { clearTimeout(timer); }
  }
}
