import { BIN_NAMES, MIN_VERSIONS } from './catalog.mjs';
import { readCurrentUid, scanCliBoundAgents } from './environment.mjs';

export function buildExpectedSnapshot(results) {
  const snapshot = {
    generatedAt: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    clis: {},
  };
  for (const r of results) {
    snapshot.clis[r.type] = {
      binaryFound: r.binary.found,
      version: r.version.value,
      available: r.available,
      error: r.error,
      authMode: r.config.authMode,
      loggedIn: r.config.loggedIn,
      keyPresent: r.config.keyPresent,
      baseUrl: r.config.baseUrl,
      isLocalProxy: r.endpoint.isLocalProxy,
      configFiles: r.config.files.map((f) => ({ label: f.label, exists: f.exists })),
      notes: r.notes,
    };
  }
  return snapshot;
}

export function compareExpected(snapshot, results) {
  const diffs = [];
  if (!snapshot || typeof snapshot.clis !== 'object') {
    return [{ cli: '*', kind: 'snapshot', message: '期望快照无法解析' }];
  }
  for (const r of results) {
    const expect = snapshot.clis[r.type];
    if (!expect) continue;
    if (expect.binaryFound !== r.binary.found) {
      diffs.push({
        cli: r.type, kind: 'binary',
        message: r.binary.found
          ? `期望: 未安装, 实际: 已安装 (${r.binary.path})`
          : '期望: 已安装, 实际: 未找到',
      });
    }
    if (expect.version && expect.version !== r.version.value) {
      diffs.push({
        cli: r.type, kind: 'version',
        message: `版本不同: 期望 ${expect.version}, 实际 ${r.version.value || '(探测失败)'}`,
      });
    }
    if (expect.authMode !== r.config.authMode) {
      diffs.push({
        cli: r.type, kind: 'auth',
        message: `登录方式不同: 期望 ${expect.authMode || '(无)'}, 实际 ${r.config.authMode || '(无)'}`,
      });
    }
    if (expect.keyPresent !== r.config.keyPresent) {
      diffs.push({
        cli: r.type, kind: 'key',
        message: expect.keyPresent ? '期望有凭据, 实际没有' : '期望无凭据, 实际有',
      });
    }
    if (expect.baseUrl !== r.config.baseUrl) {
      diffs.push({
        cli: r.type, kind: 'endpoint',
        message: `模型端点不同: 期望 ${expect.baseUrl || '(默认)'}, 实际 ${r.config.baseUrl || '(默认)'}`,
      });
    }
  }
  return diffs;
}

function iconFor(verdict) {
  return verdict === 'ok' ? 'PASS' : (verdict === 'missing_binary' ? 'FAIL' : 'WARN');
}

function verdictHint(verdict, type) {
  switch (verdict) {
    case 'missing_binary':
      return `未检测到 ${type}（${BIN_NAMES[type]}）——App 不会把它列为可用 Agent；请安装对应 CLI 并确认 PATH`;
    case 'version_unknown':
      return `${type} 存在但版本探测失败——在终端跑 \`${BIN_NAMES[type]} --version\` 验证；App 会把它标为不可用`;
    case 'version_too_old':
      return `${type} 版本过低，需要 >= ${MIN_VERSIONS[type]}，升级后即可使用`;
    case 'no_auth':
      return `${type} 已安装但未登录/无 API Key 配置——运行时会被 CLI 要求登录，先完成登录`;
    case 'proxy_down':
      return `${type} 配置了本地代理但代理未运行——启动代理（如 CC Switch）或改回直连`;
    default:
      return '';
  }
}

export function renderReport(report) {
  const lines = [];
  lines.push('══════════════════════════════════════════════════════════════');
  lines.push('  外部 Agent（本地 CLI）环境诊断报告');
  lines.push(`  时间: ${report.generatedAt}   平台: ${report.platform} ${report.arch}   Node: ${report.node}`);
  lines.push('══════════════════════════════════════════════════════════════');
  lines.push('');

  lines.push(`【机器信息】`);
  lines.push(`  HOME: ${report.home}`);
  lines.push(`  PATH 条目数: ${report.env.pathEntries.length}`);
  if (report.env.nodeOnPath === false) lines.push('  [WARN] `node` 不在当前 PATH 中——多数 CLI 是 Node 脚本，App 启动的 CLI 可能找不到 Node');
  lines.push('');

  lines.push('【Shell 配置文件】(GUI 启动的 App 不会加载这些文件)');
  if (report.env.shellProfiles.length === 0) {
    lines.push('  (未发现 shell 配置文件)');
  }
  for (const p of report.env.shellProfiles) {
    lines.push(`  ${p.file}${p.parseError ? ` (解析失败: ${p.parseError})` : ''}`);
    for (const entry of p.terminalOnlyPathEntries) {
      lines.push(`    [WARN] 终端独有 PATH: ${entry} —— 终端里能跑、App 里找不到二进制时检查这里`);
    }
    if (p.exportedKeys.length) {
      lines.push(`    导出变量(仅名称, 不显示值): ${p.exportedKeys.join(', ')}`);
    }
  }
  lines.push('');

  lines.push('【CLI Agent 检测】(与 App 的 localAgents.list 一致)');
  for (const r of report.clis) {
    const icon = iconFor(r.verdict);
    lines.push(`  ${icon}  ${r.type}  (${r.binName})`);
    lines.push(`      binary: ${r.binary.found ? `${r.binary.path}${r.binary.realPath && r.binary.realPath !== r.binary.path ? ` -> ${r.binary.realPath}` : ''} (${r.binary.source})` : '未找到'}`);
    if (r.binary.found) {
      if (report.probeVersion === false) {
        lines.push(`      version: (已跳过版本探测 --no-version-probe)`);
      } else {
        lines.push(`      version: ${r.version.value || '(探测失败)'}${r.version.minRequired ? ` (要求 >= ${r.version.minRequired})` : ''}`);
      }
    }
    if (r.error) lines.push(`      状态: ${r.error}${r.errorDetail ? ` — ${r.errorDetail}` : ''}`);
    for (const f of r.config.files) {
      lines.push(`      config: ${f.label}: ${f.exists ? '存在' : '不存在'}${f.parseError ? ` (解析失败: ${f.parseError})` : ''}`);
    }
    if (r.config.keyPresent) {
      lines.push(`      凭据: ${r.config.authMode || 'unknown'} ${r.config.keyHint ? `(${r.config.keyHint})` : ''}`);
    } else if (['claude', 'codex', 'opencode', 'workbuddy'].includes(r.type)) {
      lines.push(`      凭据: 未找到`);
    }
    if (r.endpoint.baseUrl) {
      lines.push(`      端点: ${r.endpoint.baseUrl}${r.endpoint.isLocalProxy ? ` (本地代理, TCP 探测: ${r.endpoint.reachable === null ? '未探测' : (r.endpoint.reachable ? '可达' : '不可达')})` : ''}`);
    }
    for (const note of r.config.notes) lines.push(`      note: ${note}`);
    for (const note of r.notes) lines.push(`      note: ${note}`);
    const hint = verdictHint(r.verdict, r.type);
    if (hint) lines.push(`      → ${hint}`);
    lines.push('');
  }

  if (report.expected) {
    lines.push('【与期望配置对比】');
    if (report.expected.diffs.length === 0) {
      lines.push('  本机配置与期望快照一致 ✓');
    } else {
      for (const d of report.expected.diffs) {
        lines.push(`  [DIFF] ${d.cli} ${d.kind}: ${d.message}`);
      }
    }
    lines.push('');
  }

  lines.push('【App 内的外部 Agent 交叉检查】(agent.json 绑定 CLI 的 Agent)');
  if (report.agents.length === 0) {
    lines.push('  (未在应用数据中找到绑定 CLI 的外部 Agent，或未找到应用数据目录)');
  } else {
    for (const a of report.agents) {
      lines.push(`  [${a.statusIcon}] Agent "${a.name}" (id: ${a.agentId}, cli: ${a.cli})`);
      if (a.dataRoot) lines.push(`      data root: ${a.dataRoot}`);
      if (a.statusText) lines.push(`      ${a.statusText}`);
    }
  }
  lines.push('');
  lines.push('══════════════════════════════════════════════════════════════');
  return lines.join('\n');
}

export async function crossCheckAgents(cliResults, dataRoots) {
  const byCli = new Map(cliResults.map((r) => [r.type, r]));
  const out = [];
  const seen = new Set();
  for (const dataRoot of dataRoots) {
    const uid = readCurrentUid(dataRoot);
    if (!uid) continue;
    for (const agent of scanCliBoundAgents(dataRoot, uid)) {
      const key = `${agent.agentId}:${agent.cli}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const row = { ...agent, dataRoot, statusIcon: 'OK', statusText: null };
      const entry = byCli.get(agent.cli);
      if (!entry) {
        row.statusIcon = 'FAIL';
        row.statusText = `runtime.cli=${agent.cli} 不是已知的 CLI 类型`;
      } else if (!entry.binary.found) {
        row.statusIcon = 'FAIL';
        row.statusText = `本机未找到 ${agent.cli}（${BIN_NAMES[agent.cli]}）——这就是「App 里显示、但本机根本没有」的原因。同步来的 Agent 只在创建它的机器上可用。`;
      } else if (!entry.available) {
        row.statusIcon = 'WARN';
        row.statusText = `${agent.cli} 已安装但不可用: ${entry.errorDetail || entry.error}`;
      } else if (entry.verdict === 'no_auth') {
        row.statusIcon = 'WARN';
        row.statusText = `${agent.cli} 已安装但未登录/无凭据——派发时会被 CLI 拒绝`;
      } else if (entry.verdict === 'proxy_down') {
        row.statusIcon = 'WARN';
        row.statusText = `${agent.cli} 配置的本地代理未运行`;
      }
      out.push(row);
    }
  }
  return out;
}
