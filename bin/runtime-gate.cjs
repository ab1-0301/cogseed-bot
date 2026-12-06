#!/usr/bin/env node
'use strict';

const { assertExecutableArch } = require('../scripts/lib/binary-architecture.cjs');
const { verifyWindowsVcImportClosure } = require('../scripts/lib/windows-vc-imports.cjs');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// Single source of truth for resources/runtime packaging. Provisioners may be
// different, but pruning, post-pack verification, release validation, and cache
// isolation must all consume these exported lists instead of copying them.
const MANIFEST_RUNTIME_KINDS = ['python', 'uv', 'node'];
const PACKAGED_RUNTIME_KINDS = [...MANIFEST_RUNTIME_KINDS, 'vc'];
const WINDOWS_VC_RUNTIME_CONTRACT = Object.freeze({
  schema: 1,
  version: '14.51.36247.0',
  platformKey: 'win32-x64',
  source: Object.freeze({
    name: 'VC_redist.x64-14.51.36247.exe',
    url: 'https://download.visualstudio.microsoft.com/download/pr/ebdab8e5-1d7b-4d9f-a11b-cbb1720c3b12/843068991DAAA1F73AD9F6239BCE4D0F6A07A51F18C37EA2A867E9BECA71295C/VC_redist.x64.exe',
    bytes: 18_731_856,
    sha256: '843068991daaa1f73ad9f6239bce4d0f6a07a51f18c37ea2a867e9beca71295c',
    attachedCab: Object.freeze({
      bytes: 18_091_661,
      sha256: '8b1595b5d0001e0747371ecfc2dccb604dc836fba0a778566e97a6bdb0816bb8',
    }),
    x64RuntimeCab: Object.freeze({
      embeddedName: 'a4',
      bytes: 1_065_893,
      sha256: '6e8ee73933678c55973e83366e48e948b394c7a36743a36b7224c95de979b13f',
    }),
  }),
  files: Object.freeze({
    'msvcp140.dll': Object.freeze({ sourceName: 'msvcp140.dll_amd64', bytes: 643_512, sha256: '7c26614e1d733892c2deac7e245ce115504b1d80592dd0a01b08e3e5a55f89ca' }),
    'msvcp140_1.dll': Object.freeze({ sourceName: 'msvcp140_1.dll_amd64', bytes: 35_768, sha256: '206c931bf90fdad8816de3b5e2ef80b2bcaa9406c89ecc05fe6fddffe251e982' }),
    'vcruntime140.dll': Object.freeze({ sourceName: 'vcruntime140.dll_amd64', bytes: 178_616, sha256: 'd1f4225df2cd877dbf130d5668a021dce3f94118455ff5ec952061c30afc9ce7' }),
    'vcruntime140_1.dll': Object.freeze({ sourceName: 'vcruntime140_1.dll_amd64', bytes: 50_112, sha256: 'a7146c08f89fe5b04541ab507cdb59ff7b44534d4ba3c668a426c6450a03434e' }),
    'vcomp140.dll': Object.freeze({ sourceName: 'vcomp140.dll_amd64', bytes: 212_920, sha256: '95d4ce4a6802d1e18b5e0e1722cc30ea72ca7e033f83828f05c0b7b993fe7cbf' }),
  }),
});

function runtimeKey(platform, arch) {
  return `${platform}-${arch}`;
}

function runtimeKeysForTarget(platform, arch) {
  return arch === 'universal'
    ? [runtimeKey(platform, 'x64'), runtimeKey(platform, 'arm64')]
    : [runtimeKey(platform, arch)];
}

function requiredFile(label, file) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    throw new Error(`[native-deps-gate] missing ${label}: ${file}`);
  }
}

function sha256File(file) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

function listDirs(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}

function readJsonFile(label, file) {
  requiredFile(label, file);
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`[native-deps-gate] invalid ${label}: ${file}: ${err.message}`);
  }
}

function relPath(root, rel) {
  return path.join(root, ...String(rel || '').split(/[\\/]/).filter(Boolean));
}

function runtimeAsset(manifest, kind, platformKey) {
  const spec = manifest[kind];
  const asset = spec && spec.assets && spec.assets[platformKey];
  if (!spec || !asset) {
    throw new Error(`[native-deps-gate] missing runtime manifest entry for ${kind}/${platformKey}`);
  }
  return { spec, asset };
}

function markerMatches(marker, kind, platformKey, spec, asset) {
  return marker
    && marker.kind === kind
    && marker.platformKey === platformKey
    && marker.version === spec.version
    && marker.asset === asset.name
    && marker.sha256 === asset.sha256
    && marker.size === asset.size;
}

function pythonVersionSuffix(spec) {
  const m = /^(\d+)\.(\d+)/.exec(String(spec.version || ''));
  return m ? `${m[1]}.${m[2]}` : '';
}

function pythonPipShimFiles(executable, targetPlatform, spec) {
  const suffix = pythonVersionSuffix(spec);
  const names = ['pip', 'pip3', ...(suffix ? [`pip${suffix}`] : [])];
  const shimDir = targetPlatform === 'win32'
    ? path.join(path.dirname(executable), 'Scripts')
    : path.dirname(executable);
  return names.map((name) => path.join(shimDir, targetPlatform === 'win32' ? `${name}.cmd` : name));
}

function uvCompanionFiles(executable, targetPlatform) {
  return [path.join(path.dirname(executable), targetPlatform === 'win32' ? 'uvx.exe' : 'uvx')];
}

function nodeCompanionFiles(executable, targetPlatform) {
  const dir = path.dirname(executable);
  return targetPlatform === 'win32'
    ? [path.join(dir, 'npm.cmd'), path.join(dir, 'npx.cmd')]
    : [path.join(dir, 'npm'), path.join(dir, 'npx')];
}

function runtimeCompanionFiles(kind, executable, targetPlatform, spec) {
  if (kind === 'python') return pythonPipShimFiles(executable, targetPlatform, spec);
  if (kind === 'uv') return uvCompanionFiles(executable, targetPlatform);
  if (kind === 'node') return nodeCompanionFiles(executable, targetPlatform);
  return [];
}

function runtimeSourceArchivePath(dir, asset) {
  const name = String(asset && asset.name || '');
  if (!name || path.basename(name) !== name || !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,255}$/.test(name)) {
    throw new Error(`[native-deps-gate] invalid runtime source archive name: ${name || '(missing)'}`);
  }
  return path.join(dir, 'archive', name);
}

function verifyRuntimeSourceArchive(dir, asset) {
  const archive = runtimeSourceArchivePath(dir, asset);
  let stat;
  try {
    stat = fs.lstatSync(archive);
  } catch (err) {
    throw new Error(`[native-deps-gate] missing python runtime source archive: ${archive}: ${err.message}`);
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`[native-deps-gate] python runtime source archive is not a direct regular file: ${archive}`);
  }
  if (!Number.isSafeInteger(asset.size) || asset.size < 1 || stat.size !== asset.size
      || !/^[0-9a-f]{64}$/.test(String(asset.sha256 || '')) || sha256File(archive) !== asset.sha256) {
    throw new Error(`[native-deps-gate] python runtime source archive hash/size mismatch: ${archive}`);
  }
  return archive;
}

function requireOnlyRuntimeDirs(runtimeRoot, kind, allowedKeys) {
  const kindDir = path.join(runtimeRoot, kind);
  if (!fs.existsSync(kindDir) || !fs.statSync(kindDir).isDirectory()) {
    throw new Error(`[native-deps-gate] missing runtime ${kind} directory: ${kindDir}`);
  }
  const allowed = new Set(allowedKeys);
  for (const dirName of listDirs(kindDir)) {
    if (!allowed.has(dirName)) {
      throw new Error(`[native-deps-gate] unexpected runtime ${kind} payload for target: ${path.join(kindDir, dirName)}`);
    }
  }
}

function requireOnlyPackagedRuntimeKinds(runtimeRoot) {
  const allowed = new Set(PACKAGED_RUNTIME_KINDS);
  for (const kind of listDirs(runtimeRoot)) {
    if (!allowed.has(kind)) {
      throw new Error(`[native-deps-gate] unregistered packaged runtime dependency: ${path.join(runtimeRoot, kind)}. `
        + 'Register it in PACKAGED_RUNTIME_KINDS and add its verifier before packaging.');
    }
  }
}

function verifyRuntimeDir(kind, dir, key, spec, asset, targetPlatform, targetArch, options = {}) {
  const executable = relPath(dir, asset.executable);
  const marker = readJsonFile(`${kind} runtime marker`, path.join(dir, '.cogseed-runtime.json'));
  if (!markerMatches(marker, kind, key, spec, asset)) {
    throw new Error(`[native-deps-gate] runtime marker mismatch for ${kind}/${key}: ${path.join(dir, '.cogseed-runtime.json')}`);
  }
  requiredFile(`${kind} runtime executable`, executable);
  for (const companion of runtimeCompanionFiles(kind, executable, targetPlatform, spec)) {
    requiredFile(`${kind} runtime companion`, companion);
  }
  if (kind === 'python') verifyRuntimeSourceArchive(dir, asset);
  assertExecutableArch(executable, targetPlatform, targetArch, options);
  return executable;
}

function verifyWindowsVcRuntimeDir(runtimeRoot, targetPlatform, targetArch, options = {}) {
  const contract = options.windowsVcContract || WINDOWS_VC_RUNTIME_CONTRACT;
  const key = runtimeKey(targetPlatform, targetArch);
  const allowedKeys = options.allowedKeys || [key];
  requireOnlyRuntimeDirs(runtimeRoot, 'vc', allowedKeys);
  if (key !== contract.platformKey) {
    throw new Error(`[native-deps-gate] VC runtime is not configured for ${key}`);
  }
  const dir = path.join(runtimeRoot, 'vc', key);
  const markerFile = path.join(dir, '.cogseed-vc-runtime.json');
  const marker = readJsonFile('VC runtime marker', markerFile);
  if (marker.schema !== contract.schema
    || marker.platformKey !== key
    || marker.version !== contract.version
    || marker.sourceSha256 !== contract.source.sha256) {
    throw new Error(`[native-deps-gate] VC runtime marker mismatch for ${key}: ${markerFile}`);
  }
  for (const [name, expected] of Object.entries(contract.files)) {
    const file = path.join(dir, name);
    requiredFile(`VC runtime file ${name}`, file);
    const actual = { bytes: fs.statSync(file).size, sha256: sha256File(file) };
    const recorded = marker.files && marker.files[name];
    if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256
      || !recorded || recorded.bytes !== actual.bytes || recorded.sha256 !== actual.sha256) {
      throw new Error(`[native-deps-gate] VC runtime hash/size mismatch: ${file}`);
    }
    assertExecutableArch(file, targetPlatform, targetArch, options);
  }
  requiredFile('VC runtime notice', path.join(dir, 'NOTICE.txt'));
  return dir;
}

function verifyWindowsVcAppLocalFiles(appDir, targetArch = 'x64', options = {}) {
  const contract = options.windowsVcContract || WINDOWS_VC_RUNTIME_CONTRACT;
  if (runtimeKey('win32', targetArch) !== contract.platformKey) {
    throw new Error(`[native-deps-gate] VC app-local runtime is not configured for win32-${targetArch}`);
  }
  for (const [name, expected] of Object.entries(contract.files)) {
    const file = path.join(appDir, name);
    requiredFile(`app-local VC runtime file ${name}`, file);
    const actual = { bytes: fs.statSync(file).size, sha256: sha256File(file) };
    if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) {
      throw new Error(`[native-deps-gate] app-local VC runtime hash/size mismatch: ${file}`);
    }
    assertExecutableArch(file, 'win32', targetArch, options);
  }
  return `runtime:vc-app-local:win32-${targetArch}`;
}

function verifyWindowsVcExtraFilesConfig(winConfig) {
  const entries = Array.isArray(winConfig && winConfig.extraFiles)
    ? winConfig.extraFiles
    : (winConfig && winConfig.extraFiles ? [winConfig.extraFiles] : []);
  const matches = entries.filter((entry) => entry && typeof entry === 'object'
    && String(entry.from || '').replace(/\\/g, '/') === 'resources/runtime/vc/win32-x64');
  if (matches.length !== 1) {
    throw new Error('[native-deps-gate] Windows build must copy exactly one application-local VC runtime into the app root');
  }
  const entry = matches[0];
  const filters = Array.isArray(entry.filter) ? entry.filter.map(String) : [];
  if (entry.to !== '.' || filters.length !== 1 || filters[0] !== '*.dll') {
    throw new Error('[native-deps-gate] Windows VC extraFiles must target app root and copy only *.dll');
  }
  return true;
}

function requiredRuntimeVerificationEntries(targetPlatform, targetArch) {
  const key = runtimeKey(targetPlatform, targetArch);
  const kinds = targetPlatform === 'win32'
    ? PACKAGED_RUNTIME_KINDS
    : PACKAGED_RUNTIME_KINDS.filter(kind => kind !== 'vc');
  return kinds.map(kind => `runtime:${kind}:${key}`);
}

function requiredWindowsVcAppLocalVerificationEntries(targetPlatform, targetArch) {
  return targetPlatform === 'win32' ? [
    `runtime:vc-app-local:${runtimeKey(targetPlatform, targetArch)}`,
    `runtime:vc-import-closure:${runtimeKey(targetPlatform, targetArch)}`,
  ] : [];
}

function verifyRuntimeRoot(runtimeRoot, targetPlatform, targetArch, options = {}) {
  const manifest = readJsonFile('runtime manifest', path.join(runtimeRoot, 'manifest.json'));
  const key = runtimeKey(targetPlatform, targetArch);
  const allowedKeys = options.allowedKeys || [key];
  const verified = [];

  requireOnlyPackagedRuntimeKinds(runtimeRoot);
  for (const kind of MANIFEST_RUNTIME_KINDS) {
    const { spec, asset } = runtimeAsset(manifest, kind, key);
    requireOnlyRuntimeDirs(runtimeRoot, kind, allowedKeys);
    const dir = path.join(runtimeRoot, kind, key);
    verifyRuntimeDir(kind, dir, key, spec, asset, targetPlatform, targetArch, options);
    verified.push(`runtime:${kind}:${key}`);
  }
  if (targetPlatform === 'win32') {
    verifyWindowsVcRuntimeDir(runtimeRoot, targetPlatform, targetArch, { ...options, allowedKeys });
    verified.push(`runtime:vc:${key}`);
  }

  const required = requiredRuntimeVerificationEntries(targetPlatform, targetArch);
  for (const item of required) {
    if (!verified.includes(item)) {
      throw new Error(`[native-deps-gate] packaged runtime contract has no verifier result for ${item}`);
    }
  }

  return verified;
}

module.exports = {
  WINDOWS_VC_RUNTIME_CONTRACT,
  MANIFEST_RUNTIME_KINDS,
  PACKAGED_RUNTIME_KINDS,
  RUNTIME_KINDS: MANIFEST_RUNTIME_KINDS,
  assertExecutableArch,
  requiredRuntimeVerificationEntries,
  requiredWindowsVcAppLocalVerificationEntries,
  runtimeKey,
  runtimeKeysForTarget,
  runtimeSourceArchivePath,
  verifyWindowsVcAppLocalFiles,
  verifyWindowsVcExtraFilesConfig,
  verifyWindowsVcImportClosure,
  verifyWindowsVcRuntimeDir,
  verifyRuntimeDir,
  verifyRuntimeRoot,
  verifyRuntimeSourceArchive,
};
