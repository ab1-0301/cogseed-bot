import { writeFile } from 'node:fs/promises';
import { join, delimiter } from 'node:path';
import { expect, it, vi } from 'vitest';
import { Connectors } from '../../src/main/domains/connectors';
import { AuthStore } from '../../src/main/llm/auth-store';
import { OAuthManager, redirectUri } from '../../src/main/llm/oauth';
import { fixture, fixtureVault } from './fixtures';

const signal = new AbortController().signal;
it('reconnects a closed stdio server, serializes disable/enable, and isolates a broken connector during discovery', async () => {
  const f = await fixture(), vault = await fixtureVault(f.paths.local), oauth = new OAuthManager(fetch);
  const script = join(f.root,'server.cjs');
  const node = process.env.ELECTRON_RUN_AS_NODE ? 'node' : process.execPath;
  const connectors = new Connectors(f.db,vault,oauth,fetch,node);
  vi.stubEnv('HOST_SECRET_FOR_TEST','host-only');
  try {
    await writeFile(script,`
      const send = (id,result) => process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\\n');
      require('node:readline').createInterface({input:process.stdin}).on('line', line => {
        const r = JSON.parse(line);
        if (r.method === 'initialize') send(r.id,{protocolVersion:r.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}});
        if (r.method === 'tools/list') send(r.id,{tools:[{name:'identify',inputSchema:{type:'object'}}]});
        if (r.method === 'tools/call') {
          send(r.id,{content:[{type:'text',text:JSON.stringify({pid:process.pid,path:process.env.PATH,secret:!!process.env.HOST_SECRET_FOR_TEST})}]});
          if (r.params.arguments.close) process.stdout.end(()=>process.exit(0));
        }
      });`);
    const good = await connectors.add({display_name:'Fixture',transport:{kind:'stdio',command:'node',args:[script]}});
    const identify = async (close=false) => {
      const value = await connectors.call(good.id,'identify',{close},signal);
      return JSON.parse((value.content as {text:string}[])[0]!.text) as {pid:number;path:string;secret:boolean};
    };
    const first = await identify(true);
    expect(first.secret).toBe(false);
    expect(first.path.split(delimiter)).toContain(join(process.env.USERPROFILE ?? process.env.HOME!,'.bun','bin'));
    await vi.waitFor(()=>expect(connectors.list()[0]?.status.kind).toBe('disconnected'));
    const [a,b] = await Promise.all([identify(),identify()]);
    expect(a.pid).toBe(b.pid); expect(a.pid).not.toBe(first.pid);
    await Promise.all([connectors.enable(good.id,false),connectors.enable(good.id,true)]);
    expect((await identify()).pid).not.toBe(a.pid);
    await connectors.add({display_name:'Broken',transport:{kind:'stdio',command:'node',args:[join(f.root,'missing.cjs')]}});
    expect((await connectors.tools(signal)).map(t=>[t.connector_name,t.name])).toEqual([['Fixture','identify']]);
    await connectors.enable(good.id,false);
    await expect(identify()).rejects.toMatchObject({code:'E_MCP_DISABLED'});
  } finally { vi.unstubAllEnvs(); await connectors.dispose(); oauth.dispose(); vault.dispose(); await f.close(); }
});

it('keeps Ollama authorization deleted after restart and retains refreshable expired access grants', async () => {
  const f = await fixture(), vault = await fixtureVault(f.paths.local);
  const oauth = new OAuthManager(async () => Response.json({access_token:'access',refresh_token:'refresh',expires_in:'30'}));
  const open = () => new AuthStore(f.db,vault,oauth,new Map());
  try {
    const auth = open(), ollama = auth.provider('ollama');
    await auth.save(ollama);
    expect(auth.listModelAuthorizations().map(a=>a.providerId)).toContain('ollama');
    auth.remove('ollama');
    expect(open().listModelAuthorizations().map(a=>a.providerId)).not.toContain('ollama');
    const url = new URL(await auth.startOAuth('openai',{clientId:'fixture',authorizationUrl:'https://8.8.8.8/authorize',tokenUrl:'https://8.8.8.8/token'}));
    await oauth.complete(redirectUri+'?code=fixture&state='+url.searchParams.get('state'));
    f.db.prepare("UPDATE model_keys SET expires=1 WHERE provider_id='openai'").run();
    expect(open().listModelAuthorizations()).toEqual([expect.objectContaining({providerId:'openai',oauthExpired:false})]);
  } finally { oauth.dispose(); vault.dispose(); await f.close(); }
});
