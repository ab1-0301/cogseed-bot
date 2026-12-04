import {it,expect} from 'vitest';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {existsSync} from 'node:fs';
import {dirname,join} from 'node:path';
const requireCjs=createRequire(import.meta.url);
it('production composer uses automatic learning with draft receipts and host form ownership',()=>{
 const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
 const stock=join(dirname(requireCjs.resolve('electron/package.json')),'dist/Electron.app/Contents/MacOS/Electron');
 const electron=process.platform==='darwin'&&existsSync(stock)?stock:requireCjs('electron');
 const result=spawnSync(electron,[join(__dirname,'fixtures/task-learning-boundary-page.cjs')],{cwd:'/Users/sudai/cogseed-bot',env,encoding:'utf8',timeout:40000,killSignal:'SIGKILL'});
 expect(result.status,`${result.stdout}\n${result.stderr}\n${result.error||result.signal||''}`).toBe(0);
 expect(JSON.parse(result.stdout.trim().split('\n').pop()!)).toMatchObject({failures:[],permissionWrites:[],widths:[1290,390]});
},45000);
