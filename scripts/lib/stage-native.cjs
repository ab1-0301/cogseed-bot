'use strict';

const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tar = require('tar');
const { assertExecutableArch } = require('../../bin/runtime-gate.cjs');

function optionalPackages(platform, arch) {
  const mac = platform === 'darwin', win = platform === 'win32';
  const suffix = platform + '-' + arch + (win ? '-msvc' : mac ? '' : '-gnu');
  return [
    'sqlite-vec-' + (win ? 'windows' : platform) + '-' + arch,
    'sherpa-onnx-' + (win ? 'win' : platform) + '-' + arch,
    '@napi-rs/canvas-' + suffix,
    '@anush008/tokenizers-' + (mac ? 'darwin-universal' : suffix),
  ];
}

function packArchive(url, dir) {
  const args = ['pack', url, '--prefer-offline', '--ignore-scripts', '--json'];
  const options = { cwd: dir, encoding: 'utf8' };
  const cli = process.env.npm_execpath;
  const output = cli ? execFileSync(process.execPath, [cli, ...args], options) :
    execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { ...options, shell: process.platform === 'win32' });
  return path.join(dir, JSON.parse(output)[0].filename);
}

// Foreign optional packages are absent from a normal npm ci on the build host.
// Put their verified payload in the builder's target FileSet, leaving the host install intact.
function stageOptional(root, stage, name, lock, pack = packArchive) {
  const spec = lock['node_modules/' + name];
  if (!spec?.integrity || !spec.resolved) throw new Error('Missing locked target package: ' + name);
  const installed = path.join(root, 'node_modules', name, 'package.json');
  if (fs.existsSync(installed) && JSON.parse(fs.readFileSync(installed, 'utf8')).version === spec.version) return;
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-native-'));
  try {
    const archive = pack(spec.resolved, temporary);
    const digest = 'sha512-' + createHash('sha512').update(fs.readFileSync(archive)).digest('base64');
    if (digest !== spec.integrity) throw new Error('Package integrity mismatch for ' + name);
    const dir = path.join(stage, name);
    fs.mkdirSync(dir, { recursive: true });
    tar.x({ file: archive, cwd: dir, strip: 1, sync: true });
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
}

function stageNative(root, platform, arch) {
  const osName = { darwin: 'mac', win32: 'win', linux: 'linux' }[platform];
  const stage = path.join(root, '.build/native', osName + '-' + arch);
  fs.rmSync(stage, { recursive: true, force: true });
  const sqlite = path.join(root, 'node_modules/better-sqlite3'), dest = path.join(stage, 'better-sqlite3');
  const binding = 'build/Release/better_sqlite3.node';
  fs.mkdirSync(path.dirname(path.join(dest, binding)), { recursive: true });
  if (platform === process.platform && arch === process.arch) {
    execFileSync(process.execPath, [path.join(root, 'scripts/ensure-sqlite-electron-abi.mjs')], { stdio: 'inherit' });
    fs.copyFileSync(path.join(sqlite, binding), path.join(dest, binding));
  } else {
    // prebuild-install resolves from its working directory and reuses its npm cache.
    fs.copyFileSync(path.join(sqlite, 'package.json'), path.join(dest, 'package.json'));
    const electronVersion = require(path.join(root, 'node_modules/electron/package.json')).version;
    execFileSync(process.execPath, [require.resolve('prebuild-install/bin.js'), '-r', 'electron', '-t', electronVersion,
      '--platform', platform, '--arch', arch], { cwd: dest, stdio: 'inherit' });
    fs.unlinkSync(path.join(dest, 'package.json'));
  }
  assertExecutableArch(path.join(dest, binding), platform, arch);
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')).packages;
  for (const name of optionalPackages(platform, arch)) stageOptional(root, stage, name, lock);
}

module.exports = { stageNative, stageOptional, optionalPackages };
