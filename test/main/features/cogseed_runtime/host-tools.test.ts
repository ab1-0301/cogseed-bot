import { describe, expect, it } from 'vitest';

import { createRuntimeHostToolClient } from '../../../../src/main/features/cogseed_runtime/kernel/tools/host-tools';

describe('Runtime host tool client', () => {
  it('correlates host results and rejects an aborted call', async () => {
    const sent: any[] = [];
    const client = createRuntimeHostToolClient((message) => sent.push(message));
    const call = client.call({
      requestId: 'req-host-A',
      runtimeSessionId: 'mruntime-host-A',
      name: 'office_read',
      input: { path: '/tmp/a.docx' },
    });
    expect(sent[0]).toMatchObject({ type: 'host_tool_call', request_id: 'req-host-A', name: 'office_read' });
    expect(client.resolve({
      type: 'host_tool_result', request_id: 'req-host-A', runtime_session_id: 'mruntime-host-A',
      call_id: sent[0].call_id, content: 'ok',
    })).toBe(true);
    await expect(call).resolves.toEqual({ content: 'ok', isError: false });

    const controller = new AbortController();
    const aborted = client.call({
      requestId: 'req-host-B', runtimeSessionId: 'mruntime-host-B', name: 'browser_snapshot', input: {}, signal: controller.signal,
    });
    controller.abort();
    await expect(aborted).rejects.toThrow(/aborted/i);
  });
});

 it('preserves machine correction evidence across the host JSONL reply', async () => {
  const sent: any[] = [];
  const client = createRuntimeHostToolClient(message => sent.push(message));
  const call = client.call({ requestId: 'req-correction', runtimeSessionId: 'mruntime-correction', name: 'transcript_glossary_apply', input: {} });
  const correction = { state: 'needs_confirmation' as const, docId: 'meeting', sourceHash: 'abc' };
  client.resolve(JSON.parse(JSON.stringify({ type: 'host_tool_result', request_id: 'req-correction', runtime_session_id: 'mruntime-correction', call_id: sent[0].call_id, content: 'draft', correction })));
  await expect(call).resolves.toMatchObject({ correction });
});

it('checks the full result identity and ignores duplicates without consuming a valid waiter', async () => {
  const sent: any[] = [];
  const client = createRuntimeHostToolClient(frame => sent.push(frame));
  const pending = client.call({ requestId: 'req-matrix', runtimeSessionId: 'mruntime-matrix', name: 'publish_outputs', input: {} });
  const valid = { ...sent[0], type: 'host_tool_result' as const, content: 'valid' };
  const accepted = [
    client.resolve({ ...valid, request_id: 'other' }),
    client.resolve({ ...valid, runtime_session_id: 'other' }),
    client.resolve({ ...valid, call_id: 'other' }),
    client.resolve({ call_id: valid.call_id, content: 'missing identity' } as never),
  ];
  client.resolve(valid);
  await pending;
  expect(accepted).toEqual([false, false, false, false]);
  expect(client.resolve(valid)).toBe(false);
});

it('keeps cancellation local for an old host without the advertised capability', async () => {
  const frames: any[] = [];
  const client = createRuntimeHostToolClient(frame => frames.push(frame), { canCancel: () => false });
  const controller = new AbortController();
  const pending = client.call({ requestId: 'req-old', runtimeSessionId: 'mruntime-old', name: 'publish_outputs', input: {}, signal: controller.signal });
  controller.abort();
  await expect(pending).rejects.toThrow(/aborted/);
  expect(frames.map(frame => frame.type)).toEqual(['host_tool_call']);
});

it('rejects foreign remote cancels and accepts an exact cancel only once', async () => {
  const frames: any[] = [];
  const client = createRuntimeHostToolClient(frame => frames.push(frame));
  const pending = client.call({ requestId: 'req-cancel-matrix', runtimeSessionId: 'mruntime-cancel-matrix', name: 'publish_outputs', input: {} });
  const id = frames[0].call_id;
  expect(client.cancel(id, 'run_end', { request_id: 'foreign', runtime_session_id: 'mruntime-cancel-matrix' })).toBe(false);
  expect(client.cancel(id, 'run_end', { request_id: 'req-cancel-matrix', runtime_session_id: 'foreign' })).toBe(false);
  expect(client.cancel(id, 'run_end', { request_id: 'req-cancel-matrix', runtime_session_id: 'mruntime-cancel-matrix' })).toBe(true);
  await expect(pending).rejects.toThrow(/cancelled/);
  expect(client.cancel(id)).toBe(false);
});
