import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import type { AppContainer } from '../../src/main/app/container';
import { rendererOrigins } from '../../src/main/app/security';
import { AppWindow } from '../../src/main/app/window';
import { Library } from '../../src/main/domains/library';
import { Skills } from '../../src/main/domains/skills';
import { openIndexDb } from '../../src/main/infra/db';
import { EventBus } from '../../src/main/infra/events';
import { registerRouter } from '../../src/main/ipc/router';
import { RunStore } from '../../src/main/runtime/run-store';
import { PermissionPolicy } from '../../src/main/orchestration/permission-policy';
import { fixture } from './fixtures';

const electron = vi.hoisted(() => ({
  app: { getAppPath:vi.fn(), getVersion:()=>'2', isPackaged:false },
  ipcMain: { handle:vi.fn(),on:vi.fn(),off:vi.fn(),removeHandler:vi.fn() },
  shell: { showItemInFolder:vi.fn() },
  session: { defaultSession: { webRequest:{onHeadersReceived:vi.fn()}, setPermissionRequestHandler:vi.fn(),setPermissionCheckHandler:vi.fn() } }
}));
vi.mock('electron', () => electron);

it('routes typed requests through the real domains and restricts stream cancellation to its owning main frame', async () => {
  const f = await fixture(), index = openIndexDb(f.paths.indexDb), dashboard = new EventBus<number>();
  const library = new Library(index, f.paths.contexts, { available:async()=>false, vectors:async()=>[],dispose:()=>undefined });
  const skills = new Skills(f.db, f.paths.skills, join(f.root,'market'));
  const streamId = randomUUID(), origins = rendererOrigins(f.root,false);
  const sender = Object.assign(new EventEmitter(), {mainFrame:{},getURL:vi.fn(()=>origins.files[0]!),isDestroyed:()=>false,send:vi.fn()});
  const event = {sender,senderFrame:sender.mainFrame}, respond = vi.fn(), refreshTray = vi.fn();
  const updater = { check:vi.fn(async()=>undefined),status:()=>({state:'idle'}),reveal:async (reveal:(file:string)=>void)=>reveal('/fixture/installer') };
  const container = { window:{contents:sender,origins}, refreshTray, user:{
    uid:'user',settings:f.settings,knowledge:f.knowledge,bots:f.bots,library, skills,approvals:{respond},
    policy:new PermissionPolicy(f.db),threads:f.threads,spaces:f.spaces,updater, turns:{dashboard}
  } } as unknown as AppContainer;
  electron.app.getAppPath.mockReturnValue(f.root);
  const dispose = registerRouter(container);
  const handle = (name:string) => electron.ipcMain.handle.mock.calls.find(([id])=>id===name)![1];
  const invoke = (channel:string,payload:unknown = {}) => handle('cogseed.invoke')(event,{channel,payload});
  try {
    await mkdir(join(f.root,'src/main/domain'),{recursive:true}); await mkdir(join(f.root,'dist/main'),{recursive:true});
    const source = join(f.root,'src/main/domain/new.ts'), built = join(f.root,'dist/main/index.js');
    await writeFile(source,''); await writeFile(built,''); await utimes(built,200,200); await utimes(source,300,300);
    expect(await invoke('system.env')).toMatchObject({value:{mainSourceStale:true}});
    await utimes(built,400,400); expect(await invoke('system.env')).toMatchObject({value:{mainSourceStale:false}});
    for (const field of ['name','email','avatar']) f.settings.write('user.'+field,field);
    expect(await invoke('user.init')).toEqual({ok:true,value:{user_id:'user',name:'name',email:'email',avatar:'avatar'}});
    expect(await invoke('config.setUiLanguage',{uiLanguage:'ja'})).toMatchObject({ok:true}); expect(refreshTray).toHaveBeenCalledOnce();
    const id = 'topic', item = {id,kind:'fact',title:'Topic',body:'One'};
    await invoke('knowledge.upsert',item); await invoke('knowledge.upsert',{...item,body:'Two'});
    expect(await invoke('knowledge.rollback',{id,revision:1})).toMatchObject({ok:true,value:{item:{body:'One'}}});
    const space = (await f.spaces.create({name:'Private'})).space_id;
    expect(await invoke('settings.set',{key:'sandbox.allowedDomains',value:['Registry.Example']})).toMatchObject({ok:true});
    expect(await invoke('settings.get',{key:'sandbox.allowedDomains'})).toMatchObject({value:{value:['registry.example']}});
    expect(await invoke('permissions.rules.upsert',{scope:'session',scopeId:'inaccessible',tool:'bash',pattern:'*',effect:'deny'}))
      .toMatchObject({ok:false,error:{code:'E_NOT_FOUND'}});
    expect(await invoke('permissions.rules.upsert',{id:'permission-rule',scope:'space',scopeId:space,tool:'bash',pattern:'*',effect:'deny'}))
      .toMatchObject({ok:true,value:{rule:{id:'permission-rule'}}});
    expect(await invoke('permissions.rules.list',{scope:'space',scopeId:space})).toMatchObject({value:{rules:[{effect:'deny'}]}});
    expect(await invoke('permissions.rules.delete',{id:'permission-rule'})).toMatchObject({ok:true});
    const store = new RunStore(f.db);
    store.reserve('r',f.threads.create('personal-assistant',space,'Candidate'),'personal-assistant');
    const candidate = await f.knowledge.capture('rule','Use   metric','r',space);
    await f.knowledge.resolve(candidate.id,'reject');
    expect(await f.knowledge.capture('rule','USE METRIC','r',space)).toEqual({id:candidate.id,status:'rejected'});
    expect(await invoke('knowledge.candidates.list',{spaceId:space,status:'rejected',limit:1,offset:0}))
      .toMatchObject({value:{candidates:[{id:candidate.id}]}});
    expect(await invoke('knowledge.candidates.list',{spaceId:null})).toEqual({ok:true,value:{candidates:[]}});
    await skills.save({id:'local',name:'Local',content:'---\nname: Local\n---\nNotes'});
    expect(await invoke('skills.readFile',{id:'local',path:'SKILL.md'})).toMatchObject({value:{content:expect.stringContaining('Notes')}});
    await writeFile(join(f.paths.contexts,'doc.txt'),'abcdefgh');
    expect(await invoke('library.read',{idOrPath:'doc.txt',offset:2,limit:3})).toMatchObject({value:{text:'cde',total:8}});
    expect(await invoke('library.import')).toMatchObject({ok:false,error:{code:'E_IPC_CHANNEL'}});
    expect(await invoke('knowledge.candidates.list',{limit:-1})).toMatchObject({ok:false,error:{code:'E_IPC_REQUEST'}});
    for (const input of [{decision:'allow_always'},{allow:true,always:true}]) {
      expect(await invoke('bash.permission_response',{request_id:'permission',...input})).toMatchObject({ok:true});
      expect(respond).toHaveBeenLastCalledWith('permission','bash','allow_always');
    }
    for (const [input, decision] of [[{ approved: false }, 'deny'], [{ approved: true }, 'allow_once'], [{ decision: 'allow_always' }, 'allow_always']] as const) {
      expect(await invoke('actionApproval.respond', { request_id: 'action', ...input })).toMatchObject({ ok: true });
      expect(respond).toHaveBeenLastCalledWith('action', 'action', decision, undefined);
    }
    expect(await invoke('actionApproval.respond', { request_id: 'action', approved: false, decision: 'allow_always' }))
      .toMatchObject({ ok: false, error: { code: 'E_IPC_REQUEST' } });
    await invoke('updates.check',{manual:true}); expect(updater.check).toHaveBeenCalledWith(true);
    await invoke('updates.open'); expect(electron.shell.showItemInFolder).toHaveBeenCalledWith('/fixture/installer');
    const stream = handle('cogseed.stream')(event,{requestId:streamId,channel:'cogseed.dashboard.watch',payload:{}});
    const cancel = electron.ipcMain.on.mock.calls.find(([id])=>id==='cogseed.streamCancel')![1];
    cancel({...event,senderFrame:{}},streamId); cancel({...event,sender:{...sender}},streamId);
    sender.getURL.mockReturnValue('chat-app://fixture.app/index.html'); cancel(event,streamId); sender.getURL.mockReturnValue(origins.files[0]!);
    dashboard.emit(1); await nextTurn();
    expect(sender.send).toHaveBeenCalledWith('stream:'+streamId,{type:'change',revision:1});
    cancel(event,streamId); expect(await stream).toMatchObject({ok:true});
  } finally { await dispose(); await library.dispose(); index.close(); await f.close(); electron.ipcMain.handle.mockClear(); electron.ipcMain.on.mockClear(); }
});

it('preserves protocol response headers and limits development CSP exceptions to the configured renderer', async () => {
  const f = await fixture(), origins = rendererOrigins(f.root,true,'http://localhost:5173');
  const win = new AppWindow(f.root,origins,f.settings,()=>false), request = electron.session.defaultSession.webRequest.onHeadersReceived;
  try {
    win.permissions();
    const headers = (url:string,resourceType = 'mainFrame') => {
      const done = vi.fn(); request.mock.lastCall![0]({url,resourceType,responseHeaders:{'content-security-policy':["sandbox"],etag:['original']}},done);
      return done.mock.lastCall![0];
    };
    for (const url of ['chat-app://fixture.app/index.html','kb-file://fixture/file','chat-media://fixture/file','https://example.test/'])
      expect(headers(url)).toEqual({});
    expect(headers('http://localhost:5173/script.js','script')).toEqual({});
    const policy = (url:string) => headers(url).responseHeaders['Content-Security-Policy'][0];
    expect(policy(origins.files[0]!)).not.toMatch(/unsafe-inline|ws:/);
    expect(policy(origins.dev!.href)).toMatch(/unsafe-inline/);
    expect(policy(origins.dev!.href)).toContain('ws:');
    win.dispose(); expect(request).toHaveBeenLastCalledWith(null);
  } finally { await f.close(); }
});
