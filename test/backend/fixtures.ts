import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Api, AssistantMessage, Context, Model } from '@earendil-works/pi-ai';
import { openStateDb } from '../../src/main/infra/db';
import { userPaths } from '../../src/main/infra/paths';
import { SecretVault } from '../../src/main/infra/secrets';
import { Attachments } from '../../src/main/domains/attachments';
import { Bots } from '../../src/main/domains/bots';
import { Knowledge } from '../../src/main/domains/knowledge';
import { Settings } from '../../src/main/domains/settings';
import { Spaces } from '../../src/main/domains/spaces';
import { Conversations } from '../../src/main/orchestration/conversations';
import type { ToolContext } from '../../src/main/tools/registry';
import type { LlmGateway } from '../../src/main/llm/gateway';
import type { GatewayEvent } from '../../src/main/llm/completions';

export async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'cogseed-wave3b-'));
  const paths = userPaths('test-user', join(root, 'data'));
  await Promise.all([paths.local, paths.skills, paths.artifacts, paths.attachments, paths.contexts, paths.workspace].map(p => mkdir(p, { recursive: true })));
  const db = openStateDb(paths.stateDb), settings = new Settings(db);
  const bots = new Bots(db, () => settings.language()), attachments = new Attachments(db, paths.attachments);
  const spaces = new Spaces(db, paths.workspace, join(root, 'data')), threads = new Conversations(db, attachments);
  const knowledge = new Knowledge(db, () => undefined);
  return { db, paths, root, bots, settings, spaces, attachments, threads, knowledge,
    close: async () => { db.close(); await rm(root, { recursive: true, force: true }); } };
}

export function fixtureVault(root: string) {
  // Stand in for the OS keychain only. The vault still generates a key and authenticates real ciphertexts.
  return SecretVault.open(root, { storage: {
    isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: value => Buffer.from(value), decryptString: value => value.toString('utf8')
  } });
}

export const model: Model<'openai-completions'> = {
  id: 'test-model', name: 'Test model', api: 'openai-completions', provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1',
  reasoning: true, input: ['text', 'image'], contextWindow: 16384, maxTokens: 2048, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
};
export function answer(content: AssistantMessage['content'], reason: AssistantMessage['stopReason'] = 'stop'): AssistantMessage {
  return { role: 'assistant', content, stopReason: reason, api: model.api, model: model.id, provider: model.provider, timestamp: 1,
    usage: { input: 2, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { ...model.cost, total: 0 } } };
}
export function gateway(reply: (context: Context, model: Model<Api>) => AssistantMessage, selected: Model<Api> = model): Pick<LlmGateway, 'auth' | 'stream'> {
  return {
    auth: { select: () => selected, keys: () => [], token: async () => '', success: () => undefined, cooldown: () => undefined },
    async *stream(current, context): AsyncGenerator<GatewayEvent> { yield { type: 'final', message: reply(context, current) }; }
  };
}
export function scope(workspace: string, signal = new AbortController().signal): ToolContext {
  return { runId: 'run', cid: 'cid', botId: 'personal-assistant', spaceId: null, commander: true, workspace,
    protectedRoots: [], attachmentFiles: [], mode: 'all_files_auto', signal, ask: async (_request, _signal, fallback) => { if (fallback !== 'allow') throw new Error('Unexpected approval'); } };
}
