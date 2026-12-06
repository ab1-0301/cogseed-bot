import * as os from 'node:os';
import * as path from 'node:path';
import * as fsp from 'node:fs/promises';
import * as fs from 'node:fs';
import { spawn } from 'node:child_process';
import { isNodeShebangScript } from './versions.mjs';

export function localCliSearchDirs(type, platform = process.platform, env = process.env, home = os.homedir()) {
  const dirs = [];
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || (home ? path.win32.join(home, 'AppData', 'Local') : '');
    const appData = env.APPDATA || (home ? path.win32.join(home, 'AppData', 'Roaming') : '');
    if (appData) dirs.push(path.win32.join(appData, 'npm'));
    if (localAppData) {
      dirs.push(path.win32.join(localAppData, 'Microsoft', 'WindowsApps'));
      dirs.push(path.win32.join(localAppData, 'pnpm'));
    }
    if (home) dirs.push(path.win32.join(home, '.local', 'bin'));
    if (env.VOLTA_HOME) dirs.push(path.win32.join(env.VOLTA_HOME, 'bin'));
    if (env.PNPM_HOME) dirs.push(env.PNPM_HOME);
    if (env.NVM_SYMLINK) dirs.push(env.NVM_SYMLINK);
    if (type === 'codex' && localAppData) {
      dirs.push(path.win32.join(localAppData, 'Programs', 'OpenAI', 'Codex', 'bin'));
      // OpenAI Codex Windows App keeps the CLI under bin/<hash>/codex.exe,
      // outside PATH and npm; the `*` segment expands over version dirs.
      dirs.push(path.win32.join(localAppData, 'OpenAI', 'Codex', 'bin', '*'));
    }
    if (type === 'workbuddy' && localAppData) {
      dirs.push(path.win32.join(localAppData, 'Programs', 'WorkBuddy', 'resources', 'app.asar.unpacked', 'cli', 'bin'));
      // Some installers use %LOCALAPPDATA%\WorkBuddy directly (no "Programs").
      dirs.push(path.win32.join(localAppData, 'WorkBuddy', 'resources', 'app.asar.unpacked', 'cli', 'bin'));
      // Layout variants (resources\<layer>\cli\bin and direct cli\bin).
      dirs.push(path.win32.join(localAppData, 'Programs', 'WorkBuddy', 'resources', '*', 'cli', 'bin'));
      dirs.push(path.win32.join(localAppData, 'WorkBuddy', 'resources', '*', 'cli', 'bin'));
      dirs.push(path.win32.join(localAppData, 'Programs', 'WorkBuddy', 'cli', 'bin'));
      dirs.push(path.win32.join(localAppData, 'WorkBuddy', 'cli', 'bin'));
    }
    if (type === 'gemini' && home) dirs.push(path.win32.join(home, '.gemini', 'bin'));
    if (type === 'aider' && home) dirs.push(path.win32.join(home, '.local', 'bin'));
    return dirs;
  }
  if (home) {
    dirs.push(pathApi.join(home, '.local', 'bin'));
    dirs.push(pathApi.join(home, '.npm-global', 'bin'));
    dirs.push(pathApi.join(home, 'bin'));
    dirs.push(pathApi.join(home, '.cargo', 'bin'));
    dirs.push(pathApi.join(home, '.codex', 'bin'));
    dirs.push(pathApi.join(home, '.nvm', 'versions', 'node', '*', 'bin'));
    dirs.push(pathApi.join(home, '.local', 'share', 'fnm', 'node-versions', '*', 'installation', 'bin'));
    dirs.push(pathApi.join(home, '.asdf', 'installs', 'nodejs', '*', 'bin'));
    dirs.push(pathApi.join(home, '.asdf', 'shims'));
  }
  if (env.NPM_CONFIG_PREFIX) dirs.push(pathApi.join(env.NPM_CONFIG_PREFIX, 'bin'));
  if (env.VOLTA_HOME) dirs.push(pathApi.join(env.VOLTA_HOME, 'bin'));
  if (env.PNPM_HOME) dirs.push(env.PNPM_HOME);
  dirs.push('/opt/homebrew/bin', '/usr/local/bin');
  if (type === 'codex' && platform === 'darwin') {
    dirs.push('/Applications/Codex.app/Contents/Resources');
    dirs.push('/Applications/ChatGPT.app/Contents/Resources');
  }
  if (type === 'workbuddy' && platform === 'darwin') {
    dirs.push('/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/bin');
    dirs.push(pathApi.join(home, 'Applications', '*.app', 'Contents', 'Resources', 'app.asar.unpacked', 'cli', 'bin'));
    dirs.push('/Applications/*.app/Contents/Resources/app.asar.unpacked/cli/bin');
  }
  if (type === 'gemini' && home) dirs.push(pathApi.join(home, '.local', 'bin'));
  if (type === 'aider' && home) dirs.push(pathApi.join(home, '.local', 'bin'));
  return dirs;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function expandSearchDirs(dirs, platform = process.platform, home = os.homedir()) {
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const out = [];
  for (const dir of dirs) {
    const segs = String(dir || '').split(pathApi.sep);
    const starIdx = segs.findIndex((s) => s.includes('*'));
    if (starIdx === -1) {
      out.push(dir);
      continue;
    }
    const prefix = segs.slice(0, starIdx).join(pathApi.sep) || pathApi.sep;
    const pattern = segs[starIdx];
    const re = new RegExp(`^${pattern.split('*').map(escapeRegExp).join('.*')}$`, 'i');
    const tail = segs.slice(starIdx + 1).join(pathApi.sep);
    let entries;
    try {
      entries = await fsp.readdir(prefix);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!re.test(name)) continue;
      const joined = tail ? pathApi.join(prefix, name, tail) : pathApi.join(prefix, name);
      if (tail) {
        try {
          if (!(await fsp.stat(joined)).isDirectory()) continue;
        } catch {
          continue;
        }
      }
      out.push(joined);
    }
  }
  return out;
}

export async function whichBin(name, opts = {}) {
  const { extraDirs = [], platform = process.platform, env = process.env } = opts;
  if (!name) return null;
  const isWindows = platform === 'win32';
  if (path.isAbsolute(name) || name.includes(path.sep) || (isWindows && name.includes('/'))) {
    return (await isExecutableFile(name, platform)) ? path.resolve(name) : null;
  }
  const pathEnv = env.PATH ?? '';
  const dirs = uniqueDirs([
    ...pathEnv.split(path.delimiter).filter(Boolean),
    ...extraDirs,
  ], isWindows);
  if (dirs.length === 0) return null;
  const exts = isWindows ? winExtCandidates(env) : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext);
      if (await isExecutableFile(candidate, platform)) {
        return candidate;
      }
    }
  }
  return null;
}

function recursiveSearchRoots(name, platform, env, home) {
  const isWindows = platform === 'win32';
  const roots = [];
  const extra = String(env.COGSEED_AGENT_SEARCH_ROOTS || '')
    .split(isWindows ? ';' : ':')
    .map((s) => s.trim())
    .filter(Boolean);
  if (isWindows) {
    const localAppData = env.LOCALAPPDATA || (home ? path.win32.join(home, 'AppData', 'Local') : '');
    const appData = env.APPDATA || (home ? path.win32.join(home, 'AppData', 'Roaming') : '');
    if (localAppData) {
      roots.push(localAppData);
      roots.push(path.win32.join(localAppData, 'Programs'));
    }
    if (appData) {
      roots.push(appData);
      roots.push(path.win32.join(appData, 'npm'));
    }
    if (home) roots.push(path.win32.join(home, '.local', 'bin'));
    roots.push(...extra);
    return [...new Set(roots.map((r) => r.toLowerCase()))].filter(Boolean);
  }
  if (home) {
    roots.push(path.posix.join(home, '.codex'));
    roots.push(path.posix.join(home, '.local'));
    roots.push(path.posix.join(home, '.hermes'));
    roots.push(path.posix.join(home, '.npm-global'));
    roots.push(path.posix.join(home, '.cargo'));
  }
  roots.push('/opt/homebrew', '/usr/local');
  roots.push(...extra);
  return [...new Set(roots)].filter(Boolean);
}

const whereCache = new Map();

const whereInFlight = new Map();

export async function findBinRecursively(name, opts = {}) {
  const { platform = process.platform, env = process.env, home = os.homedir(), timeoutMs = 2500 } = opts;
  if (!name) return null;
  const roots = recursiveSearchRoots(name, platform, env, home);
  if (platform === 'win32') {
    const deadline = Date.now() + timeoutMs;
    // `name.*` covers every PATHEXT variant in one query; retain the bare-name
    // query for extensionless shims. Avoid spawning one `where.exe` per suffix.
    const patterns = [name, name + '.*'];
    for (const root of roots) {
      try { if (!fs.statSync(root).isDirectory()) continue; } catch { continue; }
      for (const pattern of patterns) {
        if (Date.now() > deadline) return null;
        const hits = await cachedWhere(root, pattern, Math.max(1, deadline - Date.now()));
        for (const line of hits) {
          try { if (fs.statSync(line).isFile()) return line; } catch { /* stale */ }
        }
      }
    }
    return null;
  }
  const deadline = Date.now() + timeoutMs;
  const seen = new Set();
  const walk = async (dir, depth) => {
    if (depth > 4 || seen.has(dir) || Date.now() > deadline) return null;
    seen.add(dir);
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return null; }
    for (const entry of entries) {
      const full = path.posix.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue;
        const hit = await walk(full, depth + 1);
        if (hit) return hit;
      } else if (entry.isFile() && entry.name === name && (await isExecutableFile(full, platform))) {
        return full;
      }
    }
    return null;
  };
  for (const root of roots) {
    const hit = await walk(root, 0);
    if (hit) return hit;
  }
  return null;
}

function cachedWhere(root, pattern, timeoutMs) {
  const key = `${root}\u0000${pattern}`;
  const hit = whereCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60_000) return Promise.resolve(hit.hits);
  const pending = whereInFlight.get(key);
  if (pending) return pending;
  const promise = new Promise((resolve) => {
    let settled = false;
    let stdout = '';
    const finish = (hits) => {
      if (settled) return;
      settled = true;
      whereCache.set(key, { at: Date.now(), hits });
      resolve(hits);
    };
    let child;
    try {
      child = spawn('where.exe', ['/R', root, pattern], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      finish([]);
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
      finish([]);
    }, Math.max(1, timeoutMs));
    timer.unref?.();
    child.stdout?.on('data', (chunk) => { stdout += chunk.toString(); });
    child.on('error', () => { clearTimeout(timer); finish([]); });
    child.on('close', (code) => {
      clearTimeout(timer);
      finish(code === 0 ? stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : []);
    });
  }).finally(() => { whereInFlight.delete(key); });
  whereInFlight.set(key, promise);
  return promise;
}

function uniqueDirs(dirs, isWindows) {
  const out = [];
  const seen = new Set();
  for (const dir of dirs) {
    const trimmed = String(dir || '').trim();
    if (!trimmed) continue;
    const resolved = path.resolve(trimmed);
    const key = isWindows ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(resolved);
  }
  return out;
}

function winExtCandidates(env = process.env) {
  const raw = env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD';
  const exts = raw.split(';').map((s) => s.trim()).filter(Boolean);
  return ['', ...exts];
}

async function isExecutableFile(p, platform) {
  try {
    const st = await fsp.stat(p);
    if (!st.isFile()) return false;
    if (platform === 'win32') {
      // 镜像 which.ts：npm 会同时生成无扩展名的 `#!/bin/sh` bash shim 和
      // `<name>.cmd`。跳过 shell shim 让 whichBin 命中 .cmd；WorkBuddy 内置的
      // Node shebang 则可由下方 runVersionProbe 通过 Node runtime 启动。
      if (path.extname(p) === '' && await isShebangScript(p)) {
        return isNodeShebangScript(p);
      }
      return true;
    }
    return (st.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

async function isShebangScript(p) {
  let handle;
  try {
    handle = await fsp.open(p, 'r');
    const buf = Buffer.alloc(2);
    const { bytesRead } = await handle.read(buf, 0, 2, 0);
    return bytesRead >= 2 && buf[0] === 0x23 /* # */ && buf[1] === 0x21 /* ! */;
  } catch {
    return false;
  } finally {
    if (handle) await handle.close().catch(() => { /* ignore */ });
  }
}
