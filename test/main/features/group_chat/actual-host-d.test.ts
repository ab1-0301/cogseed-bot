/** D source-bound actual HOST proof. Parent owns ONLY disk control, scripted
 * OpenAI wire responses and loopback peers. All application state is produced
 * by a fresh OS child loading production modules with bootstrap's tsx loaders.
 * Killing a child discards global bus registries, SDK generators/caches/loading,
 * account scope and Hub waiters; no vi.resetModules or manual symbol deletion. */
import { it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
const REPO = '/Users/sudai/cogseed-bot';
const evidence = process.env.COGSEED_D_RECEIPTS;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
async function until<T>(read: () => T | Promise<T>, accept: (value: T) => boolean, label: string, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  let last: T;
  do { last = await read(); if (accept(last)) return last; await new Promise(r => setTimeout(r, 15)); } while (Date.now() < end);
  throw new Error(label + ' timed out; last=' + JSON.stringify(last));
}
async function freePort() {
  const s = net.createServer(); await new Promise<void>(r => s.listen(0, '127.0.0.1', r));
  const n = (s.address() as net.AddressInfo).port; await new Promise<void>(r => s.close(() => r())); return n;
}
function read(file: string) { return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null; }
function makeFixture(name: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'd-actual-host-'));
  const receipt = evidence ? path.join(evidence, name) : null;
  if (receipt) fs.mkdirSync(receipt, { recursive: true });
  const hosts: any[] = []; const extraCleanup: Array<() => Promise<void>> = []; const requests: any[] = []; const providers: any[] = [];
  let seq = 0, endpoint = '', server: http.Server;
  let scenario = 'partial'; const peerServers: http.Server[] = []; const peers: Record<string, string> = {};
  async function startServer() {
    server = http.createServer((req, res) => {
      let text = ''; req.on('data', data => text += data); req.on('end', () => {
        try {
          const body = JSON.parse(text || '{}');
          if (req.url?.startsWith('/v1/')) {
            providers.push(body);
            const commander = body.tools?.some((t: any) => t.function?.name === 'dispatch_to');
            const prior = body.messages?.filter((m: any) => m.role === 'assistant' && m.tool_calls?.length).length || 0;
            const isFinalOwner = JSON.stringify(body.messages).includes('D final delivery');
            let calls: any[] | undefined;
            if (commander && !prior) calls = ['owner', 'first', 'second'].map(id => ({ id: 'd-' + id + '-call', type: 'function',
              function: { name: 'dispatch_to', arguments: JSON.stringify({ to: id, message: 'D ' + id + ' original work', kstar: 'skip', access_mode: 'read' }) } }));
            else if (commander) calls = [{ id: 'd-owner-final', type: 'function', function: { name: 'hand_off_to',
              arguments: JSON.stringify({ to: 'owner', message: 'D final delivery', kstar: 'skip', access_mode: 'read' }) } }];
            const content = commander ? null : isFinalOwner ? 'D native owner final' : 'D native sibling done';
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            const delta = calls ? { role: 'assistant', tool_calls: calls.map((c, index) => ({ index, ...c })) } : { role: 'assistant', content };
            res.write('data: ' + JSON.stringify({ id: 'd-response-' + providers.length, object: 'chat.completion.chunk', model: 'd-script',
              choices: [{ index: 0, delta, finish_reason: null }] }) + '\n\n');
            res.write('data: ' + JSON.stringify({ id: 'd-response-' + providers.length, object: 'chat.completion.chunk', model: 'd-script',
              choices: [{ index: 0, delta: {}, finish_reason: calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }) + '\n\n');
            res.end('data: [DONE]\n\n'); return;
          }
          requests.push(body.envelope); res.end(JSON.stringify({ ok: true }));
        } catch (error) { res.statusCode = 500; res.end(String(error)); }
      });
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    for (const id of ['first', 'second']) {
      const peer = http.createServer((req, res) => {
        if (req.method === 'GET') { res.end(JSON.stringify({ ok: true, manifest: read(path.join(root, 'd-peer-' + id + '.json')) })); return; }
        let text = ''; req.on('data', d => text += d); req.on('end', () => { requests.push(JSON.parse(text).envelope); res.end(JSON.stringify({ ok: true })); });
      });
      await new Promise<void>(r => peer.listen(0, '127.0.0.1', r)); peerServers.push(peer);
      peers[id] = 'http://127.0.0.1:' + (peer.address() as net.AddressInfo).port;
    }
    return 'http://127.0.0.1:' + (server.address() as net.AddressInfo).port;
  }
  async function host(mode: string, url: string) {
    const dir = path.join(root, 'control-' + (++seq)); fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify({ uid: 'd-fixture-user', cid: 'd-personal-conversation', port: await freePort(), provider: url, peers, scenario }));
    const runtime = process.env.COGSEED_TEST_NODE || process.execPath;
    const child = spawn(runtime, ['--import', 'tsx', path.join(REPO, 'test/main/features/group_chat/fixtures/actual-host-d.cjs'), root, dir, mode], {
      cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NODE_ENV: 'test', ELECTRON_RUN_AS_NODE: '1', COGSEED_WORKSPACE_ROOT: root,
        COGSEED_VARIANT_BASE_DIR: root, CORE_AGENT_AUTH_DIR: path.join(root, 'pre-auth'),
        OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' },
    });
    let out = '', err = '', exit: number | null | undefined; let signal: string | null | undefined;
    child.stdout.on('data', data => out += data); child.stderr.on('data', data => err += data);
    const completed = new Promise<void>(resolve => child.on('close', (code, sig) => { exit = code; signal = sig; resolve(); }));
    let command = 0;
    const h = { child, dir, completed, check() { const fatal = read(path.join(dir, 'fatal.json')); if (fatal || exit !== undefined && exit !== 0) throw new Error('HOST failed: ' + JSON.stringify(fatal) + '\n' + out + '\n' + err); },
      async command(value: any) { h.check(); const n = ++command; fs.writeFileSync(path.join(dir, 'command-' + n + '.json'), JSON.stringify(value));
        const result = await until(() => { h.check(); return read(path.join(dir, 'result-' + n + '.json')); }, Boolean, 'host command ' + value.op);
        if (!result.ok) throw new Error(result.error); return result.value; },
      async kill() { if (exit === undefined) child.kill('SIGKILL'); await completed; },
      logs() { return { out, err, exit, signal }; } };
    hosts.push(h);
    if (mode === 'account') { await completed; h.check(); return h; }
    if (mode === 'recover-hold-h2') {
      await until(() => { h.check(); return read(path.join(dir, 'held-h2-final-write.json')); }, Boolean, 'actual H2 final filesystem write held');
      return h;
    }
    await ready(h); return h;
  }
  async function ready(h: any) {
    const state = await until(() => { h.check(); return read(path.join(h.dir, 'ready.json')); }, Boolean, 'fresh host ready');
    endpoint = state.endpoint; return state;
  }
  async function post(envelope: any) {
    const response = await fetch(endpoint + '/p3394/envelope', { method: 'POST', headers: { Authorization: 'Bearer d-fixture-token', 'Content-Type': 'application/json' }, body: JSON.stringify({ envelope }) });
    return { status: response.status, body: await response.text() };
  }
  function reply(original: any, phase: 'accepted' | 'finished', nonce = 'first', overrides: any = {}) {
    const peer = original.recipients[0].agent_id;
    return { ...original, message_id: 'd-' + phase + '-' + nonce + '-' + peer,
      idempotency_key: 'idem-bg-' + phase + '-bg-' + peer + '-' + original.task_id,
      reply_to: original.message_id, kind: 'message', performative: 'inform', sender: { agent_id: peer }, recipients: [original.sender],
      payload: { parts: [{ type: 'text', text: peer + ' D ' + phase }] },
      extensions: { background: { phase, job_id: 'bg-' + peer + '-' + original.task_id,
        ...(phase === 'finished' ? { outcome: 'completed', summary: peer + ' D ' + phase } : {}) } }, ...overrides };
  }
  async function admit(h: any, foreground = false) {
    const submitted = await h.command({ op: 'send' }); expect(submitted.ok, JSON.stringify(submitted)).toBe(true);
    await until(() => requests.filter(r => r?.kind === 'task'), r => r.length === 2, 'actual external wires');
    for (const original of requests.filter(r => r?.kind === 'task')) {
      const ack = await post(foreground && original.recipients[0].agent_id === 'first-node' ? { ...original, message_id: 'd-foreground', idempotency_key: 'd-foreground-idem', reply_to: original.message_id, kind: 'message', performative: 'response', sender: original.recipients[0], recipients: [original.sender], payload: { parts: [{ type: 'text', text: 'D actual foreground result' }] }, extensions: {} } : reply(original, 'accepted')); expect(ack.status, ack.body).toBe(200);
    }
    return until(() => h.command({ op: 'snapshot' }), s => s.runs[0]?.execution_ledger?.executions.filter((e: any) => e.progress).length === (foreground ? 1 : 2)
      && s.runs[0]?.execution_ledger?.executions.some((e: any) => e.owner.actorId === 'owner' && e.settlement), 'native done + two accepted');
  }
  async function cleanup() {
    for (const h of hosts) await h.kill();
    for (const clean of extraCleanup) await clean();
    for (const peer of peerServers) { peer.closeAllConnections(); await new Promise<void>(r => peer.close(() => r())); }
    if (server) { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); }
    if (receipt) {
      fs.writeFileSync(path.join(receipt, 'transport.json'), JSON.stringify({ requests, providers }, null, 2));
      for (let i = 0; i < hosts.length; i++) {
        const h = hosts[i]; const dest = path.join(receipt, 'host-' + (i + 1)); fs.cpSync(h.dir, dest, { recursive: true });
        fs.writeFileSync(path.join(dest, 'stdout.log'), h.logs().out); fs.writeFileSync(path.join(dest, 'stderr.log'), h.logs().err);
        fs.writeFileSync(path.join(dest, 'exit.json'), JSON.stringify(h.logs(), (key, val) => ['out', 'err'].includes(key) ? undefined : val, 2));
      }
      // Independent raw disk readback, including every original SDK/workflow/Run/task/outbox byte.
      const files: any[] = [];
      function walk(dir: string) { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) { const file = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(file); else { const data = fs.readFileSync(file); const rel = path.relative(root, file);
          const dest = path.join(receipt!, 'disk', rel); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, data);
          files.push({ path: rel, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') }); } } }
      walk(root); fs.writeFileSync(path.join(receipt, 'disk-manifest.json'), JSON.stringify(files, null, 2));
    }
    for (const file of fs.readdirSync(root, { recursive: true }) as string[]) { try { const p = path.join(root, file); if (fs.statSync(p).isDirectory()) fs.chmodSync(p, 0o755); } catch {} }
    fs.rmSync(root, { recursive: true, force: true });
  }
  return { root, host, ready, post, reply, admit, startServer, cleanup, requests, providers, endpoint: () => endpoint, onCleanup(fn: () => Promise<void>) { extraCleanup.push(fn); }, setScenario(s: string) { scenario = s; } };
}

it('D fresh actual production loader advances account generation on activation away/back without manual eviction', async () => {
  const f = makeFixture('account-loader');
  try { const h = await f.host('account', 'http://127.0.0.1:1');
    expect(read(path.join(h.dir, 'account.json'))).toMatchObject({ identity: true, wrongUid: true, generation: true, noManualEviction: true });
  } finally { await f.cleanup(); }
});

it('D original personal submission real Main SDK nested workflows ACK partial then fresh host boot resumes one original FIFO and native final', async () => {
  const f = makeFixture('partial-restart');
  try {
    const url = await f.startServer(); const first = await f.host('initial', url); const initial = await f.admit(first);
    const wires = f.requests.filter(r => r.kind === 'task'); const a = wires.find(r => r.recipients[0].agent_id === 'first-node');
    const b = wires.find(r => r.recipients[0].agent_id === 'second-node');
    const ack = await f.post(f.reply(a, 'finished')); expect(ack.status, ack.body).toBe(200);
    const partial = await first.command({ op: 'snapshot' });
    const run = partial.runs[0];
    expect(run.execution_ledger.parentResults.some((r: any) => r.invocation.toolUseId === 'd-first-call')).toBe(true);
    expect(run.execution_ledger.continuations).toEqual([]);
    expect(run.actors.find((r: any) => r.agent_id === 'second').terminal).toBe('pending');
    expect(f.providers).toHaveLength(2); // original Commander and native sibling only
    const beforeRead = f.providers.length; await first.command({ op: 'reads' }); expect(f.providers).toHaveLength(beforeRead);
    const originalSdk = Object.values(initial.sdk)[0] as string;
    expect(Object.values(partial.sdk)[0]).toBe(originalSdk); // pending batch not healed/appended
    await first.kill(); const second = await f.host('recover', url);
    expect(second.child.pid).not.toBe(first.child.pid);
    expect(read(path.join(second.dir, 'fresh.json'))).toMatchObject({ registrySize: 0, cacheSize: 0 });
    const booted = read(path.join(second.dir, 'after-boot.json'));
    expect(booted.runs[0].run_id).toBe(run.run_id);
    expect(booted.runs[0].actors.find((r: any) => r.agent_id === 'second').terminal).toBe('pending');
    expect(booted.runs[0].execution_ledger.parentResults).toEqual(run.execution_ledger.parentResults);
    expect(f.providers).toHaveLength(2); expect(f.requests.filter(r => r.kind === 'task')).toHaveLength(2);
    const secondAck = await f.post(f.reply(b, 'finished')); expect(secondAck.status, secondAck.body).toBe(200);
    const final = await until(() => second.command({ op: 'snapshot' }), s => !!s.runs[0]?.owner_final_delivery_step_id && s.quiescent && s.runs[0].execution_ledger.continuations.every((c: any) => c.state === 'settled'), 'one native owner final');
    expect(final.runs).toHaveLength(1); expect(final.runs[0].execution_ledger.continuations.every((c: any) => c.state === 'settled')).toBe(true);
    expect(f.providers).toHaveLength(4); expect(f.requests.filter(r => r.kind === 'task')).toHaveLength(2);
    const rows = final.messages.trim().split('\n').map((l: string) => JSON.parse(l));
    expect(rows.filter((r: any) => r.from === 'user' && !r.dispatch)).toHaveLength(1);
    expect(rows.filter((r: any) => r.text === 'D native owner final')).toHaveLength(1);
    const replay = await f.post(f.reply(a, 'finished', 'newnonce')); expect(replay.status, replay.body).toBe(200);
    expect(f.providers).toHaveLength(4);
  } finally { await f.cleanup(); }
}, 60_000);


it.each([false, true])('D live production batch foreground=%s retires exact claims with original waiter release and native silent final', async foreground => {
  const f = makeFixture('live-' + foreground);
  try {
    const url = await f.startServer(), h = await f.host('initial', url), initial = await f.admit(h, foreground);
    const wires = f.requests.filter(r => r.kind === 'task');
    if (foreground) {
      expect(initial.jobs).toHaveLength(1);
      const e = initial.runs[0].execution_ledger.executions.find((e: any) => e.owner.actorId === 'first');
      expect(e.retainedOutcome?.source.kind).toBe('foreground');
    } else {
      const ack = await f.post(f.reply(wires[0], 'finished')); expect(ack.status, ack.body).toBe(200);
      const own = await h.command({ op: 'snapshot' });
      expect(own.runs[0].execution_ledger.parentResults.some((r: any) => r.invocation.toolUseId === 'd-' + wires[0].recipients[0].agent_id.replace('-node', '') + '-call')).toBe(true);
      expect(f.providers).toHaveLength(2);
    }
    const b = wires.find(r => r.recipients[0].agent_id === (foreground ? 'second-node' : wires[1].recipients[0].agent_id));
    const ack = await f.post(f.reply(b, 'finished')); expect(ack.status, ack.body).toBe(200);
    const final = await until(() => h.command({ op: 'snapshot' }), s => s.quiescent && s.runs[0]?.execution_ledger.continuations.length >= 2
      && s.runs[0].execution_ledger.continuations.every((c: any) => c.state === 'settled'), 'actual live claim retirement');
    expect(final.runs[0].execution_ledger.policyBatches).toHaveLength(2);
    expect(new Set(final.runs[0].execution_ledger.continuations.map((c: any) => c.policy.planHash)).size).toBe(2);
    const count = f.providers.length; expect(count).toBe(4);
    for (const wire of wires) {
      if (foreground && wire.recipients[0].agent_id === 'first-node') continue;
      const replay = await f.post(f.reply(wire, 'finished', 'delivered-replay')); expect(replay.status, replay.body).toBe(200);
      const conflict = f.reply(wire, 'finished', 'conflict'); conflict.extensions.background.summary = 'conflicting terminal';
      expect((await f.post(conflict)).status).toBe(400);
      const wrongIdem = f.reply(wire, 'finished', 'wrong-idem'); wrongIdem.idempotency_key += '-conflict';
      expect((await f.post(wrongIdem)).status).toBe(400);
    }
    expect(f.providers).toHaveLength(count);
    await h.kill(); const restarted = await f.host('recover', url);
    const after = await restarted.command({ op: 'snapshot' });
    expect(after.runs).toHaveLength(1); expect(f.providers).toHaveLength(count);
    expect(f.requests.filter(r => r.kind === 'task')).toHaveLength(2);
  } finally { await f.cleanup(); }
}, 45_000);

it.each(['canonical-before-ack', 'internal-message'])('D actual OS crash at %s repairs original durable association once', async at => {
  const f = makeFixture('crash-' + at);
  try {
    const url = await f.startServer(), h = await f.host('initial', url); await f.admit(h);
    const wires = f.requests.filter(r => r.kind === 'task');
    let crashHost = h;
    if (at === 'internal-message') {
      expect((await f.post(f.reply(wires[0], 'finished'))).status).toBe(200);
      await h.kill(); crashHost = await f.host('recover', url);
    }
    await crashHost.command({ op: 'arm-crash', at });
    const target = at === 'internal-message' ? wires[1] : wires[0];
    const sending = f.post(f.reply(target, 'finished')).then(r => r, e => ({ status: 0, body: String(e) }));
    await until(() => read(path.join(crashHost.dir, 'crash-observation.json')), Boolean, 'actual crash window observed');
    await crashHost.completed;
    const wireResult = await sending;
    if (at === 'canonical-before-ack') expect(wireResult.status).toBe(0);
    const restarted = await f.host('recover', url);
    if (at === 'canonical-before-ack') {
      const replay = await f.post(f.reply(wires[0], 'finished', 'new-nonce-after-crash')); expect(replay.status, replay.body).toBe(200);
      expect((await f.post(f.reply(wires[1], 'finished'))).status).toBe(200);
    }
    const final = await until(() => restarted.command({ op: 'snapshot' }), s => s.quiescent && !!s.runs[0]?.owner_final_delivery_step_id
      && s.runs[0].execution_ledger.continuations.every((c: any) => c.state === 'settled'), 'crash once-only final');
    expect(f.providers).toHaveLength(4); expect(f.requests.filter(r => r.kind === 'task')).toHaveLength(2);
    expect(final.runs).toHaveLength(1);
    const rows = final.messages.trim().split('\n').map((r: string) => JSON.parse(r));
    expect(rows.filter((r: any) => r.id.startsWith('internal-'))).toHaveLength(1);
    expect(rows.filter((r: any) => r.from === 'user')).toHaveLength(1);
    expect(rows.filter((r: any) => r.text === 'D native owner final')).toHaveLength(1);
  } finally { await f.cleanup(); }
}, 45_000);

it.each(['wrong-peer', 'wrong-session', 'wrong-task', 'wrong-reply-to', 'source', 'member', 'owner', 'space', 'observed-task',
  'latest-attempt', 'permission', 'wrong-uid', 'generation-away-back', 'malformed', 'host-write-fail', 'unknown'])
('D actual original denies %s without new dispatch provider final or authority', async kind => {
  const f = makeFixture('deny-' + kind);
  try {
    const url = await f.startServer(), h = await f.host('initial', url); await f.admit(h);
    const original = f.requests.find(r => r?.kind === 'task' && r.recipients[0].agent_id === 'first-node');
    const terminal = f.reply(original, 'finished');
    if (kind === 'wrong-peer') terminal.sender.agent_id = 'second-node';
    else if (kind === 'wrong-session') terminal.session_id = 'foreign-session';
    else if (kind === 'wrong-task') terminal.task_id = 'foreign-task';
    else if (kind === 'wrong-reply-to') terminal.reply_to = 'foreign-original';
    else if (kind === 'unknown') { terminal.extensions.background.outcome = 'timeout'; terminal.extensions.background.error = { code: 'p3394_execution_uncertain', message: 'executor lost' }; }
    else await h.command({ op: 'tamper', kind });
    const result = await f.post(terminal); expect(result.status, result.body).toBe(400);
    const after = await h.command({ op: 'snapshot' });
    expect(after.runs[0].execution_ledger.parentResults.some((r: any) => r.invocation.toolUseId === 'd-first-call')).toBe(false);
    expect(after.runs[0].owner_final_delivery_step_id).toBeUndefined();
    expect(after.runs[0].execution_ledger.continuations).toEqual([]);
    expect(f.providers).toHaveLength(2); expect(f.requests.filter(r => r.kind === 'task')).toHaveLength(2);
    expect(after.jobs.filter((j: any) => j.hostBinding?.actorId === 'first').some((j: any) => j.state === 'delivered')).toBe(false);
    if (kind === 'malformed') expect(after.jobs.some((j: any) => j.hostBindingError && j.state === 'isolated')).toBe(true);
  } finally { await f.cleanup(); }
}, 30_000);

it('D persisted Stop with no live workers rejects late known terminal and cancel ACK grants delivery only', async () => {
  const f = makeFixture('stop-fresh');
  try {
    const url = await f.startServer(), h = await f.host('initial', url); await f.admit(h);
    const wires = f.requests.filter(r => r.kind === 'task'); await h.kill();
    const recovered = await f.host('recover', url); const stopped = await recovered.command({ op: 'stop' });
    expect(stopped.runs[0].status).toBe('stopped');
    expect(f.requests.filter(r => r.performative === 'cancel')).toHaveLength(2);
    for (const original of wires) expect((await f.post(f.reply(original, 'finished'))).status).toBe(400);
    expect(f.providers).toHaveLength(2); expect(f.requests.filter(r => r.kind === 'task')).toHaveLength(2);
    const after = await recovered.command({ op: 'snapshot' });
    expect(after.runs[0].execution_ledger.continuations).toEqual([]); expect(after.runs[0].owner_final_delivery_step_id).toBeUndefined();
  } finally { await f.cleanup(); }
}, 30_000);

function rawOracle(root: string, snapshot: any, prefix?: string) {
  const data = path.join(root, 'data'), json: any[] = [];
  function walk(dir: string) { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name); if (entry.isDirectory()) walk(file);
    else if (entry.name.endsWith('.json')) { try { json.push({ file, value: JSON.parse(fs.readFileSync(file, 'utf8')) }); } catch {} }
  } }
  walk(data);
  const rawRun = json.filter(r => r.value.run_id === snapshot.runs[0].run_id && r.value.execution_ledger);
  expect(rawRun).toHaveLength(1); const run = rawRun[0].value;
  const sdkFile = path.join(data, 'd-fixture-user/cloud/sessions/gconv-d-personal-conversation.jsonl');
  const sdkRaw = fs.readFileSync(sdkFile, 'utf8'), contextRaw = fs.readFileSync(sdkFile + '.context.json', 'utf8');
  if (prefix) expect(sdkRaw.startsWith(prefix)).toBe(true);
  const sdk = sdkRaw.trim().split('\n').map(r => JSON.parse(r));
  const context = JSON.parse(contextRaw); expect(context.completedTurns.some((t: any) => t.id === 1)).toBe(true);
  expect(sdk.filter(r => r.role === 'user' && r.content.some((b: any) => b.type === 'text' && b.text.includes('<msg from="user"')))).toHaveLength(1);
  const messagePath = path.join(data, 'd-fixture-user/cloud/chats', run.cid + '.jsonl');
  const messages = fs.readFileSync(messagePath, 'utf8').trim().split('\n').map(r => JSON.parse(r));
  const canonical: any[] = [];
  for (const e of run.execution_ledger.executions) {
    const own = e.owner, p = own.parentInvocation;
    const task = JSON.parse(fs.readFileSync(path.join(data, 'd-fixture-user/cloud/cogseed/tasks', own.observedTaskId + '.json'), 'utf8'));
    const parent = JSON.parse(fs.readFileSync(path.join(data, 'd-fixture-user/cloud/cogseed/tasks', p.observedTaskId + '.json'), 'utf8'));
    const rootTask = JSON.parse(fs.readFileSync(path.join(data, 'd-fixture-user/cloud/cogseed/tasks', own.rootTaskId + '.json'), 'utf8'));
    expect(task.ownerId).toBe('d-fixture-user'); expect(task.parentTaskId).toBe(rootTask.taskId);
    expect(task.groupChatTurnId).toBe(own.turnId); expect(task.groupChatSourceMessageId).toBe(own.sourceMessageId);
    expect(task.groupChatWorkflowStepId).toBe(own.workflowStepId); expect(task.groupChatWorkflowRunId).toBe(own.workflowRunId);
    expect(parent.groupChatTurnId).toBe(p.uiTurnId); expect(parent.groupChatSourceMessageId).toBe(p.sourceMessageId);
    expect(rootTask.parentTaskId).toBeUndefined(); expect(rootTask.ownerId).toBe('d-fixture-user');
    const sources = messages.filter(m => m.id === p.sourceMessageId); expect(sources).toHaveLength(1); expect(sources[0].run_id).toBe(run.run_id);
    const workflow = json.find(r => r.value.id === own.workflowRunId && r.value.steps)!.value;
    const step = workflow.steps.find((s: any) => s.id === own.workflowStepId), attempt = step.attempts.at(-1);
    expect(attempt.attempt).toBe(own.workflowAttempt); expect(attempt.actor_id).toBe(own.actorId);
    const batch = run.execution_ledger.policyBatches.find((b: any) => b.plan.sha256 === e.policy.planHash);
    expect(batch.context.observedTaskId).toBe(p.observedTaskId); expect(batch.context.sourceMessageId).toBe(p.sourceMessageId);
    const declarations = sdk.filter(r => r.role === 'assistant' && r.turnId === p.turnId && r.content.some((b: any) => b.type === 'tool_use' && b.id === p.toolUseId));
    expect(declarations).toHaveLength(1);
    const results = sdk.flatMap(r => r.content).filter((b: any) => b.type === 'tool_result' && b.toolUseId === p.toolUseId); expect(results).toHaveLength(1);
    const transition = batch.chain.find((t: any) => t.invocation.toolUseId === p.toolUseId);
    expect({ content: results[0].content, ...(results[0].isError !== undefined ? { isError: results[0].isError } : {}), ...(results[0].execution !== undefined ? { execution: results[0].execution } : {}) }).toEqual(transition.canonical);
    expect(run.execution_ledger.parentResults.find((r: any) => r.invocation.toolUseId === p.toolUseId).result).toEqual(transition.canonical);
    canonical.push({ call: p.toolUseId, plan: batch.plan.sha256, transition: transition.sha256, canonicalSha256: hash(JSON.stringify(transition.canonical)) });
  }
  for (const claim of run.execution_ledger.continuations) { expect(claim.audience).toEqual(['commander']); expect(claim.inputSnapshot).toEqual(run.input_snapshot); }
  expect(messages.filter(m => m.text === 'D native owner final')).toHaveLength(1);
  fs.writeFileSync(path.join(root, 'd-independent-oracle.json'), JSON.stringify({ sdkSha256: hash(sdkRaw), contextSha256: hash(contextRaw), canonical, runFile: path.relative(root, rawRun[0].file) }, null, 2));
  return sdkRaw;
}

it('D recovered context requires deterministic claim internal message task and original raw transcript prefix', async () => {
  const f = makeFixture('recovered-context-guards');
  try {
    const url = await f.startServer(), h = await f.host('initial', url), initial = await f.admit(h);
    const prefix = Object.values(initial.sdk)[0] as string, wires = f.requests.filter(r => r.kind === 'task');
    expect((await f.post(f.reply(wires[0], 'finished'))).status).toBe(200); await h.kill();
    const recovered = await f.host('recover', url); expect((await f.post(f.reply(wires[1], 'finished'))).status).toBe(200);
    const final = await until(() => recovered.command({ op: 'snapshot' }), s => s.quiescent && !!s.runs[0]?.owner_final_delivery_step_id
      && s.runs[0].execution_ledger.continuations.every((c: any) => c.state === 'settled'), 'context closure');
    const count = f.providers.length;
    const probes = await recovered.command({ op: 'probe-contexts' }); expect(probes).toHaveLength(5);
    expect(probes.every((p: any) => p.denied), JSON.stringify(probes)).toBe(true);
    rawOracle(f.root, final, prefix);
    expect(await recovered.command({ op: 'verify-claims' })).toEqual(['settled', 'settled']);
    expect(f.providers).toHaveLength(count);
  } finally { await f.cleanup(); }
}, 45_000);

it('D actual retained foreground settlement before P canonical survives fresh boot without fake background job', async () => {
  const f = makeFixture('foreground-precanonical');
  try {
    const url = await f.startServer(), h = await f.host('initial', url);
    expect((await h.command({ op: 'send' })).ok).toBe(true);
    const wires = await until(() => f.requests.filter(r => r?.kind === 'task'), r => r.length === 2, 'foreground original wires');
    const a = wires.find(r => r.recipients[0].agent_id === 'first-node'), b = wires.find(r => r.recipients[0].agent_id === 'second-node');
    expect((await f.post(f.reply(b, 'accepted'))).status).toBe(200);
    await until(() => h.command({ op: 'snapshot' }), s => s.runs[0]?.execution_ledger.parentResults.some((r: any) => r.invocation.toolUseId === 'd-owner-call'), 'original native canonical');
    await h.command({ op: 'arm-crash', at: 'foreground-before-policy' });
    const terminal = { ...a, message_id: 'd-fg-before-p', idempotency_key: 'd-fg-before-p', reply_to: a.message_id, kind: 'message', performative: 'response', sender: a.recipients[0], recipients: [a.sender], payload: { parts: [{ type: 'text', text: 'D true foreground terminal' }] }, extensions: {} };
    const response = f.post(terminal).catch(() => ({ status: 0 }));
    const observed = await until(() => read(path.join(h.dir, 'crash-observation.json')), Boolean, 'foreground settlement window');
    expect(observed.detail.execution.retainedOutcome.source.kind).toBe('foreground'); await h.completed; await response;
    const recovered = await f.host('recover', url), boot = read(path.join(recovered.dir, 'after-boot.json'));
    expect(boot.jobs).toHaveLength(1); expect(boot.jobs[0].hostBinding.actorId).toBe('second');
    expect(boot.runs[0].execution_ledger.parentResults.some((r: any) => r.invocation.toolUseId === 'd-first-call')).toBe(false);
    expect((await f.post(f.reply(b, 'finished'))).status).toBe(200);
    const final = await until(() => recovered.command({ op: 'snapshot' }), s => s.quiescent && !!s.runs[0]?.owner_final_delivery_step_id
      && s.runs[0].execution_ledger.continuations.every((c: any) => c.state === 'settled'), 'foreground staged recovery');
    expect(f.providers).toHaveLength(4); expect(f.requests.filter(r => r.kind === 'task')).toHaveLength(2);
    rawOracle(f.root, final);
  } finally { await f.cleanup(); }
}, 45_000);

it.each(['valid', 'runtime-peer', 'source-deleted'])('D published canonical foreground before claim uses real no-job original %s', async variant => {
  const f = makeFixture('foreground-canonical-' + variant);
  try {
    const url = await f.startServer(), h = await f.host('initial', url);
    expect((await h.command({ op: 'send' })).ok).toBe(true);
    const wires = await until(() => f.requests.filter(r => r?.kind === 'task'), r => r.length === 2, 'foreground canonical wires');
    const a = wires.find(r => r.recipients[0].agent_id === 'first-node'), b = wires.find(r => r.recipients[0].agent_id === 'second-node');
    expect((await f.post(f.reply(b, 'accepted'))).status).toBe(200);
    await until(() => h.command({ op: 'snapshot' }), s => s.runs[0]?.execution_ledger.parentResults.some((r: any) => r.invocation.toolUseId === 'd-owner-call'), 'native canonical before foreground');
    expect((await f.post(f.reply(b, 'finished'))).status).toBe(200);
    const initial = await h.command({ op: 'snapshot' }); const prefix = Object.values(initial.sdk)[0] as string;
    await h.command({ op: 'arm-crash', at: 'foreground-canonical' });
    const foreground = { ...a, message_id: 'd-foreground-canonical', idempotency_key: 'd-foreground-canonical', reply_to: a.message_id, kind: 'message', performative: 'response', sender: a.recipients[0], recipients: [a.sender], payload: { parts: [{ type: 'text', text: 'D real foreground last sibling' }] }, extensions: {} };
    const response = f.post(foreground).catch(() => ({ status: 0 }));
    const observed = await until(() => read(path.join(h.dir, 'crash-observation.json')), Boolean, 'canonical-before-claim actual window');
    expect(observed.detail.claims).toEqual([]); expect(observed.detail.execution.retainedOutcome.source.kind).toBe('foreground');
    await h.completed; await response;
    // Negative fixtures alter ONLY actual already-produced source/spec bytes.
    if (variant === 'runtime-peer') {
      const file = path.join(f.root, 'data/d-fixture-user/cloud/agents/first/agent.json'), raw = read(file);
      raw.runtime.cli = 'different-current-peer'; fs.writeFileSync(file, JSON.stringify(raw));
    }
    if (variant === 'source-deleted') {
      const file = path.join(f.root, 'data/d-fixture-user/cloud/chats/d-personal-conversation.jsonl');
      const rows = fs.readFileSync(file, 'utf8').trim().split('\n').map(r => JSON.parse(r));
      rows.find(r => r.id === observed.detail.execution.owner.parentInvocation.sourceMessageId).deleted_at = 'D actual source deleted before boot';
      fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    }
    const recovered = await f.host('recover', url);
    const boot = read(path.join(recovered.dir, 'after-boot.json'));
    expect(boot.jobs).toHaveLength(1); expect(boot.jobs[0].state).toBe('delivered'); expect(boot.jobs[0].hostBinding.actorId).toBe('second');
    if (variant === 'valid') {
      expect(boot.tasks.find((t: any) => t.taskId === observed.detail.execution.owner.parentInvocation.observedTaskId).status).toBe('running');
      const final = await until(() => recovered.command({ op: 'snapshot' }), s => s.quiescent && !!s.runs[0]?.owner_final_delivery_step_id
        && s.runs[0].execution_ledger.continuations.every((c: any) => c.state === 'settled'), 'published canonical foreground final');
      rawOracle(f.root, final, prefix); expect(f.providers).toHaveLength(4);
    } else {
      const after = await recovered.command({ op: 'snapshot' });
      expect(after.runs[0].execution_ledger.continuations).toEqual([]); expect(after.runs[0].owner_final_delivery_step_id).toBeUndefined();
      expect(f.providers).toHaveLength(2);
    }
    expect(f.requests.filter(r => r.kind === 'task')).toHaveLength(2);
  } finally { await f.cleanup(); }
}, 35_000);

async function actualGateway(f: ReturnType<typeof makeFixture>, callback: string, associations: any[] = []) {
  const home = path.join(f.root, 'actual-gateway'), executable = path.join(f.root, 'scripted-runtime.cjs');
  const counter = path.join(f.root, 'scripted-runtime-pids.jsonl'), release = path.join(f.root, 'scripted-runtime-finish');
  if (!fs.existsSync(executable)) fs.writeFileSync(executable, `
const fs=require('node:fs'),{spawn}=require('node:child_process');
const grandchild=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{env:process.env,stdio:'ignore'});
fs.appendFileSync(${JSON.stringify(counter)},JSON.stringify({pid:process.pid,grandchild:grandchild.pid})+'\\n');
process.stdout.write('[[p3394:background]] '+JSON.stringify({eta_seconds:12})+'\\n');
const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(timer);grandchild.kill('SIGTERM');process.stdout.write('D managed real completed result\\n');process.exit(0);}},20);
`);
  const port = await freePort(), runtime = process.env.COGSEED_TEST_NODE || process.execPath;
  const child = spawn(runtime, [path.join(REPO, 'p3394-gateway/gateway.cjs')], { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', P3394_GATEWAY_HOME: home, P3394_GATEWAY_PORT: String(port), P3394_GATEWAY_HOST: '127.0.0.1',
      P3394_ADVERTISE_ENDPOINT: 'http://127.0.0.1:' + port, P3394_AGENT: 'fake', P3394_AGENT_ID: 'second-node',
      P3394_AGENT_CLI: runtime, P3394_AGENT_CLI_ARGS: executable, P3394_AGENT_MODE: 'oneshot', P3394_DISABLE_ONESHOT_STREAM: '1',
      P3394_AGENT_TIMEOUT_MS: '120000', P3394_BACKGROUND_JOB_DEADLINE_MS: '120000', P3394_HEARTBEAT_MS: '0',
      P3394_GATEWAY_MANAGED_BACKGROUND: JSON.stringify(associations), COGSEED_ENDPOINT: callback, COGSEED_TOKEN: 'd-fixture-token' } });
  let output = '', closed = false, exit: number | null, signal: string | null;
  child.stdout.on('data', d => output += d); child.stderr.on('data', d => output += d);
  const completion = new Promise<void>(r => child.once('close', (code, sig) => { closed = true; exit = code; signal = sig; r(); }));
  const ledger = () => read(path.join(home, 'background-jobs.json'))?.jobs || [];
  const pids = () => fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
  async function stop(sig: 'SIGTERM' | 'SIGKILL' = 'SIGTERM') { if (!closed) child.kill(sig); await completion; }
  const receipt = path.join(f.root, 'gateway-process-' + child.pid + '.json');
  f.onCleanup(async () => {
    await stop(); for (const row of pids()) for (const pid of [row.pid, row.grandchild]) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    fs.writeFileSync(receipt, JSON.stringify({ pid: child.pid, exit, signal, output, pids: pids(), associations, callback }, null, 2));
  });
  await until(async () => {
    if (closed) throw new Error('actual gateway exited: ' + output);
    try { return (await fetch('http://127.0.0.1:' + port + '/p3394/health')).ok; } catch { return false; }
  }, Boolean, 'actual gateway health', 8_000);
  return { endpoint: 'http://127.0.0.1:' + port, home, stop, ledger, pids, release() { fs.writeFileSync(release, 'finish'); }, output: () => output };
}
function dead(pid: number) { try { process.kill(pid, 0); return false; } catch { return true; } }
async function admitManaged(f: ReturnType<typeof makeFixture>, h: any, gateway: Awaited<ReturnType<typeof actualGateway>>) {
  const registered = await h.command({ op: 'peer', id: 'second', endpoint: gateway.endpoint }); expect(registered.ok).toBe(true);
  expect((await h.command({ op: 'send' })).ok).toBe(true);
  const a = await until(() => f.requests.find(r => r?.kind === 'task'), Boolean, 'managed original fake sibling wire');
  expect((await f.post(f.reply(a, 'accepted'))).status).toBe(200);
  const pending = await until(() => h.command({ op: 'snapshot' }), s => s.jobs.length === 2 || s.runs[0]?.actors.find((a: any) => a.agent_id === 'second')?.terminal === 'failed', 'actual gateway acceptance');
  expect(pending.jobs.some((j: any) => j.hostBinding?.actorId === 'second'), gateway.output() + '\n' + JSON.stringify(pending.runs[0]?.actors)).toBe(true);
  await until(() => h.command({ op: 'snapshot' }), s => s.runs[0].execution_ledger.executions.filter((e: any) => e.progress).length === 2
    && s.runs[0].execution_ledger.parentResults.some((r: any) => r.invocation.toolUseId === 'd-owner-call'), 'actual managed acceptance callbacks');
  expect(gateway.pids()).toHaveLength(1); return { a, pending };
}

it('D managed actual gateway quit stops its scripted runtime tree without relaunching original work', async () => {
  const f = makeFixture('managed-quit');
  try {
    const url = await f.startServer(), h = await f.host('initial', url), gateway = await actualGateway(f, f.endpoint());
    await admitManaged(f, h, gateway); const owned = gateway.pids()[0];
    await gateway.stop(); await until(() => dead(owned.pid) && dead(owned.grandchild), Boolean, 'managed gateway runtime tree stopped', 5_000);
    expect(gateway.output()).toContain('shutting down (SIGTERM)'); expect(gateway.pids()).toHaveLength(1);
    expect(f.providers).toHaveLength(2);
  } finally { await f.cleanup(); }
}, 30_000);

function originalTaskWires(root: string) {
  const file = path.join(root, 'runtime-variants/cogseed/p3394-outbox.jsonl');
  return fs.readFileSync(file, 'utf8').trim().split('\n').map(r => JSON.parse(r)).filter(r => r.kind === 'envelope' && r.envelope?.kind === 'task' && r.hostBinding?.uid === 'd-fixture-user');
}

it('D actual fresh managed gateway loses pending executor as unknown and never relaunches original scripted executable', async () => {
  const f = makeFixture('managed-lost-executor');
  try {
    const url = await f.startServer(), h = await f.host('initial', url), gateway = await actualGateway(f, f.endpoint());
    await admitManaged(f, h, gateway); const original = gateway.ledger()[0], pids = gateway.pids()[0];
    expect(original.state).toBe('pending'); expect(originalTaskWires(f.root)).toHaveLength(2);
    await gateway.stop('SIGKILL');
    // Fault destroys only the fixture executable tree we created; no process
    // discovery, real CLI kill or synthetic result/owner/job file is involved.
    for (const pid of [pids.pid, pids.grandchild]) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    await h.kill(); const recovered = await f.host('recover', url);
    const bootstrap = await recovered.command({ op: 'bootstrap', peer: 'second-node' });
    expect(bootstrap.associations).toEqual([{ job_id: original.job_id, gateway_id: 'second-node', peer: original.peer,
      message_id: original.message_id, session_id: original.session_id, task_id: original.task_id }]);
    const fresh = await actualGateway(f, f.endpoint(), bootstrap.associations);
    const unknown = await until(() => recovered.command({ op: 'snapshot' }), s => s.jobs.some((j: any) => j.hostBinding?.actorId === 'second' && j.result?.error?.code === 'p3394_execution_uncertain'), 'actual fresh gateway unknown callback');
    expect(fresh.ledger()[0].result).toMatchObject({ outcome: 'timeout', error: { code: 'p3394_execution_uncertain' } });
    expect(unknown.runs[0].execution_ledger.parentResults.some((r: any) => r.invocation.toolUseId === 'd-second-call')).toBe(false);
    expect(unknown.runs[0].execution_ledger.continuations).toEqual([]); expect(unknown.runs[0].owner_final_delivery_step_id).toBeUndefined();
    expect(f.providers).toHaveLength(2); expect(fresh.pids()).toHaveLength(1); expect(originalTaskWires(f.root)).toHaveLength(2);
  } finally { await f.cleanup(); }
}, 35_000);

it('D actual finished managed gateway refreshes only owning current UID callback and original FIFO once', async () => {
  const f = makeFixture('managed-finished-refresh');
  try {
    const url = await f.startServer(), h = await f.host('initial', url), gateway = await actualGateway(f, f.endpoint());
    const { a, pending } = await admitManaged(f, h, gateway); const prefix = Object.values(pending.sdk)[0] as string;
    await h.kill(); gateway.release();
    const finished = await until(() => gateway.ledger()[0], j => j?.state === 'finished' && j.result?.outcome === 'completed', 'actual offline gateway terminal persisted');
    expect(finished.result.summary).toContain('D managed real completed result'); await gateway.stop();
    const wrongAccount = await f.host('recover', url);
    const captured = await wrongAccount.command({ op: 'bootstrap', peer: 'second-node' }); expect(captured.associations).toHaveLength(1);
    await wrongAccount.command({ op: 'tamper', kind: 'wrong-uid' });
    await expect(wrongAccount.command({ op: 'bootstrap', peer: 'second-node' })).rejects.toThrow(/account|user/i);
    const rejected = await actualGateway(f, f.endpoint(), captured.associations);
    await until(() => rejected.output(), s => s.includes('background finished delivery failed (rejected 400)'), 'actual wrong UID callback rejected', 8_000);
    const rejectedState = await wrongAccount.command({ op: 'snapshot' });
    expect(rejectedState.jobs.find((j: any) => j.hostBinding?.actorId === 'second').state).not.toBe('delivered');
    expect(rejectedState.runs[0].execution_ledger.parentResults.some((r: any) => r.invocation.toolUseId === 'd-second-call')).toBe(false);
    expect(f.providers).toHaveLength(2); await rejected.stop(); await wrongAccount.kill();
    const current = await f.host('recover', url), bootstrap = await current.command({ op: 'bootstrap', peer: 'second-node' });
    const replay = await actualGateway(f, f.endpoint(), bootstrap.associations);
    await until(() => current.command({ op: 'snapshot' }), s => s.jobs.some((j: any) => j.hostBinding?.actorId === 'second' && j.state === 'delivered'), 'actual current UID owned callback replay');
    expect(replay.ledger()[0].reply_endpoint).toBe(f.endpoint());
    const beforeLast = await current.command({ op: 'snapshot' });
    expect(beforeLast.runs[0].actors.find((a: any) => a.agent_id === 'second').produced.messages).toBe(1);
    expect(f.providers).toHaveLength(2); expect((await f.post(f.reply(a, 'finished'))).status).toBe(200);
    const final = await until(() => current.command({ op: 'snapshot' }), s => s.quiescent && !!s.runs[0]?.owner_final_delivery_step_id
      && s.runs[0].execution_ledger.continuations.every((c: any) => c.state === 'settled'), 'managed finished original final');
    expect(f.providers).toHaveLength(4); expect(replay.pids()).toHaveLength(1); expect(originalTaskWires(f.root)).toHaveLength(2);
    rawOracle(f.root, final, prefix);
  } finally { await f.cleanup(); }
}, 45_000);


it.each(['before-boot', 'held-final-write'])('D QUALITY FG precanonical current runtime must retain original LOCAL peer at %s', async boundary => {
  const f = makeFixture('quality-fg-runtime-' + boundary);
  try {
    const url = await f.startServer(), h = await f.host('initial', url);
    expect((await h.command({ op: 'send' })).ok).toBe(true);
    const wires = await until(() => f.requests.filter(r => r?.kind === 'task'), r => r.length === 2, 'QUALITY actual foreground original wires');
    const a = wires.find(r => r.recipients[0].agent_id === 'first-node'), b = wires.find(r => r.recipients[0].agent_id === 'second-node');
    expect((await f.post(f.reply(b, 'accepted'))).status).toBe(200);
    await until(() => h.command({ op: 'snapshot' }), s => s.runs[0]?.execution_ledger.parentResults.some((r: any) => r.invocation.toolUseId === 'd-owner-call')
      && s.runs[0].execution_ledger.executions.some((e: any) => e.owner.actorId === 'second' && e.progress), 'QUALITY native canonical and real pending acceptance');
    await h.command({ op: 'arm-crash', at: 'foreground-before-policy' });
    const terminal = { ...a, message_id: 'd-quality-fg', idempotency_key: 'd-quality-fg', reply_to: a.message_id, kind: 'message', performative: 'response', sender: a.recipients[0], recipients: [a.sender], payload: { parts: [{ type: 'text', text: 'D QUALITY actual foreground terminal' }] }, extensions: {} };
    const response = f.post(terminal).catch(() => ({ status: 0 }));
    const crashed = await until(() => read(path.join(h.dir, 'crash-observation.json')), Boolean, 'QUALITY actual precanonical crash');
    expect(crashed.detail.execution.retainedOutcome.source.kind).toBe('foreground'); expect(crashed.detail.claims).toEqual([]);
    await h.completed; await response;
    const file = path.join(f.root, 'data/d-fixture-user/cloud/agents/first/agent.json');
    const changeRuntime = () => { const raw = read(file); expect(raw.runtime.cli).toBe('first-node'); raw.runtime.cli = 'other-current-gateway'; fs.writeFileSync(file, JSON.stringify(raw)); };
    let recovered: any;
    if (boundary === 'before-boot') { changeRuntime(); recovered = await f.host('recover', url); }
    else {
      recovered = await f.host('recover-hold-h2', url);
      const held = read(path.join(recovered.dir, 'held-h2-final-write.json'));
      expect(held.owner).toEqual(crashed.detail.execution.owner);
      const diskBefore = read(held.runFile);
      expect(diskBefore.execution_ledger.parentResults.some((r: any) => r.invocation.toolUseId === 'd-first-call')).toBe(false);
      changeRuntime(); fs.writeFileSync(path.join(recovered.dir, 'release-h2-final-write'), 'release after actual route revocation');
      await f.ready(recovered);
    }
    // The genuine other pending callback can complete its own canonical. It
    // cannot fill, heal or resume the now-revoked foreground obligation.
    const second = await f.post(f.reply(b, 'finished')); expect(second.status, second.body).toBe(200);
    const saved = await recovered.command({ op: 'snapshot' });
    const e = saved.runs[0].execution_ledger.executions.find((e: any) => e.owner.actorId === 'first');
    expect(e.owner).toEqual(crashed.detail.execution.owner);
    expect(e.settlement).toEqual(crashed.detail.execution.settlement);
    expect(saved.jobs).toHaveLength(1); expect(saved.jobs[0].hostBinding.actorId).toBe('second');
    expect(saved.runs[0].execution_ledger.parentResults.some((r: any) => r.invocation.toolUseId === 'd-first-call')).toBe(false);
    expect(saved.runs[0].execution_ledger.continuations).toEqual([]); expect(saved.runs[0].owner_final_delivery_step_id).toBeUndefined();
    expect(f.providers).toHaveLength(2); expect(originalTaskWires(f.root)).toHaveLength(2);
    const sdk = Object.values(saved.sdk)[0] as string;
    expect(sdk).not.toContain('"toolUseId":"d-first-call"');
  } finally { await f.cleanup(); }
}, 35_000);
