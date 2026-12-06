import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { Agent, createServer, request, STATUS_CODES, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect, isIP, type AddressInfo, type Socket } from 'node:net';
import { AppError } from './errors';
import { publicAddresses } from './http';
import type { createLogger } from './logger';

type Logger = Pick<ReturnType<typeof createLogger>, 'debug'>;
type Target = { host: string; port: number; path: string };
const canonicalHost = (host: string) => host.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
export function matchesAllowedDomain(host: string, domains: readonly string[]) {
  const normalized = canonicalHost(host);
  const parsed = URL.parse('http://' + normalized);
  if (!parsed || parsed.hostname !== normalized || isIP(normalized) || normalized === 'localhost' ||
    normalized.endsWith('.localhost') || normalized.endsWith('.local')) return false;
  return domains.some(entry => {
    const domain = canonicalHost(entry);
    return domain.startsWith('*.') ? normalized.endsWith(domain.slice(1)) : normalized === domain;
  });
}

function target(req: IncomingMessage, tunnel: boolean): Target | undefined {
  const raw = req.url ?? '';
  if (tunnel && !/^(?:\[[^\]]+\]|[^:/?#@\\\s]+):\d{1,5}$/.test(raw)) return;
  const url = URL.parse(tunnel ? 'http://' + raw : raw);
  if (!url || url.protocol !== 'http:' || url.username || url.password || url.hash) return;
  const port = Number(url.port || '80');
  if (port > 0) return { host: canonicalHost(url.hostname), port, path: url.pathname + url.search };
}

function cleanHeaders(headers: IncomingHttpHeaders) {
  const excluded = new Set(['connection', 'proxy-connection', 'proxy-authorization', 'proxy-authenticate', 'keep-alive',
    'te', 'trailer', 'transfer-encoding', 'upgrade', ...(headers.connection ?? '').toLowerCase().split(',').map(v => v.trim())]);
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !excluded.has(name)));
}

export async function startSandboxProxy(allowedDomains: readonly string[], logger: Logger) {
  const user = 'sandbox', password = randomBytes(24).toString('base64url');
  const auth = Buffer.from(user + ':' + password);
  const challenge = 'Basic realm="Workspace sandbox"';
  const sockets = new Set<Socket>();
  const hostSignal = new AbortController();
  function track(socket: Socket) {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    return socket;
  }
  function authorized(req: IncomingMessage) {
    const header = /^Basic ([a-z0-9+/]+={0,2})$/i.exec(req.headers['proxy-authorization'] ?? '');
    const submitted = Buffer.from(header?.[1] ?? '', 'base64');
    return submitted.length === auth.length && timingSafeEqual(auth, submitted);
  }
  async function admit(req: IncomingMessage, tunnel: boolean) {
    if (!authorized(req)) throw new AppError('E_PROXY_AUTH', 'Proxy authentication required');
    const destination = target(req, tunnel);
    if (!destination) throw new AppError('E_PROXY_TARGET', 'Invalid proxy target');
    const { host, port } = destination;
    try {
      if (!matchesAllowedDomain(host, allowedDomains)) throw new AppError('E_PROXY_DENIED', 'Host is outside the allowlist');
      const [verified] = await publicAddresses(host);
      if (!verified) throw new AppError('E_PROXY_DENIED', 'Host has no public address');
      hostSignal.signal.throwIfAborted();
      logger.debug('Sandbox proxy allowed', { host, port });
      return { ...destination, address: verified.address, family: verified.family };
    } catch {
      logger.debug('Sandbox proxy blocked', { host, port });
      throw new AppError('E_PROXY_DENIED', 'Target is outside the allowed public network');
    }
  }
  const status = (err: unknown) => err instanceof AppError
    ? ({ E_PROXY_AUTH: 407, E_PROXY_TARGET: 400, E_PROXY_DENIED: 403 }[err.code] ?? 502) : 502;
  const sendError = (socket: Socket, code: number) => socket.end(
    `HTTP/1.1 ${code} ${STATUS_CODES[code]}\r\nConnection: close\r\nContent-Length: 0\r\n` +
    (code === 407 ? `Proxy-Authenticate: ${challenge}\r\n` : '') + '\r\n');

  async function forward(req: IncomingMessage, res: ServerResponse) {
    const { host, port, path, address, family } = await admit(req, false);
    if (res.destroyed) return;
    const agent = new Agent({ keepAlive: false });
    const upstream = request({
      hostname: host, port, path, method: req.method, agent, family,
      lookup: (_host, _options, done) => done(null, address, family),
      headers: { ...cleanHeaders(req.headers), host: port === 80 ? host : `${host}:${port}` },
      timeout: 30_000, signal: hostSignal.signal
    }, reply => {
      if (res.destroyed || res.headersSent) { reply.destroy(); return; }
      res.writeHead(reply.statusCode!, cleanHeaders(reply.headers));
      reply.on('error', err => res.destroy(err));
      reply.pipe(res);
    });
    upstream.once('timeout', () => upstream.destroy(new Error('Proxy upstream timeout')));
    upstream.once('error', err => {
      if (!res.destroyed && !res.headersSent) res.writeHead(502).end();
      else if (!res.destroyed) res.destroy(err);
    });
    res.once('close', () => {
      if (!res.writableEnded) upstream.destroy();
      agent.destroy();
    });
    req.once('error', err => upstream.destroy(err));
    req.pipe(upstream);
  }

  async function tunnel(req: IncomingMessage, socket: Socket, head: Buffer) {
    const { address, port } = await admit(req, true);
    if (socket.destroyed) return;
    const upstream = track(connect({ host: address, port }));
    const clientAbort = new AbortController();
    const disconnect = () => {
      upstream.destroy(new Error('Client disconnected'));
      clientAbort.abort();
    };
    socket.once('close', disconnect);
    socket.once('end', disconnect);
    let established = false;
    upstream.once('error', err => { if (established) socket.destroy(err); });
    upstream.setTimeout(30_000, () => upstream.destroy(new Error('Proxy upstream timeout')));
    if (head.length) upstream.write(head);
    socket.pipe(upstream);
    try { await once(upstream, 'connect', { signal: AbortSignal.any([hostSignal.signal, clientAbort.signal]) }); }
    catch (err) { upstream.destroy(); throw err; }
    established = true;
    socket.off('end', disconnect);
    upstream.setTimeout(0);
    upstream.once('close', () => socket.destroy());
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    upstream.pipe(socket);
  }

  const server = createServer((req, res) => {
    void forward(req, res).catch(err => {
      const code = status(err);
      if (!res.destroyed && !res.headersSent) res.writeHead(code, { Connection: 'close', ...(code === 407 && { 'Proxy-Authenticate': challenge }) }).end();
    });
  });
  server.on('connection', track);
  server.on('connect', (req, socket: Socket, head) => {
    socket.on('error', () => socket.destroy());
    void tunnel(req, socket, head).catch(err => { if (!socket.destroyed) sendError(socket, status(err)); });
  });
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  const { port } = server.address() as AddressInfo;
  const proxyUrl = `http://${user}:${password}@127.0.0.1:${port}`;
  return {
    port, proxyUrl, env: {
      HTTP_PROXY: proxyUrl, HTTPS_PROXY: proxyUrl, ALL_PROXY: proxyUrl,
      http_proxy: proxyUrl, https_proxy: proxyUrl, all_proxy: proxyUrl, NO_PROXY: '', no_proxy: ''
    },
    close: async () => {
      if (!server.listening) return;
      const closed = new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
      hostSignal.abort();
      for (const socket of sockets) socket.destroy();
      await closed;
    }
  };
}
