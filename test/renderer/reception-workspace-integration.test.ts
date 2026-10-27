import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
const require = createRequire(import.meta.url);
it('T4a real relay-inbox/shared UI/preload previews every selection, cancels, refreshes stale confirmation and restores pending', () => {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(require('electron'), [resolve(__dirname, 'fixtures/reception-workspace.cjs')], { env, encoding: 'utf8', timeout: 30000 });
  expect(result.status, `${result.error || ''}\n${result.stdout}\n${result.stderr}`).toBe(0);
  const output = JSON.parse(result.stdout.trim().split('\n').filter(Boolean).pop()!);
  expect(output.checks.length).toBeGreaterThanOrEqual(14);
  expect(output.confirms).toHaveLength(2);
  expect(output.confirms[0].expectedPreview).toEqual({ root: '/server/default', snapshot: 'default-v1' });
  expect(output.confirms[1].expectedPreview).toEqual({ root: '/server/changed', snapshot: 'default-v2' });
}, 35000);
