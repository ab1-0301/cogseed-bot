import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import CapabilitiesView from '@/views/CapabilitiesView';
import SettingsView from '@/views/SettingsView';
import type { LocalExecMode, UpdateState } from '@/api/settings';
import { host, renderPage } from './renderer-host';

it('verifies MCP status on entry and persists the per-instance enabled flag', async () => {
  let enabled = true;
  const instance = (kind: string) => ({ id: 'docs', display_name: 'Docs MCP', enabled, status: { kind },
    transport: { kind: 'stdio', summary: 'docs (1 arg)' } });
  const h = host({
    'agents.list': () => ({ agents: [] }), 'skills.list': () => ({ skills: [] }),
    'personal_bot.list_bots': () => ({ bots: [], hidden_agent_ids: [] }),
    'connectors.list': () => ({ instances: [instance('disconnected')] }),
    'connectors.verify': () => ({ verified: 1, instances: [instance('degraded')] }),
    'connectors.set_enabled': p => { enabled = p.enabled as boolean; return { enabled }; },
  });
  renderPage(<CapabilitiesView />);
  fireEvent.click(screen.getByRole('button', { name: 'Connectors & MCP' }));
  expect(await screen.findByText('Degraded')).toBeVisible();
  fireEvent.click(screen.getByRole('switch', { name: 'Docs MCP' }));
  await waitFor(() => expect(screen.getByRole('switch')).not.toBeChecked());
  expect(h.invoke).toHaveBeenCalledWith('connectors.set_enabled', { id: 'docs', enabled: false });
  fireEvent.click(screen.getByRole('button', { name: 'Verify connections' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Verify connections' })).toBeEnabled());
});

it.each(['windows','win32'])('tests security, models and the Windows installer on %s', async platform => {
  let mode: LocalExecMode = 'workspace_approval';
  let displayName = 'Original name';
  let finishProfile!: () => void;
  const profileReady = new Promise<void>(resolve => { finishProfile = resolve; });
  let finishDownload!: () => void;
  const state: UpdateState = { current_version: '1.0', has_update: false, install_ready: false, state: {}, boot_guard: null,
    download: { phase: 'idle', percent: 0, received: 0, total: 0 } };
  const h = host({
    'models.providers.list': () => ({ providers: [{ providerId: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', models: ['gpt-5.4'] }] }),
    'models.test': () => ({ ok: true, latencyMs: 112 }),
    'modelAuthorizations.list': () => ({ authorizations: [] }), 'personal_bot.background': () => ({}),
    'user.init': async () => { await profileReady; return { name: displayName }; },
    'settings.set': p => { displayName = String(p.value); return { ok: true }; },
    'permissions.getLocalExec': () => ({ mode }),
    'permissions.setLocalExecMode': p => p.mode === 'all_files_auto' ? { ok: false, error: 'Mode rejected' }
      : { mode: mode = p.mode as LocalExecMode },
    'updates.getState': () => structuredClone(state), 'updates.autoStatus': () => ({ status: { state: 'disabled' } }),
    'updates.check': () => { state.has_update = true; state.state.latest_info = { latest_version: '2.0' }; return { checked: true }; },
    'updates.download': () => new Promise(resolve => {
      finishDownload = () => { state.install_ready = true; resolve({ ok: true }); };
    }),
    'updates.install': () => ({ started: false, error: 'Installer is busy' }),
  });
  h.bridge.env = async () => ({ platform, version: '1.0' });
  const page = renderPage(<SettingsView />);

  // Model provider test
  fireEvent.click(await screen.findByRole('button', { name: 'Test' }));
  expect(await screen.findByText('112 ms')).toBeVisible();

  // Security section
  fireEvent.click(screen.getAllByRole('button', { name: 'Security and local execution' })[0]!);
  const combo = await screen.findByRole('combobox', { name: 'Local execution mode' });
  await waitFor(() => expect(combo).toHaveTextContent('Workspace files with approval'));
  fireEvent.click(combo);
  fireEvent.click(screen.getByRole('option', { name: 'All files with approval' }));
  await waitFor(() => expect(combo).toHaveTextContent('All files with approval'));
  fireEvent.click(combo);
  fireEvent.click(screen.getByRole('option', { name: 'All files with automatic execution' }));
  await screen.findByText('Mode rejected');
  expect(combo).toHaveTextContent('All files with approval');

  // System & updates section
  fireEvent.click(screen.getAllByRole('button', { name: 'General & Background' })[0]!);
  const profile = screen.getByRole('textbox', { name: 'Profile & Display Name' });
  fireEvent.change(profile, { target: { value: 'New name' } });
  await act(async () => finishProfile());
  await waitFor(() => expect(page.client.getQueryData(['user'])).toEqual({ name: 'Original name' }));
  expect(profile).toHaveValue('New name');
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(h.invoke).toHaveBeenCalledWith('settings.set', { key: 'user.name', value: 'New name' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Check for updates' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Download update' }));
  await waitFor(() => expect(finishDownload).toBeTypeOf('function'));
  act(() => h.pushes.get('updates:progress')!({ received: 37, total: 100, percent: 37 }));
  expect(await screen.findByRole('progressbar')).toHaveAttribute('value', '37');
  expect(screen.queryByRole('button', { name: 'Restart and install' })).toBeNull();
  act(() => finishDownload());
  fireEvent.click(await screen.findByRole('button', { name: 'Restart and install' }));
  expect(await screen.findByText('Installer is busy')).toBeVisible();
  expect(h.invoke).toHaveBeenCalledWith('updates.check', { manual: true });
  expect(h.invoke).toHaveBeenCalledWith('updates.install', {});
  page.unmount();
  expect(h.pushes.size).toBe(0);
});
