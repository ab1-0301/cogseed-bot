import { expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const requireCjs = createRequire(import.meta.url);

it('keeps created assistant names and drafts through cold switches while preserving portraits and read-only local identities', () => {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const stock = join(dirname(requireCjs.resolve('electron/package.json')), 'dist/Electron.app/Contents/MacOS/Electron');
  const electron = process.platform === 'darwin' && existsSync(stock) ? stock : requireCjs('electron');
  const result = spawnSync(electron, [join(__dirname, 'fixtures/assistant-portrait-avatars.cjs')], {
    env, encoding: 'utf8', timeout: 45000, killSignal: 'SIGKILL',
  });
  expect(result.status, `${result.stdout}\n${result.stderr}\n${result.error || result.signal || ''}`).toBe(0);
  const report = JSON.parse(result.stdout.trim().split('\n').pop()!);
  expect(report).toMatchObject({ failures: [], createIcon: 'squirrel-headset', portraits: 12, coldRecipientRoundTrip: true, populatedMemberChip: true, nativeCollaboratorFirstSubmit: true });
  expect(report.f2Continuation).toEqual([1290,390].map(width=>({width,readonly:true,exactReplay:true,pointer:true,keyboard:true,failedThenAccepted:true,acceptedReadFailure:true,stopReconciled:true,olderFormReconciled:true,paginatedStop:true,failedStopRetryable:true,lateStopCidGuard:true})));
  expect(report.ordinaryFreeze).toEqual([1290,390].map(width=>({width,readonly:true,unconfirmedEditable:true,exactRetry:true,dedupAttachments:true,stableHostIdentity:true,noForcedRun:true,noReopenDispatch:true,nativeRetry:width===1290?'pointer':'keyboard'})));
  console.info('F2 ordinary freeze scenarios', JSON.stringify(report.ordinaryFreeze));
  console.info('F2 production-page scenarios', JSON.stringify(report.f2Continuation));
}, 55000);
