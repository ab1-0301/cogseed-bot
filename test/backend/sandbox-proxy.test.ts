import { Socket } from 'node:net';
import * as child from '../../src/main/infra/child';
import { once } from 'node:events';
import { Agent, createServer as httpServer, request } from 'node:http';
import { createServer, connect, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, expect, it, vi } from 'vitest';
import type { LookupAddress } from 'node:dns';
import { capture } from '../../src/main/infra/child';
import { wrapOsSandbox } from '../../src/main/infra/sandbox';
import { matchesAllowedDomain, startSandboxProxy } from '../../src/main/infra/sandbox-proxy';
import { bashTool } from '../../src/main/tools/bash';
import { skillTool } from '../../src/main/tools/skill';
import { Skills } from '../../src/main/domains/skills';
import { withSandboxNetwork } from '../../src/main/infra/sandbox-network';
import { fixture, scope } from './fixtures';

const logger = { debug: () => undefined };
// The runner shares its module cache across files. Rebind proxy imports to this suite's network fixtures.
vi.hoisted(() => vi.resetModules());
const { lookup, dial } = vi.hoisted(() => ({
  lookup: vi.fn<(host: string, opts: { all: true; verbatim: boolean }) => Promise<LookupAddress[]>>(),
  dial: vi.fn<(opts: { host: string; port: number }) => ReturnType<typeof connect>>()
}));
vi.mock('node:dns/promises', async importOriginal => ({ ...await importOriginal<typeof import('node:dns/promises')>(), lookup }));
vi.mock('node:net', async importOriginal => {
  const net = await importOriginal<typeof import('node:net')>();
  return { ...net, connect: dial.mockImplementation(net.connect) };
});
afterAll(() => {
  vi.doUnmock('node:net');
  vi.doUnmock('node:dns/promises');
  vi.resetModules();
});
const authorization = (proxyUrl: string) => {
  const { username, password } = new URL(proxyUrl);
  return 'Basic ' + Buffer.from(username + ':' + password).toString('base64');
};
function status(port: number, destination: string, credential?: string, method = 'CONNECT') {
  return new Promise<number>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path: destination,
      headers: credential ? { 'Proxy-Authorization': credential } : {} }, res => { res.resume(); resolve(res.statusCode!); });
    req.on('connect', (res, socket) => { socket.destroy(); resolve(res.statusCode!); });
    req.on('error', reject);
    req.end();
  });
}

it('requires proxy credentials and denies unlisted, raw and privately resolved hosts', async () => {
  const domains = ['*.example.test', 'Public.EXAMPLE.test.', 'localhost', '127.0.0.1'];
  const proxy = await startSandboxProxy(domains, logger);
  try {
    const auth = authorization(proxy.proxyUrl);
    expect(matchesAllowedDomain('A.EXAMPLE.TEST.', domains)).toBe(true);
    expect(matchesAllowedDomain('example.test', domains)).toBe(false);
    for (const host of ['127.0.0.1', '[::1]', '0x7f000001', 'localhost', 'a.example.test.evil.test'])
      expect(matchesAllowedDomain(host, domains)).toBe(false);
    await expect(status(proxy.port, 'public.example.test:443')).resolves.toBe(407);
    await expect(status(proxy.port, 'public.example.test:443', 'Basic d3Jvbmc=')).resolves.toBe(407);
    for (const host of ['outside.test', 'localhost', '127.0.0.1', '[::1]', '0x7f000001'])
      await expect(status(proxy.port, host + ':443', auth)).resolves.toBe(403);
    try {
      for (const addresses of [
        [{ address: '127.0.0.1', family: 4 }],
        [{ address: '::1', family: 6 }],
        [{ address: '169.254.169.254', family: 4 }],
        [{ address: '8.8.8.8', family: 4 }, { address: '10.1.0.2', family: 4 }]
      ]) {
        lookup.mockResolvedValue(addresses);
        await expect(status(proxy.port, 'public.example.test:443', auth)).resolves.toBe(403);
        await expect(status(proxy.port, 'http://public.example.test/', auth, 'GET')).resolves.toBe(403);
      }
      expect(lookup).toHaveBeenCalledTimes(8);
    } finally { lookup.mockReset(); }
  } finally { await proxy.close(); }
});

it('tunnels an allowlisted host to the verified public IP without resolving it again', async () => {
  lookup.mockResolvedValue([{ address: '8.8.8.8', family: 4 }]);
  const server = createServer(socket => socket.pipe(socket));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  const open = (await vi.importActual<typeof import('node:net')>('node:net')).connect;
  dial.mockImplementation(options => {
    expect(options).toEqual({ host: '8.8.8.8', port: 443 });
    return open({ host: '127.0.0.1', port });
  });
  const proxy = await startSandboxProxy(['allowed.test'], logger);
  try {
    const socket = open({ host: '127.0.0.1', port: proxy.port });
    try {
      socket.write('CONNECT allowed.test:443 HTTP/1.1\r\nHost: allowed.test:443\r\nProxy-Authorization: ' +
        authorization(proxy.proxyUrl) + '\r\n\r\n');
      const [response] = await once(socket, 'data');
      expect(String(response)).toMatch(/^HTTP\/1.1 200/);
      socket.write('tunnel-payload');
      expect(String((await once(socket, 'data'))[0])).toBe('tunnel-payload');
      expect(dial).toHaveBeenCalledOnce();
      expect(lookup).toHaveBeenCalledExactlyOnceWith('allowed.test', { all: true, verbatim: true });
    } finally { socket.destroy(); }
  } finally { await proxy.close(); await new Promise<void>(resolve => server.close(() => resolve())); lookup.mockReset(); dial.mockReset(); }
});

it('keeps Linux local commands offline with a configured global allowlist', async () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  try {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const run = vi.fn(async (port?: number) => port);
    await expect(withSandboxNetwork(['allowed.test'], new AbortController().signal, run)).resolves.toBeUndefined();
    expect(run).toHaveBeenCalledWith();
  } finally { Object.defineProperty(process, 'platform', platform); }
});

it('requires interactive Windows approval for both local executors and rejects a requested domain fence', async () => {
  const f = await fixture(), platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const skills = new Skills(f.db, f.paths.skills, join(f.root, 'market'));
  const runner = skillTool(skills, process.execPath, join(process.cwd(), 'bin/run-skill.cjs'), () => true).find(t => t.model.name === 'run_skill')!;
  const captured = vi.spyOn(child, 'capture').mockResolvedValue({ stdout: '', stderr: '', exitCode: 0, signal: null });
  const ctx = { ...scope(f.paths.workspace), ask: vi.fn(async () => 'approved' as const) };
  const args = { skill_id: 'local', script: 'run.cjs', args: [] };
  try {
    await skills.import('local', [{ path: 'SKILL.md', content: '---\nname: Local\n---\n' }, { path: 'scripts/run.cjs', content: 'module.exports=()=>1' }]);
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const command = { command: 'Get-Location' };
    await bashTool.run(command, ctx);
    expect(captured.mock.calls[0]?.[0]).toMatch(/powershell\.exe$/i);
    await runner.run(args, ctx);
    expect(ctx.ask.mock.calls).toEqual([
      [expect.objectContaining({ kind: 'bash', interactive: true }), ctx.signal, 'ask'],
      [expect.objectContaining({ kind: 'action', interactive: true }), ctx.signal, 'ask']
    ]);
    for (const run of [(scope: typeof ctx) => bashTool.run(command, scope), (scope: typeof ctx) => runner.run(args, scope)]) {
      await expect(run({ ...ctx, allowedDomains: ['allowed.test'] })).rejects.toMatchObject({ code: 'E_SANDBOX_NETWORK_UNAVAILABLE' });
    }
    await expect(bashTool.run(command, { ...ctx, ask: async () => 'policy' })).rejects.toMatchObject({ code: 'E_APPROVAL_DENIED' });
    expect(captured).toHaveBeenCalledTimes(2);
  } finally { Object.defineProperty(process, 'platform', platform); captured.mockRestore(); await f.close(); }
});

it('releases an in-flight CONNECT handshake when the client closes before upstream connects', async () => {
  const open = (await vi.importActual<typeof import('node:net')>('node:net')).connect;
  const upstream = new Socket();
  lookup.mockResolvedValue([{ address: '8.8.8.8', family: 4 }]);
  dial.mockReturnValueOnce(upstream);
  const proxy = await startSandboxProxy(['allowed.test'], logger), downstream = open(proxy.port, '127.0.0.1');
  try {
    downstream.write('CONNECT allowed.test:443 HTTP/1.1\r\nProxy-Authorization: ' + authorization(proxy.proxyUrl) + '\r\n\r\n');
    await vi.waitFor(() => expect(upstream.listenerCount('connect')).toBe(1));
    const closed = new Promise<void>(done => upstream.once('close', () => done()));
    downstream.destroy();
    await closed;
    expect(upstream.listenerCount('connect')).toBe(0);
    expect(upstream.destroyed).toBe(true);
  } finally { downstream.destroy(); upstream.destroy(); await proxy.close(); lookup.mockReset(); }
});

it.runIf(process.platform === 'darwin')('permits only the proxy port in real Seatbelt and forwards its environment to shell and skill children', async () => {
  const f = await fixture(), workspace = f.paths.workspace, proxy = await startSandboxProxy(['allowed.test'], logger);
  const other = createServer(socket => socket.end('direct'));
  other.listen(0, '127.0.0.1');
  await once(other, 'listening');
  const directPort = String((other.address() as AddressInfo).port);
  const signal = AbortSignal.timeout(7000);
  try {
    const wrapped = await wrapOsSandbox('/usr/bin/nc', ['-v', '-G', '1', '-z', '127.0.0.1', String(proxy.port)],
      { cwd: workspace, writeRoots: [workspace], proxyPort: proxy.port });
    await expect(capture(wrapped.cmd, wrapped.args, wrapped.cwd, signal)).resolves.toMatchObject({ exitCode: 0 });
    await expect(capture(wrapped.cmd, [...wrapped.args.slice(0, -1), directPort], wrapped.cwd, signal))
      .rejects.toMatchObject({ code: 'E_PROCESS_EXIT', details: { stderr: expect.stringMatching(/not permitted|denied/i) } });
    const offline = await wrapOsSandbox('/usr/bin/nc', ['-G', '1', '-z', '127.0.0.1', String(proxy.port)], { cwd: workspace, writeRoots: [workspace] });
    await expect(capture(offline.cmd, offline.args, offline.cwd, signal)).rejects.toMatchObject({ code: 'E_PROCESS_EXIT' });
    f.settings.set('sandbox.allowedDomains', ['ALLOWED.test']);
    const ctx = { ...scope(workspace, signal), allowedDomains: f.settings.allowedDomains };
    const script = 'const u = new URL(process.env.HTTPS_PROXY); process.stdout.write(Boolean(u.password && u.hostname === "127.0.0.1" && process.env.NO_PROXY === "") ? "proxy-ready" : "missing")';
    await expect(bashTool.run({ command: '/usr/bin/curl -fsS --max-time 3 -o /dev/null -w "%{http_code}" http://outside.test/' }, ctx))
      .resolves.toMatchObject({ stdout: '403' });
    const skills = new Skills(f.db, f.paths.skills, join(f.root, 'market'));
    await skills.import('network-test', [{ path: 'SKILL.md', content: '---\nname: Network test\n---\n' },
      { path: 'scripts/run.cjs', content: `module.exports = () => { ${script} }` }]);
    const tool = skillTool(skills, 'node', join(process.cwd(), 'bin/run-skill.cjs'), () => true).find(t => t.model.name === 'run_skill')!;
    await expect(tool.run({ skill_id: 'network-test', script: 'run.cjs', args: [] }, { ...ctx, ask: async () => 'approved' }))
      .resolves.toMatchObject({ stdout: 'proxy-ready' });
  } finally { await proxy.close(); await new Promise<void>(resolve => other.close(() => resolve())); await f.close(); }
});

it('cancels a forwarded request on downstream close and tolerates a delayed admission failure', async () => {
  const open = (await vi.importActual<typeof import('node:net')>('node:net')).connect;
  const server = httpServer();
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  const proxy = await startSandboxProxy(['allowed.test'], logger);
  const original = Agent.prototype.createConnection;
  const route = vi.spyOn(Agent.prototype, 'createConnection').mockImplementation(function (this: Agent, options, callback) {
    return options.host === 'allowed.test' ? open(port, '127.0.0.1') : original.call(this, options, callback);
  });
  const client = () => {
    const req = request({ host: '127.0.0.1', port: proxy.port, path: 'http://allowed.test/', headers: { 'Proxy-Authorization': authorization(proxy.proxyUrl) } });
    req.on('error', () => req.destroy()); req.end(); return req;
  };
  try {
    lookup.mockResolvedValue([{ address: '8.8.8.8', family: 4 }]);
    const incoming = once(server, 'request');
    const req = client();
    const [upstream] = await incoming;
    const closed = once(upstream.socket, 'close');
    req.destroy();
    await closed;
    let reject!: (err: Error) => void;
    lookup.mockImplementationOnce(() => new Promise((_, no) => { reject = no; }));
    const delayed = client();
    await vi.waitFor(() => expect(reject).toBeTypeOf('function'));
    delayed.destroy(); reject(new Error('DNS unavailable'));
    expect(await status(proxy.port, 'http://outside.test/', authorization(proxy.proxyUrl), 'GET')).toBe(403);
  } finally { route.mockRestore(); await proxy.close(); await new Promise<void>(resolve => server.close(() => resolve())); lookup.mockReset(); }
});
