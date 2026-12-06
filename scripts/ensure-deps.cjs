#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ensureElectronReady } = require('./lib/source-electron.cjs');

function ensureDependencies(root) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')).packages;
  const direct = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies });
  const current = direct.every(name => {
    const location = 'node_modules/' + name;
    try {
      const installed = JSON.parse(fs.readFileSync(path.join(root, location, 'package.json'), 'utf8'));
      return installed.version === lock[location]?.version;
    } catch (err) {
      if (err.code === 'ENOENT' || err instanceof SyntaxError) return false;
      throw err;
    }
  });
  if (current) return;
  const windows = process.platform === 'win32';
  const installed = spawnSync(windows ? 'npm.cmd' : 'npm', ['ci', '--prefer-offline', '--no-audit', '--no-fund'],
    { cwd: root, shell: windows, stdio: 'inherit' });
  if (installed.error || installed.status !== 0) throw installed.error ?? new Error('Dependency installation failed in ' + root);
}

if (require.main === module) {
  const root = path.resolve(__dirname, '..');
  ensureDependencies(root);
  ensureDependencies(path.join(root, 'src', 'renderer-next'));
  ensureElectronReady();
}

module.exports = { ensureDependencies };
