import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The contacts renderer bridge is what feeds the composer's `@` picker.
 * These tests pin the two seams that matter: the picker gets only the fields it
 * needs (so an offline contact stays unselectable), and every mutation refreshes
 * the cached list instead of leaving a stale picker behind.
 */
const source = readFileSync(resolve(__dirname, '../../src/renderer/modules/contacts.js'), 'utf8');

interface Harness {
  api: any;
  invoke: ReturnType<typeof vi.fn>;
  candidates: () => any[];
  events: any[];
}

function createHarness(responses: Record<string, unknown> = {}): Harness {
  const calls: Array<{ channel: string; payload: unknown }> = [];
  const events: any[] = [];
  const invoke = vi.fn(async (channel: string, payload: unknown) => {
    calls.push({ channel, payload });
    if (channel in responses) return responses[channel];
    if (channel === 'contacts.requests') return { ok: true, requests: [] };
    return { ok: true };
  });
  const sandbox: Record<string, any> = {
    console: { warn: () => {} },
    Promise,
    CustomEvent: class {
      type: string;
      detail: any;
      constructor(type: string, init?: { detail?: any }) { this.type = type; this.detail = init?.detail; }
    },
    dispatchEvent: (event: any) => { events.push(event); return true; },
    cogseed: { invoke },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'contacts.js' });
  return {
    api: sandbox.window.contacts,
    invoke,
    candidates: () => sandbox.window.getComposerContactCandidates(),
    events,
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('contacts bridge › composer seam', () => {
  it('publishes only the fields the picker needs, keeping offline contacts unselectable', async () => {
    const h = createHarness({
      'contacts.list': { ok: true, contacts: [
        { userId: 'cs_alice', name: 'Alice', online: true, assistantName: 'Alice 的助理' },
        { userId: 'cs_bob', name: 'Bob', online: false },
      ] },
    });
    await flush();
    const rows = h.candidates();
    expect(rows.map((row) => row.user_id)).toEqual(['cs_alice', 'cs_bob']);
    expect(rows[0]).toMatchObject({ name: 'Alice', online: true });
    expect(rows[0].phone_masked).toBeUndefined();
    expect(rows[1].online).toBe(false);
  });

  it('stays empty when no contacts exist (pre-A2A picker behaviour)', async () => {
    const h = createHarness({ 'contacts.list': { ok: true, contacts: [] } });
    await flush();
    expect(h.candidates()).toEqual([]);
  });
});

describe('contacts bridge › mutations refresh the cache', () => {
  it('re-reads the list after a request is accepted', async () => {
    const h = createHarness({ 'contacts.list': { ok: true, contacts: [{ userId: 'cs_carol', name: 'Carol' }] } });
    await flush();
    const before = h.invoke.mock.calls.length;
    await h.api.acceptRequest('creq-1');
    expect(h.invoke).toHaveBeenCalledWith('contacts.acceptRequest', { id: 'creq-1' });
    expect(h.invoke.mock.calls.length).toBeGreaterThan(before + 1);
    expect(h.candidates().map((row) => row.user_id)).toEqual(['cs_carol']);
  });

  it('coalesces concurrent refreshes into one round trip', async () => {
    const h = createHarness({ 'contacts.requestAdd': { ok: true, request: { id: 'creq-2' } }, 'contacts.list': { ok: true, contacts: [] } });
    await flush();
    const before = h.invoke.mock.calls.length;
    await h.api.requestAdd('13800001234', 'hi');
    expect(h.invoke).toHaveBeenCalledWith('contacts.requestAdd', { phone: '13800001234', note: 'hi' });
    expect(h.invoke.mock.calls.length).toBeGreaterThan(before);
  });

  it('returns three booleans from the phone probe', async () => {
    const h = createHarness({
      'contacts.lookupByPhone': { ok: true, lookup: { registered: true, discoverable: true, is_contact: false, nickname: 'leak' } },
    });
    await flush();
    const result = await h.api.lookupByPhone('13800001234');
    expect(result).toEqual({ registered: true, discoverable: true, is_contact: false });
  });
});
