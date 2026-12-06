import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { realpath } from 'node:fs/promises';
import { z } from 'zod';
import { envelope, reply } from '../runtime/executors/peer-protocol';
import { isPathAllowed } from '../infra/sandbox';
import { AppError } from '../infra/errors';

function matches(a: Buffer, b: Buffer) { return a.length === b.length && timingSafeEqual(a, b); }
function start(raw: unknown) {
  const config = z.object({ token: z.string().regex(/^[0-9a-f]{64}$/), roots: z.string().array().min(1), port: z.number().int().min(0).max(65535) }).parse(raw);
  const key = Buffer.from('Bearer ' + config.token), port = process.parentPort!;
  const requests = new Map<string, (reply: { text?: string; error?: string }) => void>();
  const callbacks = new Map<string, { token: Buffer; peer: string; cid: string; run: string; recipient: string }>();
  const replay = new Map<string, number>();
  port.on('message', ({ data }) => {
    if (data.type === 'expect') {
      callbacks.set(data.id, { ...data, token: Buffer.from('Bearer ' + data.token) });
      port.postMessage({ type: 'registered', id: data.id });
    } else if (data.type === 'forget') callbacks.delete(data.id);
    else requests.get(data.id)?.(data);
  });
  const server = createServer(async (req, res) => {
    const respond = (status: number, data: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (req.method === 'GET' && req.url === '/healthz') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); return; }
    if (req.method !== 'POST' || req.url !== '/p3394/envelope') return respond(404, { ok: false, error: 'Unknown resource' });
    const bearer = Buffer.from(req.headers.authorization ?? ''), inbound = matches(bearer, key);
    if (!inbound && ![...callbacks.values()].some(c => matches(bearer, c.token))) return respond(401, { ok: false, error: 'Unauthorized' });
    try {
      let bytes = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 65536) return respond(413, { ok: false, error: 'Envelope too large' });
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString());
      if (inbound && body.action === 'cancel') {
        const id = envelope.shape.message_id.parse(body.message_id);
        if (requests.has(id)) port.postMessage({ type: 'cancel', id });
        return respond(200, { ok: true });
      }
      const raw = body.envelope;
      if (!inbound) {
        const frame = reply.parse(raw), binding = callbacks.get(frame.reply_to);
        if (!binding || !matches(binding.token, bearer) || frame.sender.agent_id !== binding.peer || frame.session_id !== binding.cid ||
          frame.task_id !== binding.run || frame.recipients[0]!.agent_id !== binding.recipient)
          return respond(403, { ok: false, error: 'Reply binding mismatch' });
        port.postMessage({ type: 'reply', frame });
        return respond(200, { ok: true, message_id: frame.message_id });
      }
      const task = envelope.parse(raw), root = await realpath(task.extensions?.working_dir ?? config.roots[0]!);
      if (Math.abs(Date.now() - Date.parse(task.created_at)) > 300_000) return respond(400, { ok: false, error: 'Stale request timestamp' });
      if (!await isPathAllowed(root, config.roots)) return respond(403, { ok: false, error: 'Workspace not permitted' });
      if (requests.size >= 32 || requests.has(task.message_id)) return respond(409, { ok: false, error: 'Request active or bridge busy' });
      const replayKey = task.sender.agent_id + ':' + task.idempotency_key, previous = replay.get(replayKey);
      if (previous && Date.now() - previous < 300_000) return respond(409, { ok: false, error: 'Duplicate request' });
      for (const [key, at] of replay) if (Date.now() - at > 300_000) replay.delete(key);
      if (replay.size >= 4096) return respond(429, { ok: false, error: 'Replay window full' });
      replay.set(replayKey, Date.now());
      const result = await new Promise<{ text?: string; error?: string }>((resolve, reject) => {
        requests.set(task.message_id, resolve);
        res.once('close', () => {
          if (!res.writableEnded) {
            port.postMessage({ type: 'cancel', id: task.message_id });
            reject(new AppError('E_PEER_CLOSED', 'Peer disconnected'));
          }
        });
        port.postMessage({ type: 'task', task, root });
      }).finally(() => requests.delete(task.message_id));
      if (result.error) return respond(422, { ok: false, error: result.error });
      respond(200, { ok: true, task_id: task.task_id, text: result.text });
    } catch (err) { if (!res.destroyed) respond(400, { ok: false, error: (err as Error).message }); }
  });
  server.on('error', err => {
    port.postMessage({ type: 'error', message: err.message });
    process.exitCode = 1;
  });
  server.listen(config.port, '127.0.0.1', () => {
    const addr = server.address();
    if (typeof addr === 'object' && addr) port.postMessage({ type: 'ready', port: addr.port });
  });
}
process.parentPort!.once('message', ({ data }) => start(data));
