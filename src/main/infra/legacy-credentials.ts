import { createDecipheriv, createHash, pbkdf2 } from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';
import type Database from 'better-sqlite3';
import { invokeChannels } from '../../shared/ipc-contract';
import { catalog } from '../llm/catalog';
import { AppError } from './errors';
import type { SecretVault } from './secrets';
import type { LegacySource } from './legacy-source';
import { assertSafeExternalHttpUrl } from './http';

type Inspect = (id: string, operation: () => Promise<void> | void) => Promise<void>;
const record = z.record(z.unknown()), str = z.string().min(1);
function connectorGrant(secret: Record<string, unknown>, url?: string) {
  if (secret.grant) return secret.grant;
  if (!secret.oauth_grant) return;
  const grant = record.parse(secret.oauth_grant), client = record.safeParse(secret.dcr_client).data;
  if (grant.server_managed || grant.server_grant_id || (grant.refresh_token && !client))
    throw new AppError('E_OAUTH_EXCHANGE', 'Legacy grant requires its original authorization service');
  return {
    access: str.parse(grant.access_token), refresh: str.nullish().parse(grant.refresh_token) ?? undefined,
    expires: z.number().nullish().parse(grant.expires_at) ?? undefined,
    ...(client && { config: { clientId: str.parse(client.client_id), authorizationUrl: str.parse(client.authorization_endpoint),
      tokenUrl: str.parse(client.token_endpoint), clientSecret: client.client_secret, resource: client.resource ?? url } })
  };
}
export function records(input: unknown) {
  if (Array.isArray(input)) return input;
  const map = record.safeParse(input);
  return map.success ? Object.entries(map.data).map(([id, row]) => ({ id, ...record.safeParse(row).data })) : [];
}
async function decode(raw: string, vault: SecretVault, seeds: string[]) {
  if (raw.startsWith('ORKLSEC')) return vault.decrypt(raw);
  const bytes = Buffer.from(raw, 'base64'), magic = Buffer.from('ORKVAULT1');
  if (!bytes.subarray(0, magic.length).equals(magic)) return raw;
  for (const seed of seeds) {
    const key = await promisify(pbkdf2)(seed, 'cogseed/connectors/v1', 200_000, 32, 'sha256');
    try {
      const offset = magic.length, cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(offset, offset + 12));
      cipher.setAuthTag(bytes.subarray(offset + 12, offset + 28));
      return Buffer.concat([cipher.update(bytes.subarray(offset + 28)), cipher.final()]).toString();
    } catch { continue; } finally { key.fill(0); }
  }
  throw new AppError('E_SECRET_DECRYPT', 'Legacy credential cannot be authenticated');
}
export async function importCredentials(db: Database, cloud: LegacySource, local: LegacySource, uid: string, vault: SecretVault, inspect: Inspect) {
  const connectorConfig = await cloud.json('config/connectors.json', z.unknown());
  const connectionMap = record.safeParse(connectorConfig).data;
  for (const raw of records(connectionMap?.connections ?? connectionMap?.instances ?? connectorConfig)) await inspect('connector', async () => {
    const row = record.parse(raw), id = str.parse(row.id);
    const secret = typeof row.secrets_enc === 'string' ? record.parse(JSON.parse(await decode(row.secrets_enc, vault, ['connectors.instance\0' + uid + '\0' + id, uid]))) : row;
    const old = record.parse(secret.transport);
    const distinct = old.kind === 'stdio' ? { kind: old.kind, command: old.command, args: old.args ?? [], env: old.env, cwd: old.cwd }
      : { kind: old.kind, url: old.url, headers: old.headers };
    const config = invokeChannels['connectors.add'].input.parse({ display_name: row.display_name ?? id, transport: distinct });
    const transport = config.transport;
    const grant = connectorGrant(secret, transport.kind === 'stdio' ? undefined : transport.url);
    if (grant && (transport.kind === 'stdio' || (old.oauth_header_key && old.oauth_header_key !== 'Authorization') ||
      (old.oauth_header_scheme !== undefined && old.oauth_header_scheme !== 'Bearer')))
      throw new AppError('E_OAUTH_EXCHANGE', 'Legacy connector authentication requires its original transport adapter');
    const clientId = secret.clientId ?? record.safeParse(secret.dcr_client).data?.client_id;
    const summary = transport.kind === 'stdio' ? transport.command.split(/[\\/]/).at(-1) : assertSafeExternalHttpUrl(transport.url).origin;
    db.prepare('INSERT OR IGNORE INTO connectors VALUES (?,?,?,?,?,?)').run(id, config.display_name, transport.kind,
      Number(row.enabled !== false), JSON.stringify({ summary }), vault.encrypt(JSON.stringify({ transport,
        ...(grant ? { grant } : {}), ...(clientId ? { clientId } : {}) })));
  });
  const add = (raw: unknown, models: string[] = []) => {
    const row = record.parse(raw), id = str.parse(row.providerId ?? row.provider ?? row.id), known = catalog.find(p => p.providerId === id);
    const url = assertSafeExternalHttpUrl(str.parse(row.baseUrl ?? known?.baseUrl), true);
    if (url.protocol !== 'https:' && !['localhost','127.0.0.1','[::1]'].includes(url.hostname)) throw new AppError('E_PROVIDER_URL', 'Invalid provider URL');
    const names = models.length ? models : z.array(z.union([str, z.object({ id: str, enabled: z.boolean().optional() })])).parse(row.models ?? known?.models ?? [])
      .flatMap(m => typeof m === 'string' ? [m] : m.enabled === false ? [] : [m.id]);
    const base = url.href.replace(/\/$/, '');
    const existing = db.prepare<{ url: string }>('SELECT url FROM model_providers WHERE id=?').get(id);
    if (existing && existing.url.replace(/\/$/, '') !== base) throw new AppError('E_PROVIDER_URL', 'Credential endpoint differs from stored provider');
    const key = row.key ?? row.apiKey;
    const secret = key ? { key: str.parse(key) } : row.access ? { grant: { access: str.parse(row.access), refresh: row.refresh, expires: row.expires, config: row.config } } : undefined;
    if (secret && 'grant' in secret && secret.grant.refresh && !secret.grant.config) throw new AppError('E_OAUTH_EXCHANGE', 'Legacy refresh grant requires its original provider configuration');
    db.transaction(() => {
      db.prepare('INSERT OR IGNORE INTO model_providers VALUES (?,?,?,?)').run(id, str.parse(row.label ?? row.name ?? known?.label ?? id), base, JSON.stringify(names));
      if (!secret) return;
      const digest = createHash('sha256').update(secret.key ?? str.parse(secret.grant?.access)).digest('hex');
      db.prepare('INSERT OR IGNORE INTO model_keys(id,provider_id,digest,secret,expires) VALUES (?,?,?,?,?)')
        .run('legacy:' + id + ':' + digest, id, digest, vault.encrypt(JSON.stringify(secret)), typeof row.expires === 'number' ? row.expires : null);
    })();
  };
  for (const source of [cloud, local]) for (const file of ['config/providers.json', 'config/auth-profiles.json']) await inspect(file, async () => {
    const raw = await source.text(file);
    if (!raw) return;
    const account = await local.json('config/account.json', z.object({ user_id: str }).partial());
    const owners = [...new Set([account?.user_id ?? uid, uid])];
    const document: unknown = JSON.parse(await decode(raw, vault, owners.flatMap(id => ['auth.profiles\0' + id + '\0auth-profiles.json', id])));
    const data = record.safeParse(document).data;
    for (const raw of records(data?.customProviders ?? data?.providers ?? (Array.isArray(document) ? document : undefined))) await inspect('provider', () => add(raw));
    const entries = z.array(z.object({ profileId: str.optional(), model: str })).safeParse(data?.entries).data ?? [];
    for (const raw of records(data?.profiles)) await inspect('credential', () => {
      const row = record.parse(raw);
      add(row, entries.filter(e => e.profileId === row.id).map(e => e.model));
    });
  });
}
