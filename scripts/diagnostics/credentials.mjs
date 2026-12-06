import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as net from 'node:net';
import { ENDPOINT_PROBE_TIMEOUT_MS, redactSecret } from './catalog.mjs';

export function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function parseClaudeSettings(settings) {
  const out = {
    apiKeyPresent: false, apiKeyHint: null,
    baseUrl: '',
    envKeyPresent: false, envKeyNames: [],
  };
  if (!settings || typeof settings !== 'object') return out;
  const env = settings.env && typeof settings.env === 'object' ? settings.env : {};
  for (const key of ['apiKey', 'anthropicApiKey']) {
    if (typeof settings[key] === 'string' && settings[key].length > 0) {
      out.apiKeyPresent = true;
      out.apiKeyHint = redactSecret(settings[key]);
    }
  }
  for (const key of ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY']) {
    if (typeof env[key] === 'string' && env[key].length > 0) {
      out.envKeyPresent = true;
      out.envKeyNames.push(key);
    }
  }
  out.baseUrl = settings.baseUrl || settings.anthropicBaseUrl || env.ANTHROPIC_BASE_URL || env.ANTHROPIC_API_URL || '';
  return out;
}

export function parseCodexAuth(auth) {
  const out = { mode: null, keyPresent: false, keyHint: null };
  if (!auth || typeof auth !== 'object') return out;
  const token = auth.access_token || auth.token;
  if (typeof token === 'string' && token.length > 0) {
    out.mode = 'oauth';
    out.keyPresent = true;
    out.keyHint = redactSecret(token);
    return out;
  }
  if (typeof auth.OPENAI_API_KEY === 'string' && auth.OPENAI_API_KEY.length > 0) {
    out.mode = 'api';
    out.keyPresent = true;
    out.keyHint = redactSecret(auth.OPENAI_API_KEY);
    return out;
  }
  return out;
}

export function parseOpencodeAuth(auth) {
  const out = { mode: null, keyPresent: false, keyHint: null, baseUrl: '', providers: [] };
  if (!auth || typeof auth !== 'object') return out;
  for (const [provider, entry] of Object.entries(auth)) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry;
    const key = typeof e.key === 'string' ? e.key : '';
    const baseURL = typeof e.baseURL === 'string' ? e.baseURL : '';
    const type = e.type === 'oauth' ? 'oauth' : 'api';
    out.providers.push(provider);
    if (key && !out.keyPresent) {
      out.mode = type;
      out.keyPresent = true;
      out.keyHint = redactSecret(key);
      out.baseUrl = baseURL;
    }
  }
  return out;
}

export function inspectCliConfig(type, home = os.homedir()) {
  const res = {
    files: [],          // [{ label, path, exists, parseError? }]
    authMode: null,     // 'oauth' | 'api' | 'unknown' | null（无凭据文件）
    loggedIn: false,
    keyPresent: false,
    keyHint: null,
    baseUrl: '',
    notes: [],
  };
  const record = (label, filePath, parsed = null, parseError = null) => {
    const exists = fs.existsSync(filePath);
    res.files.push({ label, path: filePath, exists, parseError: parseError || null });
    return exists ? parsed : null;
  };

  if (type === 'claude') {
    const settingsPath = path.join(home, '.claude', 'settings.json');
    const credPath = path.join(home, '.claude', '.credentials.json');
    if (fs.existsSync(credPath)) {
      record('OAuth 凭据', credPath);
      const cred = readJsonSafe(credPath);
      const token = cred && (cred.authToken || cred.access_token || cred.token);
      if (typeof token === 'string' && token.length > 0) {
        res.authMode = 'oauth';
        res.loggedIn = true;
        res.keyPresent = true;
        res.keyHint = redactSecret(token);
      } else if (cred === null) {
        record('OAuth 凭据(解析失败)', credPath);
        res.notes.push('.credentials.json 存在但无法解析');
      }
    }
    if (fs.existsSync(settingsPath)) {
      const settings = readJsonSafe(settingsPath);
      if (settings === null) {
        record('settings.json(解析失败)', settingsPath);
        res.notes.push('settings.json 存在但不是合法 JSON');
      } else {
        const parsed = parseClaudeSettings(settings);
        record('settings.json', settingsPath);
        if (parsed.apiKeyPresent || parsed.envKeyPresent) {
          res.authMode = 'api';
          res.loggedIn = true;
          res.keyPresent = true;
          res.keyHint = parsed.apiKeyHint || `env:${parsed.envKeyNames.join(',')}`;
        }
        if (parsed.baseUrl) res.baseUrl = parsed.baseUrl;
      }
    }
  } else if (type === 'codex') {
    const authPath = path.join(home, '.codex', 'auth.json');
    if (fs.existsSync(authPath)) {
      const auth = readJsonSafe(authPath);
      if (auth === null) {
        record('auth.json(解析失败)', authPath);
        res.notes.push('auth.json 存在但不是合法 JSON');
      } else {
        const parsed = parseCodexAuth(auth);
        record('auth.json', authPath);
        res.authMode = parsed.mode;
        res.keyPresent = parsed.keyPresent;
        res.keyHint = parsed.keyHint;
        res.loggedIn = parsed.keyPresent;
      }
    }
    // config.toml 里 [model_providers.*] 的 base_url（可能是本地代理）
    const cfgPath = path.join(home, '.codex', 'config.toml');
    if (fs.existsSync(cfgPath)) {
      try {
        const toml = fs.readFileSync(cfgPath, 'utf8');
        const match = toml.match(/\[model_providers\.[^\]]+\][^\[]*base_url\s*=\s*"([^"]+)"/m);
        if (match && match[1]) res.baseUrl = match[1];
        record('config.toml', cfgPath);
      } catch (err) {
        record('config.toml(读取失败)', cfgPath, null, err.message);
      }
    }
  } else if (type === 'opencode') {
    const authPath = path.join(home, '.local', 'share', 'opencode', 'auth.json');
    if (fs.existsSync(authPath)) {
      const auth = readJsonSafe(authPath);
      if (auth === null) {
        record('auth.json(解析失败)', authPath);
        res.notes.push('auth.json 存在但不是合法 JSON');
      } else {
        const parsed = parseOpencodeAuth(auth);
        record('auth.json', authPath);
        res.authMode = parsed.mode;
        res.keyPresent = parsed.keyPresent;
        res.keyHint = parsed.keyHint;
        res.baseUrl = parsed.baseUrl || res.baseUrl;
        res.loggedIn = parsed.keyPresent;
        if (parsed.providers.length) res.notes.push(`provider: ${parsed.providers.join(', ')}`);
      }
    }
  } else if (type === 'workbuddy') {
    const sessPath = path.join(home, '.workbuddy', 'app', 'sessions.json');
    if (fs.existsSync(sessPath)) {
      const raw = readJsonSafe(sessPath);
      if (raw === null) {
        record('sessions.json(解析失败)', sessPath);
      } else {
        record('sessions.json', sessPath);
        const sessions = Array.isArray(raw.sessions) ? raw.sessions : [];
        const signedIn = sessions.some((s) => s && typeof s === 'object' && typeof s.userId === 'string' && s.userId.length > 0);
        res.authMode = signedIn ? 'oauth' : 'unknown';
        res.loggedIn = signedIn;
        res.keyPresent = signedIn;
        res.keyHint = signedIn ? '(WorkBuddy App 会话, userId 存在)' : null;
      }
    }
  } else {
    // These CLIs keep auth outside the config shapes this read-only probe can
    // safely interpret. State that explicitly instead of attributing every
    // unknown CLI to OpenClaw.
    const note = type === 'hermes'
      ? 'Hermes 登录态由 App 管理，脚本不读取'
      : type === 'openclaw'
        ? 'OpenClaw 使用自身 provider 配置，无独立凭据文件'
        : `${type} 无可读取的独立凭据文件`;
    res.notes.push(note);
  }
  return res;
}

export function probeEndpointReachable(baseUrl, timeoutMs = ENDPOINT_PROBE_TIMEOUT_MS) {
  if (!baseUrl) return Promise.resolve(null);
  let u;
  try { u = new URL(baseUrl); } catch { return Promise.resolve(null); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return Promise.resolve(null);
  const port = u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80);
  if (!Number.isFinite(port) || port <= 0 || port > 65535) return Promise.resolve(null);
  // 只探测本地端点；远端端点不判断（可能只是慢/限流）。
  if (!/^(?:127\.0\.0\.1|localhost|0\.0\.0\.0|::1)$/i.test(u.hostname)) return Promise.resolve(null);
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    socket.connect({ host: u.hostname, port });
  });
}
