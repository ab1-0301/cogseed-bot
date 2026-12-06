import { randomUUID } from 'node:crypto';
import { opendir, lstat, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { AppError } from './errors';
import { isPathAllowed } from './sandbox';
import { safePathSegment } from './paths';

export async function allowedPath(target: string, roots: readonly string[]) {
  if (!await isPathAllowed(target, roots)) throw new AppError('E_PATH_DENIED', 'Path outside permitted roots');
  return target;
}
export async function anchored(root: string, ...segments: string[]) {
  return allowedPath(join(root, ...segments.map(safePathSegment)), [root]);
}

export async function atomicWrite(file: string, content: string | AsyncIterable<Uint8Array>, mode: number, signal: AbortSignal) {
  const temp = join(dirname(file), '.write-' + randomUUID());
  try {
    await writeFile(temp, content, { mode, flag: 'wx', signal });
    signal.throwIfAborted();
    await rename(temp, file);
  } finally { await rm(temp, { force: true }); }
}

// Directory imports never follow symlinks or special files. The limit also bounds empty-directory traversal.
export async function* walkFiles(input: string, maxEntries: number, signal?: AbortSignal): AsyncGenerator<{ file: string; relative: string }> {
  const root = await realpath(input);
  if ((await lstat(root)).isFile()) {
    yield { file: root, relative: '' };
    return;
  }
  const dirs = [root];
  let count = 0;
  while (dirs.length) {
    for await (const entry of await opendir(dirs.pop()!)) {
      signal?.throwIfAborted();
      if (++count > maxEntries) throw new AppError('E_FILE_LIMIT', 'Directory entry limit exceeded');
      const file = resolve(entry.parentPath, entry.name);
      if (entry.isDirectory()) dirs.push(file);
      if (entry.isFile()) yield { file: await allowedPath(file, [root]), relative: relative(root, file) };
    }
  }
}
