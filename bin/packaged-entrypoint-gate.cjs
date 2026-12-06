'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const files = ['bin/run-skill.cjs', 'bin/skill-digest.cjs'];
function verifySourceEntrypointContract(root) {
  const { build } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  for (const file of files) {
    if (!build.files.includes(file) || !build.asarUnpack.includes(file)) throw new Error('Runner must be included and unpacked: ' + file);
    new vm.Script(fs.readFileSync(path.join(root, file), 'utf8'), { filename: file });
  }
  return files;
}
function requiredPackagedEntrypointVerificationEntries() { return ['entrypoint:bin/run-skill.cjs','helper:bin/skill-digest.cjs']; }
function verifyPackagedEntrypointPayload(root) {
  const entries = fs.readdirSync(path.join(root, 'bin')).sort();
  if (entries.join(',') !== files.map(file => path.basename(file)).sort().join(',')) throw new Error('Unexpected unpacked runner files');
  for (const file of files) new vm.Script(fs.readFileSync(path.join(root, file), 'utf8'), { filename: file });
  return requiredPackagedEntrypointVerificationEntries();
}
module.exports = { verifySourceEntrypointContract, verifyPackagedEntrypointPayload, requiredPackagedEntrypointVerificationEntries };
