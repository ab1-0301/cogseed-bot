'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { PACKAGED_RUNTIME_KINDS } = require('../../bin/runtime-gate.cjs');
const { Arch } = require('builder-util');

function targetArchitectures(arch) {
  const name = typeof arch === 'number' ? Arch[arch] : arch ?? process.arch;
  return name === 'universal' ? ['arm64', 'x64'] : [name];
}

// Trim the copy inside this package. Other architecture builds share the source cache.
function selectPackagedResources(resources, platform, arches) {
  const keys = new Set(arches.map(arch => platform + '-' + arch));
  for (const kind of PACKAGED_RUNTIME_KINDS) {
    const dir = path.join(resources, 'runtime', kind);
    if (!fs.existsSync(dir)) continue;
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      if (item.isDirectory() && !keys.has(item.name)) fs.rmSync(path.join(dir, item.name), { recursive: true });
    }
  }
  const office = path.join(resources, 'officecli'), target = platform === 'darwin' ? 'mac' : 'win';
  const assets = new Set(arches.map(a => 'officecli-' + target + '-' + a + (platform === 'win32' ? '.exe' : '')));
  if (fs.existsSync(office)) for (const file of fs.readdirSync(office)) {
    if (file.startsWith('officecli-') && !assets.has(file)) fs.unlinkSync(path.join(office, file));
  }
}

module.exports = { targetArchitectures, selectPackagedResources };
