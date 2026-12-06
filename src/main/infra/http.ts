import { lookup } from 'node:dns/promises';
import { isIP, type LookupFunction } from 'node:net';
import { Agent, ProxyAgent, Socks5ProxyAgent } from 'undici';
import { AppError } from './errors';
import type { createLogger } from './logger';

const nativeFetch = globalThis.fetch.bind(globalThis);

export function assertSafeExternalHttpUrl(rawUrl: string, development = false): URL {
  const url = URL.parse(rawUrl);
  if (!url || url.username || url.password || !(url.protocol === 'https:' || (development && url.protocol === 'http:'))) {
    throw new AppError('E_EXTERNAL_URL', 'External URL requires an allowed HTTP scheme and no credentials');
  }
  return url;
}

function assertPublicAddress(address: string): void {
  if (isIP(address) === 4) {
    const [a, b] = address.split('.').map(Number);
    if (a !== 0 && a !== 10 && a !== 127 && a! < 224 && !(a === 100 && b! >= 64 && b! <= 127) &&
      !(a === 169 && b === 254) && !(a === 172 && b! >= 16 && b! <= 31) &&
      !(a === 192 && (b === 168 || b === 0 || b === 2 || b === 88)) && !(a === 198 && (b === 18 || b === 19 || b === 51)) &&
      !(a === 203 && b === 0)) return;
  } else if (isIP(address) === 6) {
    // Limit IPv6 to global unicast, excluding documentation, Teredo and 6to4.
    const canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1);
    if (/^[23]/.test(canonical) && !/^(?:2001:(?:0:|:|db8:)|2002:|3fff:)/.test(canonical)) return;
  }
  throw new AppError('E_PRIVATE_HOST', 'Address is outside the public network');
}

function hostnameOf(url: URL): string {
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    throw new AppError('E_PRIVATE_HOST', 'Local host name is not permitted');
  }
  return host;
}

export async function publicAddresses(host: string) {
  const records = await lookup(host, { all: true, verbatim: true });
  for (const record of records) assertPublicAddress(record.address);
  return records;
}

export async function assertNonPrivateHost(url: URL): Promise<void> {
  const host = hostnameOf(url);
  if (isIP(host)) assertPublicAddress(host);
  else await publicAddresses(host);
}

// Resolve and validate the addresses used by the socket itself, closing the DNS-rebinding gap.
const publicLookup: LookupFunction = (host, options, done) => {
  void publicAddresses(host).then(records => {
    const family = Number(options.family);
    const matches = family ? records.filter(record => record.family === family) : records;
    const first = matches[0];
    if (!first) throw new AppError('E_DNS', 'No public address for the requested address family');
    if (options.all) done(null, matches);
    else done(null, first.address, first.family);
  }).catch(err => done(err, ''));
};

export function createFetch(opts: { timeoutMs?: number; logger: Pick<ReturnType<typeof createLogger>, 'info'>; development?: boolean; ollama?: boolean; allowLoopbackHosts?: readonly string[]; proxy?: string }) {
  const direct = new Agent({ connect: { lookup: publicLookup } });
  const local = new Agent();
  const env = (key: string) => process.env[key.toLowerCase()] || process.env[key];
  const all = opts.proxy || env('ALL_PROXY'), plain = opts.proxy || env('HTTP_PROXY') || all;
  const secure = opts.proxy || env('HTTPS_PROXY') || plain;
  const bypass = (env('NO_PROXY') ?? '').toLowerCase().split(/[\s,]+/).filter(Boolean);
  const proxies = new Map<string, Socks5ProxyAgent | ProxyAgent>();
  function dispatcher(url: URL) {
    const proxy = url.protocol === 'https:' ? secure : plain;
    const host = url.hostname.toLowerCase();
    if (!proxy || bypass.some(item => {
      const [domain, port] = item.replace(/^\*?\./, '').split(/:(?=\d+$)/);
      return item === '*' || ((!port || port === (url.port || (url.protocol === 'https:' ? '443' : '80'))) &&
        (host === domain || host.endsWith('.' + domain)));
    })) return direct;
    const value = proxy.replace(/^socks5h:/i, 'socks5:');
    const cached = proxies.get(value);
    if (cached) return cached;
    const parsed = URL.parse(value);
    if (!parsed || !['socks:', 'socks5:', 'http:', 'https:'].includes(parsed.protocol)) throw new AppError('E_PROXY', 'Invalid proxy URL');
    const next = parsed.protocol.startsWith('socks') ? new Socks5ProxyAgent(parsed.href) : new ProxyAgent(parsed.href);
    proxies.set(value, next);
    return next;
  }
  async function request(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = assertSafeExternalHttpUrl(input instanceof Request ? input.url : String(input), true);
    const req = new Request(input, init);
    const signal = opts.timeoutMs === undefined ? req.signal : AbortSignal.any([req.signal, AbortSignal.timeout(opts.timeoutMs)]);
    const loopback = url.protocol === 'http:' && ((opts.ollama && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) ||
      opts.allowLoopbackHosts?.includes(url.hostname));
    if (!loopback) {
      assertSafeExternalHttpUrl(req.url, opts.development);
      await assertNonPrivateHost(url);
    }
    const options = {
      dispatcher: loopback ? local : dispatcher(url), signal,
      redirect: req.redirect === 'manual' ? 'manual' as const : 'error' as const,
    };
    const started = Date.now();
    const response = await nativeFetch(req, options);
    opts.logger.info('HTTP response', { method: req.method, origin: url.origin, status: response.status, elapsedMs: Date.now() - started });
    return response;
  }
  return Object.assign(request, { dispose: () => Promise.allSettled([direct.close(), local.close(), ...[...proxies.values()].map(agent => agent.close())]) });
}
