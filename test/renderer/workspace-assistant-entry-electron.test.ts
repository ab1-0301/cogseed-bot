import { expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
const requireCjs = createRequire(import.meta.url);

it('space entries bind an explicit assistant on the production page at desktop and narrow widths', () => {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const stock = join(dirname(requireCjs.resolve('electron/package.json')), 'dist/Electron.app/Contents/MacOS/Electron');
  const electron = process.platform === 'darwin' && existsSync(stock) ? stock : requireCjs('electron');
  const result = spawnSync(electron, [join(__dirname, 'fixtures/workspace-assistant-entry.cjs')], {
    env, encoding: 'utf8', timeout: 45000, killSignal: 'SIGKILL',
  });
  expect(result.status, `${result.stdout}\n${result.stderr}\n${result.error || ''}`).toBe(0);
  const report = JSON.parse(result.stdout.trim().split('\n').at(-1)!);
  expect(report.failed).toEqual([]);
  expect(report.widths).toEqual([1280, 390]);
  expect(report.total).toBeGreaterThanOrEqual(20);
}, 50000);
