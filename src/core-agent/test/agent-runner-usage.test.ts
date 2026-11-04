import { describe, expect, it } from 'vitest';
import { AgentRunner } from '../src/agent/runner.js';
import { createConfig } from '../src/config/loader.js';
import { ProviderRegistry } from '../src/providers/registry.js';
import type { LLMProvider } from '../src/providers/base.js';
import type { StreamEvent, Usage } from '../src/shared/types.js';
import { defineTool } from '../src/tools/base.js';

async function run(usages: Array<Partial<Usage> | undefined>, failAfter = false) {
  let round = 0;
  const provider: LLMProvider = {
    id: 'usage-fixture', name: 'Usage fixture',
    async complete() { throw new Error('Unexpected auxiliary request'); },
    async *stream(): AsyncIterable<StreamEvent> {
      if (round >= usages.length) throw new Error('synthetic terminal failure');
      const usage = usages[round++];
      const more = round < usages.length || failAfter;
      yield {
        type: 'message_end', stopReason: more ? 'tool_use' : 'end_turn', usage,
        content: more
          ? [{ type: 'tool_use', id: `call-${round}`, name: 'receipt', input: { round } }]
          : [{ type: 'text', text: 'Finished.' }],
      };
    },
    async validateAuth() { return true; },
  };
  const providers = new ProviderRegistry();
  providers.registerFactory(provider.id, () => provider);
  const runner = new AgentRunner({
    config: createConfig({ agent: { defaultProvider: provider.id, defaultModel: 'fixture', maxRetries: 0 } }),
    providers,
    tools: [defineTool({ name: 'receipt', description: 'Synthetic receipt', inputSchema: { type: 'object' },
      async execute() { return { content: 'Recorded.' }; },
    })],
  });
  return runner.run({ message: 'Track usage.' });
}

const bare = { inputTokens: 20, outputTokens: 5, totalTokens: 25 };
const cached = { inputTokens: 20, outputTokens: 5, cacheReadTokens: 100, cacheWriteTokens: 30, totalTokens: 155 };
const zero = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0 };

describe('runner cache accounting', () => {
  it('sums complete cache usage without changing uncached input; keeps the final call separate', async () => {
    const last = { inputTokens: 10, outputTokens: 4, cacheReadTokens: 70, cacheWriteTokens: 0, totalTokens: 84 };
    const { meta } = await run([cached, last]);
    expect(meta.usage).toStrictEqual({ inputTokens: 30, outputTokens: 9, cacheReadTokens: 170, cacheWriteTokens: 30, totalTokens: 239 });
    expect(meta.lastCallUsage).toStrictEqual(last);
    expect(meta.usage.inputTokens + meta.usage.cacheReadTokens! + meta.usage.cacheWriteTokens!).toBe(230);
    expect(meta.usage.totalTokens - meta.usage.outputTokens).toBe(230);
  });

  it.each([bare, zero, cached])('preserves missing, zero and positive cache counts on successful and failed runs: %j', async (usage) => {
    for (const failAfter of [false, true]) {
      const { meta } = await run([usage], failAfter);
      expect(meta.usage).toStrictEqual(usage);
      expect(meta.lastCallUsage).toStrictEqual(usage);
      expect(Boolean(meta.error)).toBe(failAfter);
    }
  });

  it.each([[bare, cached], [cached, bare]])('does not present partial cache sums as complete totals: %j', async (first, last) => {
    const { meta } = await run([first, last]);
    expect(meta.usage).toStrictEqual({ inputTokens: 40, outputTokens: 10, totalTokens: 180 });
    expect(meta.lastCallUsage).toStrictEqual(last);
  });

  it('tracks cache-read and cache-write completeness independently', async () => {
    const { meta } = await run([{ ...bare, cacheReadTokens: 0 }, { ...cached, cacheReadTokens: 0 }]);
    expect(meta.usage).toStrictEqual({ inputTokens: 40, outputTokens: 10, cacheReadTokens: 0, totalTokens: 180 });
  });

  it('does not invent cache counts when the stream omits usage', async () => {
    const { meta } = await run([undefined], true);
    expect(meta.usage).toStrictEqual({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
    expect(meta.lastCallUsage).not.toHaveProperty('cacheReadTokens');
    expect(meta.lastCallUsage).not.toHaveProperty('cacheWriteTokens');
  });

  it('does not report cache observations before any provider response', async () => {
    const { meta } = await run([]);
    expect(meta.usage).toStrictEqual({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
    expect(meta.lastCallUsage).toBeUndefined();
    expect(meta.error).toBeDefined();
  });
});

describe('cache count validity in the runner first response', () => {
  it.each([-1, 0.5, NaN, Infinity, -Infinity, '0', '100', Number.MAX_SAFE_INTEGER + 1])('sanitizes cache counts before final-call usage or first accumulation: %s', async (invalid) => {
    for (const failAfter of [false, true]) {
      const malformed = { ...bare, cacheReadTokens: invalid, cacheWriteTokens: invalid } as unknown as Usage;
      const { meta } = await run([malformed], failAfter);
      expect(meta.usage).toStrictEqual(bare);
      expect(meta.lastCallUsage).toStrictEqual(bare);
    }
  });
});
