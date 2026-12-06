import { symlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context } from '@earendil-works/pi-ai';
import { expect, it } from 'vitest';
import type { AppContainer } from '../../src/main/app/container';
import { WorkspaceCheckpoints } from '../../src/main/domains/checkpoints';
import { abortable, type Push } from '../../src/main/infra/events';
import { threadRoutes } from '../../src/main/ipc/thread';
import { ApprovalBroker } from '../../src/main/orchestration/approval-broker';
import { PermissionPolicy } from '../../src/main/orchestration/permission-policy';
import { TurnOrchestrator } from '../../src/main/orchestration/turn-orchestrator';
import { ExecutionKernel } from '../../src/main/runtime/kernel';
import { isTerminal, type RunEvent } from '../../src/main/runtime/events';
import { textOf } from '../../src/main/runtime/context';
import type { PushEvent } from '../../src/shared/ipc-contract';
import { answer, fixture, gateway } from './fixtures';

const unused = () => { throw new Error('Unexpected executor'); };
const hold: ReturnType<typeof answer>['content'] = [{ type: 'toolCall', name: 'hold', id: 'gate', arguments: {} }];
function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function setup() {
  const f = await fixture(), cid = f.threads.create('personal-assistant', null, 'Work');
  const batch = latch(), release = latch();
  const contexts: Context[] = [], returned: PushEvent<'conversations:turn-control'>[] = [];
  const push: Push = (channel, event) => {
    if (channel === 'conversations:turn-control' && 'runId' in event) returned.push(event);
  };
  const kernel = new ExecutionKernel(gateway(ctx => {
    contexts.push(ctx);
    if (contexts.length === 1) return answer(hold, 'toolUse');
    return answer([{ type: 'text', text: 'Working on ' + textOf(ctx.messages.at(-1)!) }]);
  }), {
    models: () => [], readOnly: () => true,
    execute: async (_name, _value, ctx) => {
      batch.resolve();
      await abortable(release.promise, ctx.signal);
      return { text: 'batch result', isError: false };
    }
  });
  const approvals = new ApprovalBroker(new PermissionPolicy(f.db), push, unused);
  const turns = new TurnOrchestrator(f.db, f.threads, f.bots, f.spaces, f.settings, approvals, kernel,
    { run: unused }, { run: unused }, join(f.root, 'data'), push);
  return { f, cid, batch, release, contexts, returned, turns, close: async () => { await turns.dispose(); approvals.dispose(); await f.close(); } };
}

it('records steering after the tool result and runs follow-ups one at a time after completion', async () => {
  const { f, cid, batch, release, contexts, turns, close } = await setup();
  const controller = new AbortController(), events: RunEvent[] = [];
  const watch = (async () => {
    for await (const { event } of turns.watch(cid, true, controller.signal)) events.push(event);
  })();
  try {
    const run = turns.send({ cid, content: 'the original request' });
    await batch.promise;
    const steering = turns.steer(cid, 'the revised request');
    const first = turns.followUp(cid, 'first follow-up'), second = turns.followUp(cid, 'second follow-up');
    expect(steering).toMatchObject({ mode: 'steered', runId: run.id, messageId: expect.any(String) });
    expect(first).toMatchObject({ mode: 'queued', runId: run.id });
    expect(second).toMatchObject({ mode: 'queued', runId: run.id });
    release.resolve();
    await expect(run.result).resolves.toBe('Working on the revised request');
    await watch;
    expect(events.filter(isTerminal)).toHaveLength(3);
    expect(events.slice(0, 3).map(ev => ev.type)).toEqual(['tool.start', 'tool.result', 'turn.steered']);
    expect(contexts.map(ctx => textOf(ctx.messages.at(-1)!))).toEqual(['the original request', 'the revised request', 'first follow-up', 'second follow-up']);
    expect(contexts[1]!.messages.map(m => m.role)).toEqual(['user', 'assistant', 'toolResult', 'user']);
    expect(contexts[2]!.messages.map(m => m.role)).toEqual(['user', 'assistant', 'toolResult', 'user', 'assistant', 'user']);
    const persisted = f.db.prepare("SELECT id,text,json_extract(metadata,'$.runId') runId FROM messages WHERE json_extract(metadata,'$.steering')=1").get();
    expect(persisted).toEqual({ id: steering.mode === 'steered' && steering.messageId, text: 'the revised request', runId: run.id });
    const steps = f.db.prepare("SELECT json_extract(message,'$.role') role FROM model_steps WHERE run_id=? ORDER BY seq").all(run.id);
    expect(steps.map(row => row.role)).toEqual(['assistant', 'toolResult', 'user', 'assistant']);
  } finally { controller.abort(); await watch; await close(); }
});

it('returns every unconsumed item on abort and starts a fresh turn when idle', async () => {
  const { f, cid, batch, contexts, returned, turns, close } = await setup();
  try {
    const run = turns.send({ cid, content: 'slow' });
    await batch.promise;
    const steer = turns.steer(cid, 'redirect'), follow = turns.followUp(cid, 'later');
    const behind = turns.send({ cid, content: 'independent queued turn' });
    const original = f.threads.branches(cid);
    expect(original.nodes.map(node => node.preview)).toEqual(['slow']);
    turns.abort(cid);
    const retry = turns.followUp(cid, 'fresh');
    expect(retry.mode).toBe('started');
    await expect(run.result).rejects.toMatchObject({ code: 'E_ABORT' });
    await expect(behind.result).rejects.toMatchObject({ code: 'E_ABORT' });
    expect(returned).toEqual([{ type: 'turn.unconsumed', cid, runId: run.id,
      steering: [{ id: steer.mode === 'steered' && steer.messageId, content: 'redirect' }],
      followUps: [{ id: follow.mode === 'queued' && follow.id, content: 'later' }] }]);
    expect(f.threads.branches(cid).nodes.some(node => node.preview === 'redirect')).toBe(false);
    const controller = new AbortController();
    try {
      for await (const { event } of turns.watch(cid, true, controller.signal)) {
        if (isTerminal(event)) expect(event.type).toBe('turn.completed');
      }
    } finally { controller.abort(); }
    expect(contexts.map(ctx => ctx.messages.map(textOf))).toEqual([['slow'], ['fresh']]);
  } finally { await close(); }
});

it('refuses revert through a workspace alias during another thread and excludes new turns during restoration', async () => {
  const { f, cid, batch, release, turns, close } = await setup();
  const other = f.threads.create('personal-assistant', null, 'Restore'), alias = join(f.root, 'alias');
  try {
    await symlink(f.paths.workspace, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const checkpoints = new WorkspaceCheckpoints(f.db, f.paths.local);
    const routes = threadRoutes({ user: { threads: f.threads, spaces: f.spaces, turns, checkpoints } } as AppContainer);
    const run = turns.send({ cid, content: 'hold' }, { workspace: alias });
    await batch.promise;
    await expect(routes['checkpoints.revert']({ cid: other, checkpointId: 'busy' })).rejects.toMatchObject({ code: 'E_THREAD_BUSY' });
    release.resolve();
    await run.result;
    await turns.whileWorkspaceIdle(alias, async () => {
      await expect(turns.send({ cid: other, content: 'overlap' }).result).rejects.toMatchObject({ code: 'E_THREAD_BUSY' });
    });
  } finally { await close(); }
});

it('returns a late worker acknowledgement to the caller when abort already won', async () => {
  const f = await fixture(), cid = f.threads.create('personal-assistant', null, 'Delayed worker');
  const started = latch(), release = latch(), returned: RunEvent[] = [];
  const approvals = new ApprovalBroker(new PermissionPolicy(f.db), () => undefined, unused);
  const native: Pick<ExecutionKernel, 'run'> = { async run(input, emit) {
    started.resolve();
    await release.promise;
    const [message] = input.drainSteer!();
    emit({ type: 'turn.steered', ...message! });
    input.ctx.signal.throwIfAborted();
    return '';
  } };
  const turns = new TurnOrchestrator(f.db, f.threads, f.bots, f.spaces, f.settings, approvals, native, { run: unused }, { run: unused },
    f.root, (topic, payload) => { if (topic === 'conversations:turn-control' && 'steering' in payload) returned.push(payload); });
  try {
    const run = turns.send({ cid, content: 'original' });
    await started.promise;
    const before = f.threads.branches(cid);
    const steer = turns.steer(cid, 'late instruction');
    turns.abort(cid);
    release.resolve();
    await expect(run.result).rejects.toMatchObject({ code: 'E_ABORT' });
    expect(f.threads.branches(cid)).toEqual(before);
    expect(returned).toMatchObject([{ steering: [{ id: steer.mode === 'steered' && steer.messageId, content: 'late instruction' }] }]);
  } finally { await turns.dispose(); approvals.dispose(); await f.close(); }
});
