'use strict';

const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

function assertDarwinExecutableArch(file, targetArch) {
  const expected = targetArch === 'x64' ? 'x86_64' : targetArch;
  if (!expected || !fs.existsSync('/usr/bin/file')) return;
  const out = execFileSync('/usr/bin/file', ['-bL', file], { encoding: 'utf8' });
  if (!out.includes(expected)) {
    throw new Error(`[native-deps-gate] runtime binary arch mismatch: expected ${expected}, file=${file}, output=${out.trim()}`);
  }
}

function assertWindowsExecutableArch(file, targetArch) {
  const expectedMachine = {
    ia32: 0x014c,
    x64: 0x8664,
    arm64: 0xaa64,
  }[targetArch];
  if (!expectedMachine) {
    throw new Error(`[native-deps-gate] unsupported Windows runtime arch: ${targetArch}`);
  }
  const buf = fs.readFileSync(file);
  if (buf.length < 0x40 || buf.toString('ascii', 0, 2) !== 'MZ') {
    throw new Error(`[native-deps-gate] runtime binary is not Windows PE: ${file}`);
  }
  const peOffset = buf.readUInt32LE(0x3c);
  if (peOffset <= 0 || peOffset + 6 > buf.length || buf.toString('ascii', peOffset, peOffset + 4) !== 'PE\0\0') {
    throw new Error(`[native-deps-gate] runtime binary has invalid Windows PE header: ${file}`);
  }
  const actualMachine = buf.readUInt16LE(peOffset + 4);
  if (actualMachine !== expectedMachine) {
    throw new Error(`[native-deps-gate] runtime binary arch mismatch: expected ${targetArch}, file=${file}, `
      + `PE machine=0x${actualMachine.toString(16)}`);
  }
}

function assertLinuxExecutableArch(file, targetArch) {
  const expectedMachine = { ia32: 3, x64: 62, arm64: 183 }[targetArch];
  if (!expectedMachine) {
    throw new Error(`[native-deps-gate] unsupported Linux runtime arch: ${targetArch}`);
  }
  const buf = fs.readFileSync(file);
  if (buf.length < 20 || !buf.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) {
    throw new Error(`[native-deps-gate] runtime binary is not ELF: ${file}`);
  }
  const littleEndian = buf[5] === 1;
  const actualMachine = littleEndian ? buf.readUInt16LE(18) : buf.readUInt16BE(18);
  if (actualMachine !== expectedMachine) {
    throw new Error(`[native-deps-gate] runtime binary arch mismatch: expected ${targetArch}, file=${file}, `
      + `ELF machine=${actualMachine}`);
  }
}

function assertExecutableArch(file, targetPlatform, targetArch, options = {}) {
  if (options.checkArch === false) return;
  if (targetPlatform === 'darwin') assertDarwinExecutableArch(file, targetArch);
  else if (targetPlatform === 'win32') assertWindowsExecutableArch(file, targetArch);
  else if (targetPlatform === 'linux') assertLinuxExecutableArch(file, targetArch);
}

module.exports = { assertExecutableArch };
