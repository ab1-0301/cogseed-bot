/** Execute the gateway's actual admission/cancel/handler blocks in a VM.
 * No gateway process, socket, CLI, workspace or model is launched. */
import { describe, it, expect, vi } from 'vitest';
import * as vm from 'node:vm';
const { gatewayHarness, parseShimFrames, runW3a } = require('../fixtures/shim-cancel-driver.cjs');
const harness = () => gatewayHarness(vi);
describe('F3a gateway cancel admission', () => {
  it('cancels an already admitted queued task before runtime deliver', async () => {
    const h = harness(); h.admit();
    await h.cancel({ ...h.original, message_id: 'm1:cancel', kind: 'control', performative: 'cancel' });
    await h.run();
    expect(h.deliver).not.toHaveBeenCalled();
    expect(h.replies[0].text).toContain('取消');
  });
  it('retains the marker across async pre-admission setup and never delivers afterwards', async () => {
    const h = harness(); h.admit();
    const release = h.holdOpen(); const running = h.run();
    await vi.waitFor(() => expect(h.openSeen()).toBe(true));
    await h.cancel({ ...h.original, message_id: 'm1:cancel' });
    release(); await running;
    expect(h.deliver).not.toHaveBeenCalled();
  });
  it('rejects wrong sender/session/message and unknown future tasks without poisoning later admission', async () => {
    const h = harness(); h.admit();
    for (const bad of [{ session_id: 'wrong' }, { sender: { agent_id: 'wrong' } }, { payload: { parts: [{ type: 'control', data: { message_id: 'wrong' } }] } }, { task_id: 'future' }]) {
      await h.cancel({ ...h.original, message_id: 'm1:cancel', ...bad });
    }
    await h.run();
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.replies.slice(0, 4).every((r: { text: string }) => !r.text.includes('已取消'))).toBe(true);
    expect(vm.runInContext('cancelledTasks.size', h.context)).toBe(0);
  });
});

describe('W3a WorkBuddy fatal auth', () => {
  it('real failed frame rejects SscliRuntime pending and actual admitted handler emits only an error without success memory', async () => {
    const capture = runW3a('auth');
    const parsed = parseShimFrames(capture.frames);
    await expect(parsed.completion).rejects.toThrow('p3394_workbuddy_auth_required');
    expect(parsed.runtime.pending.size).toBe(0);
    const h = harness();
    h.admit();
    h.deliver.mockImplementation(() => parseShimFrames(capture.frames).completion);
    await h.run();
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.deliver.mock.calls[0][3].taskId).toBe('task1');
    expect(h.replies.map((r: { text: string }) => r.text)).toEqual(['[p3394_gateway_error] p3394_workbuddy_auth_required']);
    expect(h.remember).not.toHaveBeenCalled();
    expect(vm.runInContext('admittedTasks.size', h.context)).toBe(0);
  });
});
