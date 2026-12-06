'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { assertExecutableArch } = require('./runtime-gate.cjs');
const { verifySherpaOnnxWindowsNativeRoot } = require('./packaged-resource-gate.cjs');

function verifyNativePackagePayload(modules, platform, arch) {
  const windows = platform === 'win32', mac = platform === 'darwin';
  const vec = 'sqlite-vec-' + (windows ? 'windows' : platform) + '-' + arch + '/vec0.' + (windows ? 'dll' : mac ? 'dylib' : 'so');
  const tokenizer = mac ? 'darwin-universal' : platform + '-' + arch + (windows ? '-msvc' : '-gnu');
  const binding = '@anush008/tokenizers-' + tokenizer + '/tokenizers.' + tokenizer + '.node';
  const sherpa = 'sherpa-onnx-' + (windows ? 'win' : platform) + '-' + arch;
  if (windows) verifySherpaOnnxWindowsNativeRoot(path.join(modules, sherpa), { arch });
  const checks = [
    ['better-sqlite3/build/Release/better_sqlite3.node'],
    [vec, 'sqlite-vec/node_modules/' + vec],
    [binding, '@anush008/tokenizers/node_modules/' + binding],
  ];
  if (!windows) {
    const extension = mac ? '.dylib' : '.so';
    for (const file of ['sherpa-onnx.node', ...['libonnxruntime', 'libsherpa-onnx-c-api', 'libsherpa-onnx-cxx-api'].map(name => name + extension)])
      checks.push([path.join(sherpa, file)]);
  }
  const onnx = ['onnxruntime-node', 'fastembed/node_modules/onnxruntime-node'].find(dir => fs.existsSync(path.join(modules, dir, 'package.json')));
  if (!onnx) throw new Error('Missing unpacked ONNX Runtime package');
  const { version } = JSON.parse(fs.readFileSync(path.join(modules, onnx, 'package.json'), 'utf8'));
  const napi = path.join(onnx, 'bin/napi-v3', platform, arch);
  checks.push([path.join(napi, 'onnxruntime_binding.node')], [path.join(napi, windows ? 'onnxruntime.dll' :
    mac ? 'libonnxruntime.' + version + '.dylib' : 'libonnxruntime.so.' + version)]);
  for (const alternatives of checks) {
    const file = alternatives.map(name => path.join(modules, name)).find(name => fs.existsSync(name));
    if (!file) throw new Error('Missing unpacked native dependency: ' + alternatives.join(' or '));
    assertExecutableArch(file, platform, arch);
  }
}
module.exports = { verifyNativePackagePayload };
