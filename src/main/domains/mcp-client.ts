import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { ElicitRequestSchema, ToolListChangedNotificationSchema, ResourceListChangedNotificationSchema,
  PromptListChangedNotificationSchema, CallToolResultSchema, type CallToolResult, type ElicitRequestFormParams, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import type { InvokeInput } from '../../shared/ipc-contract';
import { buildSanitizedEnv, cliSearchPath } from '../infra/sandbox';
import { assertNonPrivateHost, assertSafeExternalHttpUrl } from '../infra/http';
import { AppError } from '../infra/errors';
import { abortable } from '../infra/events';

export type Transport = InvokeInput<'connectors.add'>['transport'];
export type ListingKind = 'tools' | 'resources' | 'prompts';
export type Elicit = (params: ElicitRequestFormParams, signal: AbortSignal) => Promise<ElicitResult>;

async function pages<T>(load: (page: { cursor?: string }) => Promise<{ items: T[]; nextCursor?: string | undefined }>) {
  const items: T[] = [], seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await load(cursor === undefined ? {} : { cursor });
    items.push(...page.items);
    cursor = page.nextCursor;
    if (cursor !== undefined && seen.has(cursor)) throw new AppError('E_MCP_CURSOR', 'Connector repeated a listing cursor');
    if (cursor !== undefined) seen.add(cursor);
  } while (cursor !== undefined);
  return items;
}

export class McpClient {
  readonly client = new Client({ name: 'CogSeed', version: '2.0.0' }, { capabilities: { elicitation: {} } });
  constructor(private readonly http: typeof fetch, private readonly node: string, changed?: (kind: ListingKind) => void, elicit?: Elicit) {
    this.client.setNotificationHandler(ToolListChangedNotificationSchema, () => changed?.('tools'));
    this.client.setNotificationHandler(ResourceListChangedNotificationSchema, () => changed?.('resources'));
    this.client.setNotificationHandler(PromptListChangedNotificationSchema, () => changed?.('prompts'));
    this.client.setRequestHandler(ElicitRequestSchema, ({ params }, { signal }) =>
      params.mode !== 'url' && elicit ? elicit(params, signal) : { action: 'decline' });
  }
  async connect(config: Transport, token: () => Promise<string | undefined>, signal: AbortSignal) {
    let transport;
    if (config.kind === 'stdio') {
      transport = new StdioClientTransport({
        command: config.command === 'node' ? this.node : config.command, args: config.args,
        env: buildSanitizedEnv({ PATH: await cliSearchPath(), ...config.env }) as Record<string, string>, stderr: 'ignore', ...(config.cwd ? { cwd: config.cwd } : {})
      });
    } else {
      const endpoint = assertSafeExternalHttpUrl(config.url);
      await assertNonPrivateHost(endpoint);
      const headers = config.headers ?? {};
      const transportFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = new Request(input, init);
        if (new URL(req.url).origin !== endpoint.origin) throw new AppError('E_MCP_ORIGIN', 'Unexpected connector origin');
        const bearer = await token();
        Object.entries(headers).forEach(([key, value]) => req.headers.set(key, value));
        if (bearer) req.headers.set('Authorization', 'Bearer ' + bearer);
        return this.http(req);
      };
      transport = config.kind === 'sse' ? new SSEClientTransport(endpoint, { requestInit: { headers }, fetch: transportFetch }) : new StreamableHTTPClientTransport(endpoint, {
        fetch: transportFetch, reconnectionOptions: { initialReconnectionDelay: 500, maxReconnectionDelay: 15_000, reconnectionDelayGrowFactor: 2, maxRetries: 3 }
      });
    }
    const handshake = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
    try {
      handshake.throwIfAborted();
      await abortable(this.client.connect(transport as Parameters<Client['connect']>[0], { signal: handshake, timeout: 15_000 }), handshake);
    }
    catch (err) {
      await transport.close();
      throw err;
    }
  }
  tools(signal: AbortSignal) {
    return pages(async cursor => {
      const { tools, nextCursor } = await this.client.listTools(cursor, { signal, timeout: 15_000 });
      return { items: tools, nextCursor };
    });
  }
  resources(signal: AbortSignal) {
    return pages(async cursor => {
      const { resources, nextCursor } = await this.client.listResources(cursor, { signal, timeout: 15_000 });
      return { items: resources, nextCursor };
    });
  }
  readResource(uri: string, signal: AbortSignal) {
    return this.client.readResource({ uri }, { signal, timeout: 15_000 });
  }
  prompts(signal: AbortSignal) {
    return pages(async cursor => {
      const { prompts, nextCursor } = await this.client.listPrompts(cursor, { signal, timeout: 15_000 });
      return { items: prompts, nextCursor };
    });
  }
  getPrompt(name: string, args: Record<string, string>, signal: AbortSignal) {
    return this.client.getPrompt({ name, arguments: args }, { signal, timeout: 15_000 });
  }
  call(name: string, args: Record<string, unknown>, signal: AbortSignal) {
    return this.client.callTool({ name, arguments: args }, CallToolResultSchema, { signal, timeout: 15_000 }) as Promise<CallToolResult>;
  }
  close() { return this.client.close(); }
}
