/**
 * Hub client for the A2A contacts feature (dev bridge).
 *
 * The Hub is the authority for contact relationships (D-1). Until login-token
 * plumbing reaches this module, the client is enabled explicitly:
 *
 *   COGSEED_A2A_HUB_URL    e.g. http://127.0.0.1:4202
 *   COGSEED_A2A_HUB_TOKEN  an access token for the signed-in account
 *
 * With both set, `lookupPhone` asks the Hub; without them the local store keeps its
 * current behaviour, so the app never depends on a server being up.
 */

export interface HubLookupResult {
  registered: boolean;
  discoverable: boolean;
  is_contact: boolean;
}

interface HubConfig {
  baseUrl: string;
  token: string;
}

const TIMEOUT_MS = 5_000;

function config(): HubConfig | null {
  const baseUrl = String(process.env.COGSEED_A2A_HUB_URL || '').trim().replace(/\/+$/, '');
  const token = String(process.env.COGSEED_A2A_HUB_TOKEN || '').trim();
  if (!baseUrl || !token) return null;
  return { baseUrl, token };
}

export function hubConfigured(): boolean {
  return config() !== null;
}

async function request<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T | null> {
  const cfg = config();
  if (!cfg) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${cfg.baseUrl}${path}`, {
      method: init.method || (init.body ? 'POST' : 'GET'),
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${cfg.token}`,
      },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
      signal: controller.signal,
    });
    const json = (await res.json().catch(() => null)) as
      | { ok?: boolean; data?: T; error?: { code?: string } }
      | null;
    if (!res.ok || !json || json.ok === false) return null;
    return (json.data ?? null) as T | null;
  } catch {
    // 网络失败/超时一律回落：调用方继续用本地实现，界面不该因 Hub 不可用而报错。
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** 手机号 → 三个布尔（Hub 侧已做配额与版本闸门）。返回 null 表示"Hub 未配置/不可用"。 */
export async function hubLookupPhone(phone: string): Promise<HubLookupResult | null> {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return null;
  const data = await request<HubLookupResult>('/api/v1/a2a/lookup', { body: { phone: digits } });
  if (!data) return null;
  return {
    registered: data.registered === true,
    discoverable: data.discoverable === true,
    is_contact: data.is_contact === true,
  };
}

// ── 关系链路（申请 / 列表 / 通过 / 删除）─────────────────────────────
// 返回 null 一律表示"Hub 未配置或不可用"，调用方回落到本地实现。

export interface HubContact {
  accountId: string;
  name: string;
  online: boolean;
}

export interface HubRequest {
  requestId: string;
  direction: 'in' | 'out';
  peerAccountId: string;
  peerName?: string;
  phoneMasked: string;
  note: string;
  state: 'pending' | 'accepted' | 'rejected' | 'expired';
  createdAt: string;
  expiresAt: string;
}

/**
 * 本方账号 id（GET /account/me）。A2A 交换 id 由「双方账号」派生，发起侧必须知道自己是谁。
 * 按 token 缓存：token 变了就是另一个账号，不能复用旧值。
 */
let _selfAccountCache: { token: string; accountId: string } | null = null;

export async function hubSelfAccountId(): Promise<string | null> {
  const cfg = config();
  if (!cfg) return null;
  if (_selfAccountCache && _selfAccountCache.token === cfg.token) return _selfAccountCache.accountId;
  const data = await request<{ account?: { account_id?: string } }>('/api/v1/account/me');
  const accountId = String(data?.account?.account_id || '').trim();
  if (!accountId) return null;
  _selfAccountCache = { token: cfg.token, accountId };
  return accountId;
}

/** 测试用：清掉账号缓存（token 由环境变量注入，换账号时用）。 */
export function _resetHubSelfAccountCache(): void {
  _selfAccountCache = null;
}

export async function hubListContacts(): Promise<HubContact[] | null> {
  const data = await request<{ contacts: HubContact[] }>('/api/v1/a2a/contacts');
  return data && Array.isArray(data.contacts) ? data.contacts : null;
}

export async function hubListRequests(): Promise<HubRequest[] | null> {
  const data = await request<{ requests: HubRequest[] }>('/api/v1/a2a/contacts/requests');
  return data && Array.isArray(data.requests) ? data.requests : null;
}

export async function hubSendRequest(phone: string, note?: string): Promise<{ requestId: string } | null> {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return null;
  return request<{ requestId: string }>('/api/v1/a2a/contacts/requests', {
    body: { phone: digits, ...(note ? { note } : {}) },
  });
}

export async function hubDecideRequest(id: string, accept: boolean): Promise<boolean> {
  const data = await request<{ state: string }>(
    `/api/v1/a2a/contacts/requests/${encodeURIComponent(id)}/${accept ? 'accept' : 'reject'}`,
    { method: 'POST' },
  );
  return !!data && (data.state === 'accepted' || data.state === 'rejected');
}

export async function hubRemoveContact(accountId: string): Promise<boolean> {
  const data = await request<{ removed: boolean }>(
    `/api/v1/a2a/contacts/${encodeURIComponent(accountId)}`,
    { method: 'DELETE' },
  );
  return !!data && data.removed === true;
}

export async function hubPresencePing(): Promise<void> {
  await request('/api/v1/a2a/presence', { method: 'POST' });
}
