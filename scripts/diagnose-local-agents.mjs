#!/usr/bin/env node
import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { CLI_TYPES } from './diagnostics/catalog.mjs';
import { diagnoseAllCli } from './diagnostics/diagnose.mjs';
import { whichBin } from './diagnostics/binaries.mjs';
import { candidateDataRoots, inspectShellProfiles } from './diagnostics/environment.mjs';
import { buildExpectedSnapshot, compareExpected, crossCheckAgents, renderReport } from './diagnostics/report.mjs';
import { fileURLToPath } from 'node:url';
export { CLI_TYPES, BIN_NAMES, ENV_KEYS, VERSION_PROBES, MIN_VERSIONS, VERSION_PROBE_TIMEOUT_MS, ENDPOINT_PROBE_TIMEOUT_MS, parseSemver, compareSemver, checkMinVersion, redactSecret } from './diagnostics/catalog.mjs';
export { localCliSearchDirs, expandSearchDirs, whichBin, findBinRecursively } from './diagnostics/binaries.mjs';
export { buildSpawnEnv, killProcessTree, detectPackageVersion, detectHermesPyprojectVersion, runVersionProbe, probeCliVersion } from './diagnostics/versions.mjs';
export { readJsonSafe, parseClaudeSettings, parseCodexAuth, parseOpencodeAuth, inspectCliConfig, probeEndpointReachable } from './diagnostics/credentials.mjs';
export { parseShellProfile, inspectShellProfiles, candidateDataRoots, readCurrentUid, scanCliBoundAgents } from './diagnostics/environment.mjs';
export { diagnoseCli, diagnoseAllCli } from './diagnostics/diagnose.mjs';
export { buildExpectedSnapshot, compareExpected, renderReport, crossCheckAgents } from './diagnostics/report.mjs';

export function parseArgs(argv) {
  const opts = {
    json: false,
    only: null,
    probeVersion: true,
    expected: null,
    exportExpected: null,
    home: os.homedir(),
    dataRoot: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') { opts.json = true; continue; }
    if (arg === '--no-version-probe') { opts.probeVersion = false; continue; }
    if (arg === '--help' || arg === '-h') { opts.help = true; continue; }
    if (arg === '--only') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error('--only 需要一个逗号分隔的值，如 --only claude,codex');
      opts.only = value.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
      i += 1;
      continue;
    }
    if (arg.startsWith('--only=')) {
      opts.only = arg.slice('--only='.length).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
      continue;
    }
    if (arg === '--expected') {
      const value = argv[i + 1];
      if (!value) throw new Error('--expected 需要一个文件路径');
      opts.expected = value;
      i += 1;
      continue;
    }
    if (arg === '--export-expected') {
      const value = argv[i + 1];
      if (!value) throw new Error('--export-expected 需要一个文件路径');
      opts.exportExpected = value;
      i += 1;
      continue;
    }
    if (arg === '--home') {
      const value = argv[i + 1];
      if (!value) throw new Error('--home 需要一个目录路径');
      opts.home = path.resolve(value);
      i += 1;
      continue;
    }
    if (arg === '--data-root') {
      const value = argv[i + 1];
      if (!value) throw new Error('--data-root 需要一个目录路径');
      opts.dataRoot = path.resolve(value);
      i += 1;
      continue;
    }
    throw new Error(`未知参数: ${arg}`);
  }
  if (opts.only) {
    const unknown = opts.only.filter((t) => !CLI_TYPES.includes(t));
    if (unknown.length) throw new Error(`未知 CLI 类型: ${unknown.join(', ')}（可用: ${CLI_TYPES.join(', ')}）`);
  }
  return opts;
}

export function printHelp() {
  return `用法: node scripts/diagnose-local-agents.mjs [选项]

检测本机外部（本地 CLI）Agent 无法使用的原因，输出诊断报告。

选项:
  --json                  以 JSON 输出（机器可读）
  --only <a,b,c>          只检测指定 CLI（claude,codex,openclaw,opencode,hermes,workbuddy,gemini,aider）
  --no-version-probe      跳过版本探测子进程（快速模式；会漏报 version_too_old/unknown）
  --expected <file>       与已知良好配置快照对比（用 --export-expected 生成）
  --export-expected <file> 把本机配置状态导出为脱敏快照
  --home <dir>            指定要检查的 HOME（排查其他用户/机器时用）
  --data-root <dir>       指定应用数据根目录（默认自动查找 ~/.cogseed 等）
  --help, -h              显示帮助

示例:
  node scripts/diagnose-local-agents.mjs
  node scripts/diagnose-local-agents.mjs --json
  node scripts/diagnose-local-agents.mjs --export-expected ./known-good.json
  node scripts/diagnose-local-agents.mjs --expected ./known-good.json`;
}

export async function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    process.stderr.write(`${err.message}\n\n${printHelp()}\n`);
    return 2;
  }
  if (opts.help) {
    process.stdout.write(`${printHelp()}\n`);
    return 0;
  }

  const env = process.env;
  const home = opts.home;
  const types = opts.only || CLI_TYPES;

  const clis = await diagnoseAllCli({ types, home, env, probeVersion: opts.probeVersion });

  // 环境信息
  const envInfo = {
    pathEntries: (env.PATH || '').split(path.delimiter).filter(Boolean),
    nodeOnPath: !!(await whichBin('node', { platform: process.platform, env })),
    shellProfiles: inspectShellProfiles(home, env),
  };

  // 应用数据 + 交叉检查
  const dataRoots = opts.dataRoot
    ? [opts.dataRoot]
    : candidateDataRoots(home, env, process.platform);
  let agents = [];
  if (dataRoots.length) {
    agents = await crossCheckAgents(clis, dataRoots);
  }

  // 期望配置对比
  let expected = null;
  if (opts.expected) {
    let snapshot = null;
    try {
      snapshot = JSON.parse(fs.readFileSync(opts.expected, 'utf8'));
    } catch (err) {
      process.stderr.write(`无法读取期望快照 ${opts.expected}: ${err.message}\n`);
      return 2;
    }
    const diffs = compareExpected(snapshot, clis);
    expected = { file: opts.expected, diffs };
  }

  const report = {
    generatedAt: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    home,
    probeVersion: opts.probeVersion,
    env: envInfo,
    clis,
    agents,
    expected,
  };

  if (opts.exportExpected) {
    try {
      fs.writeFileSync(opts.exportExpected, JSON.stringify(buildExpectedSnapshot(clis), null, 2) + '\n', 'utf8');
      if (!opts.json) {
        process.stdout.write(`已导出期望配置快照 → ${opts.exportExpected}\n`);
      }
    } catch (err) {
      process.stderr.write(`无法写入 ${opts.exportExpected}: ${err.message}\n`);
      return 2;
    }
  }

  if (opts.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else {
    process.stdout.write(renderReport(report) + '\n');
  }

  // 退出码：0 = 全部可用；1 = 存在不可用/告警项
  const anyFail = clis.some((c) => c.verdict === 'missing_binary' || c.verdict === 'version_too_old' || c.verdict === 'version_unknown');
  return anyFail ? 1 : 0;
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().then((code) => {
    process.exitCode = code;
  }).catch((err) => {
    process.stderr.write(`诊断失败: ${err && err.stack ? err.stack : err}\n`);
    process.exitCode = 2;
  });
}
