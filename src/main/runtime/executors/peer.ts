import { randomBytes, randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { utilityProcess, type UtilityProcess } from 'electron';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { AppError } from '../../infra/errors';
import { required } from '../../infra/records';
import { assertSafeExternalHttpUrl, assertNonPrivateHost } from '../../infra/http';
import type { SecretVault } from '../../infra/secrets';
import { abortable } from '../../infra/events';
import type { Emit } from '../events';
import type { PeerTask, PeerReply } from './peer-protocol';

const response = z.object({ ok: z.boolean(), text: z.string().optional(), error: z.string().optional(), task_id: z.string().optional(), message_id: z.string().optional() });
export class PeerExecutor {
  private bridge: UtilityProcess | undefined;
  private address: string | undefined;
  private readonly callbacks = new Map<string, { registered: () => void; deliver: (frame: PeerReply) => void; fail: (err: Error) => void }>();
  private readonly active = new Map<string, AbortController>();
  constructor(private readonly db: Database, private readonly vault: SecretVault, private readonly http: typeof fetch) { }
  async register(bot: string, url: string, token: string) {
    const endpoint = assertSafeExternalHttpUrl(url, true);
    if (!this.loopback(endpoint)) await assertNonPrivateHost(assertSafeExternalHttpUrl(url));
    this.db.prepare('INSERT OR REPLACE INTO peer_grants VALUES (?,?)').run(bot, this.vault.encrypt(JSON.stringify({ url: endpoint.href, token })));
  }
  private loopback(url: URL) { return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname); }
  async run(peer: string, sender: string, cid: string, run: string, brief: string, signal: AbortSignal, emit: Emit) {
    const row = required(this.db.prepare<{ secret: string }>('SELECT secret FROM peer_grants WHERE bot_id=?').get(peer), 'Peer credentials');
    const grant: { url: string; token: string } = JSON.parse(this.vault.decrypt(row.secret));
    const url = new URL(grant.url.replace(/\/$/, '') + '/p3394/envelope');
    const task: PeerTask = {
      spec_version: 'p3394/1.0', message_id: randomUUID(), session_id: cid, task_id: run, kind: 'task', role: 'requester',
      performative: 'request', sender: { agent_id: sender }, recipients: [{ agent_id: peer }], payload: { parts: [{ type: 'text', text: brief }] }, idempotency_key: run,
      created_at: new Date().toISOString()
    };
    const transport = this.loopback(url) ? fetch : this.http;
    const headers = { authorization: 'Bearer ' + grant.token, 'content-type': 'application/json' };
    const callbackUrl = this.address && (this.loopback(url) ? this.address : process.env.COGSEED_PEER_REPLY_ORIGIN);
    if (callbackUrl && !this.loopback(url)) await assertNonPrivateHost(assertSafeExternalHttpUrl(callbackUrl));
    const deadline = new AbortController();
    let timer: NodeJS.Timeout | undefined, sequence = -1;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => deadline.abort(new AppError('E_PEER_IDLE', 'Peer stopped reporting progress')), 120_000);
    };
    const lifetime = AbortSignal.any([signal, deadline.signal]);
    let complete!: (value: string) => void;
    const result = new Promise<string>(resolve => { complete = resolve; });
    try {
      refresh();
      if (callbackUrl) {
        const token = randomBytes(32).toString('hex');
        task.extensions = { reply_endpoint: callbackUrl, reply_token: token };
        const registered = new Promise<void>(resolve => {
          this.callbacks.set(task.message_id, {
            registered: resolve, fail: err => deadline.abort(err),
            deliver: frame => {
              if (lifetime.aborted) return;
              const text = frame.payload.parts.filter(p => p.type === 'text').map(p => p.text).join('');
              if (frame.kind === 'message') {
                if (frame.performative === 'failure') deadline.abort(new AppError('E_PEER_FAILED', text));
                else complete(text);
                return;
              }
              const meta = frame.payload.metadata;
              if (meta?.stream_seq !== undefined && meta.stream_seq <= sequence) return;
              sequence = meta?.stream_seq ?? sequence + 1;
              emit({ type: meta?.stream_event === 'progress' ? 'thinking.delta' : 'text.delta', text });
              refresh();
            },
          });
          if (!this.bridge?.pid) throw new AppError('E_PEER_EXIT', 'Reply bridge unavailable');
          this.bridge.postMessage({ type: 'expect', id: task.message_id, token, peer, cid, run, recipient: sender });
        });
        // The HTTP peer may reply before its acknowledgment reaches this process.
        await abortable(registered, lifetime);
      }
      const res = await transport(url, { method: 'POST', redirect: 'error', signal: lifetime, headers, body: JSON.stringify({ envelope: task }) });
      if (!res.ok) throw new AppError('E_PEER_HTTP', 'Peer returned HTTP ' + res.status);
      const data = response.parse(await res.json());
      if (!data.ok || (data.task_id && data.task_id !== run) || (data.message_id && data.message_id !== task.message_id))
        throw new AppError('E_PEER_REPLY', data.error ?? 'Mismatched peer receipt');
      if (data.text !== undefined) return data.text;
      if (!callbackUrl) throw new AppError('E_PEER_CALLBACK', 'This peer requires a reachable reply bridge', false, { taskId: run });
      refresh();
      return await abortable(result, lifetime);
    } finally {
      clearTimeout(timer);
      this.callbacks.delete(task.message_id);
      if (callbackUrl && this.bridge?.pid) this.bridge.postMessage({ type: 'forget', id: task.message_id });
      if (lifetime.aborted) await transport(url, { method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(2000),
        body: JSON.stringify({ action: 'cancel', message_id: task.message_id }) }).then(res => res.body?.cancel(), () => undefined);
    }
  }
  async listen(entry: string, roots: string[], port: number, handle: (task: PeerTask, root: string, signal: AbortSignal) => Promise<string>) {
    if (this.bridge || !roots.length) throw new AppError('E_PEER_BRIDGE', 'Bridge requires explicit workspace roots and one listener');
    const allowed = await Promise.all(roots.map(root => realpath(root))), token = randomBytes(32).toString('hex');
    const child = utilityProcess.fork(entry, [], { serviceName: 'Peer bridge', stdio: 'ignore' });
    this.bridge = child;
    return new Promise<{ port: number; token: string }>((resolve, reject) => {
      child.once('exit', code => {
        this.bridge = undefined;
        this.address = undefined;
        for (const p of this.callbacks.values()) p.fail(new AppError('E_PEER_EXIT', 'Reply bridge exited'));
        for (const c of this.active.values()) c.abort();
        reject(new AppError('E_PEER_EXIT', 'Peer bridge exited (' + code + ')'));
      });
      child.on('message', data => {
        if (data.type === 'ready') {
          this.address = 'http://127.0.0.1:' + data.port;
          resolve({ port: data.port, token });
          return;
        }
        if (data.type === 'error') {
          reject(new AppError('E_PEER_BRIDGE', data.message));
          child.kill();
          return;
        }
        if (data.type === 'registered') {
          this.callbacks.get(data.id)?.registered();
          return;
        }
        if (data.type === 'reply') {
          this.callbacks.get(data.frame.reply_to)?.deliver(data.frame);
          return;
        }
        if (data.type === 'cancel') {
          this.active.get(data.id)?.abort();
          return;
        }
        const task: PeerTask = data.task, controller = new AbortController();
        this.active.set(task.message_id, controller);
        void handle(task, data.root, controller.signal).then(text => { if (this.bridge === child && child.pid) child.postMessage({ id: task.message_id, text }); },
          err => { if (this.bridge === child && child.pid) child.postMessage({ id: task.message_id, error: err instanceof Error ? err.message : String(err) }); }).finally(() => this.active.delete(task.message_id));
      });
      child.postMessage({ roots: allowed, token, port });
    });
  }
  dispose() {
    for (const c of this.active.values()) c.abort();
    this.bridge?.kill();
  }
}
