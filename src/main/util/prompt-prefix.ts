/** Provider-prefix diagnostic digest (D07/WP6). Local only; ids/counts, no text. */
import { createHash } from 'node:crypto';

export interface PromptPrefixParts {
  systemRules: string;
  toolCatalog: readonly { name: string; description?: string }[];
  checkpointSummary?: string;
}

export function promptPrefixDigest(parts: PromptPrefixParts): string {
  return createHash('sha256')
    .update(parts.systemRules)
    .update('\u0000')
    .update(parts.toolCatalog.map(tool => `${tool.name}:${tool.description ?? ''}`).join('\n'))
    .update('\u0000')
    .update(parts.checkpointSummary ?? '')
    .digest('hex');
}

/** Capability source, never name-based inference; unknown endpoints send nothing. */
export function cacheRequestHints(capability: 'openai-auto-prefix' | 'anthropic-explicit' | 'unknown'): {
  explicitCacheControl: boolean;
  automaticPrefix: boolean;
} {
  if (capability === 'anthropic-explicit') return { explicitCacheControl: true, automaticPrefix: false };
  if (capability === 'openai-auto-prefix') return { explicitCacheControl: false, automaticPrefix: true };
  return { explicitCacheControl: false, automaticPrefix: false };
}

/** Anthropic explicit cache breakpoint on the stable system block only. */
export function anthropicSystemWithCache(
  system: string | undefined,
  cacheMode: 'none' | 'auto_prefix' | 'explicit' | undefined,
): Record<string, unknown> {
  if (!system) return {};
  if (cacheMode !== 'explicit') return { system };
  return { system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }] };
}
