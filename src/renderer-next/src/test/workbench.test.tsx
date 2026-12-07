import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { InspectorPanel } from '@/components/inspector/InspectorPanel';
import { BotRosterSidebar } from '@/components/layout/BotRosterSidebar';
import { BotEditorModal } from '@/views/BotEditorModal';
import CapabilitiesView from '@/views/CapabilitiesView';
import KnowledgeView from '@/views/KnowledgeView';
import { useShellStore } from '@/stores/shell-store';
import { bot, host, renderPage } from './renderer-host';

it('keeps a typed BOT name through a late directory read and saves only the edited field', async () => {
  const agent = { ...bot, description_zh: '中文简介', description_en: 'English overview', runtime: { kind: 'codex' } };
  let finishDirectory!: (data: { agents: typeof agent[] }) => void;
  const directory = new Promise<{ agents: typeof agent[] }>(resolve => { finishDirectory = resolve; });
  const h = host({
    'agents.list': () => directory,
    'personal_bot.list_bots': () => ({ bots: [bot], hidden_agent_ids: [] }),
    'user.init': () => ({ name: 'User' }),
    'agents.update': () => ({ agent }),
  });
  renderPage(<><BotRosterSidebar /><BotEditorModal /></>);
  fireEvent.contextMenu(await screen.findByText(bot.name));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Edit BOT' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Configure Personal BOT' }));
  const name = dialog.getByRole('textbox', { name: 'BOT name' });
  fireEvent.change(name, { target: { value: 'Renamed BOT' } });
  await act(async () => finishDirectory({ agents: [agent] }));
  await waitFor(() => expect(dialog.getByLabelText('Role in one sentence')).toHaveValue(agent.description_en));
  expect(name).toHaveValue('Renamed BOT');
  fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(h.invoke).toHaveBeenCalledWith('agents.update', {
    agent_id: bot.agent_id, updates: { name: 'Renamed BOT' },
  }));
});

it('saves the rolled-back skill body with edited metadata and preserves its disabled state', async () => {
  let content = '---\nname: Notes\ncategory: work\n---\nCurrent body';
  const restored = content.replace('Current body', 'Restored body');
  const skill = { id: 'notes', name: 'Notes', enabled: false, source: 'custom' };
  const h = host({
    'agents.list': () => ({ agents: [] }), 'personal_bot.list_bots': () => ({ bots: [], hidden_agent_ids: [] }),
    'skills.list': () => ({ skills: [skill] }), 'skills.get': () => ({ skill: { ...skill, content } }),
    'skills.versions': () => ({ versions: [{ digest: 'rev1', createdAt: '2026-01-01' }] }),
    'skills.rollback': () => { content = restored; return { ok: true }; },
    'skills.save': () => ({ skill }),
  });
  useShellStore.getState().openCapabilitiesTab('skills');
  renderPage(<CapabilitiesView />);
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  const dialog = await screen.findByRole('dialog', { name: 'Edit Skill' });
  const body = within(dialog).getByLabelText('Skill Instructions (Markdown)');
  await waitFor(() => expect(body).toHaveValue(content));
  fireEvent.change(body, { target: { value: 'unsaved body' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Rollback' }));
  await waitFor(() => expect(body).toHaveValue(restored));
  fireEvent.change(within(dialog).getByLabelText('Skill Name'), { target: { value: 'Weekly notes' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(h.invoke).toHaveBeenCalledWith('skills.save', expect.objectContaining({
    enabled: false, name: 'Weekly notes', content: restored.replace('name: Notes', 'name: Weekly notes'),
  })));
});

it('coalesces knowledge searches and clears the filter when opening a command-palette result', async () => {
  const note = { id: 'owners', title: 'Owners', body: 'The team leads', kind: 'note' };
  const h = host({
    'personal_bot.list_bots': () => ({ bots: [], hidden_agent_ids: [] }),
    'knowledge.list': () => ({ items: [note] }), 'knowledge.search': () => ({ items: [] }),
    'knowledge.candidates.list': () => ({ candidates: [] }), 'library.list': () => ({ items: [] }),
  });
  renderPage(<KnowledgeView />);
  await screen.findByRole('heading', { name: 'Owners' });
  const input = screen.getByRole('searchbox');
  for (const value of ['x', 'xy', 'xyz']) fireEvent.change(input, { target: { value } });
  await waitFor(() => expect(h.invoke).toHaveBeenCalledWith('knowledge.search', { query: 'xyz' }));
  expect(h.invoke.mock.calls.filter(([key]) => key === 'knowledge.search')).toHaveLength(1);
  act(() => useShellStore.getState().openKnowledgeItem('knowledge', note.id));
  expect(input).toHaveValue('');
  expect(await screen.findByRole('heading', { name: 'Owners' })).toBeVisible();
});

it('reads evidence on expansion, confirms the exact asset version and delegates against the displayed task', async () => {
  const task = { id: 'task', title: 'Review results', status: 'running', presentedState: 'running', cid: 'cid' };
  const asset = { assetId: 'policy', assetVersion: 'rev-3' };
  let confirmed = false;
  const h = host({
    'personal_bot.thread_tasks': () => ({ items: [task] }),
    'personal_bot.list_rules': () => ({ rules: confirmed ? [{ ...asset, ruleId: 'rule', purpose: task.title }] : [] }),
    'personal_bot.routines': () => ({ routines: [] }),
    'personal_bot.delegation_peers': () => ({ peers: [{ agentId: 'peer', displayName: 'Reviewer', capabilities: [] }] }),
    'cogseed.task.evidence': () => ({ pages: [{ url: 'https://example.org' }], assets: [asset],
      snapshots: [{ kind: 'screenshot', path: '/workspace/shot.png', exists: true }],
      publishes: [{ path: 'report.md', status: 'not_written', reason: 'absent' }] }),
    'personal_bot.confirm_rule': () => { confirmed = true; return { rule: asset }; },
    'workspace.openFile': () => ({}), 'personal_bot.delegate': () => ({ ok: true }),
  });
  renderPage(<InspectorPanel bot={bot} />);
  const evidence = await screen.findByRole('button', { name: 'Evidence' });
  expect(h.invoke.mock.calls.some(([key]) => key === 'cogseed.task.evidence')).toBe(false);
  fireEvent.click(evidence);
  await screen.findByText('https://example.org');
  expect(screen.getByText('not_written')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'shot.png' }));
  await waitFor(() => expect(h.invoke).toHaveBeenCalledWith('workspace.openFile', { cid: 'cid', path: '/workspace/shot.png' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm as rule' }));
  expect(await screen.findByText('Rule confirmed')).toBeVisible();
  expect(h.invoke).toHaveBeenCalledWith('personal_bot.confirm_rule', { ...asset, agentId: bot.agent_id, sourceTaskId: 'task', purpose: task.title });
  fireEvent.click(screen.getByText('P3394 delegation'));
  fireEvent.change(screen.getByLabelText('Purpose'), { target: { value: 'Validate results' } });
  fireEvent.change(screen.getByLabelText('Delegation message'), { target: { value: 'Check the summary' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send delegation' }));
  await screen.findByText('Delegation sent');
  expect(h.invoke).toHaveBeenCalledWith('personal_bot.delegate', { parentTaskId: 'task', peerId: 'peer', message: 'Check the summary', purpose: 'Validate results' });
  const divider = screen.getByRole('separator');
  const initial = useShellStore.getState().inspectorWidth;
  fireEvent.keyDown(divider, { key: 'ArrowLeft' });
  expect(divider).toHaveAttribute('aria-valuenow', String(initial + 10));
});

it('opens an artifact in its owning conversation and lets the user retry a failed open', async () => {
  const path = 'reports/brief.md';
  let attempts = 0;
  const h = host({
    'personal_bot.thread_tasks': () => ({ items: [
      { id: 'one', title: 'First task', cid: 'first-cid', artifacts: [path] },
      { id: 'two', title: 'Second task', cid: 'second-cid', artifacts: [path, 'obsolete.md'],
        published_files: [{ path, status: 'added' }, { path: 'obsolete.md', status: 'deleted' }, { path: 'missing.md', status: 'failed' }] },
    ] }),
    'personal_bot.list_rules': () => ({ rules: [] }), 'personal_bot.routines': () => ({ routines: [] }),
    'personal_bot.delegation_peers': () => ({ peers: [] }),
    'workspace.openFile': () => ++attempts === 1 ? { ok: false, error: 'File unavailable' } : { ok: true },
  });
  renderPage(<InspectorPanel bot={bot} />);
  fireEvent.click(screen.getByRole('button', { name: /Artifacts/ }));
  const file = await screen.findByRole('button', { name: 'brief.md Second task' });
  expect(screen.queryByRole('button', { name: /obsolete.md|missing.md/ })).toBeNull();
  fireEvent.click(file);
  expect(await screen.findByRole('alert')).toHaveTextContent('File unavailable');
  fireEvent.click(file);
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(attempts).toBe(2);
  expect(h.invoke).toHaveBeenLastCalledWith('workspace.openFile', { cid: 'second-cid', path });
});

it('distinguishes hidden agents from new ones and restores the original roster entry in one click', async () => {
  let hidden = true;
  const h = host({
    'user.init': () => ({ name: 'User' }),
    'skills.list': () => ({ skills: [] }),
    'agents.list': () => ({ agents: [{ ...bot, description_zh: '中文简介', description_en: 'English overview' },
      { agent_id: 'new', name: 'Translator', runtime: { kind: 'native' } }] }),
    'personal_bot.list_bots': () => ({ bots: hidden ? [] : [bot], hidden_agent_ids: hidden ? [bot.agent_id] : [] }),
    'personal_bot.add_to_shelf': () => { hidden = false; return { bot }; },
  });
  renderPage(<><BotRosterSidebar /><CapabilitiesView /></>);
  const card = (await screen.findByText('Hidden')).closest('article')!;
  expect(within(card).getByText('English overview')).toBeVisible();
  expect(within(card).queryByRole('button', { name: 'Add to Roster' })).toBeNull();
  expect(screen.getAllByRole('button', { name: 'Add to Roster' })).toHaveLength(1);
  fireEvent.click(within(card).getByRole('button', { name: 'Restore to roster' }));
  expect(await within(card).findByRole('button', { name: 'Open Thread' })).toBeVisible();
  expect(within(screen.getByRole('complementary')).getByText(bot.name)).toBeVisible();
  expect(screen.queryByText('Hidden')).toBeNull();
  expect(h.invoke).toHaveBeenCalledWith('personal_bot.add_to_shelf', { agentId: bot.agent_id });
});

it('hides a BOT through its context menu and preserves the default assistant', async () => {
  let visible = true;
  const permanent = { ...bot, name: 'Default', agent_id: 'commander', is_default: true };
  const h = host({
    'user.init': () => ({ name: 'User' }),
    'personal_bot.list_bots': () => ({ bots: visible ? [bot, permanent] : [permanent], hidden_agent_ids: [] }),
    'personal_bot.set_shelf_visibility': () => { visible = false; return { hidden: true }; },
  });
  renderPage(<BotRosterSidebar />);
  fireEvent.contextMenu(await screen.findByText(bot.name));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Hide from roster' }));
  await waitFor(() => expect(screen.queryByText(bot.name)).toBeNull());
  expect(h.invoke).toHaveBeenCalledWith('personal_bot.set_shelf_visibility', { agentId: bot.agent_id, hidden: true });
  fireEvent.contextMenu(screen.getByText('Default'));
  expect(screen.queryByRole('menuitem', { name: 'Hide from roster' })).toBeNull();
  expect(screen.getByRole('menuitem', { name: 'Edit BOT' })).toBeVisible();
  const divider = screen.getByRole('separator');
  const initial = useShellStore.getState().sidebarWidth;
  fireEvent.keyDown(divider, { key: 'ArrowRight' });
  expect(divider).toHaveAttribute('aria-valuenow', String(initial + 10));
});
