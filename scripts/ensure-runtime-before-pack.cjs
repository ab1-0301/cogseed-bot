#!/usr/bin/env node
'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { slimRuntimeRoot } = require('./slim-runtime.cjs');
const {
  verifyRuntimeRoot,
  verifyWindowsVcExtraFilesConfig,
} = require('../bin/runtime-gate.cjs');
const {
  verifyExtraResourcesConfig,
  verifyMacLocalizedMetadataRoot,
} = require('../bin/packaged-resource-gate.cjs');
const { verifySourceEntrypointContract } = require('../bin/packaged-entrypoint-gate.cjs');

const { targetArchitectures } = require('./lib/pack-target.cjs');
const { stageNative } = require('./lib/stage-native.cjs');

module.exports = async function ensureRuntimeBeforePack(context) {
  const pcRoot = path.resolve(__dirname, '..');
  const runtimeRoot = path.join(pcRoot, 'resources', 'runtime');
  const platform = context && context.electronPlatformName
    ? String(context.electronPlatformName)
    : process.platform;
  const arches = targetArchitectures(context?.arch);

  // Fail the actual packaging run, even when tests were skipped, if a new
  // extraResources destination has no declared verification owner.
  const packageJson = JSON.parse(fs.readFileSync(path.join(pcRoot, 'package.json'), 'utf8'));
  const channel = context?.packager?.config?.extraMetadata?.cogseedBuildChannel ?? packageJson.build.extraMetadata.cogseedBuildChannel;
  const infoFile = path.join(pcRoot, '.build/build-info.json');
  const prepared = fs.existsSync(infoFile) ? JSON.parse(fs.readFileSync(infoFile, 'utf8')) : undefined;
  const args = ['node', 'build-info', '--channel=' + channel];
  if (!process.env.COGSEED_HUB_API_BASE && prepared?.channel === channel && prepared.hubApiBase) {
    args.push('--hub-api-base=' + prepared.hubApiBase);
  }
  if (require('./write-build-info.cjs').main(args)) throw new Error('Build identity could not be written');
  for (const entry of ['dist/main/index.js','dist/main/preload.js','dist/main/kernel-worker.js','dist/main/peer-bridge.js','dist/main/kb-embed-worker.js','dist/renderer/index.html']) {
    if (!fs.statSync(path.join(pcRoot, entry)).isFile()) throw new Error('Missing build entry ' + entry);
  }
  verifyExtraResourcesConfig(packageJson.build && packageJson.build.extraResources);
  verifyWindowsVcExtraFilesConfig(packageJson.build && packageJson.build.win);
  verifyMacLocalizedMetadataRoot(path.join(pcRoot, 'resources', 'mac-locales'));
  // Keep separately spawned production files synchronized with the actual bin
  // tree. A new runtime entrypoint or build-only helper cannot enter a package
  // until it is classified in the shared closed-world contract.
  verifySourceEntrypointContract(pcRoot);

  const embedding = spawnSync(process.execPath, [
    path.join(pcRoot, 'scripts', 'fetch-embedding-model.mjs'),
  ], {
    cwd: pcRoot,
    encoding: 'utf8',
    stdio: 'inherit',
    env: process.env,
  });
  if (embedding.error) throw embedding.error;
  if (embedding.status !== 0) {
    throw new Error(`fetch-embedding-model failed with status ${embedding.status}`);
  }

  const speech = spawnSync(process.execPath, [path.join(pcRoot, 'scripts/fetch-sherpa-onnx.mjs')], { cwd: pcRoot, stdio: 'inherit' });
  if (speech.error || speech.status !== 0) throw speech.error ?? new Error('Speech model preparation failed');
  // OfficeCLI is an external native engine shipped via extraResources. It is
  // gitignored, so every real package must provision the target asset here;
  // relying on a developer's prior `npm start` leaves CI and release packages
  // silently without document support.
  if (platform === 'darwin' || platform === 'win32') {
    const officeCli = spawnSync(process.execPath, [
      path.join(pcRoot, 'scripts', 'fetch-officecli.cjs'),
      ...arches.map(targetArch => `--platform=${platform}-${targetArch}`),
    ], {
      cwd: pcRoot,
      encoding: 'utf8',
      stdio: 'inherit',
      env: process.env,
    });
    if (officeCli.error) throw officeCli.error;
    if (officeCli.status !== 0) {
      throw new Error(`fetch-officecli failed for ${platform}-${arches.join(',')} with status ${officeCli.status}`);
    }
  }

  for (const targetArch of arches) {
    const res = spawnSync(process.execPath, [
      path.join(pcRoot, 'bin', 'ensure-runtime.cjs'),
      '--root', runtimeRoot,
      '--platform', platform,
      '--arch', targetArch,
    ], {
      cwd: pcRoot,
      encoding: 'utf8',
      stdio: 'inherit',
      env: process.env,
    });
    if (res.error) throw res.error;
    if (res.status !== 0) {
      throw new Error(`ensure-runtime failed for ${platform}-${targetArch} with status ${res.status}`);
    }
  }

  // VC Runtime is a first-class Windows runtime dependency. Provision it
  // explicitly so the shared pre-pack verifier does not rely on another
  // dependency's side effect.
  if (platform === 'win32') {
    for (const targetArch of arches) {
      const res = spawnSync(process.execPath, [
        path.join(pcRoot, 'scripts', 'fetch-win-vc-runtime.cjs'),
        '--platform', platform,
        '--arch', targetArch,
      ], {
        cwd: pcRoot,
        encoding: 'utf8',
        stdio: 'inherit',
        env: process.env,
      });
      if (res.error) throw res.error;
      if (res.status !== 0) {
        throw new Error(`fetch-win-vc-runtime failed for ${platform}-${targetArch} with status ${res.status}`);
      }
    }
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(runtimeRoot, 'manifest.json'), 'utf8'));
  const allowedKeys = Object.keys(manifest.node.assets);

  const verified = [];
  for (const targetArch of arches) {
    stageNative(pcRoot, platform, targetArch);
    slimRuntimeRoot(runtimeRoot, { platform, arch: targetArch });
    verified.push(...verifyRuntimeRoot(runtimeRoot, platform, targetArch, { allowedKeys }));
  }
  console.log(`[runtime-gate] pre-pack verified: ${verified.join(', ')}`);
};
