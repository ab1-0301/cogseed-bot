import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { invokeChannels } from '../../../shared/ipc-contract';
import { App } from '@/App';
import { cogseedApi } from '@/api/client';
import { queryClient } from '@/api/queries';
import { Composer } from '@/components/thread/Composer';
import { InspectorPanel } from '@/components/inspector/InspectorPanel';
import { ToastViewport } from '@/components/ui/ToastViewport';
import { useShellStore } from '@/stores/shell-store';
import { useStreamStore } from '@/stores/stream-store';
import { ConnectorsTab } from '@/views/ConnectorsTab';
import SettingsView from '@/views/SettingsView';
import { bot, coreReads, host, renderPage } from './renderer-host';

const reads = { ...coreReads,
  'personal_bot.list_bots': () => ({ bots: [bot], hidden_agent_ids: [] }),
  'personal_bot.list_rules': () => ({ rules: [] }), 'personal_bot.routines': () => ({ routines: [] }),
  'personal_bot.delegation_peers': () => ({ peers: [] }), 'user.init': () => ({ user_id: 'user' }),
  'modelAuthorizations.list': () => ({ authorizations: [] }),
};

it('steers and queues into the pinned conversation, then recovers late messages into their original draft', async () => {
  const h = host({ ...reads,
    'personal_bot.thread_pin': p => ({ requestId: p.requestId, cid: 'work', attachments: [] }),
    'groupChat.send': () => ({ ok: true }), 'groupChat.abort': () => ({ ok: true }),
    'conversations.steer': () => ({ mode: 'steered', runId: 'run', messageId: 's1' }),
    'conversations.followUp': () => ({ mode: 'queued', runId: 'run', id: 'f1' }),
  });
  useShellStore.setState({ activeView: 'thread', selectedBotId: bot.agent_id, inspectorOpen: false });
  useShellStore.getState().setBotSpace(bot.agent_id, 'lab');
  const app = render(<App />);
  const input = () => screen.getByRole('textbox', { name: /Message Assistant A/ });
  const write = (value: string) => fireEvent.change(input(), { target: { value } });
  await screen.findByRole('textbox', { name: /Message Assistant A/ });
  write('First task');
  fireEvent.click(screen.getByTitle('Send'));
  await waitFor(() => expect(h.streams.has('groupChat.events')).toBe(true));
  write('Focus on owners');
  fireEvent.click(screen.getByRole('button', { name: 'Steer' }));
  await waitFor(() => expect(h.invoke).toHaveBeenCalledWith('conversations.steer', { cid: 'work', content: 'Focus on owners' }));
  const push = h.pushes.get('conversations:turn-control')!;
  act(() => push({ type: 'turn.steered', cid: 'work', runId: 'run', id: 's1', content: 'Focus on owners' }));
  expect(await screen.findByText('Steered · Focus on owners')).toBeVisible();

  write('Send the summary');
  fireEvent.keyDown(input(), { key: 'Enter' });
  expect(await screen.findByText('Send the summary')).toBeVisible();
  expect(h.invoke).toHaveBeenCalledWith('conversations.followUp', { cid: 'work', content: 'Send the summary' });
  expect(useStreamStore.getState().queueByBot[bot.agent_id] ?? []).toHaveLength(0);
  act(() => h.pushes.get('conversations:updated')!({ cid: 'work' }));
  write('Existing draft');
  act(() => useShellStore.getState().setBotSpace(bot.agent_id, null));
  write('Other space');
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
  await waitFor(() => expect(useStreamStore.getState().activeByBot[bot.agent_id]).toBeUndefined());
  act(() => push({ type: 'turn.unconsumed', cid: 'work', runId: 'run',
    steering: [{ id: 's2', content: 'Check costs' }], followUps: [{ id: 'f1', content: 'Send the summary' }] }));
  expect(await screen.findByText('Unconsumed messages were restored to your draft.')).toBeVisible();
  expect(input()).toHaveValue('Other space');
  act(() => useShellStore.getState().setBotSpace(bot.agent_id, 'lab'));
  expect(input()).toHaveValue('Existing draft\nCheck costs\nSend the summary');
  await act(async () => h.streams.get('groupChat.events')!.end());
  act(() => push({ type: 'turn.unconsumed', cid: 'work', runId: 'obsolete', steering: [],
    followUps: [{ id: 'obsolete', content: 'stale' }] }));
  expect(input()).toHaveValue('Existing draft\nCheck costs\nSend the summary');
  app.unmount();
  expect(h.pushes.has('conversations:turn-control')).toBe(false);
  queryClient.clear();
});

it('preserves new input on a rejected follow-up and queues attachments locally', async () => {
  let reject!: (reason: Error) => void;
  const h = host({ ...reads,
    'personal_bot.thread_pin': p => ({ requestId: p.requestId, cid: 'work', attachments: [] }),
    'groupChat.send': () => ({ ok: true }),
    'conversations.followUp': () => new Promise((_, fail) => { reject = fail; }),
    'personal_bot.thread_draft_create': () => ({ draftCid: 'draft', bindingToken: 'bind' }),
    'personal_bot.thread_draft_pick': () => ({ items: [{ name: 'notes.md', attachmentId: 'a', revision: 'v1' }], errors: [] }),
  });
  renderPage(<Composer bot={bot} />);
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: 'Start' } });
  fireEvent.click(screen.getByTitle('Send'));
  await waitFor(() => expect(h.streams.has('groupChat.events')).toBe(true));
  fireEvent.change(input, { target: { value: 'Second task' } });
  fireEvent.click(screen.getByTitle('Queue follow-up'));
  fireEvent.change(input, { target: { value: 'New text' } });
  await act(async () => reject(new Error('Unavailable')));
  expect(input).toHaveValue('New text\nSecond task');
  fireEvent.click(screen.getByTitle('Attach files'));
  await screen.findByText('notes.md');
  fireEvent.click(screen.getByTitle('Queue message'));
  expect(useStreamStore.getState().queueByBot[bot.agent_id]?.[0]?.draftAttachments?.selected[0]?.name).toBe('notes.md');
  expect(h.invoke.mock.calls.filter(([c]) => c === 'conversations.followUp')).toHaveLength(1);
});

const snapshot = { checkpointId: 'baseline', label: 'pre-turn', treeHash: 'a'.repeat(40), changedFiles: 2,
  cid: 'message-cid', runId: null, workspace: 'notes', createdAt: '2026-10-12T12:00:00Z' };

it('resolves history from messages, diffs the workspace, confirms revert, checks out a branch and compacts', async () => {
  let activeLeafId = 'left', compacted = false, reverted = false;
  const safety = { ...snapshot, label: 'pre-revert', checkpointId: 'safe-12345' };
  const h = host({ ...reads,
    'personal_bot.thread_page': () => ({ items: [{ kind: 'message', origin: { conversationId: 'message-cid' } }], nextCursor: null }),
    'personal_bot.thread_tasks': () => ({ items: [{ id: 'task', title: 'Earlier task', cid: 'task-cid', status: 'completed' }] }),
    'checkpoints.list': () => ({ checkpoints: reverted ? [safety, snapshot] : [snapshot] }),
    'checkpoints.diff': () => ({ files: [{ path: 'notes.md', status: 'modified', additions: 2, deletions: 1 }],
      patch: '@@ -1 +1,2 @@\n-Old\n+Reviewed', truncated: true }),
    'checkpoints.revert': () => { reverted = true; return { checkpoint: snapshot, safety }; },
    'conversations.branches': () => ({ activeLeafId, nodes: [
      { id: 'root', parentId: null, preview: 'Question', role: 'user', createdAt: null },
      ...['left', 'right'].map(id => ({ id, parentId: 'root', preview: id + ' response', role: 'assistant', createdAt: null })),
    ] }),
    'conversations.checkout': p => ({ activeLeafId: activeLeafId = String(p.messageId) }),
    'conversations.compact': () => {
      if (compacted) return { compacted: false };
      compacted = true;
      return { compacted: true, anchorMessageId: 'right', tokenEstimate: 391 };
    },
  });
  renderPage(<><InspectorPanel bot={bot} /><ToastViewport /></>);
  fireEvent.click(screen.getByRole('button', { name: 'History' }));
  await screen.findByText('aaaaaaa');
  expect(h.invoke).toHaveBeenCalledWith('checkpoints.list', { cid: 'message-cid' });
  fireEvent.click(screen.getByRole('button', { name: 'Diff' }));
  expect(await screen.findByText(/@@ -1/)).toBeVisible();
  expect(screen.getByText('Only the first part of this patch is available.')).toBeVisible();
  expect(h.invoke).toHaveBeenCalledWith('checkpoints.diff', { cid: 'message-cid', fromId: 'baseline' });
  fireEvent.click(screen.getByRole('button', { name: 'Revert' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(reverted).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Revert' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm revert' }));
  await screen.findByText('Workspace reverted. Safety snapshot safe-12 was created.');
  expect(await screen.findByText('pre-revert')).toBeVisible();
  expect(h.invoke).toHaveBeenCalledWith('checkpoints.revert', { cid: 'message-cid', checkpointId: 'baseline' });
  fireEvent.click(screen.getByRole('button', { name: 'Branches' }));
  expect(await screen.findByText('Branches · 2')).toBeVisible();
  const right = screen.getByText('right response').closest('li')!;
  fireEvent.click(within(right).getByRole('button', { name: 'Checkout' }));
  expect(await within(right).findByText('Active')).toBeVisible();
  expect(h.invoke).toHaveBeenCalledWith('conversations.checkout', { cid: 'message-cid', messageId: 'right' });
  const compact = screen.getByRole('button', { name: 'Compact context' });
  fireEvent.click(compact);
  expect(await screen.findByText(/Estimated tokens: 391/)).toBeVisible();
  await waitFor(() => expect(compact).toBeEnabled());
  fireEvent.click(compact);
  expect(await screen.findByText('The context is already compact.')).toBeVisible();
  expect(h.invoke).toHaveBeenCalledWith('conversations.compact', { cid: 'message-cid' });
});

it('uses the filtered task when the live turn is in another space and locks the live workspace', async () => {
  const h = host({ ...reads, 'personal_bot.thread_tasks': () => ({ items: [{ id: 'idle', cid: 'lab-cid', status: 'completed' }] }),
    'checkpoints.list': () => ({ checkpoints: [snapshot] }), 'conversations.branches': () => ({ activeLeafId: null, nodes: [] }),
  });
  const shell = useShellStore.getState();
  shell.setBotFilterMode(bot.agent_id, 'current-space');
  shell.setBotSpace(bot.agent_id, 'lab');
  shell.setInspectorTab('history');
  useStreamStore.setState({ activeByBot: { [bot.agent_id]: {
    input: { botId: bot.agent_id, spaceId: null, content: 'Work' }, requestId: 'req', cid: 'live-cid', startedAt: '',
    assistantText: '', thinkingText: '', steps: [], status: 'streaming',
  } } });
  renderPage(<InspectorPanel bot={bot} />);
  expect(await screen.findByRole('button', { name: 'Revert' })).toBeEnabled();
  expect(h.invoke).toHaveBeenCalledWith('checkpoints.list', { cid: 'lab-cid' });
  act(() => shell.setBotSpace(bot.agent_id, null));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Revert' })).toBeDisabled());
  expect(h.invoke).toHaveBeenCalledWith('checkpoints.list', { cid: 'live-cid' });
  fireEvent.click(screen.getByRole('button', { name: 'Branches' }));
  expect(screen.getByRole('button', { name: 'Compact context' })).toBeDisabled();
});

it('creates scoped permission rules with server IDs, exposes IPC errors, and edits validated sandbox domains', async () => {
  let domains: string[] = [], initialRead = true;
  const rules: Record<string, unknown>[] = [];
  const h = host({ ...reads,
    'models.providers.list': () => ({ providers: [] }), 'personal_bot.background': () => ({}),
    'permissions.getLocalExec': () => ({ mode: 'workspace_approval' }),
    'permissions.rules.list': () => {
      if (initialRead) { initialRead = false; throw new Error('Rules unavailable'); }
      return { rules: [...rules] };
    },
    'permissions.rules.upsert': p => {
      const input = invokeChannels['permissions.rules.upsert'].input.parse(p);
      if (input.pattern === 'bad') throw new Error('Invalid rule pattern');
      const rule = { ...input, id: 'server-id-' + rules.length, priority: 1, createdAt: new Date().toISOString() };
      rules.push(rule);
      return { rule };
    },
    'permissions.rules.delete': () => { throw new Error('Cannot delete rule'); },
    'settings.get': () => ({ value: domains }),
    'settings.set': p => {
      if (!Array.isArray(p.value) || p.value.includes('bad/path')) throw new Error('Invalid domain');
      domains = p.value;
      return { ok: true };
    },
  });
  renderPage(<SettingsView />);
  fireEvent.click(screen.getAllByRole('button', { name: 'Security and local execution' })[0]!);
  await screen.findByText('Rules unavailable');
  expect(h.invoke).toHaveBeenCalledWith('permissions.rules.list', {});
  const choose = (name: string, option: string) => {
    fireEvent.click(screen.getByRole('combobox', { name }));
    fireEvent.click(screen.getByRole('option', { name: option }));
  };
  fireEvent.click(screen.getByRole('combobox', { name: 'Tool' }));
  expect(screen.queryByRole('option', { name: 'MCP' })).toBeNull();
  fireEvent.click(screen.getByRole('option', { name: 'Connector bridge' }));
  choose('Rule scope', 'Lab');
  choose('Action', 'Ask');
  const pattern = screen.getByRole('textbox', { name: 'Rule pattern' });
  const addRule = screen.getByRole('button', { name: 'Add Rule' });
  fireEvent.change(pattern, { target: { value: 'bad' } });
  fireEvent.click(addRule);
  await screen.findByText('Invalid rule pattern');
  fireEvent.change(pattern, { target: { value: 'docs.read*' } });
  fireEvent.click(addRule);
  await screen.findByText('docs.read*');
  expect(screen.getByText('Space · Lab')).toBeVisible();
  expect(h.invoke).toHaveBeenCalledWith('permissions.rules.upsert', {
    tool: 'bridge', pattern: 'docs.read*', effect: 'ask', scope: 'space', scopeId: 'lab',
  });
  choose('Tool', 'Delete file');
  choose('Rule scope', 'Global');
  fireEvent.change(pattern, { target: { value: '*.tmp' } });
  fireEvent.click(addRule);
  await screen.findByText('*.tmp');
  expect(h.invoke).toHaveBeenCalledWith('permissions.rules.upsert', { tool: 'delete_file', pattern: '*.tmp', effect: 'ask', scope: 'global' });
  fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[0]!);
  await screen.findByText('Cannot delete rule');
  await cogseedApi.listPermissionRules('session', null);
  expect(h.invoke).toHaveBeenCalledWith('permissions.rules.list', { scope: 'session', scopeId: null });

  const domain = screen.getByRole('textbox', { name: 'Allowed domain' });
  const addDomain = screen.getByRole('button', { name: 'Add domain' });
  fireEvent.change(domain, { target: { value: '   ' } });
  expect(addDomain).toBeDisabled();
  fireEvent.change(domain, { target: { value: 'bad/path' } });
  fireEvent.click(addDomain);
  await screen.findByText('Invalid domain');
  expect(domain).toHaveValue('bad/path');
  fireEvent.change(domain, { target: { value: ' *.NPMJS.org ' } });
  fireEvent.click(addDomain);
  const remove = await screen.findByRole('button', { name: 'Remove *.npmjs.org' });
  expect(h.invoke).toHaveBeenCalledWith('settings.set', { key: 'sandbox.allowedDomains', value: ['*.npmjs.org'] });
  fireEvent.click(remove);
  await waitFor(() => expect(remove).not.toBeInTheDocument());
  expect(h.invoke).toHaveBeenCalledWith('settings.set', { key: 'sandbox.allowedDomains', value: [] });
});

const connector = { id: 'docs', display_name: 'Docs', enabled: true, status: { kind: 'connected' } };
const source = { connector_id: connector.id, connector_name: connector.display_name };
const uri = 'docs://projects/review';
const discovery = {
  'connectors.list': () => ({ instances: [connector] }), 'connectors.verify': () => ({ instances: [connector] }),
  'connectors.resources.list': () => ({ resources: [{ ...source, name: 'Handbook', uri }] }),
  'connectors.prompts.list': () => ({ prompts: [
    { ...source, name: 'outline' },
    { ...source, name: 'review', arguments: [{ name: 'topic', required: true }] },
  ] }),
};

it('browses live MCP resources, summarizes binary content, and previews and copies a parameterized prompt', async () => {
  const copy = vi.fn(async () => {});
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } });
  onTestFinished(() => {
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
  });
  const h = host({ ...discovery, 'connectors.resources.read': () => ({ contents: [
    { uri, text: 'Engineering handbook' }, { uri: 'docs://diagram', blob: 'aGk=' },
  ] }),
    'connectors.prompts.get': () => ({ messages: [{ role: 'user', content: { type: 'text', text: 'Review change control.' } }] }),
  });
  renderPage(<ConnectorsTab />);
  await screen.findByRole('heading', { name: 'MCP Resources & Prompts' });
  fireEvent.click(await screen.findByRole('button', { name: /Handbook Docs/ }));
  const modal = screen.getByRole('dialog');
  expect(await within(modal).findByText(/Engineering handbook/)).toHaveTextContent('Binary resource (2 bytes)');
  fireEvent.click(within(modal).getByRole('button', { name: 'Copy' }));
  expect(copy).toHaveBeenCalledWith('Engineering handbook\n\ndocs://diagram · Binary resource (2 bytes)');
  expect(h.invoke).toHaveBeenCalledWith('connectors.resources.read', { id: 'docs', uri });
  fireEvent.click(within(modal).getByRole('button', { name: 'Close' }));
  fireEvent.click(screen.getByRole('button', { name: 'review Docs' }));
  const preview = screen.getByRole('button', { name: 'Preview prompt' });
  expect(preview).toBeDisabled();
  expect(h.invoke.mock.calls.some(([key]) => key === 'connectors.prompts.get')).toBe(false);
  fireEvent.change(screen.getByRole('textbox', { name: /topic/ }), { target: { value: 'change control' } });
  fireEvent.click(preview);
  await screen.findByText('Review change control.');
  expect(h.invoke).toHaveBeenCalledWith('connectors.prompts.get', { id: 'docs', name: 'review', arguments: { topic: 'change control' } });
  fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
  expect(copy).toHaveBeenCalledWith('Review change control.');
  fireEvent.keyDown(window, { key: 'Escape' });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(h.invoke.mock.calls.filter(([key]) => key === 'connectors.prompts.list')).toHaveLength(2));
});

it('inserts MCP references and rendered prompts at the caret, with a usable command for required arguments or a failed fetch', async () => {
  let fail = false;
  const h = host({ ...reads, ...discovery, 'connectors.prompts.get': () => {
    if (fail) throw new Error('Connector offline');
    return { messages: [{ role: 'user', content: { type: 'text', text: 'First instruction' } },
      { role: 'assistant', content: { type: 'text', text: 'Second instruction' } }] };
  } });
  renderPage(<Composer bot={bot} />);
  const input = screen.getByRole<HTMLTextAreaElement>('textbox');
  expect(h.invoke.mock.calls.some(([key]) => key.startsWith('connectors.'))).toBe(false);
  fireEvent.change(input, { target: { value: 'Read @hand here', selectionStart: 10, selectionEnd: 10 } });
  fireEvent.click(await screen.findByRole('option', { name: /Handbook Docs · docs:/ }));
  expect(input).toHaveValue('Read @docs://projects/review here');
  fireEvent.change(input, { target: { value: '/rev' } });
  fireEvent.click(await screen.findByRole('option', { name: '/review [MCP] Docs' }));
  expect(input).toHaveValue('/docs:review ');
  expect(h.invoke.mock.calls.some(([key]) => key === 'connectors.prompts.get')).toBe(false);
  fireEvent.change(input, { target: { value: 'Use /out here', selectionStart: 8, selectionEnd: 8 } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(input).toHaveValue('Use First instruction\n\nSecond instruction here'));
  expect(h.invoke).toHaveBeenCalledWith('connectors.prompts.get', { id: 'docs', name: 'outline' });
  fail = true;
  fireEvent.change(input, { target: { value: '/out' } });
  fireEvent.click(screen.getByRole('option', { name: '/outline [MCP] Docs' }));
  expect(input).toHaveValue('/docs:outline ');
  expect(h.invoke.mock.calls.some(([key]) => key === 'personal_bot.thread_pin')).toBe(false);
});

it('keeps a newer draft when an MCP prompt response arrives late', async () => {
  let complete!: (response: unknown) => void;
  host({ ...reads, ...discovery, 'connectors.prompts.get': () => new Promise(resolve => { complete = resolve; }) });
  renderPage(<Composer bot={bot} />);
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: '/out' } });
  fireEvent.click(await screen.findByRole('option', { name: '/outline [MCP] Docs' }));
  fireEvent.change(input, { target: { value: 'A new draft' } });
  await act(async () => complete({ messages: [{ role: 'user', content: { type: 'text', text: 'Old instructions' } }] }));
  expect(input).toHaveValue('A new draft');
});
