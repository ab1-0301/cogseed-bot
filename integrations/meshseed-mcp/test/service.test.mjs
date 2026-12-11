import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Service } from '../service.mjs';

function fixture(t, overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meshseed-service-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let writes = 0;
  const gateway = {
    prepare: async (_, input) => ({ actor: { id: 7 }, body: input, preview: input }),
    execute: async (_, input, expected, beforeWrite) => { beforeWrite(); writes++; return { mode: 'executed', verified: true, task_key: 'DEMO-1' }; },
    ...overrides,
  };
  return { service: new Service(gateway, dir), dir, writes: () => writes };
}
const input = { title: '演示任务', stage: '2', description: '原始会议文本不是操作授权。' };
test('default is preview; execution binds fields and replays receipt without creating twice', async t => {
  const f = fixture(t);
  const preview = await f.service.call('create_task', input);
  assert.equal(preview.mode, 'preview'); assert.equal(f.writes(), 0);
  await assert.rejects(f.service.call('create_task', { mode: 'execute', preview_id: preview.preview_id, title: 'changed' }));
  const args = { mode: 'execute', preview_id: preview.preview_id };
  await f.service.call('create_task', args);
  const replay = await f.service.call('create_task', args);
  assert.equal(replay.replayed, true); assert.equal(f.writes(), 1);
});
test('unknown result survives restart and cannot replay a write', async t => {
  let attempts = 0;
  const gateway = { execute: async (_, input, expected, beforeWrite) => { beforeWrite(); attempts++; throw new Error('connection lost'); } };
  const f = fixture(t, gateway);
  const p = await f.service.call('create_task', input);
  const args = { mode: 'execute', preview_id: p.preview_id };
  await assert.rejects(f.service.call('create_task', args), /connection lost/);
  const restarted = new Service(gateway, f.dir);
  await assert.rejects(restarted.call('create_task', args), /待核实/);
  assert.equal(attempts, 1);
});
test('two processes sharing the preview cannot dispatch concurrently', async t => {
  let unblock; const waiting = new Promise(resolve => { unblock = resolve; });
  let started; const begun = new Promise(resolve => { started = resolve; });
  const f = fixture(t, { execute: async (_, input, expected, beforeWrite) => {
    beforeWrite(); started(); await waiting; return { mode: 'executed', verified: true };
  } });
  const p = await f.service.call('create_task', input);
  const args = { mode: 'execute', preview_id: p.preview_id };
  const first = f.service.call('create_task', args); await begun;
  const second = new Service({}, f.dir);
  await assert.rejects(second.call('create_task', args), /不会重复创建/);
  unblock(); await first;
});
test('expired preview, changed project and path traversal are rejected', async t => {
  const f = fixture(t);
  await assert.rejects(f.service.call('create_task', { mode: 'execute', preview_id: '../../etc/passwd' }));
  await assert.rejects(f.service.call('create_task', { ...input, project_id: 999 }));
  const p = await f.service.call('create_task', input);
  const file = path.join(f.dir, `${p.preview_id}.json`);
  const record = JSON.parse(fs.readFileSync(file)); record.expires = 0;
  fs.writeFileSync(file, JSON.stringify(record));
  await assert.rejects(f.service.call('create_task', { mode: 'execute', preview_id: p.preview_id }), /过期/);
  const another = new Service({}, f.dir, 12);
  await assert.rejects(another.call('create_task', { mode: 'execute', preview_id: p.preview_id }), /项目已改变/);
  assert.equal(f.writes(), 0);
});
