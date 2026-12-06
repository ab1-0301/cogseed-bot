import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, realpath } from 'node:fs/promises';
import { basename, delimiter, isAbsolute, join, matchesGlob, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { hasErrno } from './errors';
import { cliSearchPath, isPathAllowed } from './sandbox';

export type GrepOptions = { query: string; regex?: boolean | undefined; ignoreCase?: boolean | undefined; glob?: string | undefined; contextLines?: number | undefined };
type Hit = { path: string; line: number; text: string };
type Field = { text?: string; bytes?: string };
type Frame = { type: string; data: { path?: Field; lines?: Field; line_number?: number } };
const decode = (field?: Field) => field?.text ?? Buffer.from(field?.bytes ?? '', 'base64').toString('utf8');
const run = promisify(execFile);

async function findBinary() {
  for (const dir of (await cliSearchPath()).split(delimiter).filter(isAbsolute)) {
    const file = join(dir, process.platform === 'win32' ? 'rg.exe' : 'rg');
    if (await access(file, constants.X_OK).then(() => true, () => false)) return file;
  }
}

export class Ripgrep {
  private binary?: Promise<string | undefined>;
  constructor(private readonly probe: () => Promise<string | undefined> = findBinary) {}
  async search(root: string, opts: GrepOptions, protectedRoots: readonly string[], signal: AbortSignal,
    admit: (file: string) => Promise<boolean>): Promise<{ matches: Hit[]; truncated: boolean } | undefined> {
    const rg = await (this.binary ??= this.probe());
    if (!rg) return;
    const args = ['--json', '--no-config', '--no-heading', '--hidden', '--max-filesize', '2M', '--max-count', '50',
      ...(opts.ignoreCase ? ['-i'] : []), ...(opts.regex ? [] : ['-F']), ...(opts.glob ? ['--glob', opts.glob] : []),
      '--glob', '!.git/**', '--glob', '!node_modules/**', '--glob', '!**/.git/**', '--glob', '!**/node_modules/**',
      ...(opts.contextLines ? ['-C', String(opts.contextLines)] : []), '--', opts.query, root];
    let stdout: string;
    try { ({ stdout } = await run(rg, args, { cwd: root, signal, maxBuffer: 8 * 1024 * 1024, windowsHide: true })); }
    catch (err) {
      signal.throwIfAborted();
      if (hasErrno(err, 'ENOENT') || hasErrno(err, 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')) return;
      if (!(err instanceof Error) || !('code' in err) || typeof err.code !== 'number') throw err;
      if (err.code === 1) return { matches: [], truncated: false };
      return;
    }
    const matches: Hit[] = [], radius = opts.contextLines ?? 0;
    let truncated = false, file = '', source = '', hits: number[] = [];
    const lines = new Map<number, string>();
    const flush = () => {
      for (const line of hits) {
        if (matches.length === 150) { truncated = true; break; }
        const excerpt: string[] = [];
        for (let i = line - radius; i <= line + radius; i++) if (lines.has(i)) excerpt.push(lines.get(i)!);
        matches.push({ path: file, line, text: excerpt.join('\n').slice(0, 500) });
      }
      truncated ||= hits.length >= 50;
      hits = []; lines.clear();
    };
    for (const row of stdout.split('\n')) {
      if (!row) continue;
      signal.throwIfAborted();
      const { type, data } = JSON.parse(row) as Frame;
      if (type === 'begin') {
        source = decode(data.path);
        const canonical = await realpath(resolve(root, source)).catch(err => { if (!hasErrno(err, 'ENOENT')) throw err; });
        file = '';
        if (!canonical || !await isPathAllowed(canonical, [root]) || await isPathAllowed(canonical, protectedRoots)) continue;
        const local = relative(root, canonical).split(sep).join('/');
        if (local.split('/').some(part => part === '.git' || part === 'node_modules')) continue;
        if (opts.glob && !matchesGlob(opts.glob.includes('/') ? local : basename(canonical), opts.glob)) continue;
        if (await admit(canonical)) file = canonical;
      } else if (file && decode(data.path) === source && (type === 'match' || type === 'context') && data.line_number !== undefined) {
        lines.set(data.line_number, decode(data.lines).replace(/\r?\n$/, ''));
        if (type === 'match') hits.push(data.line_number);
      } else if (type === 'end') {
        flush();
        if (matches.length >= 150) { truncated = true; break; }
      }
    }
    return { matches, truncated };
  }
}
