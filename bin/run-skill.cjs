#!/usr/bin/env node
'use strict';

const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { skillDigest } = require('./skill-digest.cjs');
const { cp, lstat, mkdtemp, readFile, realpath, rm, stat } = require('node:fs/promises');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const os = require('node:os');
const path = require('node:path');

// run-skill.cjs [--host-context] <skill-id> <script-basename> [--sha256=<entry digest>] [-- args...]
// The host may supply {dataRoot, uid, sha256?} on inherited fd 3. Script arguments cannot set host options.
const validId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const extensions = ['py', 'ts', 'mjs', 'js', 'cjs', 'sh', 'rb', 'ps1', ...(process.platform === 'win32' ? ['cmd', 'bat'] : [])];

function segment(value) {
  if (typeof value !== 'string' || !value || /[. ]$|[<>:"/\\|?*\p{Cc}]/u.test(value) ||
      /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(value)) throw new Error('Invalid path segment');
  return value;
}

function inside(root, file) {
  return file.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

async function locate(dataRoot, uid, skillId, base) {
  const user = path.join(await realpath(dataRoot), segment(uid));
  for (const relative of ['cloud/skills', 'local/marketplace/skills']) {
    const root = path.join(user, relative);
    const dir = path.join(root, skillId);
    const entry = await lstat(dir).catch(err => {
      if (err.code !== 'ENOENT') throw err;
    });
    if (!entry) continue;
    if (!entry.isDirectory() || await realpath(dir) !== dir) throw new Error('Skill root contains a symbolic link');
    const candidates = extensions.includes(path.extname(base).slice(1)) ? [base] : extensions.map(ext => `${base}.${ext}`);
    for (const name of candidates) {
      const candidate = path.join(dir, 'scripts', name);
      const info = await lstat(candidate).catch(err => {
        if (err.code !== 'ENOENT') throw err;
      });
      if (!info) continue;
      const script = await realpath(candidate);
      if (!info.isFile() || !inside(dir, script) || script !== candidate) throw new Error('Invalid skill script');
      return { dir, script };
    }
    break; // The custom skill owns its ID, including missing scripts.
  }
  throw new Error('Skill script not found');
}

async function locateStaged(dir, skillId, base) {
  if (!path.isAbsolute(dir) || path.basename(dir) !== skillId || await realpath(dir) !== dir) throw new Error('Invalid staged skill directory');
  const candidates = extensions.includes(path.extname(base).slice(1)) ? [base] : extensions.map(ext => `${base}.${ext}`);
  for (const name of candidates) {
    const candidate = path.join(dir, 'scripts', name);
    const info = await lstat(candidate).catch(err => {
      if (err.code !== 'ENOENT') throw err;
    });
    if (!info) continue;
    const script = await realpath(candidate);
    if (!info.isFile() || !inside(dir, script) || script !== candidate) throw new Error('Invalid skill script');
    return { dir, script };
  }
  throw new Error('Skill script not found');
}

const invokeModule = `
  import { pathToFileURL } from 'node:url';
  const [file, skillId, skillDir, ...args] = process.argv.slice(1);
  process.argv = [process.execPath, file, ...args];
  const { default: run } = await import(pathToFileURL(file).href);
  const result = await run({ args, skillId, skillDir });
  if (result !== undefined) process.stdout.write(JSON.stringify(result) + '\\n');
`;

async function run(dir, script, id, args, host) {
  const ext = path.extname(script).slice(1);
  const win = process.platform === 'win32';
  const env = { PATH: process.env.PATH, ...(win ? { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows', TEMP: os.tmpdir() } : { LANG: process.env.LANG }),
    ...(host.botId && { COGSEED_AGENT_ID: segment(host.botId) }), ...(host.workspace && { COGSEED_WORKSPACE: host.workspace }),
    ...(host.scratch && { TMPDIR: host.scratch, TEMP: host.scratch, TMP: host.scratch }) };
  if (host.preStaged) {
    for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'NO_PROXY', 'no_proxy'])
      if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  let cmd, argv;
  if (['ts', 'js', 'cjs', 'mjs'].includes(ext)) {
    cmd = process.execPath;
    argv = ['--input-type=module', '-e', invokeModule, '--', script, id, dir, ...args];
  } else if (ext === 'cmd' || ext === 'bat') {
    if ([script, ...args].some(s => /["%!\^&|<>()\r\n]/.test(s))) throw new Error('Unsupported batch argument');
    cmd = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe');
    argv = ['/d', '/v:off', '/s', '/c', '"' + [script, ...args].map(s => '"' + s + '"').join(' ') + '"'];
  } else {
    const runtime = path.basename(path.dirname(__dirname)) === 'app.asar.unpacked'
      ? path.resolve(__dirname, '../../runtime') : path.resolve(__dirname, '../resources/runtime');
    const python = path.join(runtime, 'python', `${process.platform}-${process.arch}`, 'python', win ? 'python.exe' : 'bin/python3');
    const bundled = ext === 'py' ? await stat(python).catch(err => { if (err.code !== 'ENOENT') throw err; }) : undefined;
    cmd = { py: bundled?.isFile() ? python : win ? 'python' : 'python3', sh: 'bash', rb: 'ruby', ps1: win ? 'powershell.exe' : 'pwsh' }[ext];
    argv = [...(ext === 'ps1' ? ['-NoProfile', '-NonInteractive', '-File'] : []), script, ...args];
  }
  const child = spawn(cmd, argv, { cwd: dir, env, stdio: 'inherit', shell: false, windowsHide: true,
    windowsVerbatimArguments: ext === 'cmd' || ext === 'bat' });
  const [code, signal] = await once(child, 'exit');
  if (signal) throw new Error(`Skill terminated by ${signal}`);
  process.exitCode = code;
}

async function main(argv) {
  if (process.versions.electron) throw new Error('Run skills with the Node sidecar');
  const host = argv[0] === '--host-context';
  if (host) argv.shift();
  const [id, base, ...rest] = argv;
  if (!validId.test(segment(id)) || !validId.test(segment(base))) throw new Error('Invalid skill ID or script name');
  const config = host ? JSON.parse(await require('node:stream/consumers').text(createReadStream(null, { fd: 3 }))) :
    { dataRoot: path.join(os.userInfo().homedir, '.cogseed', 'data'), uid: process.env.COGSEED_UID };
  if (!config.skillDir && !path.isAbsolute(config.dataRoot)) throw new Error('Expected absolute data root');
  const flag = rest[0]?.startsWith('--sha256=') ? rest.shift().slice(9) : undefined;
  const digest = config.sha256 ?? flag;
  if (rest[0] === '--') rest.shift();
  const { dir, script } = config.skillDir ? await locateStaged(config.skillDir, id, base) : await locate(config.dataRoot, config.uid, id, base);
  if (config.preStaged) {
    if (!config.treeDigest || await skillDigest(dir) !== config.treeDigest) throw new Error('Skill tree digest mismatch');
    return run(dir, script, id, rest, config);
  }
  if (digest === undefined && !config.treeDigest) return run(dir, script, id, rest, config);
  if (digest !== undefined && (typeof digest !== 'string' || !/^[a-f\d]{64}$/i.test(digest))) throw new Error('Invalid SHA-256 digest');

  // Execute the verified bytes, even if the installed entry changes after verification.
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cogseed-skill-'));
  try {
    const snapshot = path.join(temporary, id);
    await cp(dir, snapshot, { recursive: true, filter: async file => {
      const info = await lstat(file);
      if (!info.isDirectory() && !info.isFile()) throw new Error('Invalid file in skill snapshot');
      return true;
    } });
    const entry = path.join(snapshot, path.relative(dir, script));
    if (config.treeDigest && await skillDigest(snapshot) !== config.treeDigest) throw new Error('Skill tree digest mismatch');
    if (digest !== undefined && createHash('sha256').update(await readFile(entry)).digest('hex') !== digest.toLowerCase()) throw new Error('Skill digest mismatch');
    await run(snapshot, entry, id, rest, config);
  } finally { await rm(temporary, { recursive: true }); }
}

main(process.argv.slice(2)).catch(err => {
  process.stderr.write(JSON.stringify({ ok: false, error: err.message }) + '\n');
  process.exitCode = 1;
});
