import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { Arch } = require('builder-util');
const { verifyNativePackagePayload } = require('../../bin/native-package-gate.cjs');
const { verifyWindowsVcImportClosure } = require('../../bin/runtime-gate.cjs');
const { selectPackagedResources, targetArchitectures } = require('../../scripts/lib/pack-target.cjs');
const { stageOptional, optionalPackages } = require('../../scripts/lib/stage-native.cjs');
const temporary: string[] = [];

async function root() {
  const dir = await mkdtemp(join(tmpdir(), 'cogseed-after-pack-'));
  temporary.push(dir);
  return dir;
}
afterEach(async () => { await Promise.all(temporary.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

function pe(machine: number) {
  const header = Buffer.alloc(96);
  header.write('MZ'); header.writeUInt32LE(64, 60);
  header.write('PE\0\0', 64); header.writeUInt16LE(machine, 68);
  return header;
}

function vcFixture(kind: 'import' | 'export', ordinal = 1) {
  const bytes = Buffer.alloc(640);
  pe(0x8664).copy(bytes);
  const optional = 88, directories = optional + 112, table = 352, thunks = 448;
  bytes.writeUInt16LE(240, optional - 4);
  bytes.writeUInt16LE(0x20b, optional);
  bytes.writeUInt32LE(bytes.length, optional + 60); // Fixture RVAs point into the headers.
  const directory = kind === 'import' ? directories + 8 : directories;
  bytes.writeUInt32LE(table, directory);
  bytes.writeUInt32LE(40, directory + 4);
  if (kind === 'import') {
    bytes.writeUInt32LE(thunks, table);
    bytes.writeUInt32LE(512, table + 12);
    bytes.writeUInt32LE(thunks, table + 16);
    bytes.writeBigUInt64LE((1n << 63n) | BigInt(ordinal), thunks);
    bytes.write('VCRUNTIME140.dll', 512);
  } else {
    bytes.writeUInt32LE(ordinal, table + 16);
    bytes.writeUInt32LE(1, table + 20);
    bytes.writeUInt32LE(thunks, table + 28);
    bytes.writeUInt32LE(600, thunks);
  }
  return bytes;
}

it('resolves the selected Windows ONNX binding against app-local VC exports in a multi-platform package', async () => {
  const app = await root();
  const vendor = join(app, 'resources/app.asar.unpacked/node_modules/onnxruntime-node/bin/napi-v3');
  for (const target of ['linux/x64', 'darwin/arm64', 'win32/arm64', 'win32/x64']) {
    await mkdir(join(vendor, target), { recursive: true });
    await writeFile(join(vendor, target, 'onnxruntime_binding.node'), target === 'win32/x64' ? vcFixture('import') : 'foreign payload');
  }
  expect(() => verifyWindowsVcImportClosure(app, 'x64')).toThrow(/unresolved.*VCRUNTIME140/i);
  const dll = join(app, 'vcruntime140.dll');
  await writeFile(dll, vcFixture('export', 2));
  expect(() => verifyWindowsVcImportClosure(app, 'x64')).toThrow(/does not export ordinal 1/);
  await writeFile(dll, vcFixture('export'));
  expect(verifyWindowsVcImportClosure(app, 'x64')).toBe('runtime:vc-import-closure:win32-x64');
  await writeFile(join(app, 'invalid.node'), 'broken target payload');
  expect(() => verifyWindowsVcImportClosure(app, 'x64')).toThrow(/not PE/);
});

it('verifies the unpacked Windows native payload and identifies a missing or wrong-architecture speech DLL', async () => {
  const modules = await root();
  const onnx = 'onnxruntime-node/bin/napi-v3/win32/x64';
  const speech = 'sherpa-onnx-win-x64';
  const dll = join(modules, speech, 'onnxruntime_providers_shared.dll');
  for (const file of ['better-sqlite3/build/Release/better_sqlite3.node', 'sqlite-vec-windows-x64/vec0.dll',
    '@anush008/tokenizers-win32-x64-msvc/tokenizers.win32-x64-msvc.node', join(onnx,'onnxruntime_binding.node'), join(onnx,'onnxruntime.dll'),
    ...['sherpa-onnx.node','sherpa-onnx-c-api.dll','sherpa-onnx-cxx-api.dll','onnxruntime.dll'].map(name => join(speech, name))]) {
    await mkdir(join(modules, dirname(file)), { recursive: true });
    await writeFile(join(modules, file), pe(0x8664));
  }
  await writeFile(join(modules, 'onnxruntime-node/package.json'), JSON.stringify({ version: '1.21.0' }));
  expect(() => verifyNativePackagePayload(modules, 'win32', 'x64')).toThrow(/missing.*onnxruntime_providers_shared\.dll/);
  await writeFile(dll, pe(0xaa64));
  expect(() => verifyNativePackagePayload(modules, 'win32', 'x64')).toThrow(/arch mismatch/);
  await writeFile(dll, pe(0x8664));
  expect(() => verifyNativePackagePayload(modules, 'win32', 'x64')).not.toThrow();
});

it.runIf(process.platform === 'darwin')('verifies the installed macOS native binaries for the host architecture', () => {
  expect(() => verifyNativePackagePayload(resolve('node_modules'), 'darwin', process.arch)).not.toThrow();
});

it('stages a foreign locked package without changing host modules and rejects a mismatched archive', async () => {
  const source = await root(), stage = await root(), name = 'sherpa-onnx-darwin-x64';
  expect(optionalPackages('darwin', 'x64')).toContain(name);
  const host = join(source, 'node_modules', 'sherpa-onnx-darwin-arm64');
  await mkdir(host, { recursive: true });
  await writeFile(join(host, 'package.json'), '{"version":"1.0.0"}');
  await mkdir(join(source, 'package'));
  await writeFile(join(source, 'package', 'package.json'), JSON.stringify({ name, version: '1.0.0' }));
  const archive = join(source, 'locked.tgz');
  await require('tar').c({ cwd: source, file: archive, gzip: true }, ['package']);
  const integrity = 'sha512-' + createHash('sha512').update(await readFile(archive)).digest('base64');
  const spec = { version: '1.0.0', resolved: 'fixture', integrity }, lock = { ['node_modules/' + name]: spec };
  stageOptional(source, stage, name, lock, () => archive);
  expect(JSON.parse(await readFile(join(stage, name, 'package.json'), 'utf8')).name).toBe(name);
  expect(await readdir(join(source, 'node_modules'))).toEqual(['sherpa-onnx-darwin-arm64']);
  spec.integrity = 'sha512-invalid';
  expect(() => stageOptional(source, stage, name, lock, () => archive)).toThrow('integrity mismatch');
});

it('prunes sibling architectures only in the selected package and keeps both for universal builds', async () => {
  const single = await root(), universal = await root();
  for (const dir of [single, universal]) {
    for (const arch of ['arm64', 'x64']) {
      await mkdir(join(dir, 'runtime/python', 'darwin-' + arch), { recursive: true });
      await mkdir(join(dir, 'officecli'), { recursive: true });
      await writeFile(join(dir, 'officecli', 'officecli-mac-' + arch), 'fixture');
    }
    await mkdir(join(dir, 'runtime/python/win32-x64'));
    await writeFile(join(dir, 'officecli/LICENSE'), 'retained');
  }
  selectPackagedResources(single, 'darwin', targetArchitectures(Arch.arm64));
  expect(await readdir(join(single, 'runtime/python'))).toEqual(['darwin-arm64']);
  expect((await readdir(join(single, 'officecli'))).sort()).toEqual(['LICENSE', 'officecli-mac-arm64']);
  selectPackagedResources(universal, 'darwin', targetArchitectures(Arch.universal));
  expect((await readdir(join(universal, 'runtime/python'))).sort()).toEqual(['darwin-arm64', 'darwin-x64']);
  expect((await readdir(join(universal, 'officecli'))).sort()).toEqual(['LICENSE', 'officecli-mac-arm64', 'officecli-mac-x64']);
});
