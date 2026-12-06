import { execFile } from 'node:child_process';
import { lstat, mkdir, opendir, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify, TextDecoder } from 'node:util';
import { AppError, hasErrno } from './errors';
import { buildSanitizedEnv, pathKey, within } from './sandbox';

const run = promisify(execFile);
const maxFile = 10 * 1024 * 1024;
const excluded = ['.git', 'node_modules/', 'dist/', '.build/', '.env', '.env.*'];
function omit(name: string) {
  const lower = name.toLowerCase();
  return excluded.includes(lower) || excluded.includes(lower + '/') || lower.startsWith('.env.');
}
const decode = new TextDecoder('utf-8', { fatal: true });

export class ShadowGit {
  constructor(readonly dir: string, readonly workspace: string, private readonly signal?: AbortSignal) {}
  async exec(args: string[], maxBuffer = 8 * 1024 * 1024, input?: Buffer) {
    const scope = args[0] === 'init' ? [] : ['--work-tree', this.workspace];
    try {
      const operation = run('git', ['--git-dir', this.dir, ...scope,
        '-c', 'core.hooksPath=' + this.hooks, '-c', 'core.fsmonitor=false', '-c', 'core.autocrlf=false',
        '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args], {
        cwd: this.workspace, maxBuffer, encoding: 'buffer', windowsHide: true, timeout: 60_000, signal: this.signal,
        env: buildSanitizedEnv({
          GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_TERMINAL_PROMPT: '0',
          GIT_AUTHOR_NAME: 'CogSeed', GIT_AUTHOR_EMAIL: 'checkpoint@localhost', GIT_COMMITTER_NAME: 'CogSeed', GIT_COMMITTER_EMAIL: 'checkpoint@localhost',
          GIT_ATTR_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C'
        })
      });
      if (input) operation.child.stdin!.on('error', () => operation.child.kill()).end(input);
      return await operation;
    } catch (err) {
      if (hasErrno(err, 'ENOENT')) throw new AppError('E_CHECKPOINT_UNAVAILABLE', 'Git is required for workspace checkpoints');
      if (hasErrno(err, 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') || this.signal?.aborted) throw err;
      if (err instanceof Error && 'stderr' in err)
        throw new AppError('E_CHECKPOINT_GIT', 'Shadow Git command failed: ' + String(err.stderr).trim().slice(0, 512));
      throw err;
    }
  }
  private get hooks() { return join(this.dir, 'disabled-hooks'); }
  async init() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await this.exec(['init', '--quiet', '--bare', '--template=', '--object-format=sha1']);
    await mkdir(join(this.dir, 'info'), { recursive: true });
    // The object store must preserve worktree bytes regardless of repository attributes.
    await writeFile(join(this.dir, 'info', 'attributes'), '* -text -crlf -eol -ident -filter -working-tree-encoding\n');
  }
  async stage() {
    const dynamic: string[] = [];
    const visit = async (root: string, prefix: string) => {
      const entries = [];
      for await (const entry of await opendir(root)) entries.push(entry);
      for (const entry of entries) {
        this.signal?.throwIfAborted();
        const name = prefix + entry.name, file = join(root, entry.name);
        if (!omit(entry.name) && entry.isDirectory()) {
          // Git would stage a nested repository as a gitlink. Keep its entire worktree outside the snapshot.
          const nested = await lstat(join(file, '.git')).catch(err => { if (!hasErrno(err, 'ENOENT')) throw err; });
          if (!nested) { await visit(file, name + '/'); continue; }
        } else if (!omit(entry.name) && (entry.isSymbolicLink() || (entry.isFile() && (await lstat(file)).size <= maxFile))) continue;
        if (/[\r\n]/.test(name)) throw new AppError('E_CHECKPOINT_PATH', 'An excluded path contains a line break');
        dynamic.push(name);
      }
    };
    await visit(this.workspace, '');
    const metadataPath = join(this.workspace, '.git');
    const metadata = await lstat(metadataPath).catch(err => { if (!hasErrno(err, 'ENOENT')) throw err; });
    const inheritedPath = join(metadataPath, 'info', 'exclude');
    const inherited = metadata?.isDirectory() ? await lstat(inheritedPath).then(info => {
      if (info.isFile() && info.size <= 1024 * 1024) return readFile(inheritedPath);
      throw new AppError('E_CHECKPOINT_PATH', 'Invalid workspace Git exclude file');
    }, err => { if (!hasErrno(err, 'ENOENT')) throw err; }) : undefined;
    await writeFile(join(this.dir, 'info', 'exclude'), Buffer.concat([
      ...(inherited ? [inherited, Buffer.from('\n')] : []),
      Buffer.from([...excluded, ...dynamic.map(name => '/' + name.replace(/[\\*?\[\] ]/g, '\\$&'))].join('\n') + '\n')
    ]));
    // Rebuild the index so a tracked file that becomes ignored or oversized is excluded too.
    await this.exec(['read-tree', '--empty']);
    // Intersect Git's ignore rules with the hard exclusions, even when .gitignore negates one.
    const { stdout: visible } = await this.exec(['ls-files', '--others', '--exclude-standard', '-z']);
    const skip = new Set(dynamic);
    const paths = decode.decode(visible).split('\0').slice(0, -1).filter(name => {
      const parts = name.split('/');
      return !parts.some((part, i) => omit(part) || skip.has(parts.slice(0, i + 1).join('/')));
    });
    if (paths.length) await this.exec(['update-index', '--add', '-z', '--stdin'], undefined, Buffer.from(paths.join('\0') + '\0'));
    const tree = (await this.exec(['write-tree'])).stdout.toString().trim();
    const entries = decode.decode((await this.exec(['ls-tree', '-r', '-l', '-z', tree])).stdout).split('\0').slice(0, -1);
    for (const entry of entries) {
      const [, kind, , size] = entry.slice(0, entry.indexOf('\t')).split(/ +/);
      if (kind !== 'blob' || !/^\d+$/.test(size!) || Number(size) > maxFile)
        throw new AppError('E_CHECKPOINT_CHANGED', 'Workspace changed while Git staged its snapshot');
    }
    return tree;
  }
  async pin(id: string, tree: string) {
    const { stdout } = await this.exec(['commit-tree', tree, '-m', 'Workspace checkpoint']);
    await this.exec(['update-ref', 'refs/checkpoints/' + id, stdout.toString().trim()]);
  }
  async restore(tree: string, current: string) {
    // Git emits repository-relative, NUL-terminated paths.
    const parse = (stdout: Buffer) => decode.decode(stdout).split('\0').slice(0, -1);
    const added = parse((await this.exec(['diff', '--no-renames', '--name-only', '-z', '--diff-filter=A', tree, current])).stdout);
    const targets = parse((await this.exec(['ls-tree', '-r', '--name-only', '-z', tree])).stdout);
    const additions = new Set(added);
    const tracked = new Set(parse((await this.exec(['ls-files', '-z'])).stdout));
    const renamed = new Map(added.filter(name => tracked.has(name)).map(name => [pathKey(name), name]));
    const cleared = new Set(added);
    const candidates = [...added, ...targets];
    for (const name of candidates) {
      if (name.split('/').some(omit) || !name || name.split('/').some(part => part === '..' || part === '.'))
        throw new AppError('E_CHECKPOINT_PATH', 'Checkpoint contains an excluded path');
      const segments = name.split('/'), full = resolve(this.workspace, ...segments);
      if (full === this.workspace || !within(full, this.workspace) || (process.platform === 'win32' && /[:\\]/.test(name)))
        throw new AppError('E_CHECKPOINT_PATH', 'Checkpoint path is outside the workspace');
    }
    const removable = async (relative: string): Promise<boolean> => {
      if (cleared.has(relative)) return true;
      if (relative.split('/').some(omit)) return false;
      const info = await lstat(join(this.workspace, relative));
      if (!info.isDirectory()) return false;
      for (const child of await readdir(join(this.workspace, relative))) if (!await removable(relative + '/' + child)) return false;
      cleared.add(relative);
      return true;
    };
    for (const name of candidates) {
      const segments = name.split('/');
      for (let i = 1; i <= segments.length; i++) {
        const relative = segments.slice(0, i).join('/'), file = join(this.workspace, relative);
        const info = await lstat(file).catch(err => { if (!hasErrno(err, 'ENOENT')) throw err; });
        if (!info) break;
        if (i < segments.length && info.isDirectory() && await lstat(join(file, '.git')).then(() => true, err => {
          if (!hasErrno(err, 'ENOENT')) throw err;
          return false;
        })) throw new AppError('E_CHECKPOINT_CONFLICT', 'A nested repository blocks checkpoint restoration');
        if (i < segments.length && additions.has(relative) && !info.isDirectory() && !additions.has(name)) break;
        // A case-sensitive volume can also contain an excluded entry with a different spelling.
        const alias = renamed.get(pathKey(relative));
        const sameEntry = alias && alias !== relative && await lstat(join(this.workspace, alias)).then(other =>
          other.dev === info.dev && other.ino === info.ino);
        if (i < segments.length && !info.isDirectory() || i === segments.length && (info.isDirectory() ? !await removable(relative) : !tracked.has(relative) && !sameEntry))
          throw new AppError('E_CHECKPOINT_CONFLICT', 'An excluded entry blocks a checkpoint path');
      }
    }
    // Delete only tracked additions. Empty directory removal also handles file/directory replacements.
    for (const name of added) {
      await unlink(join(this.workspace, name));
    }
    const parents = new Set<string>([...cleared].filter(name => !additions.has(name)));
    for (const name of added) for (const parts = name.split('/').slice(0, -1); parts.length; parts.pop()) parents.add(parts.join('/'));
    for (const name of [...parents].sort((a, b) => b.length - a.length)) {
      try { await rmdir(join(this.workspace, name)); }
      catch (err) {
        if (!['ENOTEMPTY', 'EEXIST', 'ENOENT'].some(code => hasErrno(err, code))) throw err;
        if (cleared.has(name) && !hasErrno(err, 'ENOENT')) throw err;
      }
    }
    await this.exec(['read-tree', tree]);
    await this.exec(['checkout-index', '-a', '-f']);
  }
  async patch(from: string, to: string, limit: number) {
    try {
      const { stdout } = await this.exec(['diff', '--no-renames', '--no-ext-diff', '--no-textconv', from, to], limit + 1);
      return { bytes: stdout, truncated: stdout.length > limit };
    } catch (err) {
      if (err instanceof Error && hasErrno(err, 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') && 'stdout' in err && Buffer.isBuffer(err.stdout)) {
        return { bytes: err.stdout, truncated: true };
      }
      throw err;
    }
  }
}
