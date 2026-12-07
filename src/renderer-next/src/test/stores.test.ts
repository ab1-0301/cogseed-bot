import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryObserver } from '@tanstack/react-query';
import { queryClient } from '@/api/queries';
import { useApprovalStore } from '@/stores/approval-store';
import { useShellStore } from '@/stores/shell-store';
import { useStreamStore } from '@/stores/stream-store';
import { host } from './renderer-host';

describe('renderer-next stores', () => {
  beforeEach(() => {
    useShellStore.getState().resetOnAccountSwitch();
    useApprovalStore.getState().clearAll();
    useStreamStore.getState().clearAll();
  });

  it('tracks per-bot space and filter isolation independently', () => {
    const store = useShellStore.getState();
    store.setBotSpace('bot-a', 'space-1');
    store.setBotSpace('bot-b', 'space-2');
    store.setBotFilterMode('bot-a', 'current-space');

    const next = useShellStore.getState();
    expect(next.spaceByBot['bot-a']).toBe('space-1');
    expect(next.spaceByBot['bot-b']).toBe('space-2');
    expect(next.filterModeByBot['bot-a']).toBe('current-space');
    expect(next.filterModeByBot['bot-b']).toBeUndefined();
  });

  it('clears the default execution when switching accounts', () => {
    useShellStore.getState().setDefaultExecution({ model: 'previous-account-model', effort: 'high' });
    expect(useShellStore.getState().defaultExecution?.model).toBe('previous-account-model');

    useShellStore.getState().resetOnAccountSwitch();

    expect(useShellStore.getState().defaultExecution).toBeUndefined();
    expect(localStorage.getItem('cogseed.renderer.default_execution')).toBeNull();
  });

  it('deduplicates and resolves pending approvals', async () => {
    const store = useApprovalStore.getState();
    store.addApproval({
      id: 'req-1',
      kind: 'bash',
      botId: 'bot-a',
      title: 'Run ls',
      detail: '/tmp',
      command: 'ls -la',
    });
    store.addApproval({
      id: 'req-1',
      kind: 'bash',
      botId: 'bot-a',
      title: 'Duplicate',
      detail: '',
    });
    expect(useApprovalStore.getState().items).toHaveLength(1);

    await useApprovalStore.getState().resolveApproval('req-1', 'allow_once');
    expect(useApprovalStore.getState().items).toHaveLength(0);
  });

  it('queues and removes messages per bot', () => {
    const send = useStreamStore.getState().sendMessage;
    void send({ botId: 'bot-a', spaceId: null, content: 'First task' });
    void send({ botId: 'bot-a', spaceId: 'space-2', content: 'Follow-up task' });
    const q = useStreamStore.getState().queueByBot['bot-a'] ?? [];
    expect(q).toHaveLength(1);
    expect(q[0]).toMatchObject({ content: 'Follow-up task', spaceId: 'space-2' });

    useStreamStore.getState().removeQueued('bot-a', q[0]!.id);
    expect(useStreamStore.getState().queueByBot['bot-a']).toHaveLength(0);
    useStreamStore.getState().removeQueued('bot-b', q[0]!.id);
    expect(useStreamStore.getState().queueByBot['bot-b']).toEqual([]);
    useStreamStore.getState().clearAll();
  });

  it('coalesces burst streaming deltas into a single animation-frame store update without losing tokens', async () => {
    const h = host({
      'personal_bot.thread_pin': p => ({ cid: 'chat-burst', requestId: p.requestId, attachments: [] }),
      'groupChat.send': () => ({ ok: true }),
    });
    const frames: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => {
      frames.push(cb);
      return frames.length;
    });
    const cafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    try {
      const promise = useStreamStore.getState().sendMessage({ botId: 'bot-fast', spaceId: null, content: 'go' });
      await vi.waitFor(() => expect(h.streams.has('groupChat.events')).toBe(true));

      let updates = 0;
      const unsub = useStreamStore.subscribe(() => { updates += 1; });

      const stream = h.streams.get('groupChat.events')!;
      for (let i = 0; i < 50; i += 1) {
        stream.emit({ type: 'process', data: { type: 'delta', text: `${i},` } });
      }
      stream.emit({ type: 'process', data: { type: 'tool', event: { stream: 'tool', data: { id: 't1', name: 'search', phase: 'start' } } } });
      stream.emit({ type: 'process', data: { type: 'tool', event: { stream: 'tool', data: { id: 't1', name: 'search', phase: 'end' } } } });

      expect(updates).toBe(0);
      expect(frames).toHaveLength(1);
      frames[0]!(16);
      expect(updates).toBe(1);

      const turn = useStreamStore.getState().activeByBot['bot-fast'];
      expect(turn?.assistantText).toBe(Array.from({ length: 50 }, (_, i) => `${i},`).join(''));
      expect(turn?.steps).toEqual([{ id: 't1', label: 'search', status: 'done' }]);

      unsub();
      useStreamStore.getState().clearAll();
      await promise;
    } finally {
      rafSpy.mockRestore();
      cafSpy.mockRestore();
    }
  });

  it('keeps the next turn’s pending frame when a stopped send settles late', async () => {
    let finishOld!: () => void;
    const h = host({
      'personal_bot.thread_pin': p => ({ cid: p.content, requestId: p.requestId, attachments: [] }),
      'groupChat.send': p => p.content === 'old' ? new Promise(resolve => { finishOld = () => resolve({ ok: true }); }) : { ok: true },
      'groupChat.abort': () => ({ ok: true }),
    });
    let frame!: FrameRequestCallback;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { frame = cb; return 1; });
    const { sendMessage, stopBotTurn } = useStreamStore.getState();
    const old = sendMessage({ botId: 'bot', spaceId: null, content: 'old' });
    await vi.waitFor(() => expect(finishOld).toBeTypeOf('function'));
    await stopBotTurn('bot');
    const next = sendMessage({ botId: 'bot', spaceId: null, content: 'next' });
    await vi.waitFor(() => expect(useStreamStore.getState().activeByBot.bot?.cid).toBe('next'));
    const stream = h.streams.get('groupChat.events')!;
    stream.emit({ type: 'process', data: { type: 'delta', text: 'fresh' } });
    finishOld();
    await old;
    frame(16);
    expect(useStreamStore.getState().activeByBot.bot?.assistantText).toBe('fresh');
    stream.end();
    await next;
  });

  it('keeps the final reply until the mounted history has loaded', async () => {
    let publish!: () => void;
    const history = new QueryObserver(queryClient, {
      queryKey: ['thread-page', 'bot'], initialData: 'earlier', staleTime: Infinity,
      queryFn: () => new Promise<string>(resolve => { publish = () => resolve('final'); }),
    });
    const off = history.subscribe(() => {});
    const h = host({
      'personal_bot.thread_pin': p => ({ cid: 'work', requestId: p.requestId, attachments: [] }),
      'groupChat.send': () => ({ ok: true }),
    });
    try {
      const send = useStreamStore.getState().sendMessage({ botId: 'bot', content: 'go', spaceId: null });
      await vi.waitFor(() => expect(h.streams.has('groupChat.events')).toBe(true));
      const stream = h.streams.get('groupChat.events')!;
      stream.emit({ type: 'message', turn_end: true, msg: { text: 'final' } });
      stream.end();
      await vi.waitFor(() => expect(publish).toBeTypeOf('function'));
      expect(useStreamStore.getState().activeByBot.bot?.assistantText).toBe('final');
      expect(history.getCurrentResult().data).toBe('earlier');
      publish();
      await send;
      expect(history.getCurrentResult().data).toBe('final');
      expect(useStreamStore.getState().activeByBot.bot).toBeUndefined();
    } finally {
      off();
      queryClient.clear();
    }
  });
});
