import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, rename, rm, stat } from 'node:fs/promises';
import { AppError, hasErrno } from './errors';

export async function fileBytes(path: string) {
  try { return (await stat(path)).size; }
  catch (err) {
    if (hasErrno(err, 'ENOENT')) return 0;
    throw err;
  }
}

export async function sha256File(path: string, signal: AbortSignal) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
  return hash.digest('hex');
}

type Package = { url: string; sha256: string; size?: number | undefined };
type Progress = (phase: 'downloading' | 'verifying', received: number, total: number) => void;

// A resumed transfer hashes the existing prefix and the response as one byte stream.
// Only the verified file is renamed into the installer's final location.
export async function downloadVerified(info: Package, destination: string, resume: boolean, http: typeof fetch,
  signal: AbortSignal, progress: Progress) {
  const idle = new AbortController(), timer = setTimeout(() => idle.abort(new AppError('E_UPDATE_IDLE', 'Installer download stalled', true)), 60_000);
  try { return await transfer(info, destination, resume, http, AbortSignal.any([signal, idle.signal]), progress, () => timer.refresh()); }
  finally { clearTimeout(timer); }
}
async function transfer(info: Package, destination: string, resume: boolean, http: typeof fetch, signal: AbortSignal, progress: Progress, activity: () => void) {
  const part = destination + '.part', expected = info.sha256.toLowerCase();
  let received = resume ? await fileBytes(part) : 0;
  if (received && received === info.size && await sha256File(part, signal) === expected) {
    signal.throwIfAborted();
    await rename(part, destination);
    return { received, total: received };
  }
  let res = await http(info.url, { signal, headers: received ? { Range: 'bytes=' + received + '-' } : {} });
  if (received && res.status === 416) {
    await res.body?.cancel();
    res = await http(info.url, { signal });
    received = 0;
  }
  if (!res.ok || !res.body) {
    await res.body?.cancel();
    throw new AppError('E_UPDATE_HTTP', 'Installer returned HTTP ' + res.status);
  }
  if (res.status === 206 && !res.headers.get('content-range')?.startsWith('bytes ' + received + '-')) {
    await res.body.cancel();
    throw new AppError('E_UPDATE_RANGE', 'Invalid download range');
  }
  if (res.status !== 206) received = 0;
  const total = info.size ?? (Number(res.headers.get('content-length')) + received);
  const hash = createHash('sha256'), reader = res.body.getReader();
  try {
    if (received) for await (const chunk of createReadStream(part, { signal })) { activity(); hash.update(chunk); }
    const handle = await open(part, received ? 'a' : 'w', 0o600);
    try {
      progress('downloading', received, total);
      let nextPush = Date.now() + 100;
      for (;;) {
        const { done, value } = await reader.read();
        activity();
        if (done) break;
        signal.throwIfAborted();
        await handle.writeFile(value);
        hash.update(value);
        received += value.length;
        if (Date.now() >= nextPush) {
          progress('downloading', received, total);
          nextPush = Date.now() + 100;
        }
      }
    } finally {
      await handle.close();
      if (signal.aborted) progress('downloading', received, total);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  signal.throwIfAborted();
  progress('verifying', received, total);
  if ((info.size !== undefined && received !== info.size) || hash.digest('hex') !== expected) {
    await rm(part);
    throw new AppError('E_UPDATE_DIGEST', 'Installer checksum or size mismatch');
  }
  await rename(part, destination);
  return { received, total };
}
