import { mkdir, opendir, stat, unlink } from 'node:fs/promises';
import { basename, dirname, extname, join, matchesGlob, relative, resolve, sep } from 'node:path';
import { Mutex } from 'async-mutex';
import { z } from 'zod/v4';
import { AppError, hasErrno } from '../infra/errors';
import { documentText, maxDocument, readBytes as read, readLines } from '../infra/document-text';
import { Ripgrep } from '../infra/ripgrep';
import { atomicWrite, walkFiles } from '../infra/files';
import { canonicalTarget, isPathAllowed, within } from '../infra/sandbox';
import { richResult, tool, type ToolContext } from './registry';

const pathInput = z.strictObject({ path: z.string().min(1) });
const maxRead = 2 * 1024 * 1024;
const secrets = /(?:^|[\\/])(?:\.(?:ssh|aws|gnupg|kube|docker|netrc|npmrc)|Keychains)(?:[\\/]|$)/i;
async function fileScope(ctx: ToolContext) {
  const [workspace, protectedRoots, readRoots, attachments] = await Promise.all([canonicalTarget(ctx.workspace),
    Promise.all(ctx.protectedRoots.map(canonicalTarget)), Promise.all((ctx.readRoots ?? []).map(canonicalTarget)), Promise.all(ctx.attachmentFiles.map(canonicalTarget))]);
  return (file: string, read: boolean) => {
    if (!read && (readRoots.some(root => within(file, root)) || attachments.includes(file))) return false;
    if (secrets.test(file) ||
      /^(?:state\.db|index\.db)(?:-(?:wal|shm|journal))?$|^vault\.key$/i.test(basename(file))) return false;
    const grants = read ? [...readRoots.filter(r => within(file, r)), ...attachments.filter(r => file === r)] : [];
    return (within(file, workspace) || grants.length > 0) && protectedRoots.every((root, i) =>
      !within(file, root) || (!secrets.test(ctx.protectedRoots[i]!) && grants.some(grant => grant !== root && within(grant, root))));
  };
}
async function target(ctx: ToolContext, name: string, operation: 'read' | 'write' | 'delete' = 'read', permission = true) {
  const absolute = resolve(ctx.workspace, name);
  if (process.platform === 'win32' && (absolute.startsWith('\\\\') || absolute.slice(2).includes(':')))
    throw new AppError('E_PATH_DENIED', 'Expected a local filesystem path');
  const file = await canonicalTarget(absolute);
  if (!(await fileScope(ctx))(file, operation === 'read')) throw new AppError('E_PATH_DENIED', 'File is outside the permitted scope');
  if (permission && operation !== 'delete') await ctx.ask({
    kind: 'action', title: operation === 'read' ? 'Read file' : 'Modify file', summary: file, target: { kind: 'file', path: file, action: operation }
  }, ctx.signal, operation === 'write' && ctx.mode !== 'all_files_auto' ? 'ask' : 'allow');
  ctx.signal.throwIfAborted();
  if (await canonicalTarget(file) !== file) throw new AppError('E_FILE_CHANGED', 'File location changed during approval');
  if (operation === 'write') await mkdir(dirname(file), { recursive: true });
  return file;
}
async function* directoryEntries(path: string) {
  const directory = await opendir(path).catch(err => {
    if (hasErrno(err, 'ENOENT')) return undefined;
    throw err;
  });
  if (!directory) return;
  try {
    for await (const entry of directory) yield entry;
  } catch (err) {
    if (!hasErrno(err, 'ENOENT')) throw err;
  }
}
async function replace(file: string, content: string, ctx: ToolContext) {
  const original = await stat(file).catch(err => { if (!hasErrno(err, 'ENOENT')) throw err; });
  await atomicWrite(file, content, original?.mode ?? 0o600, ctx.signal);
  return original ? 'modified' : 'added';
}
const imageTypes: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
function imageType(bytes: Buffer) {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  if (/^GIF8[79]a$/.test(bytes.toString('latin1', 0, 6))) return 'image/gif';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
}
const hunk = z.strictObject({ old_text: z.string().min(1), new_text: z.string(), replace_all: z.boolean().optional() });
const editInput = pathInput.extend({ ...hunk.partial().shape, edits: z.array(hunk).min(1).max(50).optional() })
  .refine(({ edits, old_text, new_text, replace_all }) => edits
    ? old_text === undefined && new_text === undefined && replace_all === undefined : old_text !== undefined && new_text !== undefined,
  'Supply either old_text and new_text, or edits');

function applyEdits(source: string, edits: z.infer<typeof hunk>[]) {
  let replacements = 0, snippet = '';
  for (const { old_text, new_text, replace_all } of edits) {
    const pieces = source.split(old_text), count = pieces.length - 1;
    if (!count) throw new AppError('E_EDIT_MATCH', 'Exact text not found');
    if (!replace_all && count > 1) throw new AppError('E_EDIT_AMBIGUOUS', 'Exact text occurs multiple times');
    if (snippet.length < 4000) {
      const line = pieces[0]!.split('\n').length;
      const excerpt = (sign: string, text: string) => text.split(/\r?\n/, 4)
        .map((s, i) => sign + ' ' + (line + i) + ': ' + s.slice(0, 200)).join('\n');
      snippet += excerpt('-', old_text) + '\n' + excerpt('+', new_text) + '\n';
    }
    source = pieces.join(new_text);
    replacements += count;
  }
  return { source, replacements, snippet: snippet.trimEnd().slice(0, 4000) };
}
function globMatch(pattern: string | undefined, root: string, file: string) {
  return !pattern || matchesGlob(pattern.includes('/') ? relative(root, file).split(sep).join('/') : basename(file), pattern);
}
const numbered = (line: string, n: number) => String(n).padStart(6) + '  ' + line;
async function readOutput(file: string, start: number, limit: number, signal: AbortSignal) {
  const page: string[] = [];
  let totalLines = 0;
  for await (const line of readLines(file, signal)) {
    if (++totalLines >= start && page.length < limit) page.push(numbered(line, totalLines));
  }
  return { text: page.join('\n'), totalLines, truncated: totalLines >= start + limit };
}

type Hit = { path: string; line: number; text: string };
async function grepLines(file: string, lines: Iterable<string> | AsyncIterable<string>, locate: (line: string) => number, radius: number, hits: Hit[]) {
  const before: string[] = [], pending: { line: number; excerpt: string[] }[] = [];
  let n = 0, count = 0;
  const finish = () => {
    const { line, excerpt } = pending.shift()!;
    hits.push({ path: file, line, text: excerpt.join('\n').slice(0, 500) });
  };
  for await (const line of lines) {
    n++;
    const at = locate(line), start = Math.max(0, at - 100);
    const excerpt = line.slice(start, start + 500);
    for (const hit of pending) hit.excerpt.push(excerpt);
    if (at >= 0 && ++count <= 50) pending.push({ line: n, excerpt: [...before, excerpt] });
    if (pending[0]?.line === n - radius) finish();
    if (hits.length === 150 || count > 50 && !pending.length) return true;
    before.push(excerpt);
    if (before.length > radius) before.shift();
  }
  while (pending.length && hits.length < 150) finish();
  return count > 50 || hits.length === 150;
}
async function findFiles(root: string, pattern: string | undefined, recursive: boolean, ctx: ToolContext) {
  const allowed = await fileScope(ctx);
  const dirs = [root], items: { name: string; path: string; directory: boolean; size?: number; truncated?: boolean }[] = [];
  while (dirs.length) for await (const e of directoryEntries(dirs.pop()!)) {
    ctx.signal.throwIfAborted();
    if (e.name === '.git' || e.name === 'node_modules' || e.isSymbolicLink()) continue;
    const file = join(e.parentPath, e.name), directory = e.isDirectory();
    if (!allowed(await canonicalTarget(file), true)) continue;
    if (recursive && directory) dirs.push(file);
    if (!globMatch(pattern, root, file)) continue;
    if (items.length === 500) return [...items, { name: '[truncated]', path: root, directory: true, truncated: true }];
    const info = e.isFile() ? await stat(file).catch(err => { if (!hasErrno(err, 'ENOENT')) throw err; }) : undefined;
    items.push({ name: e.name, path: file, directory, ...(info && { size: info.size }) });
  }
  return items;
}
export function fileTools(ripgrep = new Ripgrep()): ReturnType<typeof tool>[] {
  const writes = new Mutex();
  return [
    tool({
      name: 'read_file', description: 'Read numbered lines of text or a document, or view a PNG, JPEG, GIF or WebP image up to 4 MiB.',
      input: pathInput.extend({ offset: z.number().int().min(1).optional(), limit: z.number().int().positive().max(10000).optional() }), readOnly: true, risk: 'safe',
      execute: async ({ path, offset, limit }, ctx) => {
        const file = await target(ctx, path), extension = extname(file).toLowerCase(), mimeType = imageTypes[extension];
        if (extension === '.txt' && ctx.outputDir && await isPathAllowed(file, [ctx.outputDir])) return readOutput(file, offset ?? 1, limit ?? 1000, ctx.signal);
        const bytes = await read(file, mimeType ? 4 * 1024 * 1024 : /\.(?:pdf|docx)$/i.test(file) ? maxDocument : maxRead, ctx.signal);
        if (mimeType) {
          if (imageType(bytes) !== mimeType) throw new AppError('E_BINARY_FILE', 'Image signature does not match the file extension');
          return richResult('[image: ' + file + ', ' + mimeType + ', ' + bytes.length + ' bytes]',
            [{ type: 'image', data: bytes.toString('base64'), mimeType }]);
        }
        const extracted = await documentText(file, bytes, false);
        if (extracted === undefined) throw new AppError('E_BINARY_FILE', 'Binary file cannot be read as text');
        const lines = extracted.split(/\r?\n/), start = (offset ?? 1) - 1, end = Math.min(lines.length, start + (limit ?? 1000));
        return { text: lines.slice(start, end).map((line, i) => numbered(line, start + i + 1)).join('\n'), totalLines: lines.length, truncated: end < lines.length };
      }
    }),
    tool({
      name: 'write_file', description: 'Atomically write a UTF-8 file.', input: pathInput.extend({ content: z.string().max(maxRead) }), readOnly: false, risk: 'workspace',
      execute: async ({ path, content }, ctx) => { const file = await target(ctx, path, 'write'); const status = await writes.runExclusive(() => replace(file, content, ctx)); return { path: file, status }; }
    }),
    tool({
      name: 'edit_file', description: 'Replace exact literal text atomically. Supply old_text and new_text, or an ordered edits array.',
      input: editInput, readOnly: false, risk: 'workspace',
      execute: async ({ path, old_text, new_text, replace_all, edits }, ctx) => writes.runExclusive(async () => {
        const file = await target(ctx, path, 'write'), bytes = await read(file, maxRead, ctx.signal);
        const { source, replacements, snippet } = applyEdits(bytes.toString('utf8'), edits ?? [{ old_text: old_text!, new_text: new_text!, replace_all }]);
        await replace(file, source, ctx);
        return { path: file, status: 'modified', replacements, snippet };
      })
    }),
    tool({
      name: 'list_files', description: 'List directory entries.', input: pathInput.extend({ recursive: z.boolean().optional(), glob: z.string().optional() }), readOnly: true, risk: 'safe',
      execute: async ({ path, recursive, glob }, ctx) => {
        return findFiles(await target(ctx, path, 'read', false), glob, !!recursive, ctx);
      }
    }),
    tool({
      name: 'grep_files', description: 'Search text in regular files recursively.', readOnly: true, risk: 'safe',
      input: pathInput.extend({ query: z.string().min(1).max(512), regex: z.boolean().optional(), ignoreCase: z.boolean().optional(), glob: z.string().optional(), contextLines: z.number().int().min(0).max(5).optional() }),
      execute: async ({ path, query, regex, ignoreCase, glob, contextLines }, ctx) => {
        const root = await target(ctx, path, 'read', false), dirs = [root], matches: { path: string; line: number; text: string }[] = [];
        const allowed = await fileScope(ctx);
        let visited = 0, bytes = 0, matcher: RegExp | undefined;
        try { if (regex) matcher = new RegExp(query, ignoreCase ? 'iu' : 'u'); }
        catch { throw new AppError('E_INVALID_REGEX', 'Invalid search regular expression'); }
        const needle = ignoreCase ? query.toLowerCase() : query;
        const locate = (line: string) => matcher ? line.search(matcher) : (ignoreCase ? line.toLowerCase() : line).indexOf(needle);
        const admit = async (file: string) => {
          if (!allowed(file, true)) return false;
          await ctx.ask({ kind: 'action', title: 'Read file', summary: file, target: { kind: 'file', path: file, action: 'read' } }, ctx.signal, 'allow');
          ctx.signal.throwIfAborted();
          return true;
        };
        let fileLimit = false;
        if (ctx.outputDir && await isPathAllowed(root, [ctx.outputDir])) {
          for await (const { file } of walkFiles(root, 5000, ctx.signal)) {
            if (!globMatch(glob, root, file) || !await admit(file)) continue;
            if (await grepLines(file, readLines(file, ctx.signal), locate, contextLines ?? 0, matches)) fileLimit = true;
            if (matches.length === 150) break;
          }
          return { matches, truncated: fileLimit };
        }
        if (await isPathAllowed(root, ctx.protectedRoots)) return { matches, truncated: false };
        const fast = await ripgrep.search(root, { query, regex, ignoreCase, glob, contextLines }, ctx.protectedRoots, ctx.signal, admit);
        if (fast) return fast;
        while (dirs.length && visited < 5000 && bytes < 32 * 1024 * 1024 && matches.length < 150) for await (const e of directoryEntries(dirs.pop()!)) {
          ctx.signal.throwIfAborted();
          if (++visited > 5000 || bytes >= maxDocument || matches.length >= 150) return { matches, truncated: true };
          if (e.name === '.git' || e.name === 'node_modules') continue;
          const file = join(e.parentPath, e.name);
          if (e.isSymbolicLink() || !allowed(await canonicalTarget(file), true) || await isPathAllowed(file, ctx.protectedRoots)) continue;
          if (e.isDirectory()) { dirs.push(file); continue; }
          if (!e.isFile() || !globMatch(glob, root, file)) continue;
          const size = await stat(file).catch(err => { if (!hasErrno(err, 'ENOENT')) throw err; return undefined; }); if (!size || size.size > maxRead) continue;
          if (!await admit(file)) continue;
          const buffer = await read(file, maxRead, ctx.signal).catch(err => {
            if (hasErrno(err, 'ENOENT')) return undefined;
            throw err;
          });
          if (!buffer) continue;
          bytes += buffer.length; if (buffer.subarray(0, 8192).includes(0)) continue;
          const lines = buffer.toString('utf8').split(/\r?\n/);
          if (lines.at(-1) === '') lines.pop();
          if (await grepLines(file, lines, locate, contextLines ?? 0, matches)) fileLimit = true;
        }
        return { matches, truncated: fileLimit || matches.length >= 150 || visited >= 5000 || bytes >= maxDocument };
      }
    }),
    tool({
      name: 'glob_files', description: 'Find files matching a pattern.', input: pathInput.extend({ pattern: z.string().min(1) }), readOnly: true, risk: 'safe',
      execute: async ({ path, pattern }, ctx) => findFiles(await target(ctx, path, 'read', false), pattern, true, ctx)
    }),
    tool({
      name: 'delete_file', description: 'Delete one regular file after confirmation.', input: pathInput, readOnly: false, risk: 'elevated',
      execute: async ({ path }, ctx) => { const file = await target(ctx, path, 'delete'), original = await stat(file); if (!original.isFile()) throw new AppError('E_DELETE_FILE', 'Expected a regular file'); await ctx.ask({ kind: 'delete_file', path: file, reason: 'Permanently delete this file' }, ctx.signal); await unlink(file); return { path: file, status: 'deleted' }; }
    }),
  ];
}
