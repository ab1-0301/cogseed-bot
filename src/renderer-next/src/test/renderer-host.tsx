import { StrictMode, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import type { CogseedPreloadApi } from '@/api/types';
import { I18nProvider } from '@/lib/i18n';
import { useShellStore } from '@/stores/shell-store';
import { useStreamStore } from '@/stores/stream-store';

type Packet = Record<string, unknown>;
export function host(handlers: Record<string, (payload: Packet) => unknown>) {
  const pushes = new Map<string, (event: Packet) => void>();
  const streams = new Map<string, { emit: (event: Packet) => void; end: () => void; cancel: () => void }>();
  const invoke = vi.fn(async (channel: string, payload: Packet = {}) => {
    if (!handlers[channel]) throw new Error(`Unexpected IPC: ${channel}`);
    return await handlers[channel](payload);
  });
  const bridge: CogseedPreloadApi = {
    invoke: async <T,>(channel: string, payload?: Packet) => await invoke(channel, payload) as T,
    stream: vi.fn((channel, _payload, emit) => {
      let end!: () => void;
      const promise = new Promise<void>(resolve => { end = resolve; });
      const cancel = vi.fn(end);
      streams.set(channel, { emit, end, cancel });
      return { promise, cancel };
    }),
    onPushEvent: (key, cb) => { pushes.set(key, cb); return () => { pushes.delete(key); }; },
    env: async () => ({ platform: 'windows', version: '1.0' }),
    ping: async () => ({ ok: true }), relaunch: async () => {}, reportUserActivity() {},
    getLocales: async () => ({}), getUiLanguage: async () => ({ language: 'en' }), setUiLanguage: async () => ({}),
  };
  window.cogseed = bridge;
  window.__cogseedI18nBoot = { lang: 'en', tables: {} };
  return { invoke, bridge, pushes, streams };
}

export function renderPage(page: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <StrictMode><QueryClientProvider client={client}>
    <I18nProvider>{children}</I18nProvider>
  </QueryClientProvider></StrictMode>;
  return { ...render(page, { wrapper }), client };
}

export const bot = { agent_id: 'assistant-a', name: 'Assistant A', description: '', enabled: true };
export const coreReads = {
  'spaces.list': () => ({ spaces: [{ space_id: 'lab', name: 'Lab' }] }),
  'skills.list': () => ({ skills: [] }),
  'connectors.resources.list': () => ({ resources: [] }),
  'connectors.prompts.list': () => ({ prompts: [] }),
  'personal_bot.thread_tasks': () => ({ items: [] }),
  'personal_bot.thread_page': () => ({ items: [], nextCursor: null }),
};

afterEach(() => {
  cleanup();
  useStreamStore.getState().clearAll();
  useShellStore.getState().resetOnAccountSwitch();
  useShellStore.setState(useShellStore.getInitialState());
  delete window.cogseed;
  delete window.__cogseedI18nBoot;
  vi.restoreAllMocks();
});
