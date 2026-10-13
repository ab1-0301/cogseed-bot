/** Verify an extracted installation with the same official stdio transport used
 * by CogSeed, under GUI-like PATH with no npm/global Node. No remote writes. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'MeshSeed installation with spaces '));
const target = path.join(root, 'Application Support/MeshSeed MCP');
try {
  const input = path.resolve(process.argv[2]);
  let payload = input;
  if (input.endsWith('.zip')) {
    const extracted = path.join(root, 'extracted');
    execFileSync('/usr/bin/ditto', ['-x', '-k', input, extracted]);
    payload = path.join(extracted, fs.readdirSync(extracted)[0]);
  }
  const args = [path.join(payload, 'install.mjs'), '--target', target];
  const env = { ...process.env, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', MESHSEED_STATE_DIR: path.join(target, 'state') };
  const node = path.join(payload, 'runtime/node');
  const first = execFileSync(node, args, { encoding: 'utf8', env });
  assert.match(first, /MeshSeed MCP 已安装/);
  execFileSync(node, args, { env }); // reinstallation is idempotent
  assert.equal(fs.readdirSync(path.join(target, 'versions')).length, 1);
  const transport = new StdioClientTransport({ command: path.join(target, 'MeshSeed-MCP'), args: [], env, stderr: 'pipe' });
  const client = new Client({ name: 'installation-smoke', version: '1' });
  let stderr = ''; transport.stderr?.on('data', b => { stderr += b; });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(t => t.name), ['get_task_context', 'create_task', 'get_task']);
    const invalid = await client.callTool({ name: 'create_task', arguments: { mode: 'execute', preview_id: '../../bad' } });
    assert.equal(invalid.isError, true);
    assert.equal(stderr, '');
  } finally { await client.close(); }
  // Reinstall must reject corrupted payload rather than replace a good install.
  const bad = path.join(root, 'corrupt'); fs.mkdirSync(bad);
  fs.copyFileSync(path.join(payload, 'install.mjs'), path.join(bad, 'install.mjs'));
  fs.writeFileSync(path.join(bad, 'probe'), 'changed');
  fs.writeFileSync(path.join(bad, 'manifest.json'), JSON.stringify({ version: '0', arch: 'arm64', files: { probe: 'wrong' } }));
  assert.throws(() => execFileSync(node, [path.join(bad, 'install.mjs'), '--target', target], { stdio: 'pipe', env }));
  process.stdout.write('PASS: install, reinstall, paths with spaces, minimal PATH, MCP initialize/tools/list, invalid write refusal, corruption rejection\n');
} finally { fs.rmSync(root, { recursive: true, force: true }); }
