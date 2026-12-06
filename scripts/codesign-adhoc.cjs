'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const MACHO_LIBRARY_EXTENSIONS = new Set(['.dylib', '.so', '.node']);

function listMachOLibraries(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      listMachOLibraries(full, out);
      continue;
    }
    if (MACHO_LIBRARY_EXTENSIONS.has(path.extname(entry.name))) out.push(full);
  }
  return out;
}

function signAdhoc(target) {
  execFileSync('codesign', ['--force', '--sign', '-', target], { stdio: 'inherit' });
}

function signMacAppAdhoc(appPath) {
  const frameworksDir = path.join(appPath, 'Contents', 'Frameworks');
  for (const library of listMachOLibraries(path.join(appPath, 'Contents'))) signAdhoc(library);

  const electronFramework = path.join(frameworksDir, 'Electron Framework.framework');
  if (fs.existsSync(electronFramework)) {
    const versionsDir = path.join(electronFramework, 'Versions');
    if (fs.existsSync(versionsDir)) {
      for (const entry of fs.readdirSync(versionsDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name === 'Current') continue;
        signAdhoc(path.join(versionsDir, entry.name));
      }
    }
    signAdhoc(electronFramework);
  }

  if (fs.existsSync(frameworksDir)) {
    for (const entry of fs.readdirSync(frameworksDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.endsWith('.framework')) continue;
      const target = path.join(frameworksDir, entry.name);
      if (target === electronFramework) continue;
      signAdhoc(target);
    }
    for (const entry of fs.readdirSync(frameworksDir, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.endsWith('.app')) {
        signAdhoc(path.join(frameworksDir, entry.name));
      }
    }
  }

  signAdhoc(appPath);
}

if (require.main === module) {
  const at = process.argv.indexOf('--sign-app');
  const target = at >= 0 ? process.argv[at + 1] : '';
  if (!target) {
    console.error('usage: node scripts/codesign-adhoc.cjs --sign-app <CogSeed.app>');
    process.exit(2);
  }
  const resolved = path.resolve(target);
  signMacAppAdhoc(resolved);
  execFileSync('codesign', ['--verify', '--deep', '--strict', resolved], { stdio: 'inherit' });
}
