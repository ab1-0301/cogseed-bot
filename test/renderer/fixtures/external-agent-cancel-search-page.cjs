// B07: production index/preload/IPC and real routing, adapted from
// conversation-stop-page.cjs. Only IPC data is fake; no discovery processes,
// models, provider/config changes, or business-data writes are performed.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../../..');
const w3bMode = process.argv.includes('--mode=w3b-slow-switch');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'external-agent-cancel-search-'));
app.setPath('userData', path.join(temporary, 'electron'));
const tables = Object.fromEntries(['en', 'zh'].map(lang => [lang,
  JSON.parse(fs.readFileSync(path.join(root, `src/renderer/locales/${lang}.json`), 'utf8'))]));
const agents = [
  { agent_id: 'fixture-external-codex', name: 'Codex', source: 'custom', category: 'general',
    icon: 'terminal', color: 'teal', enabled: true, runtime: { kind: 'p3394-gateway', cli: 'codex' } },
  { agent_id: 'fixture-own', name: 'FixtureOwn', source: 'custom', category: 'general',
    icon: 'terminal', color: 'teal', enabled: true, description_en: 'Fixture personal agent' },
  { agent_id: 'fixture-platform', name: 'FixtureResearch', source: 'marketplace', category: 'research',
    icon: 'terminal', color: 'teal', enabled: true, bundled: false, description_en: 'Fixture installed agent' },
];
if (w3bMode) agents.push(
  { agent_id: 'fixture-hermes', name: 'Hermes', source: 'custom', enabled: true, runtime: { kind: 'p3394-gateway', cli: 'hermes' } },
  { agent_id: 'fixture-workbuddy', name: 'WorkBuddy', source: 'custom', enabled: true, runtime: { kind: 'p3394-gateway', cli: 'workbuddy' } },
);
let finishBoot;
const ready = new Promise(resolve => { finishBoot = resolve; });
let agentListCalls = 0;
let w3bTurnNonce = 0;
const mutations = [];
ipcMain.handle('cogseed.env', () => ({ ok: true, platform: process.platform, isDev: true }));
ipcMain.handle('cogseed.ping', () => ({ ok: true, pong: 'pong' }));
ipcMain.on('cogseed:bootI18n', event => { event.returnValue = { ok: true, lang: 'en', tables }; });
ipcMain.handle('cogseed.invoke', async (_event, { channel, payload }) => {
  if (w3bMode) {
    if (channel === 'conversations.list') return { ok: true, conversations: ['w3b-a', 'w3b-b'].map(cid => ({ conversation_id: cid, title: cid, is_group: true })) };
    if (channel === 'conversations.history') return { ok: true, conversation: { conversation_id: payload.cid, title: payload.cid, is_group: true, processing: false, in_flight: [], active_turns: [] }, history: [
      { id: 'source-' + payload.cid + '-' + w3bTurnNonce, from: 'user', text: '@Hermes original ' + payload.cid, run_id: 'run-' + payload.cid + '-' + w3bTurnNonce, created_at: '2026-01-01T00:00:00Z' },
      { id: 'failure-' + payload.cid + '-' + w3bTurnNonce, from: 'fixture-hermes', text: '[p3394_gateway_error] original fixture failure', turn_id: 'turn-' + payload.cid + '-' + w3bTurnNonce, run_id: 'run-' + payload.cid + '-' + w3bTurnNonce, created_at: '2026-01-01T00:00:01Z' },
    ], next_cursor: null };
    if (channel === 'groupChat.runtimeStatus') return { ok: true, processing: false, in_flight: [], active_turns: [] };
    if (channel === 'groupChat.abort') { mutations.push(channel); return { ok: true }; }
    if (channel === 'conversations.get') return { ok: true, conversation: { conversation_id: payload.cid, title: payload.cid, is_group: true } };
  }
  if (channel === 'prefs.getOnboarding') return { ok: true, completed: true };
  if (channel === 'user.init') return { ok: true, user_id: 'external-cancel-search-test' };
  if (channel === 'config.getLanguage') return { ok: true, language: 'en' };
  if (channel === 'log.record') {
    if (payload?.module === 'boot' && /^boot total/.test(payload.message)) finishBoot();
    return { ok: true };
  }
  if (channel === 'agents.list') { agentListCalls++; return { ok: true, agents }; }
  if (channel === 'customProviders.list') return { ok: true, providers: [] };
  if (channel === 'p3394.external.list') return { ok: true,
    entries: [{ type: 'codex', available: true, version: '0.140.0' }],
    gateways: [], bound: { codex: ['Codex'] }, peers: [] };
  if (channel === 'marketplace.categories') return { ok: true, list: [
    { code: 'general', name_en: 'General' }, { code: 'research', name_en: 'Research' },
  ] };
  if (channel === 'marketplace.listAgents' || channel === 'marketplace.listSkills') return { ok: true, list: [], total: 0 };
  if (channel === 'hub-account.status') return { ok: true, status: { release_enabled: false } };
  if (channel === 'memory.list') return { ok: true, entries: [] };
  if (/^(agents\.(create|update|delete)|p3394\.external\.start|groupChat\.(send|abort))$/.test(channel)) mutations.push(channel);
  return { ok: false, error: 'unavailable in isolated external cancel/search fixture' };
});

app.whenReady().then(async () => {
  let window;
  const w3bDiagnosticRows = [];
  try {
    window = new BrowserWindow({ show: false, width: 1280, height: 900, useContentSize: true, webPreferences: {
      sandbox: true, contextIsolation: true, backgroundThrottling: false,
      preload: path.join(root, 'src/main/preload.js'),
    } });
    await window.loadFile(path.join(root, 'src/renderer/index.html'));
    await Promise.race([ready, new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error('Renderer boot timeout')), 10000); timer.unref();
    })]);
    const js = code => window.webContents.executeJavaScript(code);
    if (w3bMode) {
      process.stderr.write('w3b fixture: boot-ready\n');
      const rows = w3bDiagnosticRows;
      // Resolve only the actual production navigation-focus registration sites.
      // A source move fails closed instead of observing every timer or guessing
      // completion from an elapsed delay/focusin that may never be emitted.
      const navigationFocusSites = fs.readFileSync(path.join(root, 'src/renderer/modules/boot.js'), 'utf8')
        .split('\n').flatMap((line, index) => /setTimeout\(\(\) => document\.getElementById\('(chat-input|new-chat-input)'\)\?\.focus\(\), 50\)/.test(line)
          ? ['boot.js:' + (index + 1) + ':'] : []);
      assert.equal(navigationFocusSites.length, 2, 'production navigation autofocus registration sites');
      await js(`window.__w3b = { events: [], retained: null, focusEvents: [] };
        window.addEventListener('cogseed:view-changed', e => __w3b.events.push({ target: e.detail.cid, current: currentCid, view: e.detail.view }));
        __w3b.navigationFocusJobs = [];
        __w3b.navigationFocusBarriers = [];
        const navigationFocusSites = ${JSON.stringify(navigationFocusSites)};
        const nativeSetTimeout = window.setTimeout;
        const nativeClearTimeout = window.clearTimeout;
        const focusJobsByHandle = new Map();
        // Observation only: native delay/arguments/receiver and callback are
        // preserved. No callback is swallowed, rescheduled, or focused here.
        window.setTimeout = function observeNavigationFocus(callback, ...args) {
          const registrationStack = new Error('navigation focus registration').stack || '';
          // Match the immediate registration frame, not descendants such as
          // the rich editor's caret-settle timer called by autofocus itself.
          const registrationFrame = registrationStack.split('\\n')[2] || '';
          const site = navigationFocusSites.find(site => registrationFrame.includes('/' + site));
          if (typeof callback !== 'function' || !site) return Reflect.apply(nativeSetTimeout, this, [callback, ...args]);
          const job = { id: __w3b.navigationFocusJobs.length + 1, site, status: 'pending',
            registeredAt: performance.now(), cid: currentCid, view: currentView, width: innerWidth,
            delay: args[0], registrationStack };
          __w3b.navigationFocusJobs.push(job);
          let handle;
          const observed = function (...callbackArgs) {
            job.status = 'running'; job.startedAt = performance.now();
            try { return Reflect.apply(callback, this, callbackArgs); }
            finally {
              job.status = 'settled'; job.settledAt = performance.now();
              focusJobsByHandle.delete(handle);
            }
          };
          handle = Reflect.apply(nativeSetTimeout, this, [observed, ...args]);
          focusJobsByHandle.set(handle, job);
          return handle;
        };
        window.clearTimeout = function observeNavigationFocusClear(...args) {
          const result = Reflect.apply(nativeClearTimeout, this, args);
          const job = focusJobsByHandle.get(args[0]);
          if (job && job.status === 'pending') {
            job.status = 'cleared'; job.settledAt = performance.now();
            focusJobsByHandle.delete(args[0]);
          }
          return result;
        };
        // Diagnostic observers only: no focus, cancellation, dispatch, value,
        // handler replacement, or control-state writes occur in these hooks.
        __w3b.until = async (predicate, label) => {
          const deadline = performance.now() + 5000;
          while (!predicate()) {
            if (performance.now() >= deadline) throw new Error('keyboard barrier: ' + label + ' ' + JSON.stringify(__w3b.keySnapshot()));
            await new Promise(requestAnimationFrame);
          }
        };
        __w3b.describeElement = el => el ? {
          tag: el.tagName, id: el.id || '', role: el.getAttribute('role') || '',
          connected: el.isConnected, disabled: 'disabled' in el ? !!el.disabled : null,
        } : null;
        __w3b.keySnapshot = () => {
          const trigger = __w3b.diag?.triggerRef;
          const host = trigger?.closest('[data-ui-select]');
          const popover = trigger ? document.getElementById(trigger.getAttribute('aria-controls')) : null;
          const style = popover ? getComputedStyle(popover) : null;
          const selected = popover?.querySelector('[aria-selected="true"]');
          return {
            activeElement: __w3b.describeElement(document.activeElement),
            documentHasFocus: document.hasFocus(), visibilityState: document.visibilityState,
            trigger: __w3b.describeElement(trigger), expanded: trigger?.getAttribute('aria-expanded') ?? null,
            ariaLabel: trigger?.getAttribute('aria-label') ?? null,
            ariaLabelledby: trigger?.getAttribute('aria-labelledby') ?? null,
            selectedValue: host?._uiSelectApi?.state?.value ?? null,
            selectedOption: selected ? { id: selected.id, value: selected.getAttribute('data-value'), label: selected.textContent } : null,
            popover: popover ? { id: popover.id, role: popover.getAttribute('role'), connected: popover.isConnected,
              hidden: popover.hidden, display: style.display, visibility: style.visibility } : null,
          };
        };
        document.addEventListener('focusin', event => {
          __w3b.focusEvents.push({ at: performance.now(), width: innerWidth,
            cid: currentCid, view: currentView, isTrusted: event.isTrusted,
            target: __w3b.describeElement(event.target),
            richInputId: event.target?.dataset?.richInputId || null,
            relatedTarget: __w3b.describeElement(event.relatedTarget),
            state: __w3b.keySnapshot(), stack: new Error('passive focusin observation').stack });
        }, { capture: true, passive: true });
        for (const type of ['keydown', 'keyup', 'click']) document.addEventListener(type, event => {
          const diag = __w3b.diag;
          if (!diag) return;
          const record = { type, isTrusted: event.isTrusted, key: event.key ?? null, code: event.code ?? null,
            defaultPrevented: event.defaultPrevented, targetIsTrigger: event.target === diag.triggerRef, target: __w3b.describeElement(event.target),
            before: __w3b.keySnapshot() };
          diag.inputEvents.push(record);
          queueMicrotask(() => {
            record.defaultPreventedAfterDispatch = event.defaultPrevented;
            record.after = __w3b.keySnapshot();
          });
        }, { capture: true, passive: true });
        true;`);
      const scene = async cid => {
        w3bTurnNonce++;
        await js(`__w3b.sceneFocusStart = __w3b.navigationFocusJobs.length; setView('conversation', ${JSON.stringify(cid)}); true;`);
        await js(`loadConversationHistory(${JSON.stringify(cid)})`);
        await js(`_showSlowSwitchCard(${JSON.stringify(cid)}, 'fixture-hermes', 'turn-' + ${JSON.stringify(cid)} + '-${w3bTurnNonce}', 'Hermes', {
          slowSwitchScope: _captureSlowSwitchEventScope(), reason: 'failed', failureMsgId: 'failure-' + ${JSON.stringify(cid)} + '-${w3bTurnNonce}', runId: 'run-' + ${JSON.stringify(cid)} + '-${w3bTurnNonce}', sourceMsgId: 'source-' + ${JSON.stringify(cid)} + '-${w3bTurnNonce}'
        }); true;`);
        await js(`(async () => {
          const jobs = __w3b.navigationFocusJobs.slice();
          const sceneJobs = jobs.slice(__w3b.sceneFocusStart);
          if (!sceneJobs.length) throw new Error('scene registered no observed navigation autofocus job');
          await __w3b.until(() => jobs.every(job => job.status === 'settled' || job.status === 'cleared'), 'navigation autofocus jobs completed');
          __w3b.navigationFocusBarriers.push({ cid: currentCid, width: innerWidth, at: performance.now(),
            sceneJobIds: sceneJobs.map(job => job.id), observedJobIds: jobs.map(job => job.id),
            states: jobs.map(job => ({ id: job.id, status: job.status, settledAt: job.settledAt })) });
          return true;
        })()`);
      };
      const retain = () => js(`__w3b.retained = document.querySelector('.chat-slow-switch');
        __w3b.button = __w3b.retained?.querySelector('[data-slow-decision="switch"]'); true;`);
      const clickRetained = () => js(`(async () => {
        if (__w3b.retained) {
          try { void _resolveSlowSwitchDecision(__w3b.retained, 'w3b-a', 'fixture-hermes', 'switch', 'fixture-external-codex').catch(e => { __w3b.oldClickError = String(e); }); }
          catch (e) { __w3b.oldClickError = String(e); }
        }
        // The retained real listener must also be harmless on the detached button.
        __w3b.button?.click(); await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); return true;
      })()`);
      for (const width of [1280, 600]) {
        window.setContentSize(width, 900);
        process.stderr.write('w3b fixture: width ' + width + '\n');
        await scene('w3b-a');
        process.stderr.write('w3b fixture: first-scene-ready\n');
        window.webContents.focus();
        const row = await js(`(() => {
          const card = document.querySelector('.chat-slow-switch');
          const trigger = card?.querySelector('[data-ui-select] .ai-select-trigger');
          const rect = card?.getBoundingClientRect();
          trigger?.focus();
          return { sharedSelect: !!trigger, accessible: !!(trigger?.getAttribute('aria-label') || trigger?.getAttribute('aria-labelledby')),
            fitsViewport: !!rect && rect.left >= 0 && rect.right <= innerWidth,
            originalFailureVisible: document.getElementById('chat-history').textContent.includes('original fixture failure') };
        })()`);
        await js(`__w3b.diag = { width: ${width}, triggerRef: document.querySelector('.chat-slow-switch [data-ui-select] .ai-select-trigger'), steps: [], inputEvents: [] }; true;`);
        const observeKey = async (type, keyCode) => {
          await js(`__w3b.diag.steps.push({ phase: 'before', type: ${JSON.stringify(type)}, keyCode: ${JSON.stringify(keyCode)}, state: __w3b.keySnapshot() }); true;`);
          window.webContents.sendInputEvent({ type, keyCode });
          await js(`__w3b.diag.steps.push({ phase: 'after', type: ${JSON.stringify(type)}, keyCode: ${JSON.stringify(keyCode)}, state: __w3b.keySnapshot() }); true;`);
        };
        if (row.sharedSelect) {
          await js(`__w3b.until(() => document.hasFocus() && document.activeElement === __w3b.diag.triggerRef, 'trigger focus')`);
          await observeKey('keyDown', 'Space');
          await observeKey('keyUp', 'Space');
          await js(`__w3b.until(() => __w3b.diag.inputEvents.some(e => e.type === 'click' && e.isTrusted && e.targetIsTrigger)
            && __w3b.keySnapshot().expanded === 'true' && __w3b.keySnapshot().popover?.hidden === false, 'trusted Space opens listbox')`);
          const opened = await js(`__w3b.keySnapshot().expanded === 'true'`);
          await observeKey('keyDown', 'Down');
          await observeKey('keyDown', 'Enter');
          await js(`__w3b.until(() => __w3b.keySnapshot().selectedValue === 'fixture-workbuddy'
            && __w3b.keySnapshot().expanded === 'false' && document.activeElement === __w3b.diag.triggerRef, 'Enter selects target and closes')`);
          const selected = await js(`__w3b.keySnapshot().selectedValue === 'fixture-workbuddy'`);
          const clicks = await js(`__w3b.diag.inputEvents.filter(e => e.type === 'click' && e.isTrusted && e.targetIsTrigger).length`);
          // Escape is tested from a separately reopened listbox, not after Enter
          // has already closed it. No fixed sleep or synthetic handler dispatch.
          await observeKey('keyDown', 'Space');
          await observeKey('keyUp', 'Space');
          await js(`__w3b.until(() => __w3b.diag.inputEvents.filter(e => e.type === 'click' && e.isTrusted && e.targetIsTrigger).length > ${clicks}
            && __w3b.keySnapshot().expanded === 'true', 'independent reopen before Escape')`);
          await observeKey('keyDown', 'Escape');
          await js(`__w3b.until(() => __w3b.keySnapshot().expanded === 'false' && __w3b.keySnapshot().popover?.hidden === true
            && document.activeElement === __w3b.diag.triggerRef, 'Escape closes and restores focus')`);
          row.keyboard = opened && selected && await js(`__w3b.keySnapshot().expanded === 'false' && document.activeElement === __w3b.diag.triggerRef`);
        } else row.keyboard = false;
        row.keyReport = await js(`({ width: __w3b.diag.width, steps: __w3b.diag.steps, inputEvents: __w3b.diag.inputEvents, final: __w3b.keySnapshot() })`);
        await retain();
        await js(`setView('new-chat'); true;`);
        row.leftRetired = await js(`!document.querySelector('.chat-slow-switch-host')`);
        await scene('w3b-b');
        const beforeB = mutations.length;
        await clickRetained(); row.newCidEffects = mutations.length - beforeB;
        row.realEventBeforeCidAssignment = await js(`__w3b.events.some(e => e.view === 'new-chat' && e.current === 'w3b-a')`);
        await scene('w3b-a'); await retain();
        await js(`setView('new-chat'); setView('conversation', 'w3b-a'); true;`);
        await js(`loadConversationHistory('w3b-a')`);
        row.reentryRetired = await js(`!document.querySelector('.chat-slow-switch-host')`);
        const beforeReentry = mutations.length;
        await clickRetained(); row.reentryEffects = mutations.length - beforeReentry;
        // A fresh synthetic turn identity makes this a new intent after reentry.
        await js(`_showSlowSwitchCard('w3b-a', 'fixture-hermes', 'account-turn-${width}', 'Hermes', { slowSwitchScope: _captureSlowSwitchEventScope(), reason: 'failed' }); true;`);
        await retain();
        await js(`initUser()`);
        row.sameUidRetired = await js(`!document.querySelector('.chat-slow-switch-host')`);
        const beforeAccount = mutations.length;
        await clickRetained(); row.sameUidEffects = mutations.length - beforeAccount;
        rows.push(row);
        process.stderr.write('w3b fixture: width-complete\n');
      }
      const focusDiagnostic = await js(`({ navigationFocusJobs: __w3b.navigationFocusJobs, navigationFocusBarriers: __w3b.navigationFocusBarriers, focusEvents: __w3b.focusEvents, diag: __w3b.diag ? { width: __w3b.diag.width, steps: __w3b.diag.steps, inputEvents: __w3b.diag.inputEvents, final: __w3b.keySnapshot() } : null })`);
      process.stdout.write(JSON.stringify({ ok: true, mode: 'w3b-slow-switch', widths: [1280, 600], rows, mutations, legacyCasesRun: 0, focusDiagnostic }) + '\n');
      window.destroy(); fs.rmSync(temporary, { recursive: true, force: true }); app.exit(0); return;
    }

    await js(`window.__b07 = {
      visible(el) {
        if (!el || el.hidden) return false;
        const r = el.getBoundingClientRect(), s = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'
          && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
      },
      async until(predicate, label) {
        const deadline = performance.now() + 5000;
        do {
          if (predicate()) return;
          await new Promise(requestAnimationFrame);
        } while (performance.now() < deadline);
        throw new Error(label + ': ' + JSON.stringify(this.snapshot()));
      },
      async click(selector) {
        await this.until(() => !!document.querySelector(selector), 'missing control ' + selector);
        document.querySelector(selector).scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        await this.until(() => {
          const el = document.querySelector(selector);
          if (!this.visible(el) || el.disabled) return false;
          const r = el.getBoundingClientRect();
          const hit = document.elementFromPoint(
            (Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2,
            (Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2);
          return hit && el.contains(hit);
        }, 'control not reachable ' + selector);
        document.querySelector(selector).click();
      },
      snapshot() {
        const modal = document.getElementById('agent-modal');
        const codex = document.querySelector('#agents-grid [data-id="fixture-external-codex"]');
        return { view: currentView, connectionTab: document.querySelector('.connections-tab.is-active')?.dataset.connectionsTab,
          subview: document.getElementById('agents-grid-view').dataset.catalogView,
          category: _agentsActiveCategory, query: _agentsSearchQuery,
          input: document.getElementById('agents-search-input')?.value,
          modalOpen: !modal.hidden && getComputedStyle(modal).display !== 'none',
          modalTab: document.querySelector('#agent-modal-tabs .is-active')?.dataset.agentTab,
          selectorCodexRendered: !!document.querySelector('#agent-ext-pick [data-ext-cli="codex"]:not([aria-disabled="true"])'),
          codexCached: !!_agentsCache?.some(a => a.agent_id === 'fixture-external-codex'),
          codexRendered: !!codex, codexVisible: this.visible(codex),
          ownRendered: !!document.querySelector('#agents-grid [data-id="fixture-own"]'),
          emptyText: document.getElementById('agents-empty').textContent.trim() };
      }
    }; true;`);
    const click = selector => js(`__b07.click(${JSON.stringify(selector)})`);
    const until = (condition, label) => js(`__b07.until(() => (${condition}), ${JSON.stringify(label)})`);
    const snapshot = () => js('__b07.snapshot()');
    const typeSearch = async value => {
      await until('__b07.visible(document.getElementById("agents-search-input"))', 'search input visible');
      await js(`{
        const input = document.getElementById('agents-search-input');
        input.focus(); input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); true;
      }`);
      if (value) {
        window.webContents.focus();
        await window.webContents.insertText(value);
      }
      await until(`_agentsSearchQuery === ${JSON.stringify(value)} && !_agentsLoadInFlight
        && (document.querySelector('#agents-grid [data-id], #agents-grid [data-catalog-row]')
          || __b07.visible(document.getElementById('agents-empty')))`, 'search rendered');
    };
    const enterManagementHome = async () => {
      // Use the real alias and its deferred initConnections/Agent-tab loader.
      await js("setView('agents'); true;");
      await until(`currentView === 'connections' && _connectionsBound && !_sidebarNavTokens.has('connections-tab-load')
        && document.querySelector('.connections-tab[data-connections-tab="agents"]').getAttribute('aria-selected') === 'true'
        && __b07.visible(document.getElementById('agents-grid-view')) && !_agentsLoadInFlight && !_commanderAgentStateInFlight
        && !_agentsCacheIsSummary
        && _agentsCache?.some(a => a.agent_id === 'fixture-external-codex')`, 'real Agent route loaded');
      // Load the production catalog helpers for the Installed control. No
      // routing/filter/render function is replaced or called to reset state.
      await js("(async () => { await loadRendererFeature('marketplace'); await catalogLoad('agent'); })()");
      const view = (await snapshot()).subview;
      if (view === 'mine' || view === 'installed') await click('#agents-grid-view [data-agents-subview="home"]');
      await typeSearch('');
      await click('#agents-categories [data-agents-cat=""]');
      await until(`document.querySelector('#agents-grid [data-id="fixture-external-codex"]')
        && document.querySelector('#agents-categories [data-agents-cat="research"]')`, 'baseline card and category controls');
      await js(`document.querySelector('#agents-grid [data-id="fixture-external-codex"]').scrollIntoView({ block: 'nearest' }); true;`);
      await until('__b07.snapshot().codexVisible', 'baseline Codex card visible');
      return snapshot();
    };
    const cancel = async () => {
      await click('#agent-modal .modal-actions [data-i18n="common.cancel"]');
      await until("document.getElementById('agent-modal').hidden && !_agentsLoadInFlight", 'modal closed and directory load settled');
    };
    const cases = [];
    for (const width of [1280, 600]) {
      window.setContentSize(width, 900);
      await until(`innerWidth === ${width}`, 'requested viewport width');
      for (const scenario of ['mine', 'installed', 'category']) {
        const baseline = await enterManagementHome();
        if (scenario === 'category') await click('#agents-categories [data-agents-cat="research"]');
        else await click('#agents-catalog-actions [data-agents-subview="' + scenario + '"]');
        await typeSearch('Fixture');
        const stale = await snapshot();
        assert.equal(stale.subview, scenario === 'category' ? 'home' : scenario);
        if (scenario === 'category') assert.equal(stale.category, 'research');
        assert.equal(stale.codexCached, true);
        assert.equal(stale.codexRendered, false, 'pre-existing filter must exclude Codex before modal entry');
        await js("setView('new-chat'); true;");
        await until(`currentView === 'new-chat' && __b07.visible(document.getElementById('new-chat-external-agent-btn'))`, 'homepage External entry visible');
        const entryVisible = await js("__b07.visible(document.getElementById('new-chat-external-agent-btn'))");
        await click('#new-chat-external-agent-btn');
        await until(`__b07.snapshot().modalOpen && __b07.snapshot().modalTab === 'external'
          && __b07.snapshot().selectorCodexRendered
          && currentView === 'connections' && _connectionsBound && !_sidebarNavTokens.has('connections-tab-load')
          && document.querySelector('.connections-tab[data-connections-tab="agents"]').getAttribute('aria-selected') === 'true'
          && !_agentsLoadInFlight && !_commanderAgentStateInFlight`, 'healthy External selector and real Agent route open');
        const opened = await snapshot();
        await cancel();
        const closed = await snapshot();
        await typeSearch('Codex');
        // Accept either a rendered card or the actual empty result as settled;
        // Vitest asserts the desired card instead of timing out if the candidate reproduces.
        const searched = await snapshot();
        cases.push({ width, scenario, baseline, stale, entryVisible, opened, closed, searched });
      }
      await enterManagementHome();
      await click('#agents-catalog-actions [data-agents-subview="mine"]');
      await typeSearch('FixtureOwn');
      await click('#create-agent-btn');
      await until('__b07.snapshot().modalOpen && __b07.snapshot().modalTab === "create"', 'ordinary Create dialog open');
      const opened = await snapshot();
      await cancel();
      cases.push({ width, scenario: 'ordinary-mine-create', opened, closed: await snapshot() });
    }
    process.stdout.write(JSON.stringify({ ok: true, widths: [1280, 600], agentListCalls, mutations, cases }) + '\n');
    window.destroy();
    fs.rmSync(temporary, { recursive: true, force: true });
    app.exit(0);
  } catch (error) {
    if (w3bMode && window && !window.isDestroyed()) {
      try {
        const focusDiagnostic = await window.webContents.executeJavaScript(`({
          navigationFocusJobs: window.__w3b?.navigationFocusJobs || [],
          navigationFocusBarriers: window.__w3b?.navigationFocusBarriers || [],
          focusEvents: window.__w3b?.focusEvents || [],
          diag: window.__w3b?.diag ? { width: __w3b.diag.width, steps: __w3b.diag.steps,
            inputEvents: __w3b.diag.inputEvents, final: __w3b.keySnapshot() } : null,
          navigation: window.__w3b?.events || [] })`);
        process.stderr.write('W3B_FOCUS_DIAGNOSTIC ' + JSON.stringify({ rows: w3bDiagnosticRows, ...focusDiagnostic }) + '\n');
      } catch (diagnosticError) { process.stderr.write('W3B_FOCUS_DIAGNOSTIC_ERROR ' + String(diagnosticError?.stack || diagnosticError) + '\n'); }
    }
    process.stderr.write(String(error?.stack || error) + '\n');
    window?.destroy();
    fs.rmSync(temporary, { recursive: true, force: true });
    app.exit(1);
  }
});
