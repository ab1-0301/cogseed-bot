import { expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const requireCjs = createRequire(import.meta.url);

it('keeps collaboration roots, waiting replies and live evidence isolated on the production Renderer', () => {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const stock = join(dirname(requireCjs.resolve('electron/package.json')), 'dist/Electron.app/Contents/MacOS/Electron');
  const electron = process.platform === 'darwin' && existsSync(stock) ? stock : requireCjs('electron');
  const result = spawnSync(electron, [join(__dirname, 'fixtures/personal-bot-collaboration.cjs')], {
    env, encoding: 'utf8', timeout: 45_000, killSignal: 'SIGKILL',
  });
  expect(result.status, `${result.stdout}\n${result.stderr}\n${result.error || result.signal || ''}`).toBe(0);
  const report = JSON.parse(result.stdout.trim().split('\n').pop()!);
  expect(report).toMatchObject({
    failures: [], writes: [], widths: [1290, 390],
    rootFocusId: 'cogseed-task-fixture-root',
    childReplyTaskId: 'cogseed-task-fixture-policy',
    refresh: { projectionDelta: 1, evidenceDelta: 1, progressTool: 'publish_outputs' },
    staleSwitchIgnored: true, staleDisposeIgnored: true,
    navigationViews: ['agents', 'personal-bots'],
    composerMembers: [
      { width: 1290, openedBy: 'click', secondNativeSelected: true, pickerFits: true, identityUnchanged: true, draftPreserved: true },
      { width: 390, openedBy: 'keyboard', secondNativeSelected: true, pickerFits: true, identityUnchanged: true, draftPreserved: true },
    ],
    ordinaryComposerEntry: { width: 1290, button: true, visible: true, named: true, fits: true, overflow: false },
    nativeTaskDetails: { completedWithoutLegacy: true, failedReadDistinct: true, retryRecovered: true,
      noFakeReceipt: true, permissionUnknown: true, widths: [1290, 390] },
  });
  expect(report.cancelledWatches).toHaveLength(2);
  expect(report.screenshots).toHaveLength(2);
  for (const screenshot of report.screenshots) expect(existsSync(screenshot)).toBe(true);
  console.info('Production Renderer collaboration evidence:', JSON.stringify(report));
}, 55_000);


it('consolidates task actions into collaboration without a current-run tab on the production Renderer', () => {
  const env = { ...process.env, COGSEED_CURRENT_RUN_ONLY: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const stock = join(dirname(requireCjs.resolve('electron/package.json')), 'dist/Electron.app/Contents/MacOS/Electron');
  const electron = process.platform === 'darwin' && existsSync(stock) ? stock : requireCjs('electron');
  const result = spawnSync(electron, [join(__dirname, 'fixtures/personal-bot-collaboration.cjs')], {
    env, encoding: 'utf8', timeout: 45_000, killSignal: 'SIGKILL',
  });
  expect(result.status, `${result.stdout}\n${result.stderr}\n${result.error || result.signal || ''}`).toBe(0);
  const report = JSON.parse(result.stdout.trim().split('\n').pop()!);
  expect(report).toMatchObject({ failures: [], writes: [], currentRunInspector: {
    onDemand: true, latestRootOnly: true, historyKeyboard: true, actionsReachable: true,
    noDuplicateRuns: true, proofReachable: true,
    states: ['running', 'completed', 'waiting_user', 'failed', 'empty'], widths: [1290, 390],
    loadedLocales: ['en', 'zh'], genericTitleFallback: true, removedCurrentRun: true, defaultView: 'agents', operationsCollapsed: true,
  } });
  expect(report.screenshots).toHaveLength(6);
  for (const screenshot of report.screenshots) expect(existsSync(screenshot)).toBe(true);
  console.info('Synthetic production-page current-run evidence:', JSON.stringify(report));
}, 55_000);
