/** SDK declarations preserve the public tool contract; retrieval lives in util. */
import type { AgentTool, ToolContext } from '#core-agent';
import {
  createToolResultReader, TOOL_RESULT_CHUNK_DEFAULT_TOKENS, TOOL_RESULT_CHUNK_MAX_TOKENS,
  TOOL_RESULT_ROUND_MAX_TOKENS, type ResultReadLedger,
} from '../../util/tool-result-reader';
export {
  resolveToolResultRef, TOOL_RESULT_CHUNK_DEFAULT_TOKENS, TOOL_RESULT_CHUNK_MAX_TOKENS,
  TOOL_RESULT_SEARCH_MAX_TOKENS, TOOL_RESULT_ROUND_MAX_TOKENS,
} from '../../util/tool-result-reader';
export type ToolResultReadLedger = ResultReadLedger;

type ToolResultToolsOpts = {
  toolResultsDir: string;
};

export function createToolResultTools(opts: ToolResultToolsOpts): AgentTool[] {
  return [createSearchTool(opts), createReadChunkTool(opts)];
}

function createSearchTool(opts: ToolResultToolsOpts): AgentTool {
  return {
    name: 'tool_result_search',
    description: 'Search a persisted oversized tool result by ref. Use before reading exact chunks; returns bounded relevant excerpts, never the whole result.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'Opaque ref from <persisted-output ref="...">.' },
        query: { type: 'string', description: 'Specific text, symbol, error, field, or topic to find.' },
      },
      required: ['ref', 'query'],
    },
    async execute(input, ctx) {
      return readerFor(opts, ctx).search({ ref: String(input.ref || '').trim(), query: String(input.query || '').trim() }, ctx.signal);
    },
  };
}

function createReadChunkTool(opts: ToolResultToolsOpts): AgentTool {
  return {
    name: 'tool_result_read_chunk',
    description: 'Read one exact bounded chunk from a persisted tool result. Requires a cursor; max 2K tokens. The per-step read budget is 4K tokens: issue at most two chunk reads per step, never batch several in one message, and continue with next_cursor from the previous result.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'Opaque ref from <persisted-output ref="...">.' },
        cursor: { type: 'number', description: '0-based character cursor. Start with 0.' },
        maxTokens: { type: 'number', description: 'Requested chunk size; clamped to 256-2000 tokens.' },
      },
      required: ['ref', 'cursor'],
    },
    async execute(input, ctx) {
      // The SDK number schema historically accepts fractions and falls back
      // for non-finite values; normalize here before the strict shared reader.
      const value = Number(input.maxTokens);
      const requested = Number.isFinite(value) ? Math.trunc(value) : TOOL_RESULT_CHUNK_DEFAULT_TOKENS;
      return readerFor(opts, ctx).readChunk({
        ref: String(input.ref || '').trim(), cursor: Number(input.cursor),
        maxTokens: Math.max(256, Math.min(requested, TOOL_RESULT_CHUNK_MAX_TOKENS)),
      }, ctx.signal);
    },
  };
}

function readerFor(opts: ToolResultToolsOpts, ctx: ToolContext) {
  // Historical standalone SDK calls may omit the runner ledger. Keep their
  // independent per-call budget/duplicate behavior; Runtime uses the required
  // util ledger directly and cannot enter this compatibility path.
  const ledger = readLedger(ctx) ?? { epoch: 0, remainingTokens: TOOL_RESULT_ROUND_MAX_TOKENS, readKeys: new Set<string>() };
  return createToolResultReader({ ...opts, ledger, authorize: () => ({
    sourceStatus: 'unknown', sourceIsError: false, sourceUnconfirmed: false,
  }) });
}

function readLedger(ctx: ToolContext): ToolResultReadLedger | null {
  const value = ctx.state.toolResultReadLedger;
  if (!value || typeof value !== 'object') return null;
  const record = value as Partial<ToolResultReadLedger>;
  if (!(record.readKeys instanceof Set) || !Number.isFinite(record.remainingTokens)) return null;
  return record as ToolResultReadLedger;
}
