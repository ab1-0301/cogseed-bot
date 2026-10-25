import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const previousUrl = process.env.COGSEED_A2A_HUB_URL;
const previousToken = process.env.COGSEED_A2A_HUB_TOKEN;

beforeEach(() => {
  process.env.COGSEED_A2A_HUB_URL = 'https://hub.example.test';
  process.env.COGSEED_A2A_HUB_TOKEN = 'token';
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    json: async () => ({ ok: true, data: { messageId: 'hub-message-1' } }),
  })));
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (previousUrl === undefined) delete process.env.COGSEED_A2A_HUB_URL;
  else process.env.COGSEED_A2A_HUB_URL = previousUrl;
  if (previousToken === undefined) delete process.env.COGSEED_A2A_HUB_TOKEN;
  else process.env.COGSEED_A2A_HUB_TOKEN = previousToken;
});

describe('a2a relay client › idempotent request envelope', () => {
  it('passes the stable request id in both the Hub envelope and idempotency header', async () => {
    const { sendRelayMessageDetailed } = await import('../../../../src/main/features/a2a/relay-client');
    await expect(sendRelayMessageDetailed({
      to: 'cs_alice',
      conversationId: 'a2a-0123456789abcdef0123',
      kind: 'question',
      text: 'hello',
      requestId: 'req-stable-1',
    })).resolves.toEqual({ ok: true, messageId: 'hub-message-1' });

    expect(fetch).toHaveBeenCalledTimes(1);
    const [, init] = vi.mocked(fetch).mock.calls[0];
    expect(init?.headers).toMatchObject({ 'idempotency-key': 'req-stable-1' });
    expect(JSON.parse(String(init?.body))).toMatchObject({ requestId: 'req-stable-1' });
  });

  it('rejects empty and over-limit text before contacting the Hub', async () => {
    const { sendRelayMessageDetailed } = await import('../../../../src/main/features/a2a/relay-client');
    for (const text of ['', '   ', 'x'.repeat(4_001), 'x'.repeat(12_000)]) {
      await expect(sendRelayMessageDetailed({
        to: 'cs_alice',
        conversationId: 'a2a-0123456789abcdef0123',
        kind: 'question',
        text,
        requestId: 'req-invalid-text',
      })).resolves.toEqual({ ok: false, code: 'INVALID_MESSAGE' });
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});
