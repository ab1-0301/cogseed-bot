import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, open, realpath, stat, type FileHandle } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { Readable } from 'node:stream';
import type { Protocol } from 'electron';
import { AppError, hasErrno } from '../infra/errors';
import { safePathSegment, type userPaths } from '../infra/paths';
import { isPathAllowed } from '../infra/sandbox';

const artifactTypes: Record<string, string> = {
  '.html': 'text/html', '.htm': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.map': 'application/json', '.svg': 'image/svg+xml', '.xml': 'application/xml',
  '.txt': 'text/plain', '.csv': 'text/csv', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.bmp': 'image/bmp', '.wasm': 'application/wasm',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
};
const mediaTypes: Record<string, string> = {
  ...artifactTypes, '.pdf': 'application/pdf', '.md': 'text/plain', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
};
const sandboxCsp = "sandbox; default-src 'none'; base-uri 'none'; form-action 'none'";
const artifactCsp = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'";

interface FileIdentity { dev: number; ino: number }
interface Grant extends FileIdentity { file: string; expires: number }

export class MediaGrantRegistry {
  private readonly grants = new Map<string, Grant>();

  constructor(private readonly roots: readonly string[], private readonly ttlMs = 300_000) {}

  async issue(file: string): Promise<string> {
    const canonical = await realpath(file);
    if (!await isPathAllowed(canonical, this.roots)) throw new AppError('E_MEDIA_PATH', 'Media outside allowed roots');
    const info = await stat(canonical);
    if (!info.isFile()) throw new AppError('E_MEDIA_PATH', 'Expected a regular file');
    const now = Date.now();
    for (const [id, grant] of this.grants) if (grant.expires <= now) this.grants.delete(id);
    if (this.grants.size >= 4096) throw new AppError('E_MEDIA_LIMIT', 'Too many active grants', true);
    const token = randomBytes(32).toString('base64url');
    this.grants.set(token, { file: canonical, dev: info.dev, ino: info.ino, expires: now + this.ttlMs });
    return `chat-media://grant/${token}`;
  }

  resolve(token: string): Grant | undefined {
    const grant = this.grants.get(token);
    if (grant && grant.expires > Date.now()) return grant;
    this.grants.delete(token);
    return undefined;
  }

  dispose(): void { this.grants.clear(); }
}

function byteRange(raw: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(raw);
  if (!match || (!match[1] && !match[2]) || !size) return;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (start <= end && start < size) return { start, end };
}

export async function serveFileRange(request: Request, file: string, mime: string, csp: string, root: string, identity?: FileIdentity) {
  if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  const canonical = await realpath(file);
  if (!await isPathAllowed(canonical, [root])) return new Response(null, { status: 403 });
  let handle: FileHandle | undefined = await open(canonical, 'r');
  try {
    const info = await handle.stat();
    const expected = identity ?? await stat(await realpath(file));
    if (!info.isFile() || info.dev !== expected.dev || info.ino !== expected.ino || !await isPathAllowed(file, [root])) {
      return new Response(null, { status: 403 });
    }
    const headers = new Headers({ 'Content-Type': mime, 'Accept-Ranges': 'bytes', 'Content-Security-Policy': csp,
      'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
    const raw = request.headers.get('range');
    const range = raw === null ? undefined : byteRange(raw, info.size);
    if (raw !== null && !range) {
      headers.set('Content-Range', `bytes */${info.size}`);
      return new Response(null, { status: 416, headers });
    }
    if (range) headers.set('Content-Range', `bytes ${range.start}-${range.end}/${info.size}`);
    headers.set('Content-Length', String(range ? range.end - range.start + 1 : info.size));
    const status = range ? 206 : 200;
    if (request.method === 'HEAD' || !info.size) return new Response(null, { status, headers });
    const stream = createReadStream(canonical, { fd: handle, autoClose: true, signal: request.signal, ...range });
    handle = undefined; // The stream now owns the descriptor, including on cancellation.
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status, headers });
  } finally { await handle?.close(); }
}

export function registerProtocols(protocol: Protocol, paths: ReturnType<typeof userPaths>, grants: MediaGrantRegistry) {
  async function serve(request: Request) {
    const url = new URL(request.url);
    if (url.port || url.username || url.password) return new Response(null, { status: 400 });
    try {
      if (url.protocol === 'chat-media:') {
        const grant = url.host === 'grant' && grants.resolve(url.pathname.slice(1));
        if (!grant) return new Response(null, { status: 404 });
        return await serveFileRange(request, grant.file, mediaTypes[extname(grant.file).toLowerCase()] ?? 'application/octet-stream',
          sandboxCsp, grant.file, grant);
      }
      const isApp = url.protocol === 'chat-app:';
      let root = paths.contexts;
      if (isApp) {
        const id = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.app$/.exec(url.host)?.[1];
        if (!id) return new Response(null, { status: 404 });
        root = join(paths.artifacts, id);
        if (!(await lstat(root)).isDirectory()) return new Response(null, { status: 403 });
      } else if (url.host !== 'kb') return new Response(null, { status: 404 });
      const relative = url.pathname.slice(1) || (isApp ? 'index.html' : '');
      const segments = relative.split('/').map(part => safePathSegment(decodeURIComponent(part)));
      if (segments.some(part => part.startsWith('.') || part.startsWith('__cogseed'))) return new Response(null, { status: 403 });
      const file = join(root, ...segments);
      const extension = extname(file).toLowerCase();
      if (isApp && !Object.hasOwn(artifactTypes, extension)) return new Response(null, { status: 403 });
      return await serveFileRange(request, file, mediaTypes[extension] ?? 'application/octet-stream', isApp ? artifactCsp : sandboxCsp, root);
    } catch (err) {
      if (hasErrno(err, 'ENOENT') || hasErrno(err, 'ENOTDIR')) return new Response(null, { status: 404 });
      if (err instanceof URIError || err instanceof AppError) return new Response(null, { status: 400 });
      throw err;
    }
  }
  const schemes = ['chat-media', 'chat-app', 'kb-file'];
  for (const scheme of schemes) protocol.handle(scheme, serve);
  return () => { for (const scheme of schemes) protocol.unhandle(scheme); };
}
