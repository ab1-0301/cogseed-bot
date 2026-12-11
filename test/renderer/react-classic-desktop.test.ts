import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { expect, it } from 'vitest';

const requireCjs = createRequire(import.meta.url);
const candidate = resolve(__dirname, '../../src/renderer-next/dist/index.html');

it.runIf(process.env.COGSEED_VERIFY_REACT_CANDIDATE === '1')('fits the classic settings, cognition and run center modules into the desktop shell', () => {
  expect(existsSync(candidate)).toBe(true);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const stock = join(dirname(requireCjs.resolve('electron/package.json')), 'dist/Electron.app/Contents/MacOS/Electron');
  const electron = process.platform === 'darwin' && existsSync(stock) ? stock : requireCjs('electron');
  const result = spawnSync(electron, [resolve(__dirname, 'fixtures/react-classic-desktop.cjs'), candidate], {
    env, encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL',
  });
  expect(result.status, `${result.stdout}\n${result.stderr}\n${result.error || ''}`).toBe(0);
}, 35_000);
