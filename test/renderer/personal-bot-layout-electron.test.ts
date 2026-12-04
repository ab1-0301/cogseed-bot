import { expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const requireCjs = createRequire(import.meta.url);

it('keeps the bound assistant identity and workbench distinct from group chat on the production page', () => {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  // The development launcher can point require('electron') at the live
  // CogSeed variant on macOS. Prefer the stock bundle for this isolated run.
  const stockMac = join(dirname(requireCjs.resolve('electron/package.json')), 'dist/Electron.app/Contents/MacOS/Electron');
  const electron = process.platform === 'darwin' && existsSync(stockMac) ? stockMac : requireCjs('electron');
  const result = spawnSync(electron, [join(__dirname, 'fixtures/personal-bot-layout.cjs')], {
    env, encoding: 'utf8', timeout: 45_000, killSignal: 'SIGKILL',
  });
  expect(result.status, `${result.stdout}\n${result.stderr}\n${result.error || result.signal || ''}`).toBe(0);
  expect(JSON.parse(result.stdout.trim().split('\n').pop()!)).toEqual({
    widths: [1290, 1024, 768, 600, 390], failures: [],
  });
}, 55_000);
