import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { expect, it } from 'vitest';

it.runIf(process.platform !== 'linux' || !!process.env.DISPLAY)('steers a utility-process turn without affecting concurrent work and admits/cancels authenticated peer HTTP work', async () => {
  const root = await mkdtemp(join(tmpdir(),'cogseed-worker-')), workspace = join(root,'work');
  const options = { bundle:true,platform:'node' as const,format:'cjs' as const,target:'node22',
    external:['electron','undici','@earendil-works/pi-ai','@earendil-works/pi-ai/*'] };
  try {
    await mkdir(workspace);
    await symlink(resolve('node_modules'),join(root,'node_modules'),process.platform === 'win32' ? 'junction' : 'dir');
    await Promise.all([
      build({...options,entryPoints:['src/main/workers/peer-bridge.ts'],outfile:join(root,'bridge.cjs')}),
      build({...options,stdin:{resolveDir:process.cwd(),contents:
        "export {KernelHost} from './src/main/runtime/kernel-host'; export {ToolRegistry,tool} from './src/main/tools/registry'; export {z} from 'zod/v4';"},
        outfile:join(root,'host.cjs')}),
      build({...options,stdin:{resolveDir:process.cwd(),contents:`
        import './src/main/workers/kernel-worker.ts';
        const transport = globalThis.fetch;
        const checks = [];
        process.parentPort.on('message', ({ports}) => {
          if (!ports.length) {
            require('node:fs').writeFileSync(require('node:path').join(__dirname,'transport.json'), JSON.stringify(checks));
            return;
          }
          checks.push(globalThis.fetch === transport);
          ports[0].once('close', () => checks.push(globalThis.fetch === transport));
        });`},outfile:join(root,'kernel.cjs')})
    ]);
    const env = {...process.env}; delete env.ELECTRON_RUN_AS_NODE;
    const electron: string = createRequire(import.meta.url)('electron');
    await promisify(execFile)(electron,[resolve('test/backend/fixtures/utility-host.cjs'),'--user-data-dir='+join(root,'profile'),root,workspace],
      {env,timeout:20_000});
    const result = JSON.parse(await readFile(join(root,'observed.json'),'utf8'));
    expect(result).toMatchObject({fast:'before step one finished',after:'revised finished',peer:[401,403,409,200,422],cancelId:'peer-identifier',
      steering:[{type:'turn.steered',id:'initial',content:'before step one'},{type:'turn.steered',id:'direction',content:'revised'}]});
    expect(result.fastRequests).toEqual([['fast','before step one']]);
    expect(result.output).toEqual([['slow', {type:'tool.output',id:'gate',name:'gate',stream:'stdout',text:'waiting'}]]);
    expect(result.modelCalls).toEqual([['slow','reply'],['fast','reply'],['slow','reply']]);
    expect(JSON.parse(await readFile(join(root,'transport.json'),'utf8'))).toEqual([true,true,true,true]);
  } finally { await rm(root,{recursive:true,force:true}); }
},25_000);
