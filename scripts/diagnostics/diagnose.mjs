import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { BIN_NAMES, CLI_TYPES, ENV_KEYS, MIN_VERSIONS, VERSION_PROBES, checkMinVersion } from './catalog.mjs';
import { inspectCliConfig, probeEndpointReachable } from './credentials.mjs';
import { expandSearchDirs, findBinRecursively, localCliSearchDirs, whichBin } from './binaries.mjs';
import { probeCliVersion } from './versions.mjs';

export async function diagnoseCli(type, opts = {}) {
  const {
    home = os.homedir(),
    env = process.env,
    platform = process.platform,
    probeVersion: doProbeVersion = true,
  } = opts;

  const result = {
    type,
    binName: BIN_NAMES[type],
    envKey: ENV_KEYS[type],
    binary: { found: false, path: null, realPath: null, source: null },
    version: { value: null, minRequired: MIN_VERSIONS[type] || null, probeError: null },
    available: false,
    error: null,          // 'not_found' | 'version_too_old' | 'version_unknown'
    errorDetail: null,
    config: inspectCliConfig(type, home),
    endpoint: { baseUrl: '', isLocalProxy: false, reachable: null },
    verdict: 'ok',        // 'ok' | 'missing_binary' | 'version_unknown' | 'version_too_old' | 'no_auth' | 'proxy_down'
    notes: [],
  };

  // 1. 二进制查找：env 覆盖 → PATH → 标准安装目录
  const envPath = (env[ENV_KEYS[type]] || '').trim();
  const candidate = envPath && envPath.length > 0 ? envPath : BIN_NAMES[type];
  const extraDirs = envPath && envPath.length > 0 ? [] : await expandSearchDirs(localCliSearchDirs(type, platform, env, home), platform, home);
  let resolved = await whichBin(candidate, { extraDirs, platform, env });
  let usedRecursive = false;
  if (!resolved && !envPath && !candidate.includes('/') && !candidate.includes('\\')) {
    resolved = await findBinRecursively(candidate, { platform, env, home, timeoutMs: 2500 });
    usedRecursive = resolved !== null;
  }
  if (!resolved) {
    result.binary.source = envPath ? 'env' : 'path+search-dirs';
    result.error = 'not_found';
    result.errorDetail = envPath
      ? `${ENV_KEYS[type]}=${envPath} 不存在或不可执行`
      : `${BIN_NAMES[type]} 在 PATH、常见安装位置和递归安装根都找不到`;
    result.verdict = 'missing_binary';
    return result;
  }
  result.binary.found = true;
  result.binary.path = resolved;
  result.binary.source = envPath ? 'env' : (usedRecursive ? 'recursive-search' : 'path+search-dirs');
  try { result.binary.realPath = fs.realpathSync(resolved); } catch { result.binary.realPath = null; }

  // 2. 版本探测
  if (doProbeVersion) {
    const version = await probeCliVersion(type, resolved, { platform, env, home });
    result.version.value = version;
    if (!version) {
      const attempted = (VERSION_PROBES[type] || [['--version']])
        .map((args) => `\`${resolved} ${args.join(' ')}\``).join(', ');
      result.error = 'version_unknown';
      result.errorDetail = `${attempted} 无输出或无法解析版本`;
      result.verdict = 'version_unknown';
      return result;
    }
    const minErr = checkMinVersion(type, version);
    if (minErr) {
      result.error = 'version_too_old';
      result.errorDetail = minErr;
      result.verdict = 'version_too_old';
      return result;
    }
  }
  result.available = true;

  // 3. 凭据 + 端点（即使 available 也继续检查“能不能真的用”）
  result.config = inspectCliConfig(type, home);
  const cfg = result.config;
  if (cfg.baseUrl) {
    result.endpoint.baseUrl = cfg.baseUrl;
    result.endpoint.isLocalProxy = /(?:127\.0\.0\.1|localhost|0\.0\.0\.0|::1)/i.test(cfg.baseUrl);
    if (result.endpoint.isLocalProxy) {
      result.endpoint.reachable = await probeEndpointReachable(cfg.baseUrl);
    }
  }
  const needsCredential = ['claude', 'codex', 'opencode', 'workbuddy'].includes(type);
  if (needsCredential && !cfg.loggedIn) {
    result.verdict = 'no_auth';
    result.notes.push(`${type} 未找到可用的登录凭据（从未登录过？）`);
  } else if (result.endpoint.isLocalProxy && result.endpoint.reachable === false) {
    result.verdict = 'proxy_down';
    result.notes.push(`配置指向本地代理 ${cfg.baseUrl}，但该端口当前无服务监听（代理没开？）`);
  } else if (result.endpoint.isLocalProxy && result.endpoint.reachable === true) {
    result.notes.push(`配置指向本地代理 ${cfg.baseUrl}，端口可达`);
  }
  return result;
}

export async function diagnoseAllCli(opts = {}) {
  const types = opts.types || CLI_TYPES;
  const results = await Promise.all(types.map((t) => diagnoseCli(t, opts)));
  return results;
}
