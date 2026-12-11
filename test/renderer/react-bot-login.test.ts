import { expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const requireCjs = createRequire(import.meta.url);

it.runIf(process.env.COGSEED_VERIFY_REACT_CANDIDATE === '1')('locks the workbench until the original Hub callback and again after logout', () => {
  const entry = resolve(__dirname, '../../src/renderer-next/dist/index.html');
  expect(existsSync(entry)).toBe(true);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const stock = join(dirname(requireCjs.resolve('electron/package.json')), 'dist/Electron.app/Contents/MacOS/Electron');
  const electron = process.platform === 'darwin' && existsSync(stock) ? stock : requireCjs('electron');
  const result = spawnSync(electron, [resolve(__dirname, 'fixtures/react-bot-login.cjs'), entry], {
    env, encoding: 'utf8', timeout: 40_000, killSignal: 'SIGKILL',
  });
  expect(result.status, `${result.stdout}\n${result.stderr}\n${result.error || ''}`).toBe(0);
  expect(result.stdout).toContain('"login":"passed"');
}, 45_000);
