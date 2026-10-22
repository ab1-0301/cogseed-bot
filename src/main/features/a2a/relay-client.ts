/**
 * A2A relay client (H-04).
 *
 * The hub carries cross-side messages; this module is the client's end of it.
 * Same gating as the contacts hub client: enabled only when
 * `COGSEED_A2A_HUB_URL` + `COGSEED_A2A_HUB_TOKEN` are set, and every call returns
 * null on failure so the caller can degrade instead of blocking a conversation.
 */

export interface RelayMessage {
  messageId: string;
  fromAccount: string;
  toAccount: string;
  conversationId: string;
  kind: 'question' | 'answer' | 'correction';
  text: string;
  /** 发送方显示名（Hub 联表带回；缺失时界面退化为无名称）。 */
  fromName?: string;
  createdAt: string;
}

const TIMEOUT_MS = 5_000;

function config(): { baseUrl: string; token: string } | null {
  const baseUrl = String(process.env.COGSEED_A2A_HUB_URL || '').trim().replace(/\/+$/, '');
  const token = String(process.env.COGSEED_A2A_HUB_TOKEN || '').trim();
  if (!baseUrl || !token) return null;
  return { baseUrl, token };
}

async function request<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T | null> {
  const cfg = config();
  if (!cfg) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${cfg.baseUrl}${path}`, {
      method: init.method || (init.body ? 'POST' : 'GET'),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.token}` },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
      signal: controller.signal,
    });
    const json = (await res.json().catch(() => null)) as { ok?: boolean; data?: T } | null;
    if (!res.ok || !json || json.ok === false) return null;
    return (json.data ?? null) as T | null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function relayConfigured(): boolean {
  return config() !== null;
}

export async function sendRelayMessage(input: {
  to: string;
  conversationId: string;
  kind: RelayMessage['kind'];
  text: string;
}): Promise<{ messageId: string } | null> {
  const to = String(input.to || '').trim();
  const text = String(input.text || '').trim();
  const conversationId = String(input.conversationId || '').trim();
  if (!to || !text || !conversationId) return null;
  return request<{ messageId: string }>('/api/v1/a2a/relay/messages', {
    body: { to, conversationId, kind: input.kind, text: text.slice(0, 4000) },
  });
}

export async function pollRelayMessages(since?: string): Promise<RelayMessage[] | null> {
  const query = since ? `?since=${encodeURIComponent(since)}` : '';
  const data = await request<{ messages: RelayMessage[] }>(`/api/v1/a2a/relay/messages${query}`);
  return data && Array.isArray(data.messages) ? data.messages : null;
}
