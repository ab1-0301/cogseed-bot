import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const requireCjs = createRequire(import.meta.url);
const candidate = join(__dirname, '../../src/renderer-next/dist/index.html');

it.runIf(process.env.COGSEED_VERIFY_REACT_CANDIDATE === '1')('reads the same desktop contracts from the classic and React clients in independent Electron profiles', async () => {
  expect(existsSync(candidate)).toBe(true);
  const stock = join(dirname(requireCjs.resolve('electron/package.json')), 'dist/Electron.app/Contents/MacOS/Electron');
  const electron = process.platform === 'darwin' && existsSync(stock) ? stock : requireCjs('electron');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const run = promisify(execFile);
  const results = await Promise.allSettled(['classic', 'candidate'].map(async mode => {
    const { stdout } = await run(electron, [join(__dirname, 'fixtures/desktop-dual-client.cjs'), mode, candidate], {
      env, encoding: 'utf8', timeout: 28000, killSignal: 'SIGKILL',
    });
    return JSON.parse(stdout.split('\n').reverse().find(line => line.startsWith('{"mode"'))!);
  }));
  const errors = results.flatMap(item => item.status === 'rejected' ? [String(item.reason) + '\n' + (item.reason.stderr || '')] : []);
  expect(errors).toEqual([]);
  const [classic, next] = results.flatMap(item => item.status === 'fulfilled' ? [item.value] : []);
  expect(classic.readHistory && next.readHistory).toBe(true);
  expect(next.images).toEqual(classic.images);
  expect(next.composerStyles).toEqual(classic.composerStyles);
  expect(next.nav).toEqual([]);
  expect(classic.nav).toContain('auto');
}, 35000);
