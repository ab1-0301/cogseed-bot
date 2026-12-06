import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { InvokeInput, InvokeOutput } from '../../shared/ipc-contract';
import type { SecretVault } from '../infra/secrets';
import { AppError } from '../infra/errors';
import { assertNonPrivateHost, assertSafeExternalHttpUrl } from '../infra/http';
import { required } from '../infra/records';
import { catalog, describeModel, type loadModelMetadata, type Provider } from './catalog';
import type { Grant, OAuthConfig, OAuthManager } from './oauth';

type Profile = { id: string; label: string; url: string; models: string };
type Credential = { id: string; secret: string; expires: number | null };
type Secret = { key: string } | { grant: Grant };
const toProvider = (row: Profile): Provider => ({ providerId: row.id, label: row.label, baseUrl: row.url, models: JSON.parse(row.models) });

export class AuthStore {
  private readonly refreshing = new Map<string, Promise<string>>();
  constructor(private readonly db: Database, private readonly vault: SecretVault, private readonly oauth: OAuthManager,
    private readonly metadata: Awaited<ReturnType<typeof loadModelMetadata>>) {
    const add = db.prepare('INSERT OR IGNORE INTO model_providers VALUES (?,?,?,?)');
    db.transaction(() => {
      for (const p of catalog) {
        add.run(p.providerId, p.label, p.baseUrl, JSON.stringify(p.models));
        const current = db.prepare<{ models: string }>('SELECT models FROM model_providers WHERE id=?').get(p.providerId);
        if (current) {
          const models = [...new Set([...JSON.parse(current.models) as string[], ...p.models])];
          db.prepare('UPDATE model_providers SET models=? WHERE id=?').run(JSON.stringify(models), p.providerId);
        }
      }
      db.prepare("INSERT INTO settings VALUES ('models.catalog.v2','true') ON CONFLICT(key) DO UPDATE SET value='true'").run();
    })();
  }
  providers() { return this.db.prepare<Profile>('SELECT * FROM model_providers ORDER BY rowid').all().map(toProvider); }
  provider(id: string) { return toProvider(required(this.db.prepare<Profile>('SELECT * FROM model_providers WHERE id=?').get(id), 'Model provider')); }

  async save(input: InvokeInput<'models.providers.save'>) {
    const def = catalog.find(p => p.providerId === input.providerId);
    if (def && def.providerId !== 'openai-compatible' && def.baseUrl !== input.baseUrl)
      throw new AppError('E_PROVIDER_URL', 'Use a custom provider ID for a different endpoint');
    const parsed = assertSafeExternalHttpUrl(input.baseUrl, true);
    const loopback = parsed.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
    if (parsed.protocol !== 'https:' && !(loopback && ['ollama', 'openai-compatible'].includes(input.providerId)))
      throw new AppError('E_PROVIDER_URL', 'HTTP is allowed only for explicitly saved loopback model providers');
    if (!loopback) await assertNonPrivateHost(parsed);
    this.db.transaction(() => {
      const old = this.db.prepare<{ url: string }>('SELECT url FROM model_providers WHERE id=?').get(input.providerId);
      if (old && old.url !== input.baseUrl) this.db.prepare('DELETE FROM model_keys WHERE provider_id=?').run(input.providerId);
      this.db.prepare(`INSERT INTO model_providers VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET
        label=excluded.label,url=excluded.url,models=excluded.models`).run(input.providerId, input.label, input.baseUrl, JSON.stringify(input.models));
      if (input.providerId === 'ollama') this.db.prepare("INSERT OR REPLACE INTO settings VALUES ('models.ollama.enabled','true')").run();
      if (input.apiKey) this.add(input.providerId, { key: input.apiKey }, createHash('sha256').update(input.apiKey).digest('hex'));
    })();
  }
  remove(id: string) {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM model_providers WHERE id=?').run(id);
      if (id === 'ollama') this.db.prepare("DELETE FROM settings WHERE key='models.ollama.enabled'").run();
    })();
  }
  private add(id: string, secret: Secret, digest: string) {
    this.db.prepare(`INSERT INTO model_keys(id,provider_id,digest,secret,expires) VALUES (?,?,?,?,?)
      ON CONFLICT(provider_id,digest) DO UPDATE SET secret=excluded.secret,expires=excluded.expires,failures=0,retry_at=0`)
      .run(randomUUID(), id, digest, this.vault.encrypt(JSON.stringify(secret)), 'grant' in secret ? secret.grant.expires ?? null : null);
  }
  startOAuth(id: string, config: OAuthConfig) {
    const { baseUrl } = this.provider(id);
    return this.oauth.start(config, grant => {
      if (this.provider(id).baseUrl !== baseUrl) throw new AppError('E_PROVIDER_CHANGED', 'Provider endpoint changed during authorization');
      this.add(id, { grant }, 'oauth:' + config.clientId);
    });
  }
  listModelAuthorizations(): InvokeOutput<'modelAuthorizations.list'>['authorizations'] {
    return this.providers().flatMap(p => {
      const rows = this.db.prepare<Credential>('SELECT id,secret,expires FROM model_keys WHERE provider_id=?').all(p.providerId);
      if (!rows.length && !(p.providerId === 'ollama' && this.db.prepare("SELECT 1 FROM settings WHERE key='models.ollama.enabled'").get())) return [];
      return [{
        authorizationId: p.providerId, providerId: p.providerId, label: p.label,
        models: p.models.map(model => ({ entryId: p.providerId + '/' + model, model })), enabledModels: p.models,
        oauthExpired: rows.length > 0 && rows.every(row => {
          const secret: Secret = JSON.parse(this.vault.decrypt(row.secret));
          return 'grant' in secret && !secret.grant.refresh && row.expires !== null && row.expires <= Date.now();
        })
      }];
    });
  }
  select(config: { provider?: string | undefined; model?: string | undefined }) {
    const id = config.provider ?? required(this.listModelAuthorizations().find(p => p.enabledModels.length), 'Authorized model').providerId;
    const p = this.provider(id);
    const name = config.model ?? required(p.models[0], 'Model');
    if (!p.models.includes(name)) throw new AppError('E_MODEL', 'Model is not enabled for this provider');
    return describeModel(p, name, this.metadata);
  }
  keys(id: string) {
    const keys = this.db.prepare<Credential>('SELECT id,secret,expires FROM model_keys WHERE provider_id=? AND retry_at<=? ORDER BY used_at,rowid')
      .all(id, Date.now());
    if (!keys.length && id !== 'ollama') {
      const next = this.db.prepare<{ retry_at: number }>('SELECT min(retry_at) retry_at FROM model_keys WHERE provider_id=?').get(id);
      const retryAfterMs = Math.max(0, (next?.retry_at ?? 0) - Date.now());
      throw new AppError('E_MODEL_AUTH', 'No available credential for ' + id + (retryAfterMs ? '. Retry after ' + Math.ceil(retryAfterMs / 1000) + ' seconds' : ''), true, { retryAfterMs });
    }
    return keys;
  }
  async token(key: Credential) {
    const parsed: Secret = JSON.parse(this.vault.decrypt(key.secret));
    this.db.prepare('UPDATE model_keys SET used_at=? WHERE id=?').run(Date.now(), key.id);
    if ('key' in parsed) return parsed.key;
    if (key.expires === null || key.expires > Date.now() + 30_000) return parsed.grant.access;
    const inflight = this.refreshing.get(key.id);
    if (inflight) return inflight;
    const operation = this.oauth.refresh(parsed.grant).then(grant => {
      this.db.prepare('UPDATE model_keys SET secret=?,expires=? WHERE id=?').run(this.vault.encrypt(JSON.stringify({ grant })), grant.expires ?? null, key.id);
      return grant.access;
    }).finally(() => this.refreshing.delete(key.id));
    this.refreshing.set(key.id, operation);
    return operation;
  }
  success(id: string) { this.db.prepare('UPDATE model_keys SET failures=0,retry_at=0 WHERE id=?').run(id); }
  cooldown(id: string, retryAfterMs = 0) {
    const now = Date.now();
    const row = this.db.prepare<{ retry_at: number }>(`UPDATE model_keys SET retry_at=?+max(?,min(300000,1000*(1 << min(failures,8)))),
      failures=failures+1 WHERE id=? RETURNING retry_at`).get(now, retryAfterMs, id);
    return row ? row.retry_at - now : 0;
  }
}
