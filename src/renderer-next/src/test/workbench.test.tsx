import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { InspectorPanel } from '@/components/inspector/InspectorPanel';
import { BotRosterSidebar } from '@/components/layout/BotRosterSidebar';
import CapabilitiesView from '@/views/CapabilitiesView';
import { useShellStore } from '@/stores/shell-store';
import { bot, host, renderPage } from './renderer-host';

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
