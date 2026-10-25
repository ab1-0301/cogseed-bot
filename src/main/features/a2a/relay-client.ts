/**
 * A2A relay client (H-04).
 *
 * The hub carries cross-side messages; this module is the client's end of it.
 * Same gating as the contacts hub client: enabled only when
 * `COGSEED_A2A_HUB_URL` + `COGSEED_A2A_HUB_TOKEN` are set, and every call returns
 * null on failure so the caller can degrade instead of blocking a conversation.
 */

import { A2A_QUESTION_MAX_LENGTH } from './outbound-intent';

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

export interface RelaySendFailure {
  /** Hub 的错误码（NOT_CONTACT / QUESTIONS_DISABLED / …）；网络类为 HUB_*。 */
  code: string;
}

/**
 * 发一条跨方消息；失败时把原因带出来。
 *
 * 发送侧要能区分「对方关了接收提问」「已不是联系人」与「网络不通」——只说"失败"
 * 会让用户反复重试一个服务端明确拒绝的动作。
 */
export async function sendRelayMessageDetailed(input: {
  to: string;
  conversationId: string;
  kind: RelayMessage['kind'];
  text: string;
  requestId?: string;
}): Promise<{ ok: true; messageId: string } | { ok: false; code: string }> {
  const to = String(input.to || '').trim();
  const text = String(input.text || '').trim();
  const conversationId = String(input.conversationId || '').trim();
  const requestId = String(input.requestId || '').trim();
  if (!to || !text || text.length > A2A_QUESTION_MAX_LENGTH
    || !conversationId || (input.requestId !== undefined && !requestId)) {
    return { ok: false, code: 'INVALID_MESSAGE' };
  }
  const cfg = config();
  if (!cfg) return { ok: false, code: 'HUB_NOT_CONFIGURED' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${cfg.baseUrl}/api/v1/a2a/relay/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${cfg.token}`,
        ...(requestId ? { 'idempotency-key': requestId } : {}),
      },
      body: JSON.stringify({
        to,
        conversationId,
        kind: input.kind,
        text,
        ...(requestId ? { requestId } : {}),
      }),
      signal: controller.signal,
    });
    const json = (await res.json().catch(() => null)) as
      | { ok?: boolean; data?: { messageId?: string }; error?: { code?: string } }
      | null;
    const messageId = String(json?.data?.messageId || '').trim();
    if (!res.ok || !json || json.ok === false || !messageId) {
      return {
        ok: false,
        code: String(json?.error?.code || (res.ok ? 'HUB_BAD_RESPONSE' : `HUB_${res.status}`)),
      };
    }
    return { ok: true, messageId };
  } catch {
    return { ok: false, code: 'HUB_UNREACHABLE' };
  } finally {
    clearTimeout(timer);
  }
}

export async function sendRelayMessage(input: {
  to: string;
  conversationId: string;
  kind: RelayMessage['kind'];
  text: string;
  requestId?: string;
}): Promise<{ messageId: string } | null> {
  const sent = await sendRelayMessageDetailed(input);
  return sent.ok ? { messageId: sent.messageId } : null;
}

export async function pollRelayMessages(since?: string): Promise<RelayMessage[] | null> {
  const query = since ? `?since=${encodeURIComponent(since)}` : '';
  const data = await request<{ messages: RelayMessage[] }>(`/api/v1/a2a/relay/messages${query}`);
  return data && Array.isArray(data.messages) ? data.messages : null;
}
