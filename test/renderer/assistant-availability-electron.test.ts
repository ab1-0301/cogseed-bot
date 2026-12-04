import { it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

const requireCjs = createRequire(import.meta.url);

it('DS-01 production @ picker explains host availability and keeps the fixed owner', () => {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const stock = join(dirname(requireCjs.resolve('electron/package.json')), 'dist/Electron.app/Contents/MacOS/Electron');
  const electron = process.platform === 'darwin' && existsSync(stock) ? stock : requireCjs('electron');
  const result = spawnSync(electron, [join(__dirname, 'fixtures/assistant-availability.cjs')], {
    cwd: '/Users/sudai/cogseed-bot', env, encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL',
  });
  const stdout = String(result.stdout || '');
  const report = (() => {
    try { return JSON.parse(stdout.trim().split('\n').pop() || '{}'); } catch { return {}; }
  })();
  expect(result.status, `${stdout}\n${result.stderr}\n${result.error || result.signal || ''}`).toBe(0);
  expect(report.failures, JSON.stringify(report.failures)).toEqual([]);
  expect(report.checks.length).toBeGreaterThanOrEqual(10);
  expect(report.availabilityCalls).toBeGreaterThanOrEqual(3);
  expect(report.streams).toBe(0);
  expect(report.sends).toBe(0);
}, 70000);
