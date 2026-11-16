import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { loadCognitionAssets } from './helpers/cognition-renderer';

const renderer = resolve(__dirname, '../../src/renderer');
const appSource = readFileSync(resolve(renderer, 'modules/cognition-assets/app.js'), 'utf8');
const locales = Object.fromEntries(['zh', 'en', 'ja', 'pt'].map(lang => [lang,
  JSON.parse(readFileSync(resolve(renderer, `locales/${lang}.json`), 'utf8')) as Record<string, string>,
]));

const baseSettings = () => ({
  enabled: false, nightlyStart: '02:00', nightlyEnd: '06:00', modelCandidates: [],
  autoApproval: false, kstarDraftsEnabled: false, kstarDraftDailyLimit: 20,
});
const nightlySnapshot = (settings = baseSettings(), overrides: Record<string, unknown> = {}) => ({
  now: '2026-11-15T01:00:00.000Z', settings: { ...settings },
  capabilities: { autoApproval: false, kstarDrafts: true },
  window: { withinWindow: false, nextRunAt: '2026-11-15T02:00:00.000Z' },
  runtime: { running: false, total: 0, done: 0, stopRequested: false },
  lastRun: null, recentRuns: [], modelSelection: { configured: [] }, model: { configured: false },
  ...overrides,
});

function fixture(state: Record<string, unknown> = {}, language = 'zh') {
  let lang = language;
  let saved = baseSettings();
  const invoke = vi.fn(async (channel: string, patch: any) => {
    if (channel === 'kstar.nightly.settings.update') {
      saved = { ...saved, ...patch };
      return { ok: true, settings: { ...saved } };
    }
    if (channel === 'kstar.nightly.status') return { ok: true, ...nightlySnapshot(saved) };
    throw new Error(`unexpected IPC channel: ${channel}`);
  });
  const toast = vi.fn();
  const loaded = loadCognitionAssets({
    nightly: nightlySnapshot(saved), nightlyError: '', ...state,
  }, { name: 'settings' }, {
    cogseed: { invoke }, uiToast: toast,
    t: (key: string) => locales[lang]?.[key] ?? locales.en[key] ?? key,
  });
  const handlers = new Map<string, (event: any) => Promise<void>>();
  const windowHandlers = new Map<string, () => void>();
  const root = loaded.context.document.getElementById('ca-root');
  root.addEventListener = (event: string, handler: any) => handlers.set(event, handler);
  root.querySelector = () => null;
  loaded.context.document.readyState = 'loading';
  loaded.context.document.addEventListener = () => {};
  loaded.window.addEventListener = (event: string, handler: any) => windowHandlers.set(event, handler);
  loaded.ns.notify = vi.fn();
  runInContext(appSource.replace('  let booted = false;', '  let booted = true; NS.__bindDraftEvents = bindEvents;'), loaded.context);
  loaded.ns.__bindDraftEvents(root);
  delete loaded.ns.__bindDraftEvents;
  const click = async (act: string) => {
    const node: any = {
      dataset: { act }, getAttribute: () => null,
      classList: { add() {}, remove() {} }, setAttribute() {}, removeAttribute() {},
      closest: (selector: string) => selector === '[data-act]' ? node : null,
    };
    await handlers.get('click')!({ target: node });
  };
  const input = async (value: string) => {
    await handlers.get('input')!({ target: {
      value, dataset: { kstarDraftLimit: '' },
      matches: (selector: string) => selector === '[data-kstar-draft-limit]',
      closest: () => null, removeAttribute() {},
    } });
  };
  return { ...loaded, invoke, toast, click, input,
    changeLanguage: (next: string) => { lang = next; windowHandlers.get('i18n-change')!(); },
    writes: () => invoke.mock.calls.filter(([channel]) => channel.endsWith('.update')),
  };
}

function control(html: string, selector: string) {
  const tag = html.match(new RegExp(`<[^>]*${selector}[^>]*>`))?.[0];
  expect(tag, `missing control: ${selector}`).toBeDefined();
  return tag!;
}
const card = (html: string) => {
  expect(html).toContain('id="ca-settings-kstar-drafts"');
  return html.slice(html.indexOf('id="ca-settings-kstar-drafts"')).split('</section>')[0];
};
const expectVisibleError = (html: string) => {
  expect(control(card(html), 'id="ca-kstar-drafts-error"')).toContain('role="alert"');
  expect(control(card(html), 'id="ca-kstar-drafts-error"')).not.toContain('hidden');
};
const toggle = 'data-act="kstar-drafts-toggle"';
const limit = 'data-kstar-draft-limit=""';

describe('KSTAR draft-only settings: real page, shared controls and delegated IPC', () => {
  it('shows an independent off switch, default 20 and the draft-only boundary', () => {
    const html = fixture().render();
    const section = card(html);
    expect(section).toContain('KSTAR 草稿');
    expect(section).toContain('不会启动模型调用');
    expect(section).toContain('不授权模型费用');
    expect(section).toContain('发布永久技能仍需你明确确认');
    expect(control(section, toggle)).toContain('role="switch"');
    expect(control(section, toggle)).toContain('aria-checked="false"');
    expect(control(section, toggle)).not.toContain('disabled');
    expect(control(section, limit)).toContain('value="20"');
    expect(control(section, limit)).toContain('type="number"');
    for (const attr of ['min="0"', 'max="1000"', 'step="1"', 'aria-label=']) expect(control(section, limit)).toContain(attr);
    expect(section).not.toContain('auto-approval-toggle');
    expect(html).not.toContain('data-act="auto-approval-toggle"');
  });

  it.each([
    { nightly: nightlySnapshot(baseSettings(), { capabilities: null }) },
    { nightly: nightlySnapshot(baseSettings(), { capabilities: { autoApproval: true } }) },
    { nightly: nightlySnapshot(baseSettings(), { capabilities: { kstarDrafts: false } }) },
    { nightlyError: 'offline' }, { nightly: null },
    { blockStatus: { nightly: { loaded: true, loading: true } } },
  ])('fails closed without a readable capability/settings snapshot: %j', async state => {
    const f = fixture(state);
    for (const selector of [toggle, limit, 'data-act="kstar-drafts-save"']) expect(control(f.render(), selector)).toContain('disabled');
    await f.click('kstar-drafts-toggle');
    await f.input('30');
    await f.click('kstar-drafts-save');
    expect(f.writes()).toHaveLength(0);
  });

  it('shows load failure and retries the settings read before allowing writes', async () => {
    const f = fixture();
    f.invoke.mockRejectedValueOnce(new Error('offline'));
    await f.ns.actions.reloadNightlySettings();
    expect(f.store.nightlyError).toBeTruthy();
    expect(control(f.render(), toggle)).toContain('disabled');
    expectVisibleError(f.render());
    expect(card(f.render())).toContain('重试');
    f.invoke.mockRejectedValueOnce(new Error('still offline'));
    await f.click('kstar-drafts-reload');
    expect(control(f.render(), toggle)).toContain('disabled');
    await f.click('kstar-drafts-reload');
    expect(control(f.render(), toggle)).not.toContain('disabled');
    expect(f.invoke.mock.calls.every(([channel]) => channel === 'kstar.nightly.status')).toBe(true);
  });

  it('waits for an exact save receipt, blocks duplicate actions and leaves autoApproval alone', async () => {
    const f = fixture();
    let finish!: (value: any) => void;
    f.invoke.mockImplementationOnce(() => new Promise(done => { finish = done; }));
    const pending = f.click('kstar-drafts-toggle');
    await vi.waitFor(() => expect(f.writes()).toHaveLength(1));
    expect(f.store.nightly.settings.kstarDraftsEnabled).toBe(false);
    expect(control(f.render(), toggle)).toContain('aria-checked="false"');
    expect(control(f.render(), toggle)).toContain('disabled');
    expect(card(f.render())).toContain('保存中');
    await f.click('kstar-drafts-toggle');
    await f.click('kstar-drafts-save');
    expect(f.writes()).toHaveLength(1);
    finish({ ok: true, settings: { autoApproval: false, kstarDraftsEnabled: true, kstarDraftDailyLimit: 20 } });
    await pending;
    expect(f.writes()[0]).toEqual(['kstar.nightly.settings.update', { kstarDraftsEnabled: true }]);
    expect(f.store.nightly.settings).toMatchObject({ autoApproval: false, kstarDraftsEnabled: true });
    expect(control(f.render(), toggle)).toContain('aria-checked="true"');
    expect(f.toast).toHaveBeenCalledTimes(1);
    expect(f.store.nightly).toMatchObject({
      settings: { enabled: false, nightlyStart: '02:00', nightlyEnd: '06:00' },
      capabilities: { autoApproval: false, kstarDrafts: true },
      modelSelection: { configured: [] },
    });
    expect(f.invoke.mock.calls.every(([channel]) => channel === 'kstar.nightly.settings.update')).toBe(true);
    await f.click('kstar-drafts-toggle');
    expect(f.writes()[1][1]).toEqual({ kstarDraftsEnabled: false });
  });

  it.each(['snapshot', 'failure'] as const)('keeps the confirmed draft grant when an older nightly read returns a late %s', async outcome => {
    const f = fixture();
    const staleSnapshot = { ok: true, ...nightlySnapshot() };
    let finishSave!: (value: any) => void;
    let finishRead!: (value: any) => void;
    let failRead!: (reason: Error) => void;
    f.invoke.mockImplementationOnce(() => new Promise(done => { finishSave = done; }));
    const save = f.click('kstar-drafts-toggle');
    await vi.waitFor(() => expect(f.writes()).toHaveLength(1));

    // A background refresh may start after the save is sent but still read the old grant.
    f.invoke.mockImplementationOnce(() => new Promise((done, reject) => { finishRead = done; failRead = reject; }));
    const read = f.ns.actions.reloadNightlySettings();
    await vi.waitFor(() => expect(f.invoke.mock.calls.map(([channel]) => channel)).toEqual([
      'kstar.nightly.settings.update', 'kstar.nightly.status',
    ]));
    finishSave({ ok: true, settings: { kstarDraftsEnabled: true } });
    await save;
    expect(f.store.nightly.settings.kstarDraftsEnabled).toBe(true);
    expect(f.toast).toHaveBeenCalledTimes(1);
    // The draft-only save must finish without issuing its own reload.
    expect(f.invoke).toHaveBeenCalledTimes(2);

    if (outcome === 'snapshot') finishRead(staleSnapshot);
    else failRead(new Error('old status request failed after save'));
    await read;
    expect(f.store.nightly.settings).toMatchObject({ kstarDraftsEnabled: true, kstarDraftDailyLimit: 20 });
    expect(f.store.nightlyError).toBe('');
    expect(control(f.render(), toggle)).toContain('aria-checked="true"');
    expect(control(f.render(), toggle)).not.toContain('disabled');
    expect(control(f.render(), 'id="ca-kstar-drafts-error"')).toContain('hidden');
    expect(f.invoke).toHaveBeenCalledTimes(2);

    // The user's next toggle must revoke the acknowledged grant, not enable it again.
    await f.click('kstar-drafts-toggle');
    expect(f.writes()[1]).toEqual(['kstar.nightly.settings.update', { kstarDraftsEnabled: false }]);
  });

  it.each([0, 20, 1000])('edits and explicitly saves the integer daily limit %i', async value => {
    const f = fixture();
    await f.input(String(value));
    expect(f.writes()).toHaveLength(0);
    expect(f.store.nightly.settings.kstarDraftDailyLimit).toBe(20);
    expect(control(f.render(), limit)).toContain(`value="${value}"`);
    await f.click('kstar-drafts-save');
    expect(f.writes()).toEqual([['kstar.nightly.settings.update', { kstarDraftDailyLimit: value }]]);
    expect(f.store.nightly.settings).toMatchObject({ autoApproval: false, kstarDraftsEnabled: false, kstarDraftDailyLimit: value });
  });

  it.each(['', ' ', '-1', '1001', '1.5', '2e1', 'NaN'])('rejects invalid limit %j without an IPC write', async value => {
    const f = fixture();
    await f.input(value);
    await f.click('kstar-drafts-save');
    expect(f.writes()).toHaveLength(0);
    expect(control(f.render(), limit)).toContain('aria-invalid="true"');
    expect(card(f.render())).toContain('0–1000');
  });

  it.each([
    { ok: false, error: 'denied' },
    { ok: true },
    { ok: true, settings: { autoApproval: true } },
    { ok: true, settings: { kstarDraftsEnabled: false } },
  ])('does not claim success for a rejected or mismatched toggle receipt: %j', async reply => {
    const f = fixture();
    f.invoke.mockResolvedValueOnce(reply as any);
    await f.click('kstar-drafts-toggle');
    expect(f.store.nightly.settings).toMatchObject({ autoApproval: false, kstarDraftsEnabled: false });
    expect(f.toast).not.toHaveBeenCalled();
    expectVisibleError(f.render());
    expect(card(f.render())).toContain('重试');
    await f.click('kstar-drafts-retry');
    expect(f.writes()[1][1]).toEqual({ kstarDraftsEnabled: true });
    expect(f.store.nightly.settings.kstarDraftsEnabled).toBe(true);
  });

  it('retains a failed limit draft across renders/language changes and retries the same patch', async () => {
    const f = fixture();
    await f.input('35');
    f.invoke.mockRejectedValueOnce(new Error('offline'));
    await f.click('kstar-drafts-save');
    expect(f.store.nightly.settings.kstarDraftDailyLimit).toBe(20);
    expect(f.toast).not.toHaveBeenCalled();
    expect(control(f.render(), limit)).toContain('value="35"');
    f.changeLanguage('en');
    expect(card(f.render())).toContain('Retry');
    expect(control(f.render(), limit)).toContain('value="35"');
    await f.click('kstar-drafts-retry');
    expect(f.writes()[1][1]).toEqual({ kstarDraftDailyLimit: 35 });
    expect(f.store.nightly.settings.kstarDraftDailyLimit).toBe(35);
    expect(control(f.render(), 'id="ca-kstar-drafts-error"')).toContain('hidden');
  });

  it.each([undefined, 20, '35'])('rejects an unconfirmed limit receipt %j', async value => {
    const f = fixture();
    await f.input('35');
    f.invoke.mockResolvedValueOnce({ ok: true, settings: { kstarDraftDailyLimit: value } } as any);
    await f.click('kstar-drafts-save');
    expect(f.store.nightly.settings.kstarDraftDailyLimit).toBe(20);
    expect(f.toast).not.toHaveBeenCalled();
    expectVisibleError(f.render());
  });

  it('keeps retired autoApproval unavailable while the independent draft grant remains usable', async () => {
    const f = fixture();
    await f.ns.actions.reloadNightlySettings();
    expect(f.store.nightly.capabilities).toEqual({ autoApproval: false, kstarDrafts: true });
    expect(f.render()).not.toContain('data-act="auto-approval-toggle"');
    f.ns.confirmUser = vi.fn().mockResolvedValue(true);
    await f.click('auto-approval-toggle');
    expect(f.writes()).toHaveLength(0);
    expect(f.ns.confirmUser).not.toHaveBeenCalled();
    expect(f.store.nightly.settings.kstarDraftsEnabled).toBe(false);
    await f.click('kstar-drafts-toggle');
    expect(f.writes()).toEqual([['kstar.nightly.settings.update', { kstarDraftsEnabled: true }]]);
    expect(f.store.nightly.settings).toMatchObject({ autoApproval: false, kstarDraftsEnabled: true, kstarDraftDailyLimit: 20 });
    expect(control(f.render(), toggle)).toContain('aria-checked="true"');
  });

  it('rerenders all four locales with the draft, fee and publication boundaries', () => {
    const f = fixture();
    expect(card(f.render())).toContain('KSTAR 草稿');
    f.changeLanguage('en');
    expect(card(f.render())).toContain('KSTAR drafts');
    expect(card(f.render())).toContain('does not start model calls or authorize model fees');
    expect(card(f.render())).toContain('Permanent skill publication requires your explicit confirmation');
    f.changeLanguage('ja');
    expect(card(f.render())).toContain('KSTAR の下書き');
    expect(card(f.render())).toContain('モデル利用料金を承認するものでもありません');
    f.changeLanguage('pt');
    expect(card(f.render())).toContain('Rascunhos KSTAR');
    expect(card(f.render())).toContain('nem autoriza custos de modelo');
    const keys = Object.keys(locales.en).filter(key => key.startsWith('cognition.settings_kstar_'));
    expect(keys.length).toBeGreaterThan(8);
    for (const key of keys) {
      for (const lang of ['zh', 'en', 'ja', 'pt']) expect(locales[lang][key]).toBeTruthy();
    }
  });
});
