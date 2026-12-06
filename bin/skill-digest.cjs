'use strict';
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { readdir } = require('node:fs/promises');
const { join } = require('node:path');

async function skillDigest(root) {
  const tree = createHash('sha256');
  async function visit(dir, prefix) {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a,b) => Buffer.compare(Buffer.from(a.name),Buffer.from(b.name)));
    for (const entry of entries) {
      const name = prefix + entry.name;
      const file = join(dir, entry.name);
      if (entry.isDirectory()) { await visit(file, name + '/'); continue; }
      if (!entry.isFile()) throw new Error('Skill bundles may only contain regular files');
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(file)) hash.update(chunk);
      tree.update(name).update('\0').update(hash.digest());
    }
  }
  await visit(root, '');
  return tree.digest('hex');
}
module.exports = { skillDigest };
