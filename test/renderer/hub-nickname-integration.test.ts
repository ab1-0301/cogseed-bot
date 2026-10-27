import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {expect,it} from 'vitest';
const require=createRequire(import.meta.url);
it('edits nickname through the normal Settings page, real preload and shared UI at desktop/narrow widths',()=>{
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  const result=spawnSync(require('electron'),[resolve(__dirname,'fixtures/hub-nickname.cjs')],{env,encoding:'utf8',timeout:45000});
  expect(result.status,`${result.error||''}\n${result.stdout}\n${result.stderr}`).toBe(0);
  const output=JSON.parse(result.stdout.trim().split('\n').filter(Boolean).pop()||'{}');
  expect(output.error).toBeUndefined();
  expect(output.checks.length).toBeGreaterThanOrEqual(24);
  expect(output.requests).toEqual(Array(2).fill({channel:'hub-account.update_profile',payload:{display_name:'  <>& New  '}}));
},50000);

it('keeps Escape focus when an older account refresh completes after draft cancellation',()=>{
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  const result=spawnSync(require('electron'),[resolve(__dirname,'fixtures/hub-nickname.cjs'),'generation'],{env,encoding:'utf8',timeout:45000});
  expect(result.status,`${result.error||''}\n${result.stdout}\n${result.stderr}`).toBe(0);
  const output=JSON.parse(result.stdout.trim().split('\n').filter(Boolean).pop()||'{}');
  expect(output.checks).toHaveLength(3);
  expect(output.requests).toEqual([]);
},50000);

it('refreshes the real current member bar tooltip and @ picker without changing selected identities or drafts',()=>{
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  const result=spawnSync(require('electron'),[resolve(__dirname,'fixtures/hub-nickname.cjs'),'roster'],{env,encoding:'utf8',timeout:45000});
  expect(result.status,`${result.error||''}\n${result.stdout}\n${result.stderr}`).toBe(0);
  const output=JSON.parse(result.stdout.trim().split('\n').filter(Boolean).pop()||'{}');
  expect(output.checks.length).toBeGreaterThanOrEqual(14);
  expect(output.requests).toEqual([]);
},50000);

it('keeps the real account chip nickname and cache when a same-session old GET arrives after profile save',()=>{
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  const result=spawnSync(require('electron'),[resolve(__dirname,'fixtures/hub-nickname.cjs'),'chip-race'],{env,encoding:'utf8',timeout:45000});
  expect(result.status,`${result.error||''}\n${result.stdout}\n${result.stderr}`).toBe(0);
  const output=JSON.parse(result.stdout.trim().split('\n').filter(Boolean).pop()||'{}');
  expect(output.checks).toHaveLength(5);
  expect(output.requests).toEqual([{channel:'hub-account.update_profile',payload:{display_name:'New name'}}]);
},50000);
