#!/usr/bin/env node
'use strict';
const { fork, spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdirSync, watch } = require('node:fs');
const { createRequire } = require('node:module');
const { dirname, join } = require('node:path');
const { pathToFileURL } = require('node:url');

async function main() {
  const root = join(__dirname, '..'), out = join(root, 'dist/main'), renderer = join(root, 'src/renderer-next');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  let devServer, compiler, watcher, electron, timer, restarting = false, stopping = false;

  async function stop(code) {
    if (stopping) return;
    stopping = true;
    clearTimeout(timer);
    watcher?.close();
    compiler?.kill();
    electron?.kill();
    await devServer?.close();
    process.exitCode = code;
  }
  function startElectron() {
    electron = spawn(require('electron'), ['.', ...process.argv.slice(2)], { cwd: root, env, stdio: 'inherit' });
    electron.once('error', err => { process.stderr.write(err.message + '\n'); void stop(1); });
    electron.once('exit', code => { if (!restarting) void stop(code ?? 0); });
  }
  async function restart() {
    if (!electron || stopping || restarting) return;
    restarting = true;
    const old = electron, closed = once(old, 'close');
    old.kill();
    const force = setTimeout(() => old.kill('SIGKILL'), 5000);
    try { await closed; } finally { clearTimeout(force); restarting = false; }
    if (!stopping) startElectron();
  }
  process.once('SIGINT', () => { void stop(0); });
  process.once('SIGTERM', () => { void stop(0); });
  try {
    if (!env.COGSEED_RENDERER_DEV_URL) {
      const load = createRequire(join(renderer,'package.json'));
      const vite = load('vite/package.json');
      const { createServer } = await import(pathToFileURL(join(dirname(load.resolve('vite/package.json')), vite.exports['.'].import)).href);
      devServer = await createServer({ root: renderer, server: { host: '127.0.0.1', strictPort: false } });
      await devServer.listen();
      env.COGSEED_RENDERER_DEV_URL = devServer.resolvedUrls.local[0];
      process.stdout.write('Renderer listening at ' + env.COGSEED_RENDERER_DEV_URL + '\n');
    }
    if (stopping) { await devServer?.close(); return; }
    mkdirSync(out, { recursive:true });
    watcher = watch(out, (_event,file) => {
      if (electron && file?.endsWith('.js')) {
        clearTimeout(timer);
        timer = setTimeout(() => { void restart().catch(() => stop(1)); }, 400);
      }
    });
    compiler = fork(join(__dirname,'build-main.mjs'), ['--watch'], { cwd:root, env, stdio:['inherit','inherit','inherit','ipc'] });
    compiler.once('message', message => { if (message === 'ready' && !stopping) startElectron(); });
    compiler.once('error', err => { process.stderr.write(err.message + '\n'); void stop(1); });
    compiler.once('exit', code => { if (!stopping) void stop(code ?? 1); });
  } catch (err) { await stop(1); throw err; }
}

main().catch(err => { process.stderr.write(err.message + '\n'); process.exitCode = 1; });
