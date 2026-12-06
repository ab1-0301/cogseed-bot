import { spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { expect, it } from 'vitest';

function mainSource(revision: number) {
  return `
    import { app } from 'electron';
    import { join } from 'node:path';
    app.setPath('userData', join(app.getAppPath(), 'profile'));
    app.whenReady().then(async () => {
      const response = await fetch(process.env.COGSEED_RENDERER_DEV_URL);
      if (!response.ok || !(await response.text()).includes('watch fixture')) throw Error('Renderer unavailable');
      process.stdout.write('watch-ready ${revision} ' + process.pid + '\\n');
      ${revision === 2 ? "app.quit();" : ""}
    }).catch(err => { process.stderr.write(String(err)); app.exit(1); });
  `;
}

it.runIf(process.platform !== 'linux' || !!process.env.DISPLAY)('serves the dev renderer and restarts Electron after a main source rebuild', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cogseed-dev-watch-'));
  try {
    const scripts = join(root, 'scripts'), main = join(root, 'src/main'), renderer = join(root, 'src/renderer-next');
    await Promise.all([mkdir(scripts), mkdir(join(main, 'workers'), { recursive: true }), mkdir(renderer, { recursive: true })]);
    await Promise.all([
      ...['build-main.mjs', 'dev-watch.cjs'].map(file => copyFile(resolve('scripts', file), join(scripts, file))),
      ...['preload.ts', 'workers/kernel-worker.ts', 'workers/peer-bridge.ts', 'workers/kb-embed-worker.ts'].map(file => writeFile(join(main, file), 'export {};')),
      symlink(resolve('node_modules'), join(root, 'node_modules'), 'junction'),
      symlink(resolve('src/renderer-next/node_modules'), join(renderer, 'node_modules'), 'junction'),
      writeFile(join(root, 'package.json'), JSON.stringify({ name: 'watch-fixture', main: 'dist/main/index.js' })),
      writeFile(join(renderer, 'package.json'), '{}'),
      writeFile(join(renderer, 'index.html'), '<main>watch fixture</main>'),
      writeFile(join(main, 'index.ts'), mainSource(1)),
    ]);
    const env = { ...process.env };
    delete env.COGSEED_RENDERER_DEV_URL;
    const watcher = spawn(process.env.npm_node_execpath ?? 'node', [join(scripts, 'dev-watch.cjs')],
      { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const closed = new Promise<number | null>((done, fail) => { watcher.once('close', done); watcher.once('error', fail); });
    const timer = setTimeout(() => watcher.kill(), 20_000);
    const launches: { revision: number; pid: number }[] = [];
    let errors = '';
    watcher.stderr.on('data', data => { errors = (errors + data).slice(-3000); });
    try {
      for await (const line of createInterface({ input: watcher.stdout })) {
        const match = /^watch-ready (\d+) (\d+)$/.exec(line);
        if (!match) continue;
        launches.push({ revision: Number(match[1]), pid: Number(match[2]) });
        if (launches.length === 1) await writeFile(join(main, 'index.ts'), mainSource(2));
      }
      expect(await closed, errors).toBe(0);
      expect(launches.map(item => item.revision), errors).toEqual([1, 2]);
      expect(launches[0]!.pid).not.toBe(launches[1]!.pid);
    } finally {
      clearTimeout(timer);
      if (watcher.exitCode === null && watcher.signalCode === null) watcher.kill();
      await closed;
    }
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30_000);
