import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ThreadTimeline } from '@/components/thread/ThreadTimeline';
import { subscribeApprovalPushEvents, useApprovalStore } from '@/stores/approval-store';
import { ThreadHeader } from '@/components/thread/ThreadHeader';
import { useShellStore } from '@/stores/shell-store';
import { useStreamStore } from '@/stores/stream-store';
import { bot, coreReads, host, renderPage } from './renderer-host';

function message(n: number) {
  return { key: String(n), timestamp: new Date(n * 60_000).toISOString(), kind: 'message',
    origin: { spaceId: null }, message: { from: 'user', text: `Message ${n}` } };
}

function measureTimeline() {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute('data-index') ? 136 : 200;
  });
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(200);
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
    return parseFloat((this.firstElementChild as HTMLElement)?.style.height) || 0;
  });
}

describe('thread navigation', () => {
  it('prepends Commander’s cursor pages in chronological order and preserves the viewport anchor', async () => {
    measureTimeline();
    const h = host({ ...coreReads, 'personal_bot.thread_page': p => p.cursor
      ? { items: [message(2), message(1)], nextCursor: null }
      : { items: [message(6), message(5), message(4), message(3)], nextCursor: 'signed/older' } });
    renderPage(<ThreadTimeline bot={{ ...bot, agent_id: 'commander' }} />);
    const older = await screen.findByRole('button', { name: 'Load older messages' });
    const viewport = screen.getByRole('region', { name: 'Thread timeline' });
    viewport.scrollTo = (leftOrOptions?: number | ScrollToOptions, top?: number) => {
      viewport.scrollTop = typeof leftOrOptions === 'number' ? top! : leftOrOptions?.top ?? viewport.scrollTop;
    };
    viewport.scrollTop = 75;
    fireEvent.scroll(viewport);
    const offset = () => {
      const row = screen.getByText('Message 3').closest<HTMLElement>('[data-index]')!;
      return Number(row.style.transform.match(/translateY\(([-\d.]+)px\)/)![1]) - viewport.scrollTop;
    };
    const original = offset();
    fireEvent.click(older);
    await screen.findByText('Message 1');
    expect(screen.getAllByText(/^Message \d/).map(el => el.textContent)).toEqual(
      [1, 2, 3, 4, 5, 6].map(n => `Message ${n}`));
    expect(offset()).toBe(original);
    expect(h.invoke).toHaveBeenCalledWith('personal_bot.thread_page',
      { assistantId: 'commander', filter: { kind: 'all-readable-spaces' }, limit: 50, cursor: 'signed/older' });
    expect(older).not.toBeInTheDocument();
  });

  it('reveals the jump pill beyond 160px and scrolls the virtual viewport to its latest row', async () => {
    measureTimeline();
    host({ ...coreReads, 'personal_bot.thread_page': () => ({ items: [6, 5, 4, 3, 2, 1].map(message), nextCursor: null }) });
    renderPage(<ThreadTimeline bot={bot} />);
    const viewport = await screen.findByRole('region', { name: 'Thread timeline' });
    const bottom = viewport.scrollHeight - viewport.clientHeight;
    const scrollTo = vi.fn(() => { viewport.scrollTop = bottom; });
    viewport.scrollTo = scrollTo;
    viewport.scrollTop = bottom - 160;
    fireEvent.scroll(viewport);
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull();
    viewport.scrollTop -= 1;
    fireEvent.scroll(viewport);
    fireEvent.click(screen.getByRole('button', { name: 'Jump to latest' }));
    expect(scrollTo).toHaveBeenCalledWith({ top: bottom, behavior: 'smooth' });
    fireEvent.scroll(viewport);
    expect(viewport.scrollTop).toBe(bottom);
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull();
  });

  it('keeps the original send time visible as assistant deltas arrive', async () => {
    measureTimeline();
    const h = host({ ...coreReads, 'groupChat.send': () => ({ ok: true }),
      'personal_bot.thread_pin': p => ({ cid: 'chat', requestId: p.requestId, attachments: [] }) });
    const started = new Date('2026-03-01T10:20:00Z');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(started);
      renderPage(<ThreadTimeline bot={bot} />);
      act(() => { void useStreamStore.getState().sendMessage({ botId: bot.agent_id, spaceId: null, content: 'Start here' }); });
      await screen.findByText('Start here');
      await waitFor(() => expect(h.streams.has('groupChat.events')).toBe(true));
      vi.setSystemTime(new Date('2026-03-01T10:25:00Z'));
      act(() => h.streams.get('groupChat.events')!.emit({ type: 'process', data: { type: 'delta', text: 'Still working' } }));
      await screen.findByText('Still working');
      expect(screen.getByText(started.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))).toBeVisible();
      expect(useStreamStore.getState().activeByBot[bot.agent_id]?.startedAt).toBe(started.toISOString());
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['groupChat.events', 'conversations.sendStream'] as const)('shows live stderr on its tool step from %s', async channel => {
    measureTimeline();
    const h = host({ ...coreReads, 'groupChat.send': () => ({ ok: true }),
      'personal_bot.thread_pin': p => ({ cid: 'output-chat', requestId: p.requestId, attachments: [] }) });
    renderPage(<ThreadTimeline bot={bot} />);
    act(() => { void useStreamStore.getState().sendMessage({ botId: bot.agent_id, spaceId: null, content: 'Build',
      ...(channel === 'conversations.sendStream' && { executionConfig: { model: 'test' } }) }); });
    await waitFor(() => expect(h.streams.has(channel)).toBe(true));
    const stream = h.streams.get(channel)!;
    act(() => stream.emit({ type: 'tool.output', actorId: 'builder', id: 'c', name: 'bash', stream: 'stderr', text: 'starting\nchecking types\n' }));
    const output = await screen.findByRole('button', { name: 'Output', expanded: true });
    expect(screen.getByText('bash')).toBeVisible();
    const consoleId = output.getAttribute('aria-controls')!;
    expect(document.getElementById(consoleId)?.textContent).toBe('starting\nchecking types\n');
    act(() => stream.emit({ type: 'tool.output', actorId: 'builder', id: 'c', name: 'bash', stream: 'stdout', text: 'working' }));
    await waitFor(() => expect(document.getElementById(consoleId)?.textContent).toBe('starting\nchecking types\nworking'));
    const end = { type: 'process', data: { type: 'tool', event: { stream: 'tool',
      data: { actorId: 'builder', id: 'c', name: 'bash', phase: 'end', isError: true } } } };
    act(() => stream.emit(channel === 'groupChat.events' ? end : { type: 'event', event: { stream: 'group', data: end } }));
    await waitFor(() => expect(output).toHaveAttribute('aria-expanded', 'false'));
    fireEvent.click(output);
    expect(document.getElementById(consoleId)?.textContent).toBe('starting\nchecking types\nworking');
    expect(screen.getAllByText('bash')).toHaveLength(1);
    if (channel === 'groupChat.events') {
      const chunk = (text: string) => stream.emit({ type: 'tool.output', actorId: 'builder', id: 'c', name: 'bash', stream: 'stdout', text });
      act(() => chunk(Array.from({ length: 45 }, (_, i) => 'line-' + i + '\n').join('')));
      await waitFor(() => expect(document.getElementById(consoleId)?.textContent?.split('\n')[0]).toBe('line-5'));
      act(() => chunk('测'.repeat(2000)));
      await waitFor(() => expect(document.getElementById(consoleId)?.textContent).toBe('测'.repeat(1365)));
    }
  });

  it('searches active history, distinguishing all spaces from the default and named spaces', async () => {
    const h = host({ ...coreReads, 'personal_bot.thread_search': p => ({
      results: p.query === 'missing' ? [] : [{ cid: 'cid', msg_index: 2, conv_title: 'Archive', snippet: `hit in ${String(p.spaceId)}` }],
    }) });
    renderPage(<ThreadHeader bot={bot} />);
    fireEvent.click(screen.getByTitle('Search thread'));
    const input = screen.getByRole('searchbox');
    fireEvent.change(input, { target: { value: '  budget  ' } });
    fireEvent.submit(input.closest('form')!);
    await screen.findByText('hit in undefined');
    expect(screen.getByRole('status')).toHaveTextContent('1 hit');
    expect(h.invoke).toHaveBeenCalledWith('personal_bot.thread_search', { assistantId: bot.agent_id, query: 'budget' });
    fireEvent.click(screen.getByRole('button', { name: /Default Space/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Current Space' }));
    await screen.findByText('hit in null');
    act(() => useShellStore.getState().setBotSpace(bot.agent_id, 'lab'));
    await screen.findByText('hit in lab');
    expect(screen.queryByText('hit in null')).toBeNull();
    fireEvent.change(input, { target: { value: 'missing' } });
    fireEvent.submit(input.closest('form')!);
    expect(await screen.findByText('No messages match “missing”.')).toBeVisible();
    fireEvent.keyDown(input, { key: 'Escape', isComposing: true });
    expect(input).toBeVisible();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Close' }), { key: 'Escape' });
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.getByTitle('Search thread')).toHaveFocus();
  });

  it('coalesces live dashboard changes and releases the stream on hide and unmount', async () => {
    const h = host(coreReads);
    const page = renderPage(<ThreadTimeline bot={bot} />);
    await screen.findByText('Start working with Assistant A');
    const reads = () => h.invoke.mock.calls.filter(([channel]) => channel === 'personal_bot.thread_tasks').length;
    const initial = reads();
    const watch = h.streams.get('cogseed.dashboard.watch')!;
    act(() => { for (let n = 0; n < 5; n++) watch.emit({ type: 'change' }); });
    await waitFor(() => expect(reads()).toBe(initial + 1));
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    fireEvent(document, new Event('visibilitychange'));
    expect(watch.cancel).toHaveBeenCalledOnce();
    hidden.mockReturnValue(false);
    fireEvent(document, new Event('visibilitychange'));
    const resumed = h.streams.get('cogseed.dashboard.watch')!;
    expect(resumed).not.toBe(watch);
    await waitFor(() => expect(reads()).toBe(initial + 2));
    page.unmount();
    expect(resumed.cancel).toHaveBeenCalledOnce();
  });
});

it('retains the conversation and connector arguments for a bridge approval shown in the thread', async () => {
  measureTimeline();
  const h = host({ ...coreReads, 'bridge.permission_response': () => ({ ok: true }) });
  const off = subscribeApprovalPushEvents();
  try {
    renderPage(<ThreadTimeline bot={bot} />);
    act(() => h.pushes.get('bridge:permission')!({ request_id: 'review', agent_id: bot.agent_id, cid: 'conversation',
      connector_id: 'docs', tool_name: 'lookup', arguments: { term: 'report' } }));
    expect(await screen.findByText('lookup')).toBeVisible();
    expect(useApprovalStore.getState().items.find(i => i.id === 'review')).toMatchObject({ cid: 'conversation', arguments: { term: 'report' } });
    await act(async () => useApprovalStore.getState().resolveApproval('review', 'deny'));
  } finally { off(); }
});

it('collects typed connector input and keeps file approvals compatible with persistent decisions', async () => {
  measureTimeline();
  const h = host({ ...coreReads, 'actionApproval.respond': () => ({ ok: true }) });
  const off = subscribeApprovalPushEvents();
  try {
    renderPage(<ThreadTimeline bot={bot} />);
    const push = h.pushes.get('action-approval:request')!;
    act(() => push({ request_id: 'form', agent_name: 'Local connector', title: 'Choose a destination', persistable: true,
      requestedSchema: { type: 'object', properties: { city: { type: 'string', title: 'City' }, days: { type: 'integer', default: 3 } }, required: ['city'] } }));
    const city = await screen.findByRole('textbox', { name: /City/ });
    fireEvent.click(screen.getByRole('button', { name: 'Always Allow' }));
    expect(h.invoke.mock.calls.some(([channel]) => channel === 'actionApproval.respond')).toBe(false);
    fireEvent.change(city, { target: { value: 'Paris' } });
    const allowOnce = screen.getByRole<HTMLButtonElement>('button', { name: 'Allow Once' });
    expect(allowOnce.form).toBe(city.closest('form'));
    act(() => allowOnce.form!.requestSubmit());
    await waitFor(() => expect(h.invoke).toHaveBeenCalledWith('actionApproval.respond', {
      request_id: 'form', approved: true, decision: 'allow_once', content: { city: 'Paris', days: 3 }
    }));
    act(() => push({ request_id: 'file', title: 'Edit report', persistable: true }));
    fireEvent.click(await screen.findByRole('button', { name: 'Always Allow' }));
    await waitFor(() => expect(h.invoke).toHaveBeenCalledWith('actionApproval.respond', {
      request_id: 'file', approved: true, decision: 'allow_always'
    }));
    act(() => h.pushes.get('bash:permission')!({ request_id: 'windows', command: 'Get-Location', persistable: false }));
    await screen.findByText('Get-Location');
    expect(screen.queryByRole('button', { name: 'Always Allow' })).toBeNull();
  } finally { off(); }
});
