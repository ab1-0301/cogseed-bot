/** Offline distribution build: existing pinned adapter + installed OpenCLI.
 * Readable bundles; CogSeed scans final payload. Dependencies are bundled since
 * CogSeed filters node_modules; CogSeed provides the Node runtime. */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const opencli = process.env.MESHSEED_OPENCLI_SOURCE || path.join(os.homedir(), '.npm-global/lib/node_modules/@jackwener/opencli');
const adapter = process.env.MESHSEED_ADAPTER_SOURCE || path.join(os.homedir(), 'Developer/agent-skills/custom/meshseed-tasks/assets/opencli/meshseed');
const version = '0.2.0';
const output = path.resolve(process.argv[2] || 'dist-dev/meshseed-skill');
const skill = path.join(output, 'meshseed-account');
const upstream = JSON.parse(await fs.readFile(path.join(opencli, 'package.json'), 'utf8'));
if (upstream.version !== '1.8.6') throw new Error('This package requires OpenCLI 1.8.6 source.');
await fs.mkdir(output, { recursive: true });
// Refuse stale output instead of silently carrying removed executable files.
try { await fs.access(skill); throw new Error('Choose a fresh output directory.'); }
catch (e) { if (e.code !== 'ENOENT') throw e; }
await fs.cp(path.join(here, 'meshseed-account'), skill, { recursive: true });
const plugins = [{ name: 'pinned-source-resolution', setup(b) {
  const aliases = {
    'meshseed-adapter': path.join(adapter, 'utils.js'),
    'meshseed-create': path.join(adapter, 'task-create-shared.js'),
    'meshseed-fields': path.join(adapter, 'task-fields.js'),
    '@jackwener/opencli/errors': path.join(opencli, 'dist/src/errors.js'),
    'opencli-transport': path.join(opencli, 'dist/src/browser/daemon-transport.js'),
    'opencli-evaluate': path.join(opencli, 'dist/src/browser/utils.js'),
  };
  b.onResolve({ filter: /^(meshseed-adapter|meshseed-create|meshseed-fields|@jackwener\/opencli\/errors|opencli-transport|opencli-evaluate)$/ }, args => ({ path: aliases[args.path] }));
  // Import removes package.json; pin the verified build-time version instead.
  b.onLoad({ filter: /\/dist\/src\/version\.js$/ }, () => ({ contents: `export const PKG_VERSION = ${JSON.stringify(upstream.version)};`, loader: 'js' }));
} }];
const common = { bundle: true, platform: 'node', target: 'node20', format: 'cjs', charset: 'utf8', minify: false, legalComments: 'inline', metafile: true, plugins };
const accountBuild = await build({ ...common, entryPoints: [path.join(here, 'check.mjs')], outfile: path.join(skill, 'scripts/check.js') });
const meetingBuild = await build({ ...common, entryPoints: [path.join(here, 'meeting.mjs')], outfile: path.join(skill, 'scripts/lib/meeting.js') });
const daemonBuild = await build({ ...common, entryPoints: [path.join(opencli, 'dist/src/daemon.js')], outfile: path.join(skill, 'scripts/lib/opencli-daemon.js'), external: ['bufferutil', 'utf-8-validate'] });
await fs.copyFile(path.join(opencli, 'LICENSE'), path.join(skill, 'references/OpenCLI-LICENSE.txt'));
await fs.copyFile(path.join(opencli, 'node_modules/ws/LICENSE'), path.join(skill, 'references/ws-LICENSE.txt'));
const sha = data => createHash('sha256').update(data).digest('hex');
const sources = {};
for (const input of new Set([...Object.keys(accountBuild.metafile.inputs), ...Object.keys(daemonBuild.metafile.inputs), ...Object.keys(meetingBuild.metafile.inputs)])) {
  sources[input.replace(opencli, 'opencli').replace(adapter, 'meshseed-adapter')] = sha(await fs.readFile(input));
}
await fs.writeFile(path.join(output, 'source-hashes.json'), JSON.stringify(sources, null, 2) + '\n');
await fs.writeFile(path.join(skill, 'references/provenance.md'), `# 来源与运行范围\n\n版本：${version}。复用现有 meshseed-tasks 适配器的账号、阶段/成员、全量分页任务读取、创建预览和创建回读校验函数，原适配器不修改。\n\nOpenCLI：1.8.6；桥接传输、函数序列化和回环桥接服务由该版本源码打包，附许可证。ws 的可选原生加速模块不随包分发，使用其 JavaScript 实现。\n\n打包采用可读 CommonJS，未压缩或混淆。唯一的上游适配是将依赖 package.json 的版本探测替换为构建时校验的固定版本。未改变桥接服务的回环监听、Origin 校验和 X-OpenCLI 请求头要求。\n\n技能仅访问固定公司 MeshSeed 站点；支持账号、阶段、成员和任务读取，以及用户确认后的单任务创建。每次创建绑定已保存的预览、项目和浏览器账号；结果不确定时禁止重发。预览 ID 和 confirmed 标记不构成人类授权，实际确认由技能工作流获取。桥接服务保留标准 OpenCLI 协议，供浏览器扩展通信，并非安全隔离沙箱。该服务会按上游行为记录扩展版本缓存。\n\n代码通过 CogSeed 的 run-skill.cjs 执行；使用应用自带 Node，无 npm 运行时依赖。仅验证 macOS。\n`);
const entries = await fs.readdir(skill, { recursive: true, withFileTypes: true });
let bytes = 0, files = 0;
for (const entry of entries) if (entry.isFile()) { files++; bytes += (await fs.stat(path.join(entry.parentPath ?? entry.path, entry.name))).size; }
if (files > 200 || bytes > 10 * 1024 * 1024) throw new Error('CogSeed import limits exceeded.');
const zip = path.join(output, `MeshSeed-Meeting-Skill-${version}-macOS.zip`);
await fs.rm(zip, { force: true });
execFileSync('/usr/bin/zip', ['-qr', zip, 'meshseed-account'], { cwd: output });
const digest = sha(await fs.readFile(zip));
await fs.writeFile(zip + '.sha256', `${digest}  ${path.basename(zip)}\n`);
await fs.copyFile(path.join(here, '使用说明.md'), path.join(output, '使用说明.md'));
process.stdout.write(JSON.stringify({ zip, sha256: digest, files, unpackedBytes: bytes, zipBytes: (await fs.stat(zip)).size }) + '\n');
