/** Offline build from explicit, locally installed inputs; no npm install,
 * postinstall hooks, credentials, user profiles or global runtime mutation. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const options = Object.fromEntries(process.argv.slice(2).reduce((pairs, arg, i, all) => arg.startsWith('--') ? [...pairs, [arg.slice(2), all[i + 1]]] : pairs, []));
for (const key of ['opencli', 'adapter']) if (!options[key]) throw new Error(`需要 --${key} <绝对路径>`);
const cli = path.resolve(options.opencli);
const adapter = path.resolve(options.adapter);
const cliPackage = JSON.parse(fs.readFileSync(path.join(cli, 'package.json'), 'utf8'));
if (cliPackage.version !== '1.8.6') throw new Error('此包固定验证 OpenCLI 1.8.6，升级需要重新验证。');
const nodeRoot = path.resolve(options.node || path.join(repo, 'resources/runtime/node/darwin-arm64'));
const node = path.join(nodeRoot, 'bin/node');
if (execFileSync(node, ['-p', 'process.platform+"/"+process.arch'], { encoding: 'utf8' }).trim() !== 'darwin/arm64') throw new Error('需要 macOS arm64 Node。');
const output = path.resolve(options.out || path.join(repo, 'dist-dev/meshseed-mcp'));
const packageName = 'MeshSeed-MCP-0.1.0-macOS-arm64';
const payload = path.join(output, packageName);
if (fs.existsSync(payload)) throw new Error('输出目录已存在，请指定新的 --out，避免覆盖交付物。');
fs.mkdirSync(path.join(payload, 'runtime'), { recursive: true });
fs.copyFileSync(node, path.join(payload, 'runtime/node'));
fs.chmodSync(path.join(payload, 'runtime/node'), 0o755);
fs.copyFileSync(path.join(nodeRoot, 'LICENSE'), path.join(payload, 'runtime/LICENSE-Node.txt'));
for (const name of ['install.mjs', 'gateway.mjs', 'check.mjs', '安装.command', '检查连接.command', '使用说明.md']) fs.copyFileSync(path.join(here, name), path.join(payload, name));
for (const name of ['安装.command', '检查连接.command']) fs.chmodSync(path.join(payload, name), 0o755);
fs.mkdirSync(path.join(payload, 'node_modules/@jackwener'), { recursive: true });
fs.cpSync(cli, path.join(payload, 'node_modules/@jackwener/opencli'), { recursive: true, dereference: true,
  filter: source => !source.endsWith('.test.js') && !source.endsWith('.test.d.ts') && !source.endsWith('.map') });
const vendor = path.join(payload, 'vendor/adapter');
fs.mkdirSync(vendor, { recursive: true });
const adapterFiles = ['utils.js', 'task-fields.js', 'task-pagination.js', 'task-create-shared.js'];
const provenance = { adapter_version: JSON.parse(fs.readFileSync(path.join(adapter, 'adapter.json'), 'utf8')).version, files: {} };
for (const name of adapterFiles) {
  fs.copyFileSync(path.join(adapter, name), path.join(vendor, name));
  provenance.files[name] = createHash('sha256').update(fs.readFileSync(path.join(vendor, name))).digest('hex');
}
fs.writeFileSync(path.join(vendor, 'package.json'), '{"type":"module","private":true}\n');
fs.writeFileSync(path.join(payload, 'adapter-provenance.json'), JSON.stringify(provenance, null, 2));
const bundle = await build({ entryPoints: [path.join(here, 'server.mjs')], outfile: path.join(payload, 'server.mjs'), bundle: true, platform: 'node', format: 'esm', target: 'node24', external: ['./gateway.mjs'], metafile: true,
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" } });
// Preserve license texts for all bundled SDK dependency packages.
const licenses = path.join(payload, 'licenses'); fs.mkdirSync(licenses);
const seen = new Set(); const notices = [];
for (const input of Object.keys(bundle.metafile.inputs)) {
  if (!input.includes('node_modules/')) continue;
  let dir = path.dirname(path.resolve(input));
  while (!fs.existsSync(path.join(dir, 'package.json')) && dir !== path.dirname(dir)) dir = path.dirname(dir);
  if (seen.has(dir)) continue; seen.add(dir);
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  notices.push(`${pkg.name}@${pkg.version}: ${pkg.license || 'See license file'}`);
  for (const file of fs.readdirSync(dir).filter(n => /^(licen[sc]e|notice|copying)/i.test(n))) {
    if (fs.statSync(path.join(dir, file)).isFile()) fs.copyFileSync(path.join(dir, file), path.join(licenses, `${pkg.name.replaceAll('/', '_')}-${file}`));
  }
}
fs.writeFileSync(path.join(payload, 'THIRD-PARTY.txt'), `Node ${execFileSync(node, ['--version'], { encoding: 'utf8' }).trim()}: runtime/LICENSE-Node.txt\nOpenCLI 1.8.6 and dependencies: node_modules/@jackwener/opencli (license files retained)\nSDK bundle:\n${notices.join('\n')}\n`);
const files = {};
function walk(dir) {
  for (const name of fs.readdirSync(dir).sort()) {
    const file = path.join(dir, name);
    if (fs.statSync(file).isDirectory()) walk(file);
    else files[path.relative(payload, file)] = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  }
}
walk(payload);
fs.writeFileSync(path.join(payload, 'manifest.json'), JSON.stringify({ version: '0.1.0', arch: 'arm64', files }, null, 2));
const zip = path.join(output, `${packageName}.zip`);
execFileSync('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--keepParent', payload, zip]);
const sha = createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
fs.writeFileSync(`${zip}.sha256`, `${sha}  ${path.basename(zip)}\n`);
process.stdout.write(JSON.stringify({ zip, sha256: sha, bytes: fs.statSync(zip).size }) + '\n');
