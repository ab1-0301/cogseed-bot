import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../infra/errors';
import { assertNonPrivateHost, assertSafeExternalHttpUrl } from '../infra/http';

export const redirectUri = 'cogseed://oauth/callback';
export interface OAuthConfig {
  clientId: string; authorizationUrl: string; tokenUrl: string; scope?: string | undefined;
  resource?: string; clientSecret?: string;
}
export interface Grant { access: string; refresh?: string; expires?: number; config: OAuthConfig }
type Commit = (grant: Grant) => void | Promise<void>;
interface Pending { state: Buffer; verifier: string; expires: number; config: OAuthConfig; commit: Commit }
const token = z.object({
  access_token: z.string().min(1), refresh_token: z.string().min(1).optional(),
  expires_in: z.preprocess(value => typeof value === 'string' && value.trim() ? Number(value) : value, z.number().finite().positive().optional()), token_type: z.string().regex(/^bearer$/i).optional()
});

async function endpoint(raw: string) {
  const url = assertSafeExternalHttpUrl(raw);
  await assertNonPrivateHost(url);
  return url;
}

export class OAuthManager {
  private readonly pending = new Set<Pending>();
  private readonly stop = new AbortController();
  constructor(private readonly http: typeof fetch) { }

  async start(config: OAuthConfig, commit: Commit) {
    const [url] = await Promise.all([endpoint(config.authorizationUrl), endpoint(config.tokenUrl)]);
    this.stop.signal.throwIfAborted();
    for (const item of this.pending) if (item.expires <= Date.now()) this.pending.delete(item);
    if (this.pending.size >= 32) throw new AppError('E_OAUTH_LIMIT', 'Too many pending authorizations');
    const state = randomBytes(32);
    const verifier = randomBytes(64).toString('base64url');
    const fields = {
      client_id: config.clientId, redirect_uri: redirectUri, response_type: 'code', state: state.toString('hex'),
      code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      ...(config.scope && { scope: config.scope }), ...(config.resource && { resource: config.resource })
    };
    for (const [key, value] of Object.entries(fields)) url.searchParams.set(key, value);
    this.pending.add({ config, commit, state, verifier, expires: Date.now() + 300_000 });
    return url.href;
  }

  async complete(raw: string) {
    const url = new URL(raw);
    if (url.protocol + '//' + url.host + url.pathname !== redirectUri || url.username || url.password)
      throw new AppError('E_OAUTH_CALLBACK', 'Invalid callback');
    const state = url.searchParams.get('state');
    if (!state || !/^[0-9a-f]{64}$/.test(state)) throw new AppError('E_OAUTH_STATE', 'Invalid OAuth state');
    const bytes = Buffer.from(state, 'hex');
    const pending = Array.from(this.pending).find(item => timingSafeEqual(bytes, item.state));
    if (!pending || !this.pending.delete(pending) || pending.expires <= Date.now()) throw new AppError('E_OAUTH_STATE', 'Unknown or expired OAuth state');
    const code = url.searchParams.get('code');
    if (!code) throw new AppError('E_OAUTH_DENIED', url.searchParams.get('error_description') ?? url.searchParams.get('error') ?? 'Authorization was declined');
    const grant = await this.exchange(pending.config, { grant_type: 'authorization_code', code, code_verifier: pending.verifier, redirect_uri: redirectUri });
    this.stop.signal.throwIfAborted();
    await pending.commit(grant);
  }

  async refresh(grant: Grant) {
    if (!grant.refresh) throw new AppError('E_OAUTH_EXPIRED', 'Authorization must be renewed');
    const next = await this.exchange(grant.config, { grant_type: 'refresh_token', refresh_token: grant.refresh });
    return { ...next, refresh: next.refresh ?? grant.refresh };
  }

  private async exchange(config: OAuthConfig, fields: Record<string, string>): Promise<Grant> {
    const url = await endpoint(config.tokenUrl);
    const body = new URLSearchParams({
      ...fields, client_id: config.clientId, ...(config.resource && { resource: config.resource }),
      ...(config.clientSecret && { client_secret: config.clientSecret })
    });
    const headers = new Headers({ Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' });
    if (config.clientSecret) {
      headers.set('Authorization', 'Basic ' + Buffer.from(config.clientId + ':' + config.clientSecret).toString('base64'));
      body.delete('client_secret');
    }
    const response = await this.http(url, { method: 'POST', headers, body, redirect: 'error', signal: this.stop.signal });
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 4096);
      throw new AppError('E_OAUTH_EXCHANGE', 'Token endpoint returned HTTP ' + response.status + (detail ? ': ' + detail : ''), response.status >= 500, { status: response.status, body: detail });
    }
    const payload: unknown = await response.json();
    if (payload && typeof payload === 'object' && 'error' in payload) throw new AppError('E_OAUTH_EXCHANGE', 'OAuth token exchange failed');
    const parsed = token.safeParse(payload);
    if (!parsed.success) throw new AppError('E_OAUTH_EXCHANGE', 'Invalid token response', false, { status: response.status });
    const value = parsed.data;
    return {
      config, access: value.access_token, ...(value.refresh_token && { refresh: value.refresh_token }),
      ...(value.expires_in && { expires: Date.now() + value.expires_in * 1000 })
    };
  }
  dispose() {
    this.pending.clear();
    this.stop.abort();
  }
}
