import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
const requireCjs=createRequire(import.meta.url);
it('upgrades the actual Renderer default-assistant navigation without migrating user data or dispatch identities',()=>{
  const env={...process.env,COGSEED_DEFAULT_UPGRADE_ONLY:'1'};delete env.ELECTRON_RUN_AS_NODE;
  const stock=join(dirname(requireCjs.resolve('electron/package.json')),'dist/Electron.app/Contents/MacOS/Electron');
  const electron=process.platform==='darwin'&&existsSync(stock)?stock:requireCjs('electron');
  const result=spawnSync(electron,[join(__dirname,'fixtures/personal-bot-collaboration.cjs')],{env,encoding:'utf8',timeout:45000,killSignal:'SIGKILL'});
  expect(result.status,`${result.stdout}\n${result.stderr}\n${result.error||''}`).toBe(0);
  const report=JSON.parse(result.stdout.trim().split('\n').at(-1)!);
  expect(report.failures).toEqual([]);expect(report.writes).toEqual([]);
  expect(report.defaultUpgrade).toMatchObject({spaceRetained:true,defaultAutomationRetained:true,nativeAutomationSeparate:true,metadataUnchanged:true,modelsCalled:false});
  expect(report.upgradeLayouts.map((x:any)=>x.width)).toEqual([1290,390]);
  console.info('Default assistant upgrade:',JSON.stringify(report));
},50000);
