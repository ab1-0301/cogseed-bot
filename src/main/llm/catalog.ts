import type { Api, Model } from '@earendil-works/pi-ai';
import type { InvokeOutput } from '../../shared/ipc-contract';

export type Provider = InvokeOutput<'models.providers.list'>['providers'][number];
type Definition = Provider & { api: Api; context: number; output: number };
export const catalog: readonly Definition[] = [
  {
    providerId: 'anthropic', label: 'Anthropic', baseUrl: 'https://api.anthropic.com', api: 'anthropic-messages',
    models: ['claude-sonnet-4-6', 'claude-haiku-4-5'], context: 200_000, output: 8192
  },
  {
    providerId: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', api: 'openai-responses',
    models: ['gpt-5.4', 'gpt-5.4-mini'], context: 272_000, output: 8192
  },
  {
    providerId: 'google', label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', api: 'google-generative-ai',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro'], context: 1_048_576, output: 8192
  },
  {
    providerId: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', api: 'openai-completions',
    models: ['deepseek-v4-flash', 'deepseek-v4-pro'], context: 128_000, output: 8192
  },
  {
    providerId: 'openai-compatible', label: 'OpenAI-compatible', baseUrl: 'https://api.openai.com/v1',
    api: 'openai-completions', models: [], context: 32_768, output: 4096
  },
  {
    providerId: 'ollama', label: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1',
    api: 'openai-completions', models: ['qwen3:8b'], context: 8192, output: 2048
  },
];

export async function loadModelMetadata() {
  const { getModels } = await import('@earendil-works/pi-ai/base');
  const models = new Map<string, Model<Api>>();
  for (const provider of ['anthropic', 'openai', 'google', 'deepseek'] as const) {
    for (const model of getModels(provider)) models.set(provider + '/' + model.id, model);
  }
  return models;
}

export function describeModel(provider: Provider, model: string, metadata: ReadonlyMap<string, Model<Api>>): Model<Api> {
  const def = catalog.find(entry => entry.providerId === provider.providerId);
  const known = metadata.get(provider.providerId + '/' + model);
  if (known) return { ...known, baseUrl: provider.baseUrl, maxTokens: Math.min(known.maxTokens, def?.output ?? 4096) };
  const image = /(?:vision|qwen.*vl|\bvl\b|llava|gemma[- ]?3|pixtral|gpt-5|gpt-4o|gpt-4\.1|claude|gemini)/iu.test(model);
  return {
    id: model, name: model, provider: provider.providerId, api: def?.api ?? 'openai-completions',
    baseUrl: provider.baseUrl, reasoning: false, input: image ? ['text', 'image'] : ['text'], contextWindow: def?.context ?? 32_768,
    maxTokens: def?.output ?? 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  };
}
