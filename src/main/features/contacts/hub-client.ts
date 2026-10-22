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
  const detailed = await requestDetailed<T>(path, init);
  return detailed.ok ? detailed.data : null;
}

/** 带错误码的请求：开关/发送这类「失败原因要告诉用户」的路径用这个。 */
export async function requestDetailed<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<{ ok: true; data: T | null } | { ok: false; code: string }> {
  const cfg = config();
  if (!cfg) return { ok: false, code: 'HUB_NOT_CONFIGURED' };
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
    if (!res.ok || !json || json.ok === false) {
      return { ok: false, code: String(json?.error?.code || (res.ok ? 'HUB_BAD_RESPONSE' : `HUB_${res.status}`)) };
    }
    return { ok: true, data: (json.data ?? null) as T | null };
  } catch {
    // 网络失败/超时：调用方决定是回落本地实现还是把原因告诉用户。
    return { ok: false, code: 'HUB_UNREACHABLE' };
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

/** 两个开关的服务端权威（consent_records）。缺记录＝用户没关过（与 Hub 同口径）。 */
export const A2A_CONSENT_SCOPES = {
  discoverable: 'contacts.discoverable',
  assistantQuestions: 'contacts.assistant_questions',
} as const;

/**
 * consent 记录的判定：**显式 granted=1 才算开**，缺记录＝没开过（默认关）。
 * 纯函数，界面与测试共用同一口径，避免「缺记录」在某一层被读成「没关过」。
 */
export function consentState(records: Record<string, boolean> | null | undefined, scope: string): boolean {
  if (!records || typeof records !== 'object') return false;
  return records[scope] === true;
}

export async function hubGetConsents(): Promise<Record<string, boolean> | null> {
  const detailed = await requestDetailed<Array<{ scope: string; granted: number | boolean }>>('/api/v1/consent');
  if (detailed.ok === false) return null;
  const rows = Array.isArray(detailed.data) ? detailed.data : [];
  const out: Record<string, boolean> = {};
  for (const row of rows) {
    if (!row || typeof row.scope !== 'string') continue;
    out[row.scope] = Number(row.granted) === 1 || row.granted === true;
  }
  return out;
}

/** 授权/撤回一个 scope；返回 false 表示服务端没接受（调用方应把开关回滚）。 */
export async function hubSetConsent(scope: string, granted: boolean): Promise<boolean> {
  const detailed = await requestDetailed(`/api/v1/consent/${encodeURIComponent(scope)}`, {
    method: granted ? 'PUT' : 'DELETE',
  });
  return detailed.ok;
}

/** 发申请；带错误码，界面据此区分「不可被搜」与「网络问题」。 */
export async function hubSendRequestDetailed(
  phone: string,
  note?: string,
): Promise<{ ok: true; requestId: string } | { ok: false; code: string }> {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return { ok: false, code: 'INVALID_PHONE' };
  const detailed = await requestDetailed<{ requestId: string }>('/api/v1/a2a/contacts/requests', {
    body: { phone: digits, ...(note ? { note } : {}) },
  });
  if (detailed.ok === false) return { ok: false, code: detailed.code };
  const requestId = String(detailed.data?.requestId || '').trim();
  return requestId ? { ok: true, requestId } : { ok: false, code: 'HUB_BAD_RESPONSE' };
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
