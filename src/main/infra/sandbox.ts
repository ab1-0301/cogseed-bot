import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, lstat, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import path, { join } from 'node:path';
import { promisify } from 'node:util';
import { AppError, hasErrno } from './errors';
import { dataRoot } from './paths';

export const pathKey = (path: string) => process.platform === 'win32' || process.platform === 'darwin' ? path.toLowerCase() : path;

export function within(candidate: string, root: string): boolean {
  // realpath preserves the filesystem's canonical spelling, including on case-sensitive APFS.
  return candidate === root || candidate.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

export async function canonicalTarget(file: string): Promise<string> {
  const info = await lstat(file).catch(err => {
    if (!hasErrno(err, 'ENOENT')) throw err;
  });
  if (info) return realpath(file); // A dangling symlink is never a creatable leaf.
  return path.join(await canonicalTarget(path.dirname(file)), path.basename(file));
}

export async function isPathAllowed(targetPath: string, allowedRoots: readonly string[]): Promise<boolean> {
  if (!path.isAbsolute(targetPath) || targetPath.includes('\0') || targetPath.split(/[\\/]/).includes('..')) return false;
  if (process.platform === 'win32' && (/^\\\\/.test(targetPath) || targetPath.slice(2).includes(':'))) return false;
  try {
    const target = await canonicalTarget(path.normalize(targetPath));
    for (const root of allowedRoots) {
      const canonical = await realpath(root).catch(err => {
        if (!hasErrno(err, 'ENOENT')) throw err;
      });
      if (canonical && within(target, canonical)) return true;
    }
    return false;
  } catch (err) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES'].some(code => hasErrno(err, code))) return false;
    throw err;
  }
}

export async function killProcessTree(pid: number): Promise<void> {
  if (!Number.isSafeInteger(pid) || pid <= 1) throw new AppError('E_PID', 'Invalid child process group');
  if (process.platform === 'win32') {
    await promisify(execFile)(path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
      ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    return;
  }
  // The spawning site must create a detached process group.
  try { process.kill(-pid, 'SIGKILL'); }
  catch (err) { if (!hasErrno(err, 'ESRCH')) throw err; }
}

export async function cliSearchPath() {
  const home = homedir(), inherited = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  if (process.platform === 'win32') return [...new Set([...inherited, join(home,'.bun','bin'),
    ...(process.env.APPDATA ? [join(process.env.APPDATA,'npm')] : [])])].join(path.delimiter);
  const versions = async (root: string, suffix: string) => {
    const dirs = await readdir(root, { withFileTypes: true }).catch(err => {
      if (hasErrno(err, 'ENOENT') || hasErrno(err, 'ENOTDIR') || hasErrno(err, 'EACCES')) return [];
      throw err;
    });
    return dirs.filter(d => d.isDirectory() && /^v?\d+\.\d+\.\d+$/.test(d.name)).map(d => d.name)
      .sort((a,b) => b.localeCompare(a, 'en', { numeric: true })).map(name => join(root,name,suffix));
  };
  const [nvm, fnm] = await Promise.all([
    versions(join(process.env.NVM_DIR ?? join(home,'.nvm'),'versions','node'),'bin'),
    versions(join(process.env.FNM_DIR ?? join(home,'.fnm'),'node-versions'),'installation/bin')
  ]);
  return [...new Set([...inherited, process.env.NVM_BIN, process.env.FNM_MULTISHELL_PATH && join(process.env.FNM_MULTISHELL_PATH,'bin'),
    '/opt/homebrew/bin','/usr/local/bin',join(home,'.local/bin'),join(home,'.npm-global/bin'),join(home,'.bun/bin'),...nvm,...fnm].filter(Boolean))].join(path.delimiter);
}

export function buildSanitizedEnv(extra: Readonly<Record<string, string>> = {}, trusted = false): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of ['PATH', 'HOME', 'USERPROFILE', 'LANG', 'LC_ALL', 'TMPDIR', 'TMP', 'TEMP', 'SystemRoot', 'WINDIR']) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  if (trusted) {
    for (const name of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'APPDATA', 'LOCALAPPDATA', 'SHELL', 'USER', 'TERM',
      'HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'all_proxy', 'no_proxy']) if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  return Object.assign(env, extra);
}

export interface SandboxOptions {
  readRoots?: readonly string[];
  writeRoots: readonly string[];
  cwd: string;
  allowNetwork?: boolean;
  proxyPort?: number;
  windowsPolicy?: 'approved-unsandboxed';
}

export async function wrapOsSandbox(cmd: string, args: readonly string[], opts: SandboxOptions) {
  if (opts.proxyPort !== undefined && (!Number.isInteger(opts.proxyPort) || opts.proxyPort < 1 || opts.proxyPort > 65535))
    throw new AppError('E_SANDBOX_NETWORK', 'Invalid sandbox proxy port');
  // The host loopback is unreachable in a private Linux network namespace. Windows has no OS fence here.
  if (opts.proxyPort !== undefined && process.platform !== 'darwin')
    throw new AppError('E_SANDBOX_NETWORK_UNAVAILABLE', 'The sandbox network proxy requires macOS Seatbelt');
  const cwd = await realpath(opts.cwd);
  const read = await Promise.all((opts.readRoots ?? []).map(root => realpath(root)));
  const write = await Promise.all(opts.writeRoots.map(root => realpath(root)));
  const sensitive = await Promise.all([path.join(homedir(), '.ssh'), path.join(homedir(), '.aws'), path.join(homedir(), '.gnupg'),
    path.join(homedir(), '.kube'), path.join(homedir(), '.docker'), path.join(homedir(), '.npmrc'), path.join(homedir(), '.netrc'),
    path.join(homedir(), 'Library', 'Keychains'), path.join(homedir(), '.cogseed', 'data'), dataRoot()].map(canonicalTarget));
  const roots = [...read, ...write];
  if (!roots.some(root => within(cwd, root)) || roots.some(root =>
    sensitive.some(dir => within(root, dir) || within(dir, root)))) {
    throw new AppError('E_SANDBOX_ROOT', 'Workspace overlaps protected storage or does not contain the working directory');
  }
  if (process.platform === 'win32' && opts.windowsPolicy === 'approved-unsandboxed') return { cmd, args: [...args], cwd };
  if (process.platform === 'darwin') {
    const subpath = (dir: string) => `(subpath ${JSON.stringify(dir)})`;
    const system = ['/System/Library', '/Library/Apple/System/Library', '/usr/lib', '/usr/share', '/usr/bin', '/bin', '/usr/libexec',
      '/opt/homebrew', '/usr/local', '/private/etc', '/etc', '/private/var/select', '/System/Volumes/Preboot/Cryptexes', '/dev/urandom', '/dev/zero'];
    // Seatbelt's address filter accepts "localhost" for loopback, including numeric 127.0.0.1 connections.
    const network = opts.proxyPort === undefined ? (opts.allowNetwork ? ['(allow network-outbound)'] : ['(deny network-outbound)']) :
      ['(deny network-outbound)', `(allow network-outbound (remote ip "localhost:${opts.proxyPort}"))`];
    const profile = [
      '(version 1)', '(deny default)', '(import "system.sb")', '(allow process-fork sysctl-read)', ...network,
      `(allow file-read* process-exec file-map-executable ${[...system, ...roots].map(subpath).join(' ')})`,
      '(allow file-read-metadata)',
      '(allow file-read* file-write-data (literal "/dev/null"))',
      ...write.map(root => `(allow file-write* ${subpath(root)})`),
      ...sensitive.map(dir => `(deny file-read* file-write* ${subpath(dir)})`),
    ].join('\n');
    return { cmd: '/usr/bin/sandbox-exec', args: ['-p', profile, cmd, ...args], cwd };
  }
  if (process.platform === 'linux') {
    try { await access('/usr/bin/bwrap', constants.X_OK); }
    catch { throw new AppError('E_SANDBOX_UNAVAILABLE', 'Linux bubblewrap is unavailable'); }
    const system = ['/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc/ld.so.cache', '/etc/ssl', '/etc/resolv.conf', '/etc/nsswitch.conf', '/usr/local', '/opt'];
    return { cmd: '/usr/bin/bwrap', args: ['--die-with-parent', '--unshare-all', ...(opts.allowNetwork ? ['--share-net'] : []), '--cap-drop', 'ALL',
      '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp', ...system.flatMap(p => ['--ro-bind-try', p, p]),
      ...read.flatMap(p => ['--ro-bind', p, p]), ...write.flatMap(p => ['--bind', p, p]),
      '--chdir', cwd, '--', cmd, ...args], cwd };
  }
  throw new AppError('E_SANDBOX_UNAVAILABLE', 'OS sandbox unavailable for this execution policy');
}

export function assessBashRisk(command: string) {
  const words = command.trim().split(/\s+/);
  const reasons = new Set<string>();
  // Automatic execution admits only a small literal grammar. Shell syntax needs approval.
  if (/[^\w\s./:@%+=,~-]|[\r\n]/.test(command)) reasons.add('shell_syntax');
  if (/[>]/.test(command)) reasons.add('redirection');
  if (/\$\(|`|\bxargs\b|\bln\b|(?:--overwrite|--clobber)/i.test(command)) reasons.add('shell_composition');
  if (/(?:^|[\s'"=\\/])\.(?:ssh|aws|cogseed[\\/]data)(?:[\\/\s'"]|$)|(?:^|[\s'"=])[a-z]:[\\/]|\\\\[^\\]/i.test(command)) {
    reasons.add('sensitive_path');
  }
  // Wrapper options may change the lookup path or execution environment.
  const wrappers: Record<string, RegExp> = {
    env: /^(-u|-C|--unset|--chdir)$/, nice: /^(-n|--adjustment)$/,
    sudo: /^(-[ughrptCDRT]|--(?:user|group|host|prompt|chdir|chroot|role|type|command-timeout))$/,
    timeout: /^(-[ks]|--kill-after|--signal)$/, time: /^(-[fo]|--format|--output)$/, exec: /^-a$/,
    command: /^(?!)$/, nohup: /^(?!)$/
  };
  while (words.length) {
    const wrapper = path.posix.basename(words[0]!);
    if (!Object.hasOwn(wrappers, wrapper)) break;
    reasons.add('command');
    words.shift();
    while (words[0]?.startsWith('-') || wrapper === 'env' && /^[A-Za-z_]\w*=/.test(words[0] ?? '')) {
      const option = words.shift()!;
      if (option === '--') break;
      if (wrappers[wrapper]!.test(option)) words.shift();
      if (wrapper === 'env' && (option === '-S' || option === '--split-string')) {
        if (words[0]) words[0] = words[0].replace(/^['"]/, '');
        break;
      }
    }
    if (wrapper === 'timeout') words.shift(); // duration
  }
  const [program, ...args] = words;
  const name = path.posix.basename(program ?? '').toLowerCase();
  const help = args.length === 1 && /^(--help|--version)$/.test(args[0]!);
  if (!name || !/^(?:pwd|echo|ls|cat|wc|head|tail|find)$/.test(name)) {
    if (!(help && ['rm', 'cp', 'mv', 'node', 'python', 'bash', 'git'].includes(name))) reasons.add('command');
  }
  if (program !== name) reasons.add('command');
  if (name === 'find' && args.some(arg => /^-(?:delete|exec|execdir|ok|okdir|fprint|fprintf|fls)/i.test(arg))) {
    reasons.add('destructive');
  }
  if (/^(?:rm|rmdir|dd|unlink|shred|truncate|mv|chmod|chown)$/.test(name) && !help) reasons.add('destructive');
  if (/\.(?:gnupg|kube|docker|npmrc|netrc)(?:[\/\s'"`]|$)/i.test(command)) reasons.add('sensitive_path');
  if (/(?:^|[\s'"=\\/])(?:Library[\\/]Keychains(?:[\\/\s'"]|$)|\.env(?:\.[^\\/\s'"]*)?(?:[\\/\s'"]|$))/i.test(command)) reasons.add('sensitive_path');
  if (!help && (/^(?:python[\d.]*|bash|sh|zsh)(?:\.exe)?$/.test(name) && args.some(arg => !arg.startsWith('-')) ||
    /^node(?:\.exe)?$/.test(name) && args.some(arg => /^-(?:[pe]|-(?:eval|print)(?:=|$))/.test(arg)))) reasons.add('inline_execution');
  if (args.some(arg => /^(?:-[a-z]*[ce]|--eval(?:=|$)|-command$)/i.test(arg)) &&
    /^(?:bash|sh|zsh|python[\d.]*|node|ruby|perl|pwsh|powershell)(?:\.exe)?$/.test(name)) {
    reasons.add('inline_execution');
  }
  return { risky: reasons.size !== 0, reasons: [...reasons] };
}
