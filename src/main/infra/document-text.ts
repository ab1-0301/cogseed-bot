import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { extname } from 'node:path';
import { createInterface } from 'node:readline';
import { AppError } from './errors';

export const maxDocument = 32 * 1024 * 1024;
export async function* readLines(file: string, signal: AbortSignal) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const input = handle.createReadStream({ signal });
  try {
    if (!(await handle.stat()).isFile()) throw new AppError('E_FILE_SIZE', 'Expected a regular file');
    yield* createInterface({ input, crlfDelay: Infinity });
  } finally { input.destroy(); await handle.close(); }
}
export async function readBytes(file: string, limit: number, signal?: AbortSignal) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const { size } = await handle.stat().then(info => {
      if (!info.isFile() || info.size > limit) throw new AppError('E_FILE_SIZE', 'Expected a regular file within the size limit');
      return info;
    });
    const buffer = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(buffer, offset, size - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    return buffer.subarray(0, offset);
  } finally { await handle.close(); }
}
export function htmlText(source: string) {
  return source.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
    .replace(/<\/(?:p|div|h[1-6]|li|tr)>|<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&(amp|lt|gt|quot|nbsp|apos);/g, (_, entity: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ', apos: "'" })[entity]!)
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n/g, '\n\n').trim();
}
export async function documentText(file: string, bytes: Buffer, extractHtml = true): Promise<string | undefined> {
  switch (extname(file).toLowerCase()) {
    case '.docx': return (await (await import('mammoth')).extractRawText({ buffer: bytes })).value;
    case '.pdf': {
      const loading = (await import('pdfjs-dist/legacy/build/pdf.mjs')).getDocument({ data: new Uint8Array(bytes), useSystemFonts: true });
      try {
        const pdf = await loading.promise, pages: string[] = [];
        for (let i = 1; i <= pdf.numPages; i++) {
          const page = await pdf.getPage(i);
          pages.push((await page.getTextContent()).items.map(item => 'str' in item ? item.str : '').join(' '));
          page.cleanup();
        }
        return pages.join('\n');
      } finally { await loading.destroy(); }
    }
    case '.html': case '.htm': return extractHtml ? htmlText(bytes.toString('utf8')) : bytes.toString('utf8');
    default: return bytes.includes(0) ? undefined : bytes.toString('utf8');
  }
}
