import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const SHELL_PROFILE_FILES = ['.zshrc', '.zprofile', '.bashrc', '.bash_profile', '.profile', '.zshenv'];

export function parseShellProfile(text) {
  const out = { pathEntries: [], exportedKeys: [] };
  if (typeof text !== 'string') return out;
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;
    // export PATH=... / export PATH="..."
    let m = /^export\s+PATH\s*=\s*"?([^"\n#]+)"?/.exec(trimmed);
    if (m) {
      for (const entry of m[1].split(':').map((s) => s.trim().replace(/^"|"$/g, '')).filter(Boolean)) {
        if (!out.pathEntries.includes(entry)) out.pathEntries.push(entry);
      }
      continue;
    }
    // export VAR=...（PATH 之外，只记变量名）
    m = /^export\s+([A-Za-z_][A-Za-z0-9_]*)=/.exec(trimmed);
    if (m) {
      const name = m[1];
      if (name !== 'PATH' && !out.exportedKeys.includes(name)) out.exportedKeys.push(name);
      continue;
    }
    // 行首 VAR=...（无 export，也常见）
    m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(trimmed);
    if (m) {
      const name = m[1];
      if (name !== 'PATH' && !out.exportedKeys.includes(name)) out.exportedKeys.push(name);
    }
  }
  return out;
}

export function inspectShellProfiles(home = os.homedir(), env = process.env) {
  const currentPath = (env.PATH || '').split(path.delimiter).filter(Boolean);
  const currentPathSet = new Set(currentPath.map((p) => path.resolve(p)));
  const profiles = [];
  for (const file of SHELL_PROFILE_FILES) {
    const filePath = path.join(home, file);
    if (!fs.existsSync(filePath)) continue;
    let text = '';
    let parseError = null;
    try { text = fs.readFileSync(filePath, 'utf8'); } catch (err) { parseError = err.message; }
    const parsed = parseShellProfile(text);
    const terminalOnly = parsed.pathEntries.filter((entry) => !currentPathSet.has(path.resolve(entry)));
    profiles.push({
      file: filePath,
      parseError,
      pathEntries: parsed.pathEntries,
      terminalOnlyPathEntries: terminalOnly,
      exportedKeys: parsed.exportedKeys,
    });
  }
  return profiles;
}

export function candidateDataRoots(home = os.homedir(), env = process.env, platform = process.platform) {
  const candidates = [];
  if (env.COGSEED_WORKSPACE_ROOT) candidates.push(path.resolve(env.COGSEED_WORKSPACE_ROOT));
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    for (const base of [appData, localAppData]) {
      candidates.push(path.join(base, 'CogSeed', 'data'));
    }
  }
  candidates.push(path.join(home, '.cogseed', 'data'));
  // 展开 runtime-variants/<variant>/data
  const variantRoots = [path.join(home, '.cogseed', 'runtime-variants')];
  for (const root of variantRoots) {
    let entries = [];
    try { entries = fs.readdirSync(root); } catch { continue; }
    for (const entry of entries) {
      if (entry.startsWith('.')) continue;
      candidates.push(path.join(root, entry, 'data'));
    }
  }
  // 去重 + 只保留有 users.json 的
  const seen = new Set();
  const out = [];
  for (const c of candidates) {
    const key = path.resolve(c);
    if (seen.has(key)) continue;
    seen.add(key);
    if (fs.existsSync(path.join(key, 'users.json')) || fs.existsSync(path.join(key, 'local/cloud/state.db'))) out.push(key);
  }
  return out;
}

export function readCurrentUid(dataRoot) {
  try {
    const users = JSON.parse(fs.readFileSync(path.join(dataRoot, 'users.json'), 'utf8'));
    return users && typeof users.current_user_id === 'string' ? users.current_user_id : null;
  } catch {
    return fs.existsSync(path.join(dataRoot, 'local/cloud/state.db')) ? 'local' : null;
  }
}

export function scanCliBoundAgents(dataRoot, uid) {
  if (!uid || path.basename(uid) !== uid || uid === '.' || uid === '..') return [];
  const file = path.join(dataRoot, uid, 'cloud', 'state.db');
  if (!fs.existsSync(file)) return [];
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare(`SELECT id agentId,name,
      CASE json_extract(metadata,'$.runtime.kind') WHEN 'cli' THEN json_extract(metadata,'$.runtime.cli') ELSE json_extract(metadata,'$.runtime.kind') END cli,
      json_extract(metadata,'$.runtime.cli_provider_id') cliProviderId FROM bots WHERE cli IN ('codex','claude','opencode','hermes') ORDER BY name,id`).all();
  } finally { db.close(); }
}
