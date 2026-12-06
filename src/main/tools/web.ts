import { z } from 'zod/v4';
import { assertNonPrivateHost, assertSafeExternalHttpUrl } from '../infra/http';
import { htmlText } from '../infra/document-text';
import { AppError } from '../infra/errors';
import { tool } from './registry';

const input = z.strictObject({ url: z.string().url(), maxChars: z.number().int().min(1000).max(200_000).optional() });
const redirects = new Set([301, 302, 303, 307, 308]);
async function fetchPublic(http: typeof fetch, url: string, signal: AbortSignal) {
  const seen = new Set<string>();
  for (;;) {
    signal.throwIfAborted();
    const current = assertSafeExternalHttpUrl(url);
    current.hash = '';
    if (seen.has(current.href) || seen.size > 5) throw new AppError('E_WEB_REDIRECT', 'Redirect loop or hop limit exceeded');
    seen.add(current.href);
    await assertNonPrivateHost(current);
    const response = await http(current, { redirect: 'manual', signal });
    if (!redirects.has(response.status)) return response;
    await response.body?.cancel();
    const location = response.headers.get('location')?.trim();
    if (!location) throw new AppError('E_WEB_REDIRECT', 'Redirect is missing Location');
    try { url = new URL(location, current).href; }
    catch { throw new AppError('E_WEB_REDIRECT', 'Invalid redirect Location'); }
  }
}

export function webTool(http: typeof fetch) {
  return tool({
    name: 'web_fetch', description: 'Fetch a public HTTPS page and return readable text or JSON.', input, readOnly: true, risk: 'safe',
    execute: async ({ url, maxChars = 50_000 }, ctx) => {
      try {
        const response = await fetchPublic(http, url, ctx.signal);
        if (!response.ok || !response.body) {
          await response.body?.cancel();
          throw new AppError('E_WEB_FETCH', 'Web request returned HTTP ' + response.status);
        }
        const reader = response.body.getReader(), chunks: Uint8Array[] = [];
        let remaining = Math.min(2_000_000, maxChars * 8);
        try {
          while (remaining > 0) {
            ctx.signal.throwIfAborted();
            const chunk = await reader.read();
            if (chunk.done) break;
            chunks.push(chunk.value.subarray(0, remaining));
            remaining -= chunk.value.length;
          }
        } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
        const body = Buffer.concat(chunks).toString('utf8');
        return (response.headers.get('content-type')?.includes('html') ? htmlText(body) : body).slice(0, maxChars);
      } catch (err) {
        ctx.signal.throwIfAborted();
        throw err instanceof AppError ? err : new AppError('E_WEB_FETCH', err instanceof Error ? err.message : 'Web fetch failed');
      }
    }
  });
}
