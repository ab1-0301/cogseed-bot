import { mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { z } from 'zod/v4';
import { Artifacts } from '../../src/main/domains/artifacts';
import { TaskEvidence } from '../../src/main/domains/task-evidence';
import { ApprovalBroker } from '../../src/main/orchestration/approval-broker';
import { PermissionPolicy } from '../../src/main/orchestration/permission-policy';
import { RunStore } from '../../src/main/runtime/run-store';
import { bashTool } from '../../src/main/tools/bash';
import { fileTools } from '../../src/main/tools/fs';
import { tool, ToolRegistry } from '../../src/main/tools/registry';
import { webTool } from '../../src/main/tools/web';
import { fixture, scope } from './fixtures';

it('allows only scoped reads through canonical grants and applies protected paths during recursion', async () => {
  const f = await fixture(), data = join(f.root,'data'), root = f.paths.contexts, nested = join(root,'notes','raw');
  const doc = join(nested,'A1.HTML'), db = join(nested,'state.db-wal'), closed = join(root,'closed');
  try {
    await mkdir(nested,{recursive:true}); await mkdir(closed);
    await writeFile(doc,'<p>needle</p>'); await writeFile(db,'needle'); await writeFile(join(closed,'note.txt'),'needle');
    const attachment = join(f.paths.attachments,'attached.txt'); await writeFile(attachment,'attachment');
    const alias = join(f.root,'alias');
    if (process.platform !== 'win32') await symlink(root,alias);
    const ctx = {...scope(f.paths.workspace), readRoots:[process.platform === 'win32' ? root : alias], attachmentFiles:[attachment], protectedRoots:[data,closed]};
    const tools = new ToolRegistry(fileTools());
    const run = async (name:string, args:unknown) => JSON.parse((await tools.execute(name,args,ctx)).text);
    expect(await run('read_file',{path:doc})).toMatchObject({text:expect.stringContaining('<p>needle</p>')});
    expect(await run('read_file',{path:attachment})).toMatchObject({text:expect.stringContaining('attachment')});
    const paths = [{path:await realpath(doc)}];
    expect(await run('glob_files',{path:root,pattern:'**/A?.HTML'})).toMatchObject(paths);
    expect(await run('list_files',{path:root,recursive:true,glob:'*.HTML'})).toMatchObject(paths);
    expect(await run('grep_files',{path:root,query:'needle'})).toEqual({matches:[],truncated:false});
    const searchable = await tools.execute('grep_files',{path:root,query:'needle'},{...ctx, protectedRoots:[closed]});
    expect(JSON.parse(searchable.text)).toMatchObject({matches:paths,truncated:false});
    expect(await run('grep_files',{path:root,query:'[',regex:true})).toMatchObject({code:'E_INVALID_REGEX'});
    for (const name of ['write_file','delete_file']) expect(await run(name,{path:doc,...(name==='write_file'?{content:'changed'}:{})})).toMatchObject({code:'E_PATH_DENIED'});
    expect(await run('read_file',{path:db})).toMatchObject({code:'E_PATH_DENIED'});
  } finally { await f.close(); }
});

it('keeps whole UTF-8 codepoints, preserves non-Error throws, and honors a tool-specific outer deadline', async () => {
  const fixtureTool = tool({name:'fixture',description:'test',input:z.strictObject({action:z.string()}),risk:'safe',readOnly:true,
    timeoutMs:300_000,execute:async({action})=>{
      if (action==='wait') return new Promise<string>(()=>undefined);
      if (action==='throw') throw 'fixture-error';
      return '数据'.repeat(200);
    }});
  const registry = new ToolRegistry([fixtureTool],120_000,100), ctx=scope(process.cwd());
  expect((await registry.execute('fixture',{action:'text'},ctx)).text).not.toContain('\uFFFD');
  expect(JSON.parse((await registry.execute('fixture',{action:'throw'},ctx)).text)).toMatchObject({code:'E_TOOL',message:'fixture-error'});
  vi.useFakeTimers();
  try {
    let done = false;
    const pending = registry.execute('fixture',{action:'wait'},ctx).then(r=>{done=true;return r;});
    await vi.advanceTimersByTimeAsync(120_001); expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(179_999); expect(JSON.parse((await pending).text).code).toBe('E_RUNTIME_TOOL_TIMEOUT');
  } finally { vi.useRealTimers(); }
});

it('limits web response bytes, cancels the reader, and forwards the caller signal and HTTP errors', async () => {
  const ctx = scope(process.cwd()), cancel = vi.fn();
  const stream = new ReadableStream<Uint8Array>({pull(controller){controller.enqueue(Buffer.from('<script>ignore</script><p>Visible</p>'.repeat(200)));},cancel});
  const http:typeof fetch = async (_url, init)=>{
    expect(init?.signal).toBe(ctx.signal); return new Response(stream,{headers:{'content-type':'text/html'}});
  };
  const input={url:'https://8.8.8.8/fixture',maxChars:1000};
  const value=await webTool(http).run(input,ctx);
  expect(String(value)).toContain('Visible'); expect(String(value)).not.toMatch(/ignore|<script>/);
  expect(String(value).length).toBeLessThanOrEqual(1000); expect(cancel).toHaveBeenCalledOnce();
  await expect(webTool(async()=>new Response('missing',{status:404})).run(input,ctx)).rejects.toMatchObject({code:'E_WEB_FETCH'});
});

it.runIf(process.platform==='darwin')('resolves relative shell cwd inside the workspace and remembers only the exact approved command', async () => {
  const f=await fixture(), requests:string[]=[];
  const broker=new ApprovalBroker(new PermissionPolicy(f.db), ()=>undefined,(_scope,id)=>requests.push(id));
  try {
    const ctx=scope(f.paths.workspace); await mkdir(join(ctx.workspace,'nested'));
    expect(await bashTool.run({command:'pwd',cwd:'nested'},ctx)).toMatchObject({stdout:await realpath(join(ctx.workspace,'nested'))+'\n'});
    const owner={runId:'r',cid:'c',botId:'b',botName:'B'}, req={kind:'bash' as const,command:'rm foo',cwd:ctx.workspace,reason:'destructive'};
    const first=broker.request(owner,req,ctx.signal); await vi.waitFor(() => expect(requests).toHaveLength(1)); broker.respond(requests[0]!,'bash','allow_always'); await first;
    await broker.request(owner,req,ctx.signal); expect(requests).toHaveLength(1);
    const second=broker.request(owner,{...req,command:'rm bar'},ctx.signal); await vi.waitFor(() => expect(requests).toHaveLength(2));
    broker.respond(requests[1]!,'bash','deny'); await expect(second).rejects.toMatchObject({code:'E_APPROVAL_DENIED'});
  } finally { broker.dispose(); await f.close(); }
});

it('records valid evidence per entry and publishes an artifact only after its archive completes', async () => {
  const f=await fixture(), run='task', cid=f.threads.create('personal-assistant',null,'Evidence'), at=new Date().toISOString();
  const store=new RunStore(f.db); store.reserve(run,cid,'personal-assistant');
  const evidence=new TaskEvidence(f.db), html=[{path:'index.html',content:'<p>Ready</p>'}];
  let failed=true;
  const artifacts=new Artifacts(f.db,f.paths.artifacts,async p=>p,async dir=>{
    expect(f.db.prepare('SELECT id FROM artifacts').all()).toEqual([]);
    expect(await readFile(join(dir,'index.html'),'utf8')).toBe(html[0]!.content);
    if(failed) throw new Error('archive failed');
  });
  try {
    await evidence.connector(run,{structuredContent:{evidence:{
      pages:[{url:'https://example.test/',at},{url:'wrong',at},null],
      snapshots:[{kind:'snapshot',at},{kind:'screenshot',at,path:'../elsewhere'},{}]
    }}},f.paths.workspace);
    const signal=new AbortController().signal;
    await expect(artifacts.create(cid,run,html,signal)).rejects.toThrow('archive failed');
    failed=false; await artifacts.create(cid,run,html,signal);
    const result=await evidence.get(run);
    expect(result.pages).toEqual([{url:'https://example.test/',at}]); expect(result.snapshots).toEqual([{kind:'snapshot',at}]);
    expect(result.publishes.map(p=>p.status)).toEqual(['failed','added']);
  } finally { await f.close(); }
});
