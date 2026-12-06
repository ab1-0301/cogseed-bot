#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function createDevBuilderConfig(baseConfig = {}, identity = {}, options = {}) {
  const config = clone(baseConfig) || {};
  config.appId = 'com.cogseed.desktop.dev';
  config.productName = 'CogSeed Dev';
  if (options.electronDist) config.electronDist = options.electronDist;
  delete config.protocols;
  config.directories = { ...(config.directories || {}), output: options.outputDir || path.join('dist','package','dev') };
  const files = Array.isArray(config.files) ? [...config.files] : [];
  if (!files.includes('.build/build-info.json')) files.push('.build/build-info.json');
  config.files = files;
  config.extraMetadata = {
    ...(config.extraMetadata || {}),
    cogseedBuildChannel: identity.channel || 'packaged-dev',
  };
  config.mac = {
    ...(config.mac || {}),
    forceCodeSigning: false,
    identity: null,
    target: [{ target: 'dir', arch: [options.arch || 'arm64'] }],
  };
  return config;
}

function resolveLocalElectronDist({
  electronVersion,
  arch = process.arch,
  cacheRoot = path.join(os.homedir(), 'Library', 'Caches', 'electron'),
  exists = fs.existsSync,
  listDirs = (root) => fs.readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory()).map((entry) => entry.name),
} = {}) {
  if (!electronVersion || !exists(cacheRoot)) return '';
  const zipName = `electron-v${electronVersion}-darwin-${arch}.zip`;
  for (const directory of listDirs(cacheRoot)) {
    const candidate = path.posix.join(cacheRoot, directory, zipName);
    if (exists(candidate)) return candidate;
  }
  return '';
}

function expectedDevAppPath(root = ROOT, arch = process.arch) {
  const outputDir = arch === 'x64' ? 'mac' : `mac-${arch}`;
  return path.join(root, 'dist', 'package', 'dev', outputDir, 'CogSeed Dev.app');
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit', env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${path.basename(command)} failed with status ${result.status}`);
}

function signPackagedDevApp(appPath) {
  // Sign this local development bundle after electron-builder has written its fuses.
  run('codesign', ['--force', '--deep', '--sign', '-', appPath]);
  run('codesign', ['--verify', '--deep', appPath]);
}

function main() {
  if (process.platform !== 'darwin') throw new Error('package:dev:mac is supported only on macOS');
  const packageJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const electronVersion = require(path.join(ROOT, 'node_modules', 'electron', 'package.json')).version;
  const [flag, ...extra] = process.argv.slice(2);
  const arch = flag === undefined ? process.arch : /^--arch=(arm64|x64)$/.exec(flag)?.[1];
  if (extra.length || !['arm64', 'x64'].includes(arch)) throw new Error('Usage: package-dev-mac.cjs [--arch=arm64|x64]');
  const electronDist = resolveLocalElectronDist({ electronVersion, arch });
  const config = createDevBuilderConfig(packageJson.build, { channel: 'packaged-dev' }, { electronDist, arch });
  const configPath = path.join(ROOT, '.build', 'electron-builder-dev.json');
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  const builderCli = require.resolve('electron-builder/out/cli/cli.js');
  run(process.execPath, [builderCli, '--config', configPath, '--mac', 'dir', `--${arch}`, '--publish', 'never']);
  const appPath = expectedDevAppPath(ROOT, arch);
  if (!fs.existsSync(appPath)) throw new Error(`development app was not produced: ${appPath}`);
  signPackagedDevApp(appPath);
  process.stdout.write(`${appPath}\n`);
}

module.exports = { createDevBuilderConfig, expectedDevAppPath, resolveLocalElectronDist, signPackagedDevApp };

if (require.main === module) {
  try { main(); }
  catch (error) {
    console.error(`[package-dev-mac] ${error.message || error}`);
    process.exit(1);
  }
}
