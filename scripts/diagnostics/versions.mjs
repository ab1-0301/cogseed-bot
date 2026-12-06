import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { VERSION_PROBES, VERSION_PROBE_TIMEOUT_MS, parseSemver } from './catalog.mjs';

export function buildSpawnEnv(binPath, platform = process.platform, env = process.env, home = os.homedir()) {
  const out = { ...env };
  const delimiter = platform === 'win32' ? ';' : ':';
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const rawPath = env.PATH || env.Path || '';
  const candidates = rawPath.split(delimiter).filter(Boolean);
  candidates.push(pathApi.dirname(binPath));
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || (home ? path.win32.join(home, 'AppData', 'Local') : '');
    const appData = env.APPDATA || (home ? path.win32.join(home, 'AppData', 'Roaming') : '');
    if (appData) candidates.push(path.win32.join(appData, 'npm'));
    if (localAppData) candidates.push(path.win32.join(localAppData, 'Programs', 'nodejs'));
    if (env.VOLTA_HOME) candidates.push(path.win32.join(env.VOLTA_HOME, 'bin'));
    if (env.PNPM_HOME) candidates.push(env.PNPM_HOME);
  } else {
    if (home) {
      candidates.push(pathApi.join(home, '.local', 'bin'));
      candidates.push(pathApi.join(home, '.npm-global', 'bin'));
      candidates.push(pathApi.join(home, 'bin'));
    }
    if (env.NPM_CONFIG_PREFIX) candidates.push(pathApi.join(env.NPM_CONFIG_PREFIX, 'bin'));
    if (env.VOLTA_HOME) candidates.push(pathApi.join(env.VOLTA_HOME, 'bin'));
    if (env.PNPM_HOME) candidates.push(env.PNPM_HOME);
    candidates.push(
      '/opt/homebrew/bin', '/opt/homebrew/sbin',
      '/usr/local/bin', '/usr/local/sbin',
      '/usr/bin', '/bin', '/usr/sbin', '/sbin',
    );
  }
  const seen = new Set();
  const merged = [];
  for (const candidate of candidates) {
    const value = String(candidate || '').trim();
    if (!value) continue;
    const key = platform === 'win32' ? value.toLowerCase() : value;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(value);
  }
  out.PATH = merged.join(delimiter);
  return out;
}

export function killProcessTree(pid, signal = 'SIGTERM', platform = process.platform) {
  if (!pid) return;
  if (platform === 'win32') {
    try {
      const killer = spawn('taskkill.exe', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
      killer.unref?.();
      return;
    } catch {
      /* fall through */
    }
    try { process.kill(pid, signal); } catch { /* already gone */ }
    return;
  }
  try {
    process.kill(-pid, signal);
    return;
  } catch (err) {
    if (err && err.code !== 'ESRCH') {
      try { process.kill(pid, signal); } catch { /* already gone */ }
    }
  }
}

export async function detectPackageVersion(binPath, packageName, maxDepth) {
  let dir = (() => {
    try { return path.dirname(fs.realpathSync(binPath)); } catch { return path.dirname(binPath); }
  })();
  for (let i = 0; i < maxDepth; i += 1) {
    const pkgPath = path.join(dir, 'package.json');
    try {
      const pkg = JSON.parse(await fsp.readFile(pkgPath, 'utf8'));
      if (pkg && pkg.name === packageName && typeof pkg.version === 'string') {
        const sv = parseSemver(pkg.version);
        if (sv) return `${sv.major}.${sv.minor}.${sv.patch}`;
      }
    } catch {
      /* keep walking */
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export async function detectHermesPyprojectVersion(binPath, home = os.homedir()) {
  const roots = [];
  const add = (candidate) => {
    if (!candidate) return;
    const value = path.resolve(candidate);
    if (!roots.includes(value)) roots.push(value);
  };
  const addFromExecutable = (candidate) => {
    const parts = path.normalize(candidate).split(path.sep);
    const venvIndex = parts.lastIndexOf('venv');
    if (venvIndex > 0) add(parts.slice(0, venvIndex).join(path.sep) || path.sep);
  };
  addFromExecutable(binPath);
  try { addFromExecutable(fs.realpathSync(binPath)); } catch { /* optional */ }
  try {
    const launcher = await fsp.readFile(binPath, 'utf8');
    const execPath = /exec\s+["']([^"']+\/venv\/bin\/hermes)["']/.exec(launcher)?.[1];
    if (execPath) addFromExecutable(execPath);
  } catch { /* native binary */ }
  add(path.join(home, '.hermes', 'hermes-agent'));
  for (const root of roots) {
    try {
      const raw = await fsp.readFile(path.join(root, 'pyproject.toml'), 'utf8');
      const m = /^\s*version\s*=\s*["']([^"']+)["']/m.exec(raw);
      if (m) {
        const sv = parseSemver(m[1]);
        if (sv) return `${sv.major}.${sv.minor}.${sv.patch}`;
      }
    } catch {
      /* next root */
    }
  }
  return null;
}

function resolveWindowsProbePath(binPath, platform) {
  if (platform !== 'win32' || path.win32.extname(binPath)) return binPath;
  for (const candidate of [binPath + '.cmd', binPath + '.bat', binPath + '.exe', binPath + '.com', binPath]) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* keep looking */ }
  }
  return binPath;
}

export function isNodeShebangScript(binPath) {
  try { return /^#!.*\bnode\b/.test(fs.readFileSync(binPath, 'utf8').slice(0, 256)); } catch { return false; }
}

export async function runVersionProbe(binPath, versionArgs = ['--version'], opts = {}) {
  const {
    timeoutMs = VERSION_PROBE_TIMEOUT_MS,
    platform = process.platform,
    env = process.env,
    home = os.homedir(),
  } = opts;
  return new Promise((resolve) => {
    let settled = false;
    let outputBytes = 0;
    let timer = null;
    const maxOutputBytes = 64 * 1024;
    const finish = (v) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      timer = null;
      resolve(v);
    };
    let stdout = '';
    let stderr = '';

    const probePath = resolveWindowsProbePath(binPath, platform);
    let command = probePath;
    let args = [...versionArgs];
    let windowsVerbatimArguments = false;
    if (platform === 'win32' && /\.(?:cmd|bat)$/i.test(probePath)) {
      command = env.ComSpec || env.COMSPEC || 'cmd.exe';
      // Match the App's spawn-command quoting: /s /c receives one outer-
      // quoted command string, with the shim path and each argument quoted
      // inside it. Without the doubled outer quotes, cmd.exe strips the path
      // quotes before expansion and a path containing spaces fails to start.
      const commandLine = [
        `"${probePath}"`,
        ...versionArgs.map((arg) => `"${String(arg).replace(/"/g, '\\"')}"`),
      ].join(' ');
      args = ['/d', '/s', '/c', `"${commandLine}"`];
      windowsVerbatimArguments = true;
    } else if (platform === 'win32' && isNodeShebangScript(probePath)) {
      command = process.execPath;
      args = [probePath, ...versionArgs];
    }

    let child;
    try {
      child = spawn(command, args, {
        env: buildSpawnEnv(probePath, platform, env, home),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        windowsVerbatimArguments,
        detached: platform !== 'win32',
      });
    } catch {
      finish(null);
      return;
    }

    const capture = (target, chunk) => {
      if (settled) return;
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      outputBytes += data.length;
      if (outputBytes > maxOutputBytes) {
        killProcessTree(child.pid, 'SIGKILL', platform);
        finish(null);
        return;
      }
      if (target === 'stdout') stdout += data.toString('utf8');
      else stderr += data.toString('utf8');
    };
    child.stdout?.on('data', (c) => capture('stdout', c));
    child.stderr?.on('data', (c) => capture('stderr', c));

    timer = setTimeout(() => {
      killProcessTree(child.pid, 'SIGTERM', platform);
      finish(null);
    }, timeoutMs);
    timer.unref?.();

    child.on('error', () => finish(null));
    child.on('close', (code) => {
      if (code !== 0) return finish(null);
      const text = `${stdout}\n${stderr}`.trim();
      // Version probes intentionally return null on malformed output; keep
      // stderr out of the report but preserve the normal parser path.
      if (!text) return finish(null);
      const sv = parseSemver(text);
      if (!sv) return finish(null);
      finish(`${sv.major}.${sv.minor}.${sv.patch}`);
    });
  });
}

export async function probeCliVersion(type, binPath, opts = {}) {
  if (type === 'codex') {
    const v = await detectPackageVersion(binPath, '@openai/codex', 6);
    if (v) return v;
  } else if (type === 'claude') {
    const v = await detectPackageVersion(binPath, '@anthropic-ai/claude-code', 8);
    if (v) return v;
  }
  let version = null;
  for (const versionArgs of VERSION_PROBES[type] || [['--version']]) {
    version = await runVersionProbe(binPath, versionArgs, opts);
    if (version) break;
  }
  if (!version && type === 'hermes') {
    version = await detectHermesPyprojectVersion(binPath, opts.home || os.homedir());
  }
  return version;
}
