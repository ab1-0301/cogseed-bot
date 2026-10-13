/** Per-user install: versioned payload, atomic launcher switch, no sudo and no
 * changes to CogSeed config, global OpenCLI adapters, Chrome or credentials. */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const source = path.dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'), 'utf8'));
if (process.platform !== 'darwin' || process.arch !== manifest.arch) throw new Error(`此安装包仅适用于 macOS ${manifest.arch}。`);
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function verify(root) {
  for (const [relative, sha] of Object.entries(manifest.files)) {
    if (path.isAbsolute(relative) || relative.split('/').includes('..')) throw new Error('安装包路径无效。');
    const file = path.join(root, relative);
    if (fs.lstatSync(file).isSymbolicLink() || digest(file) !== sha) throw new Error(`安装包校验失败：${relative}`);
  }
}
verify(source);
const base = path.join(os.homedir(), 'Library/Application Support/MeshSeed MCP');
// --target is for repeatable installation QA; it never changes OS HOME.
const target = process.argv.includes('--target') ? path.resolve(process.argv[process.argv.indexOf('--target') + 1]) : base;
fs.mkdirSync(target, { recursive: true, mode: 0o700 });
const lock = path.join(target, '.install.lock');
let fd;
try { fd = fs.openSync(lock, 'wx', 0o600); }
catch { throw new Error('另一次安装正在进行或曾被中断，请检查后再安装。'); }
try {
  const build = createHash('sha256').update(JSON.stringify(manifest)).digest('hex').slice(0, 12);
  const versionDir = path.join(target, 'versions', `${manifest.version}-${build}`);
  fs.mkdirSync(path.dirname(versionDir), { recursive: true, mode: 0o700 });
  if (!fs.existsSync(versionDir)) {
    const staging = `${versionDir}.installing-${randomUUID()}`;
    fs.cpSync(source, staging, { recursive: true, dereference: true });
    verify(staging);
    fs.renameSync(staging, versionDir);
  } else verify(versionDir);
  const link = path.join(target, `.current-${randomUUID()}`);
  fs.symlinkSync(path.relative(target, versionDir), link);
  fs.renameSync(link, path.join(target, 'current'));
  const launch = '#!/bin/sh\nset -eu\nROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\nexec "$ROOT/current/runtime/node" "$ROOT/current/server.mjs"\n';
  const launcher = path.join(target, 'MeshSeed-MCP');
  const tempLaunch = `${launcher}.tmp-${randomUUID()}`;
  fs.writeFileSync(tempLaunch, launch, { mode: 0o755 });
  fs.renameSync(tempLaunch, launcher);
  fs.copyFileSync(path.join(source, '检查连接.command'), path.join(target, '检查连接.command'));
  fs.chmodSync(path.join(target, '检查连接.command'), 0o755);
  const guide = `MeshSeed MCP 已安装\n\n在 CogSeed → 智能体/技能/连接 → MCP与工具 → 添加 MCP 服务器：\n名称：MeshSeed\n连接方式：本地命令（stdio）\n命令（只复制下一行，不加引号）：\n${launcher}\n\n参数：留空\n环境变量：留空（默认项目 ID 11）\n\n点击“添加并连接”。此时只建立 MCP 连接，不代表 MeshSeed 账号已登录。\n\n首次使用：\n1. 打开 Chrome，安装或启用 OpenCLI 扩展：\nhttps://chromewebstore.google.com/detail/opencli/ildkmabpimmkaediidaifkhjpohdnifk\n2. 在公司内网/VPN 中访问 http://172.16.81.120:3000 并登录自己的 MeshSeed 账号。\n3. 双击安装目录里的“检查连接.command”。看到当前账号和项目读取成功后即可使用。\n4. 在 CogSeed 中给目标 Agent 启用 MeshSeed 连接器。可先说“检查 MeshSeed 当前账号和可用阶段，不创建任务”。\n\n其他项目：环境变量可填 MESHSEED_PROJECT_ID=项目ID。\n多个浏览器配置：检查连接会列出 ID，环境变量可另起一行填 MESHSEED_BROWSER_PROFILE=所选ID。\n\n安装目录：${target}\n检查命令：${path.join(target, '检查连接.command')}\n可删除下载压缩包及解压目录；请保留安装目录。\n关闭 CogSeed 中该连接器后，可删除安装目录卸载；不会删除远程任务、浏览器登录或其他 OpenCLI 安装。state 子目录含任务预览，删除后无法继续旧预览。\n`;
  fs.writeFileSync(path.join(target, 'CogSeed配置说明.txt'), guide, { mode: 0o600 });
  process.stdout.write(guide);
} finally { fs.closeSync(fd); fs.unlinkSync(lock); }
