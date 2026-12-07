import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { Composer } from '@/components/thread/Composer';
import { useShellStore } from '@/stores/shell-store';
import { bot, coreReads, host, renderPage } from './renderer-host';

const scope = { assistantId: bot.agent_id, spaceId: null };
const binding = { draftCid: 'draft-a', bindingToken: 'token-a' };
const item = { name: 'report.pdf', attachmentId: 'a1', revision: 'v7' };
const reads = {
  ...coreReads,
  'modelAuthorizations.list': () => ({ authorizations: [{ authorizationId: 'profile:work', providerId: 'cp:work',
    label: 'Work', enabledModels: ['large'], models: [{ model: 'large', entryId: 'entry-id' }] }] }),
  'personal_bot.thread_draft_create': () => binding,
  'personal_bot.thread_pin': (p: Record<string, unknown>) => ({
    cid: 'cid-a', requestId: p.requestId, claim: null, attachments: ['adopted-report.pdf'],
  }),
};

it.each([
  { override: { effort: 'high' }, expected: { provider: 'cp:work', model: 'large', effort: 'high' } },
  { override: { model: 'local-model', provider: 'local' }, expected: { provider: 'local', model: 'local-model', effort: 'low' } },
] as const)('inherits the remaining global execution settings when sending with $override', async ({ override, expected }) => {
  const h = host(reads);
  const shell = useShellStore.getState();
  shell.setDefaultExecution({ provider: 'cp:work', model: 'large', effort: 'low' });
  shell.setExecution(bot.agent_id, override);
  renderPage(<Composer bot={bot} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Use my settings' } });
  fireEvent.click(screen.getByTitle('Send'));
  await waitFor(() => expect(h.bridge.stream).toHaveBeenCalledWith('conversations.sendStream',
    expect.objectContaining({ execution_config: expected }), expect.any(Function)));
  expect(h.invoke).toHaveBeenCalledWith('personal_bot.thread_pin', expect.objectContaining({ executionConfig: expected }));
});

it('pins only selected native files with their revisions and dispatches the persisted model and effort', async () => {
  const h = host({ ...reads, 'personal_bot.thread_draft_pick': () => ({
    items: [item, { name: 'remove.csv', attachmentId: 'a2', revision: 'v1' }], errors: [],
  }) });
  renderPage(<Composer bot={bot} />);
  fireEvent.click(screen.getByTitle('Attach files'));
  fireEvent.click(await screen.findByRole('button', { name: 'Remove remove.csv' }));
  expect(h.invoke).toHaveBeenCalledWith('personal_bot.thread_draft_pick', { ...scope, ...binding, kind: 'file' });
  fireEvent.click(screen.getByRole('button', { name: 'Model and reasoning effort' }));
  fireEvent.click(screen.getByRole('combobox', { name: 'Model' }));
  fireEvent.click(screen.getByRole('option', { name: 'large' }));
  fireEvent.click(screen.getByRole('combobox', { name: 'Reasoning effort' }));
  fireEvent.click(screen.getByRole('option', { name: 'High' }));
  fireEvent.keyDown(document, { key: 'Escape' });
  const executionConfig = { model: 'large', provider: 'cp:work', effort: 'high' };
  expect(JSON.parse(localStorage.getItem('cogseed.renderer.execution')!)[bot.agent_id]).toEqual(executionConfig);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Read this' } });
  fireEvent.click(screen.getByTitle('Send'));
  await waitFor(() => expect(h.bridge.stream).toHaveBeenCalledWith('conversations.sendStream',
    expect.objectContaining({ cid: 'cid-a', content: 'Read this', execution_config: executionConfig,
      attachments: ['adopted-report.pdf'], personal_bot_thread_request_id: expect.any(String) }), expect.any(Function)));
  expect(h.invoke).toHaveBeenCalledWith('personal_bot.thread_pin', {
    requestId: expect.any(String), content: 'Read this', target: { kind: 'new-work', ...scope },
    recipientAgentId: bot.agent_id, recipientOrigin: 'user_selection',
    draftAttachments: { ...binding, selected: [item] }, executionConfig,
  });
  expect(screen.queryByText(item.name)).toBeNull();
});

it('falls back from a non-local drop to real bytes, and sends adopted names through groupChat.send', async () => {
  const h = host({ ...reads, 'personal_bot.thread_draft_upload': () => ({ info: item }), 'groupChat.send': () => ({ ok: true }) });
  h.bridge.importDroppedAttachments = vi.fn(async () => ({ ok: false as const, error: 'no local paths' }));
  renderPage(<Composer bot={bot} />);
  const file = new File(['hello'], 'report.pdf');
  fireEvent.drop(screen.getByRole('textbox'), { dataTransfer: { files: [file] } });
  await screen.findByText(item.name);
  expect(h.bridge.importDroppedAttachments).toHaveBeenCalledWith(binding.draftCid, [file], { ...scope, ...binding });
  expect(h.invoke).toHaveBeenCalledWith('personal_bot.thread_draft_upload', { ...scope, ...binding, name: file.name, data: 'aGVsbG8=' });
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Summarize' } });
  fireEvent.click(screen.getByTitle('Send'));
  await waitFor(() => expect(h.invoke).toHaveBeenCalledWith('groupChat.send', {
    cid: 'cid-a', attachments: ['adopted-report.pdf'], content: 'Summarize', recipient_agent_id: bot.agent_id,
    recipient_origin: 'user_selection', submit_request_id: expect.any(String),
  }));
});

it('keeps pending uploads in their original space and renders an empty Zustand queue stably in Strict Mode', async () => {
  let complete!: (result: unknown) => void;
  host({ ...reads, 'personal_bot.thread_draft_pick': () => new Promise(resolve => { complete = resolve; }) });
  const { rerender } = renderPage(<Composer bot={bot} />);
  fireEvent.click(screen.getByTitle('Attach files'));
  await waitFor(() => expect(complete).toBeTypeOf('function'));
  act(() => useShellStore.getState().setBotSpace(bot.agent_id, 'lab'));
  await act(async () => complete({ items: [item], errors: [{ name: 'missing.txt', error: 'unavailable' }] }));
  expect(screen.queryByText(item.name)).toBeNull();
  act(() => useShellStore.getState().setBotSpace(bot.agent_id, null));
  expect(screen.getByText(item.name)).toBeVisible();
  expect(screen.getByRole('alert')).toHaveTextContent('missing.txt: unavailable');
  rerender(<Composer bot={{ ...bot }} />);
  expect(screen.getAllByRole('textbox')).toHaveLength(1);
});

it('filters slash commands at the caret and replaces the whole token without submitting', async () => {
  const h = host({ ...reads, 'skills.list': () => ({ skills: [
    { id: 'summary', name: 'Summarize' }, { id: 'survey', name: 'Survey' }, { id: 'mail', name: 'Mail' },
  ] }) });
  renderPage(<Composer bot={bot} />);
  const input = screen.getByRole<HTMLTextAreaElement>('textbox');
  act(() => input.focus());
  fireEvent.change(input, { target: { value: 'Plan /' } });
  await screen.findByRole('option', { name: '/Mail' });
  fireEvent.change(input, { target: { value: 'Plan /SUold tomorrow', selectionStart: 8, selectionEnd: 8 } });
  expect(screen.getAllByRole('option')).toHaveLength(2);
  expect(screen.getByRole('option', { selected: true })).toHaveTextContent('/Summarize');
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
  expect(input).toHaveValue('Plan /SUold tomorrow');
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  expect(input).toHaveAttribute('aria-activedescendant', screen.getByRole('option', { name: '/Survey' }).id);
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(input).toHaveValue('Plan /Survey tomorrow');
  expect(input.selectionStart).toBe('Plan /Survey '.length);
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(h.invoke.mock.calls.some(([channel]) => channel === 'personal_bot.thread_pin')).toBe(false);

  fireEvent.change(input, { target: { value: 'https://example.org/survey' } });
  expect(screen.queryByRole('listbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Skills (/)' }));
  fireEvent.click(screen.getByRole('option', { name: '/Mail' }));
  expect(input).toHaveValue('https://example.org/survey /Mail ');
  expect(input).toHaveFocus();
});

it('opens mentions from the toolbar or typing and selects BOTs, peers and spaces', async () => {
  const h = host({ ...reads,
    'personal_bot.list_bots': () => ({ bots: [bot], hidden_agent_ids: [] }),
    'personal_bot.delegation_peers': () => ({ peers: [
      { agentId: bot.agent_id, displayName: bot.name, capabilities: [] },
      { agentId: 'peer-review', displayName: 'Review Team', capabilities: [] },
    ] }),
  });
  renderPage(<Composer bot={bot} />);
  const input = screen.getByRole<HTMLTextAreaElement>('textbox');
  fireEvent.change(input, { target: { value: 'Ask OLD first', selectionStart: 4, selectionEnd: 7 } });
  fireEvent.click(screen.getByRole('button', { name: 'Mention (@)' }));
  expect(input).toHaveValue('Ask @ first');
  await screen.findByRole('option', { name: /Review Team.*Delegation peer/ });
  expect(screen.getAllByRole('option')).toHaveLength(3);
  expect(screen.getByRole('option', { selected: true })).toHaveTextContent(bot.name);
  fireEvent.keyDown(input, { key: 'ArrowUp' });
  expect(screen.getByRole('option', { selected: true })).toHaveTextContent('@Lab');
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(input).toHaveValue('Ask @Lab first');
  expect(input).toHaveFocus();

  fireEvent.change(input, { target: { value: '@p' } });
  expect(screen.getAllByRole('option')).toHaveLength(1);
  fireEvent.change(input, { target: { value: '@REV' } });
  expect(screen.getAllByRole('option')).toHaveLength(1);
  fireEvent.click(screen.getByRole('option', { name: /Review Team/ }));
  expect(input).toHaveValue('@Review Team ');
  fireEvent.change(input, { target: { value: '@absent' } });
  expect(screen.getByRole('status')).toHaveTextContent('No matching results');
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(input).toHaveValue('@absent');
  fireEvent.change(input, { target: { value: 'a@work' } });
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(h.invoke.mock.calls.some(([channel]) => channel === 'personal_bot.thread_pin')).toBe(false);
});

it('adds pasted images to the current file draft and leaves ordinary text paste native', async () => {
  const h = host(reads);
  const image = new File(['pixels'], 'clipboard.png', { type: 'image/png' });
  h.bridge.importDroppedAttachments = vi.fn(async () => ({ items: [{ ...item, name: image.name }], errors: [] }));
  renderPage(<Composer bot={bot} />);
  const input = screen.getByRole('textbox');
  expect(fireEvent.paste(input, { clipboardData: { files: [] } })).toBe(true);
  expect(fireEvent.paste(input, { clipboardData: { files: [image] } })).toBe(false);
  expect(await screen.findByRole('button', { name: 'Remove clipboard.png' })).toBeVisible();
  expect(h.bridge.importDroppedAttachments).toHaveBeenCalledWith(binding.draftCid, [image], { ...scope, ...binding });
});

it.each(['E_IPC_CHANNEL', 'Unavailable channel on this transport'])('uses the file picker fallback for %s', async error => {
  const h = host({ ...reads, 'personal_bot.thread_draft_pick': () => {
    throw error === 'E_IPC_CHANNEL' ? Object.assign(new Error('missing'), { code: error }) : new Error(error);
  } });
  h.bridge.importDroppedAttachments = vi.fn(async () => ({ items: [item], errors: [] }));
  vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function(this: HTMLInputElement) {
    Object.defineProperty(this, 'files', { value: [new File(['content'], item.name)] });
    this.dispatchEvent(new Event('change'));
  });
  renderPage(<Composer bot={bot} />);
  fireEvent.click(screen.getByTitle('Attach files'));
  expect(await screen.findByRole('button', { name: 'Remove '+item.name })).toBeVisible();
  expect(h.bridge.importDroppedAttachments).toHaveBeenCalledWith(binding.draftCid, expect.any(Array), { ...scope, ...binding });
});
