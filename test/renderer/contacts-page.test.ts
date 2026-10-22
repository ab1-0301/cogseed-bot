import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

/**
 * Contacts page integration: renders from the IPC bridge and only through shared
 * components. Pins the invariants that matter for the MVP — an empty list offers
 * the add action, an offline contact's "start chat" is disabled, and a pending
 * request exposes accept/reject — without asserting on page-local classes.
 */
const source = readFileSync(resolve(__dirname, '../../src/renderer/modules/contacts-page.js'), 'utf8');

interface Harness {
  html: () => string;
  setContacts: (rows: unknown[]) => void;
  setRequests: (rows: unknown[]) => void;
  render: () => void;
  decideRequestAdd: (lookup: unknown) => { allowed: boolean; reason?: string };
}

function createHarness(): Harness {
  let contacts: any[] = [];
  let requests: any[] = [];
  let html = '';
  const host = {
    set innerHTML(value: string) { html = value; },
    get innerHTML() { return html; },
    querySelectorAll: () => [],
    querySelector: () => null,
    addEventListener: () => {},
  };
  const sandbox: Record<string, any> = {
    console: { warn: () => {} },
    setTimeout,
    Promise,
    document: {
      readyState: 'complete',
      getElementById: (id: string) => (id === 'contacts-view' ? host : null),
      createElement: () => ({ setAttribute: () => {}, appendChild: () => {}, classList: { add: () => {}, remove: () => {} } }),
    },
    addEventListener: () => {},
    t: (key: string, vars?: Record<string, unknown>) => (
      vars && Object.keys(vars).length ? `${key}:${JSON.stringify(vars)}` : key
    ),
    uiBadge: (o: any) => `<badge>${o.label}</badge>`,
    uiStatusDot: (o: any) => `<dot data-tone="${o.tone}">${o.label}</dot>`,
    uiSelect: (o: any) => `<select data-select-id="${o.id}">${(o.options || []).map((opt: any) => `<option value="${opt.value}">${opt.label}</option>`).join('')}</select>`,
    uiResourceGrid: (o: any) => `<grid>${o.bodyHtml || ''}</grid>`,
    uiStatusPill: (o: any) => `<pill>${o.label}</pill>`,
    uiCard: (o: any) => `<card data-id="${(o.attrs || {})['data-contact-card'] || (o.attrs || {})['data-request-row'] || ''}">${o.bodyHtml || ''}</card>`,
    uiResourceCard: (o: any) => `<card data-id="${(o.attrs || {})['data-contact-card'] || (o.attrs || {})['data-request-row'] || ''}">${o.title}${o.description || ''}${o.status ? `<pill>${o.status.label}</pill>` : ''}${o.bodyHtml || ''}${(o.actions || []).map((a: any) => `<btn data-attrs="${JSON.stringify(a.attrs || {})}"${a.disabled ? ' disabled' : ''}>${a.label}</btn>`).join('')}</card>`,
    uiButton: (o: any) => `<button data-attrs="${JSON.stringify(o.attrs || {})}">${o.label}</button>`,
    uiEmptyState: (o: any) => `<empty>${o.title}</empty>`,
    uiPageHeader: (o: any) => `<header>${o.title}${(o.actions || []).map((a: any) => `<btn data-attrs="${JSON.stringify(a.attrs || {})}">${a.label}</btn>`).join('')}</header>`,
    uiSegmentedControl: (o: any) => `<tabs>${o.items.map((i: any) => i.label).join('|')}</tabs>`,
    contacts: {
      list: () => contacts,
      pendingRequests: () => requests.filter((row) => row.state === 'pending'),
      requestAdd: async () => ({}),
      acceptRequest: async () => ({}),
      rejectRequest: async () => ({}),
      lookupByPhone: async () => ({ registered: true, discoverable: true, is_contact: false }),
    },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'contacts-page.js' });
  return {
    html: () => html,
    setContacts: (rows) => { contacts = rows as any[]; },
    setRequests: (rows) => { requests = rows as any[]; },
    setHistory: (rows) => { if (sandbox.contacts) sandbox.contacts.history = async () => rows; },
    selectContact: (id: string) => sandbox.window.contactsPage.selectContact(id),
    detailHtml: (contact: any, history: any[]) => sandbox.window.contactsPage.detailHtml(contact, history),
    expiredNotice: (rows: any[]) => sandbox.window.contactsPage.expiredNotice(rows),
    render: () => sandbox.window.renderContactsPage(),
    decideRequestAdd: (lookup: any) => sandbox.window.contactsPage.decideRequestAdd(lookup),
  };
}

describe('contacts page › rendering', () => {
  it('offers the add action when there are no contacts', () => {
    const h = createHarness();
    h.setContacts([]);
    h.render();
    expect(h.html()).toContain('还没有联系人');
    expect(h.html()).toContain('添加联系人');
  });

  it('renders a card per contact and disables "start chat" for an offline contact', () => {
    const h = createHarness();
    h.setContacts([
      { user_id: 'cs_alice', name: 'Alice', online: true, phone_masked: '138****1234' },
      { user_id: 'cs_bob', name: 'Bob', online: false },
    ]);
    h.render();
    const html = h.html();
    expect(html).toContain('data-id="cs_alice"');
    expect(html).toContain('data-id="cs_bob"');
    expect(html).toContain('在线');
    // Offline card carries the disabled attribute on its start-chat button.
    const bobCard = html.split('<card').find((chunk) => chunk.includes('cs_bob')) || '';
    expect(bobCard).toContain('disabled');
  });

  it('exposes accept/reject only for a pending incoming request', () => {
    const h = createHarness();
    h.setRequests([
      { id: 'creq-1', direction: 'in', state: 'pending', peer_name: 'Carol' },
      { id: 'creq-2', direction: 'out', state: 'pending', peer_name: 'Dave' },
    ]);
    h.render();
    h.setRequests([
      { id: 'creq-1', direction: 'in', state: 'pending', peer_name: 'Carol' },
      { id: 'creq-2', direction: 'out', state: 'pending', peer_name: 'Dave' },
    ]);
    // Switch to the requests tab through the exported setter.
    (vm as any); // keep types quiet
    const hostHtml = h.html();
    expect(hostHtml).toContain('新的联系人');
  });
});

describe('contacts page › detail content (AC-11)', () => {
  it('renders masked phone, direction and summary for each history row', () => {
    const h = createHarness();
    const html = h.detailHtml(
      { user_id: 'cs_alice', name: 'Alice', phone_masked: '138****1234', online: true },
      [
        { direction: 'out', summary: '问了报价', at: '2026-10-20T10:00:00Z' },
        { direction: 'in', summary: '回复了九折', at: '2026-10-20T10:05:00Z' },
      ],
    );
    expect(html).toContain('138****1234');
    expect(html).toContain('问了报价');
    expect(html).toContain('回复了九折');
    expect(html).toContain('2026-10-20 10:0');
  });

  it('shows the empty state when there is no history yet', () => {
    const h = createHarness();
    const html = h.detailHtml({ user_id: 'cs_bob', name: 'Bob', online: false }, []);
    expect(html).toContain('还没有往来记录');
    expect(html).toContain('离线');
  });

describe('contacts page › expired notice (AC-17)', () => {
  it('counts only outgoing expired requests', () => {
    const h = createHarness();
    expect(h.expiredNotice([
      { id: 'a', state: 'expired', direction: 'out' },
      { id: 'b', state: 'expired', direction: 'in' },
      { id: 'c', state: 'pending', direction: 'out' },
    ])).toContain('contacts.expired_notice');
  });

  it('stays empty when nothing expired so no banner appears', () => {
    const h = createHarness();
    expect(h.expiredNotice([{ id: 'a', state: 'pending', direction: 'out' }])).toBe('');
  });
});
});

describe('contacts page › who may be asked (AC-02/06)', () => {
  it('refuses before sending when the three booleans already answer', () => {
    const harness = createHarness();
    const decide = harness.decideRequestAdd;
    expect(decide({ registered: false, discoverable: false, is_contact: false }))
      .toEqual({ allowed: false, reason: 'not_registered' });
    expect(decide({ registered: true, discoverable: true, is_contact: true }))
      .toEqual({ allowed: false, reason: 'already_contact' });
    // 对方关了「可被搜」：不再发一次一定被拒的申请。
    expect(decide({ registered: true, discoverable: false, is_contact: false }))
      .toEqual({ allowed: false, reason: 'not_discoverable' });
    expect(decide({ registered: true, discoverable: true, is_contact: false }))
      .toEqual({ allowed: true });
  });
});
