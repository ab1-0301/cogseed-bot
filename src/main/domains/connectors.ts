import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type Database from 'better-sqlite3';
import { discoverOAuthServerInfo, registerClient } from '@modelcontextprotocol/sdk/client/auth.js';
import type { InvokeInput, InvokeOutput } from '../../shared/ipc-contract';
import { AppError } from '../infra/errors';
import { createLogger } from '../infra/logger';
import { assertNonPrivateHost, assertSafeExternalHttpUrl } from '../infra/http';
import { required } from '../infra/records';
import type { SecretVault } from '../infra/secrets';
import { redirectUri, type Grant, type OAuthManager } from '../llm/oauth';
import type { Push } from '../infra/events';
import { McpClient, type Elicit, type Transport } from './mcp-client';

type Item = InvokeOutput<'connectors.list'>['instances'][number];
type Row = { id: string; display_name: string; kind: Transport['kind']; enabled: number; metadata: string; secrets_enc: string };
type Secrets = { transport: Transport; grant?: Grant; clientId?: string };
type Connection = { mcp: McpClient; controller: AbortController; ready: Promise<void>; status: Item['status']; tools: Awaited<ReturnType<McpClient['tools']>> };
export class Connectors {
  private readonly sessions = new Map<string, Connection>();
  private readonly closing = new Map<string, Promise<void>>();
  private readonly refreshes = new Map<string, Promise<string>>();
  private readonly stop = new AbortController();
  constructor(private readonly db: Database, private readonly vault: SecretVault, private readonly oauth: OAuthManager,
    private readonly http: typeof fetch, private readonly node: string, private readonly push?: Push,
    private readonly elicit?: (name: string, ...args: Parameters<Elicit>) => ReturnType<Elicit>) { }
  private row(id: string) { return required(this.db.prepare<Row>('SELECT * FROM connectors WHERE id=?').get(id), 'Connector'); }
  name(id: string) { return this.row(id).display_name; }
  private secret(id: string): Secrets { return JSON.parse(this.vault.decrypt(this.row(id).secrets_enc)); }
  private store(id: string, value: Secrets) { this.db.prepare('UPDATE connectors SET secrets_enc=? WHERE id=?').run(this.vault.encrypt(JSON.stringify(value)), id); }
  private item(row: Row): Item {
    return {
      id: row.id, display_name: row.display_name, enabled: Boolean(row.enabled),
      status: this.sessions.get(row.id)?.status ?? { kind: 'disconnected' }, transport: { kind: row.kind, summary: JSON.parse(row.metadata).summary }
    };
  }
  list() { return this.db.prepare<Row>('SELECT * FROM connectors ORDER BY display_name,id').all().map(row => this.item(row)); }
  private async token(id: string) {
    const { grant } = this.secret(id);
    if (!grant) return;
    if (!grant.expires || grant.expires > Date.now() + 30_000) return grant.access;
    const active = this.refreshes.get(id);
    if (active) return active;
    const refresh = this.oauth.refresh(grant).then(next => {
      this.store(id, { ...this.secret(id), grant: next });
      return next.access;
    }).finally(() => this.refreshes.delete(id));
    this.refreshes.set(id, refresh);
    return refresh;
  }
  private async connect(id: string): Promise<McpClient> {
    const closing = this.closing.get(id);
    if (closing) { await closing; return this.connect(id); }
    this.stop.signal.throwIfAborted();
    if (!this.row(id).enabled) throw new AppError('E_MCP_DISABLED', 'Connector is disabled');
    const current = this.sessions.get(id);
    if (current && ['connected', 'connecting'].includes(current.status.kind)) {
      await current.ready;
      return current.mcp;
    }
    if (current) {
      await this.disconnect(id);
      return this.connect(id);
    }
    const controller = new AbortController(), name = this.name(id);
    const signal = AbortSignal.any([this.stop.signal, controller.signal]);
    const mcp = new McpClient(this.http, this.node, kind => {
      if (kind === 'tools') void refreshTools();
      this.push?.('connectors:changed', { id, kind });
    },
      (params, signal) => this.elicit?.(name, params, AbortSignal.any([signal, controller.signal])) ?? Promise.resolve({ action: 'decline' }));
    const session: Connection = { mcp, controller, ready: Promise.resolve(), status: { kind: 'connecting' }, tools: [] };
    let revision = 0;
    async function refreshTools() {
      const current = ++revision;
      try {
        const tools = await mcp.tools(signal);
        if (current === revision) session.tools = tools;
      } catch (err) {
        if (current === revision) session.tools = [];
        if (!signal.aborted) createLogger('connectors').warn('Unable to refresh tool catalog', { id, err });
      }
    }
    this.sessions.set(id, session);
    mcp.client.onclose = () => { session.status = { kind: 'disconnected' }; };
    session.ready = mcp.connect(this.secret(id).transport, () => this.token(id), signal)
      .then(async () => {
        controller.signal.throwIfAborted();
        if (mcp.client.getServerCapabilities()?.tools) await refreshTools();
        if (session.status.kind === 'connecting') session.status = { kind: 'connected' };
      })
      .catch(err => {
        session.status = { kind: 'error', message: err instanceof Error ? err.message : 'Connection failed' };
        throw err;
      });
    await session.ready;
    return mcp;
  }
  async verify() {
    const rows = this.list().filter(row => row.enabled);
    await Promise.allSettled(rows.map(async row => {
      const mcp = await this.connect(row.id);
      try { await mcp.client.ping({ signal: this.stop.signal, timeout: 8000 }); }
      catch (err) {
        const session = this.sessions.get(row.id);
        if (session?.mcp === mcp) session.status = { kind: 'degraded', message: (err as Error).message };
        throw err;
      }
    }));
    return this.list();
  }
  async add(input: InvokeInput<'connectors.add'>) {
    const id = randomUUID(), { transport } = input;
    if (transport.kind === 'streamable-http' || transport.kind === 'sse') await assertNonPrivateHost(assertSafeExternalHttpUrl(transport.url));
    const summary = transport.kind === 'stdio' ? basename(transport.command) : new URL(transport.url).origin;
    this.db.prepare('INSERT INTO connectors VALUES (?,?,?,1,?,?)').run(id, input.display_name, transport.kind, JSON.stringify({ summary }),
      this.vault.encrypt(JSON.stringify({ transport })));
    await Promise.allSettled([this.connect(id)]);
    return this.item(this.row(id));
  }
  private async disconnect(id: string) {
    const closing = this.closing.get(id);
    if (closing) return closing;
    const session = this.sessions.get(id);
    if (session) {
      session.status = { kind: 'disconnected' };
      session.controller.abort();
      const close = Promise.allSettled([session.ready]).then(() => session.mcp.close())
        .finally(() => { this.sessions.delete(id); this.closing.delete(id); });
      this.closing.set(id, close);
      await close;
    }
  }
  async enable(id: string, enabled: boolean) {
    this.row(id);
    this.db.prepare('UPDATE connectors SET enabled=? WHERE id=?').run(Number(enabled), id);
    if (enabled) await this.connect(id); else await this.disconnect(id);
  }
  async remove(id: string) {
    this.db.prepare('DELETE FROM connectors WHERE id=?').run(id);
    await this.disconnect(id);
  }
  private async listings<T>(signal: AbortSignal, load: (mcp: McpClient) => Promise<T[]>) {
    signal.throwIfAborted();
    const results = await Promise.allSettled(this.list().filter(row => row.enabled).map(async item =>
      (await load(await this.connect(item.id))).map(value => ({ ...value, connector_id: item.id, connector_name: item.display_name }))));
    signal.throwIfAborted();
    return results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
  }
  tools(signal: AbortSignal) {
    return this.listings(signal, async mcp => (await mcp.tools(signal)).map(({ name, description, inputSchema }) => ({ name, description, inputSchema })));
  }
  connectedTools(signal: AbortSignal) {
    signal.throwIfAborted();
    return this.list().filter(c => c.enabled && c.status.kind === 'connected').flatMap(c =>
      this.sessions.get(c.id)!.tools.map(t => ({ ...t, connector_id: c.id, connector_name: c.display_name })));
  }
  resources(signal: AbortSignal) { return this.listings(signal, mcp => mcp.resources(signal)); }
  prompts(signal: AbortSignal) { return this.listings(signal, mcp => mcp.prompts(signal)); }
  async readResource(id: string, uri: string, signal: AbortSignal) {
    signal.throwIfAborted();
    return (await this.connect(id)).readResource(uri, signal);
  }
  async getPrompt(id: string, name: string, args: Record<string, string>, signal: AbortSignal) {
    signal.throwIfAborted();
    return (await this.connect(id)).getPrompt(name, args, signal);
  }
  async call(id: string, name: string, args: Record<string, unknown>, signal: AbortSignal) {
    signal.throwIfAborted();
    return (await this.connect(id)).call(name, args, signal);
  }
  async startOAuth(id: string) {
    const secret = this.secret(id);
    if (secret.transport.kind !== 'streamable-http' && secret.transport.kind !== 'sse') throw new AppError('E_MCP_OAUTH', 'OAuth requires an HTTP connector');
    const resource = secret.transport.url;
    const info = await discoverOAuthServerInfo(resource, { fetchFn: this.http });
    const meta = required(info.authorizationServerMetadata, 'OAuth authorization server metadata');
    const clientId = secret.clientId ?? (await registerClient(info.authorizationServerUrl, {
      metadata: meta, fetchFn: this.http,
      clientMetadata: {
        redirect_uris: [redirectUri], client_name: 'CogSeed', grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'], token_endpoint_auth_method: 'none'
      }
    })).client_id;
    this.store(id, { ...secret, clientId });
    return this.oauth.start({
      clientId, authorizationUrl: meta.authorization_endpoint, tokenUrl: meta.token_endpoint, resource,
      scope: info.resourceMetadata?.scopes_supported?.join(' ')
    }, async grant => {
      this.store(id, { ...this.secret(id), grant });
      await this.disconnect(id);
      if (this.row(id).enabled) await this.connect(id);
    });
  }
  async dispose() {
    this.stop.abort();
    await Promise.all([...this.sessions.keys()].map(id => this.disconnect(id)));
  }
}
