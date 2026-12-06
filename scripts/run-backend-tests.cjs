#!/usr/bin/env node
'use strict';

const { spawnSync } = require('node:child_process');
const Database = require('better-sqlite3');

// Source checkouts may have a Node prebuild. Packaged development installs use Electron's ABI.
let executable = process.execPath;
let env = process.env;
try { new Database(':memory:').close(); }
catch (err) {
  if (err.code !== 'ERR_DLOPEN_FAILED' || !err.message.includes('NODE_MODULE_VERSION')) throw err;
  executable = require('electron');
  env = { ...env, ELECTRON_RUN_AS_NODE: '1' };
}
const result = spawnSync(executable, [require('node:path').join(require('node:path').dirname(require.resolve('vitest/package.json')), 'vitest.mjs'), 'run', ...process.argv.slice(2)],
  { stdio: 'inherit', env });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
