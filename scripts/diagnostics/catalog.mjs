
export const CLI_TYPES = Object.freeze(['claude', 'codex', 'openclaw', 'opencode', 'hermes', 'workbuddy', 'gemini', 'aider']);

export const BIN_NAMES = Object.freeze({
  claude: 'claude',
  codex: 'codex',
  openclaw: 'openclaw',
  opencode: 'opencode',
  hermes: 'hermes',
  // WorkBuddy 的 CLI 是 App 内置的 `codebuddy`，不在 PATH 上。
  workbuddy: 'codebuddy',
  gemini: 'gemini',
  aider: 'aider',
});

export const ENV_KEYS = Object.freeze({
  claude: 'COGSEED_CLAUDE_PATH',
  codex: 'COGSEED_CODEX_PATH',
  openclaw: 'COGSEED_OPENCLAW_PATH',
  opencode: 'COGSEED_OPENCODE_PATH',
  hermes: 'COGSEED_HERMES_PATH',
  workbuddy: 'COGSEED_WORKBUDDY_PATH',
  gemini: 'COGSEED_GEMINI_PATH',
  aider: 'COGSEED_AIDER_PATH',
});

export const VERSION_PROBES = Object.freeze({
  claude: [['--version']],
  codex: [['--version']],
  openclaw: [['--version']],
  opencode: [['--version']],
  // hermes 的 `version` 子命令在无 TTY 时可能挂起，`--version` 必须排第一。
  hermes: [['--version'], ['version']],
  workbuddy: [['--version']],
  gemini: [['--version']],
  aider: [['--version']],
});

export const MIN_VERSIONS = Object.freeze({
  claude: '2.0.0',
  codex: '0.100.0',
});

export const VERSION_PROBE_TIMEOUT_MS = 5000;

export const ENDPOINT_PROBE_TIMEOUT_MS = 800;

const VERSION_RE = /v?(\d+)\.(\d+)\.(\d+)/;

export function parseSemver(raw) {
  if (typeof raw !== 'string') return null;
  const m = VERSION_RE.exec(raw);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

export function compareSemver(a, b) {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  return 0;
}

export function checkMinVersion(cli, detected) {
  const minRaw = MIN_VERSIONS[cli];
  if (!minRaw || !detected) return null;
  const min = parseSemver(minRaw);
  const got = parseSemver(detected);
  if (!min || !got) return null;
  if (compareSemver(got, min) < 0) {
    return `${cli} ${detected} 低于要求的最低版本 ${minRaw}`;
  }
  return null;
}

export function redactSecret(value) {
  if (typeof value !== 'string' || value.length === 0) return '(empty)';
  if (value.length <= 8) return `***(${value.length})`;
  return `${value.slice(0, 4)}…${value.slice(-4)} (len ${value.length})`;
}
