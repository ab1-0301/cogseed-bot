const { openBotModule } = require('./bot-workbench-nav.cjs');
// Isolated React candidate KSTAR review flow. Uses the real KSTAR episode/review
// owners under a temporary workspace; no real account, service, or network.
const { app, BrowserWindow, ipcMain, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const root = path.resolve(__dirname, '../../..');
const candidate = path.resolve(process.argv[2]);
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-react-kstar-'));
process.env.COGSEED_WORKSPACE_ROOT = path.join(temporary, 'data');
process.env.NODE_ENV = 'test';
app.setPath('userData', path.join(temporary, 'electron'));
require('tsx/cjs');
require('tsx/esm/api').register();
const load = file => require(path.join(root, 'src/main', file));
const uid = 'react-kstar-fixture';
const otherUid = 'react-kstar-other';
const tables = Object.fromEntries(['zh', 'en'].map(lang => [lang,
  JSON.parse(fs.readFileSync(path.join(root, `src/renderer/locales/${lang}.json`), 'utf8'))]));
const calls = { confirm: [], reads: 0, traces: [] };
const ids = { met: 'kse-review-met', notMet: 'kse-review-not-met', skip: 'kse-review-skip', stale: 'kse-review-stale', fail: 'kse-review-fail', legacy: 'kse-review-legacy', empty: 'kse-review-empty' };
let window;
let holdReviewPath = null;
let releaseReviewRead = null;
let failNextConfirm = false;
let taskId;
let inboxPending = true;

function seedEpisode(episodeId, goal) {
  return {
    schemaVersion: 1, ownerId: uid, id: episodeId, sessionId: episodeId === ids.met ? 'runtime-kstar-fixture' : `gconv-${episodeId}`,
    ...(episodeId === ids.met ? { taskId } : {}),
    taskRunId: 'fixture-kstar-run',
    k: { memoryRefs: [], contextRefs: [], abilityAssetRefs: [] },
    s: { conversationSummary: `Synthetic summary for ${episodeId}` },
    t: { userGoal: goal, constraints: [] },
    a: { toolCalls: [], agentActions: [] },
    r: { status: 'completed', finalText: `Synthetic conclusion for ${goal}`, producedFiles: [] },
    evidenceRefs: [{ kind: 'execution', id: 'fixture-kstar-execution' }],
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:01:00.000Z',
  };
}
async function seedReview(episodeId, goal, reviewState, extra = {}) {
  const episodes = load('features/kstar/episode-store.ts');
  const reviews = load('features/kstar/review-service.ts');
  const episode = await episodes.writeKstarEpisode(uid, seedEpisode(episodeId, goal));
  if (reviewState === 'none') return episode;
  const initial = reviews.createInitialKstarReview(episode);
  const review = {
    ...initial,
    expectedResult: `Expected for ${goal}`,
    actualResult: `Actual for ${goal}`,
    lesson: `Lesson for ${goal}`,
    reviewState,
    needsConfirmation: reviewState === 'needs_confirmation',
    reviewStatus: reviewState === 'confirmed' ? 'confirmed' : reviewState === 'unknown' ? 'skipped' : 'pending',
    ...extra,
  };
  await reviews.saveKstarReviewRecord(uid, review);
  return episode;
}
async function seed() {
  const tasks = load('features/kstar/requirement-store.ts');
  const task = tasks.createKstarTaskRecord(uid, { conversationId: 'cid-kstar-fixture', title: 'Original KSTAR task' });
  await tasks.replaceKstarTask(uid, task);
  taskId = task.id;
  await seedReview(ids.met, 'Met episode', 'needs_confirmation');
  await seedReview(ids.notMet, 'Not met episode', 'needs_confirmation');
  await seedReview(ids.skip, 'Skip episode', 'needs_confirmation');
  await seedReview(ids.stale, 'Stale episode', 'needs_confirmation');
  await seedReview(ids.fail, 'Failure episode', 'needs_confirmation');
  await seedReview(ids.legacy, 'Legacy episode', undefined);
  const ontology = load('features/cognition/ontology/service.ts');
  await ontology.commitOntologyCommand(uid, { commandId: 'fixture-assets', expectedRevision: ontology.readOntologyDocument(uid).revision,
    actions: [
      { intent: 'create', recordId: 'fixture-asset-module', sourceLabel: 'Isolated fixture',
        record: { kind: 'module', name: 'Fixture review knowledge', scope: { kind: 'personal' }, description: '' } },
      { intent: 'create', recordId: 'fixture-asset-rule', sourceLabel: 'Isolated fixture',
        record: { kind: 'rule', moduleId: 'fixture-asset-module', name: 'Delivery review rule',
          requirement: 'Check the final delivery receipt before closing.', strength: 'required', condition: null,
          effect: { kind: 'note' }, exception: '' } },
    ],
  });
  await seedReview(ids.empty, 'Empty episode', 'none');
}
ipcMain.handle('cogseed.env', () => ({ ok: true, platform: process.platform, isDev: true }));
ipcMain.handle('cogseed.ping', () => ({ ok: true }));
ipcMain.on('cogseed:bootI18n', event => { event.returnValue = { ok: true, lang: 'zh', tables }; });
ipcMain.handle('cogseed.invoke', async (event, { channel, payload }) => {
  if (event.sender !== window?.webContents) throw new Error('unexpected sender');
  if (channel === 'personal_bot.list_bots') return { ok: true, bots: [{ agent_id: 'fixture-assistant', name: 'Fixture assistant', description: '', enabled: true }], hidden_agent_ids: [] };
  if (channel === 'spaces.list') return { ok: true, spaces: [] };
  if (channel === 'kstar.nightly.status') {
    return { ok: true, ...await load('features/kstar/nightly-evolution.ts').readNightlyStatus(uid) };
  }
  if (channel === 'kstar.nightly.settings.update') {
    calls.nightlySettings = (calls.nightlySettings || 0) + 1;
    const settings = await load('features/recall/capture-settings.ts').updateRecallCaptureSettings(uid, payload);
    return { ok: true, settings };
  }
  if (channel === 'cognition.inbox.list') {
    return { ok: true, items: inboxPending ? [{
      id: 'scan:fixture-proposal', kind: 'scan_adjustment', urgency: 'confirm',
      title: 'Synthetic ontology proposal', detail: 'Review the fixture only', actions: ['approve', 'reject'],
    }] : [] };
  }
  if (channel === 'cognition.inbox.resolve' && payload.id === 'scan:fixture-proposal' && payload.action === 'reject') {
    calls.inboxResolve = (calls.inboxResolve || 0) + 1;
    inboxPending = false;
    return { ok: true, status: 'rejected', target: 'cognition_scan_proposal' };
  }
  if (channel === 'cognition.twoHomes.read' && payload.home === 'skill') {
    return { ok: true, result: { items: [
      { id: 'fixture-skill', title: 'Delivery skill', description: 'Fixture skill body remains in the skill library.',
        version: '1', status: 'active', reference: { id: 'fixture-asset-rule' } },
    ] } };
  }
  if (channel === 'kstar.episodes.list') {
    const episodes = await load('features/kstar/episode-store.ts').listKstarEpisodes(uid);
    return { ok: true, total: episodes.length, episodes: episodes.slice(0, Number(payload?.limit) || 50).map(episode => ({
      id: episode.id, createdAt: episode.createdAt, status: episode.r.status,
      goal: episode.t.userGoal.slice(0, 200), summary: episode.s.conversationSummary.slice(0, 200),
    })) };
  }
  if (['recall.kstar.episode.read', 'kstar.review.read', 'kstar.trace.read', 'kstar.review.confirm'].includes(channel)) {
    const handlers = load('ipc/cognition.ts').invokeHandlers;
    const ctx = { userId: load('features/users.ts').getActiveUserId() };
    if (channel === 'kstar.review.confirm') {
      calls.confirm.push({ ...payload });
      if (failNextConfirm) {
        failNextConfirm = false;
        return { ok: false, error: 'synthetic review write failure' };
      }
    }
    if (channel === 'kstar.trace.read') calls.traces.push(payload);
    const result = await handlers[channel](payload, ctx);
    if (channel === 'kstar.review.read') {
      calls.reads += 1;
      if (holdReviewPath === payload.episodeId) await new Promise(resolve => { releaseReviewRead = resolve; });
    }
    return result;
  }
  if (channel.startsWith('cognition.ontology.')) {
    if (channel === 'cognition.ontology.command.commit') calls.archive = (calls.archive || 0) + 1;
    return load('ipc/cognition.ts').invokeHandlers[channel](payload, { userId: uid });
  }
  if (channel.startsWith('cognition.assets.')) {
    const knowledge = load('features/cognition/knowledge-service.ts');
    if (channel === 'cognition.assets.list') return { ok: true, assets: await knowledge.listKnowledgeRecords(uid, { includeOwnerOnly: true }) };
    if (channel === 'cognition.assets.read') return { ok: true, asset: await knowledge.readKnowledgeRecord(uid, payload.assetId) };
    if (channel === 'cognition.assets.versions.list') return { ok: true, versions: await knowledge.listKnowledgeVersions(uid, payload.assetId) };
    if (channel === 'cognition.assets.usage.list') return { ok: true, items: await load('features/recall/asset-usage-receipt.ts').listAssetUsageReceiptViews(uid, payload.assetId) };
  }
  if (channel === 'recall.cognitionChain.read') {
    return { ok: true, chain: await load('features/recall/cognition-chain.ts').traceCognitionChainByAsset(uid, payload.assetId) };
  }
  if (channel === 'config.getUiLanguage') return { ok: true, uiLanguage: 'zh' };
  if (channel === 'prefs.getOnboarding') return { ok: true, completed: true };
  if (channel === 'log.record') return { ok: true };
  return { ok: false, error: `unsupported isolated channel: ${channel}` };
});
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, callback) => callback({ cancel: true }));
  load('features/users.ts').activateUser(uid);
  await seed();
  window = new BrowserWindow({ show: false, width: 1280, height: 800, webPreferences: {
    sandbox: true, contextIsolation: true, backgroundThrottling: false, preload: path.join(root, 'src/main/preload.js'),
  } });
  const run = code => window.webContents.executeJavaScript(code, true);
  const waitFor = async (label, condition, timeout = 7000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (await condition()) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(`${label} did not settle`);
  };
  const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const click = selector => run(`${query(selector)}.click()`);
  const setInput = async (selector, value) => run(`(() => {
    const input = ${query(selector)};
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const report = { failed: [], passes: [], calls };
  const pass = (label, condition) => { if (condition) report.passes.push(label); else report.failed.push({ label }); };
  try {
    await window.loadFile(candidate);
    await waitFor('rail', () => run(`Boolean(${query('#bot-account-menu-trigger')})`));
    await openBotModule(run, 'recall');
    await waitFor('classic cognition default', () => run(`Boolean(${query('[data-cognition-nightly-window]')})`));
    pass('classic cognition tabs share one desktop navigation',
      await run(`[...document.querySelectorAll('[data-cognition-tab]')].map(tab => tab.dataset.cognitionTab).join(',') === 'activity,settings,ontology,skill,episodes' &&
        ${query('[data-cognition-tab="settings"]')}.getAttribute('aria-selected') === 'true' &&
        ${query('[data-cognition-tab="settings"]')}.closest('[role="tablist"]').getAttribute('aria-orientation') === 'vertical'`));
    await setInput('[data-cognition-window-start]', '04:47');
    await click('[data-cognition-window-save]');
    await waitFor('persisted nightly window', () => calls.nightlySettings === 1 && run(`${query('[data-cognition-nightly-window]')}?.dataset.cognitionNightlyWindow === '04:47' && ${query('[data-cognition-window-save]')}?.disabled`));
    pass('nightly schedule is persisted by its owner', (await load('features/kstar/nightly-evolution.ts').readNightlyStatus(uid)).settings.nightlyStart === '04:47');
    await click('[data-cognition-tab="activity"]');
    await waitFor('inbox item', () => run(`Boolean(${query('[data-cognition-inbox-id="scan:fixture-proposal"]')})`));
    await click('[data-cognition-inbox-action="reject"]');
    await waitFor('inbox confirmation', () => run(`Boolean(${query('[data-cognition-inbox-confirm]')})`));
    await run(`(() => { const button = ${query('[data-cognition-inbox-confirm]')}; button.click(); button.click(); })()`);
    await waitFor('inbox readback', () => run(`Boolean(${query('[data-cognition-inbox-empty]')})`));
    pass('approval uses the host action once then refreshes the list', calls.inboxResolve === 1);
    await click('[data-cognition-tab="skill"]');
    await waitFor('skill home list', () => run(`${query('[data-cognition-skill-id="fixture-skill"]')}?.textContent.includes('Delivery skill')`));
    pass('skill home displays its ontology reference', await run(`${query('[data-cognition-skill-id="fixture-skill"]')}.textContent.includes('fixture-asset-rule')`));
    await click('[data-cognition-skill-id="fixture-skill"] button');
    await waitFor('skill registration opens its referenced object', () => run(`${query('#cognition-panel-ontology .recall-kstar-detail h3')}?.textContent === 'Delivery review rule'`));
    await click('[data-cognition-ontology-id="fixture-asset-module"]');
    await waitFor('ontology shows its module from the native document', () => run(`${query('#cognition-panel-ontology .recall-kstar-detail h3')}?.textContent === 'Fixture review knowledge'`));
    pass('ontology includes structural records and skill cross-links', true);
    await click('[data-cognition-tab="episodes"]');
    await waitFor('KSTAR page', () => run(`Boolean(${query('[data-kstar-detail]')})`));
    await click('[data-kstar-assets]');
    await waitFor('native asset listed', () => run(`Boolean(${query('[data-kstar-asset-id="fixture-asset-rule"]')})`));
    await click('[data-kstar-asset-id="fixture-asset-rule"]');
    await waitFor('archiveable asset', () => run(`Boolean(${query('[data-kstar-archive]')})`));
    const prompt = load('features/recall/prompt-injection.ts');
    const before = await prompt.buildDispatchedAssetsPromptBlock(uid, ['fixture-asset-rule']);
    await click('[data-kstar-archive]');
    await waitFor('native archive preview', () => run(`Boolean(${query('[data-kstar-archive-confirm]')})`));
    await run(`(() => { const button = ${query('[data-kstar-archive-confirm]')}; button.click(); button.click(); })()`);
    await waitFor('archived state from the native reader', () => run(`${query('[data-kstar-asset-state]')}?.dataset.kstarAssetState === 'archived'`));
    const after = await prompt.buildDispatchedAssetsPromptBlock(uid, ['fixture-asset-rule']);
    pass('the next task prompt admits the active version and excludes it after archival',
      before.assets.some(row => row.id === 'fixture-asset-rule' && row.version === '1')
      && before.promptBlock.includes('Check the final delivery receipt')
      && !after.assetIds.includes('fixture-asset-rule') && calls.archive === 1
      && await run(`Boolean(${query('[data-kstar-asset-version="1"]')})`));
    await click('[data-kstar-return-to-review]');
    await waitFor('episode list', () => run(`Boolean(${query(`[data-kstar-episode-id="${ids.met}"]`)} && ${query(`[data-kstar-episode-id="${ids.legacy}"]`)})`));
    pass('KSTAR list reads the real episode owner', true);
    await click(`[data-kstar-episode-id="${ids.met}"]`);
    await waitFor('writable review', () => run(`${query('[data-kstar-review-state]')}?.textContent === '待确认' && Boolean(${query('[data-kstar-verdict="met"]')})`));
    pass('only a host-requested review exposes decisions', await run(`Boolean(${query('[data-kstar-verdict="met"]')}) && Boolean(${query('[data-kstar-trace]')})`));
    await waitFor('original task in trace', () => run(`${query('[data-kstar-trace-stage="task"]')}?.textContent.includes('Original KSTAR task')`));
    pass('runtime episode resolves its original task ID', calls.traces.some(ref => ref.taskId === taskId));
    pass('original expected and actual results are visible', await run(`document.body.textContent.includes('Expected for Met episode') && document.body.textContent.includes('Actual for Met episode')`));

    // Held review read followed by selecting another object must not overwrite
    // the new selection.
    holdReviewPath = ids.met;
    await click(`[data-kstar-episode-id="${ids.notMet}"]`);
    await waitFor('second review loaded', () => run(`${query('[data-kstar-review-state]')}?.textContent === '待确认'`));
    await click(`[data-kstar-episode-id="${ids.met}"]`);
    await waitFor('held review read', () => run(`${query('[data-kstar-review-state]')}?.textContent === '正在读取审阅状态…'`));
    await click(`[data-kstar-episode-id="${ids.notMet}"]`);
    await waitFor('latest object selection', () => run(`${query('[data-kstar-review-state]')}?.textContent === '待确认'`));
    holdReviewPath = null;
    releaseReviewRead?.();
    releaseReviewRead = null;
    await waitFor('late review settled', () => run(`${query('[data-kstar-detail]')}?.textContent.includes('Not met episode')`));
    await new Promise(resolve => setTimeout(resolve, 80));
    pass('late review does not overwrite the selected episode', await run(`${query('[data-kstar-detail]')}?.textContent.includes('Not met episode') && ${query('[data-kstar-review-state]')}?.textContent === '待确认'`));

    // Confirm met: one write, then read the original review back through the owner.
    await click(`[data-kstar-episode-id="${ids.met}"]`);
    await waitFor('met review selection', () => run(`Boolean(${query('[data-kstar-verdict="met"]')})`));
    await click('[data-kstar-verdict="met"]');
    await waitFor('met decision dialog', () => run(`Boolean(${query('[data-kstar-decision-dialog]')})`));
    await run(`(() => { const button = ${query('[data-kstar-decision-confirm]')}; button.click(); button.click(); })()`);
    await waitFor('met receipt', () => run(`Boolean(${query('[data-kstar-review-receipt]')})`));
    const metReview = await load('features/kstar/review-service.ts').readKstarReview(uid, ids.met);
    pass('met decision writes once and reads back confirmed', calls.confirm.filter(call => call.episodeId === ids.met).length === 1 && metReview?.reviewState === 'confirmed' && metReview?.reviewStatus === 'confirmed');
    pass('met receipt is tied to the original review state', await run(`${query('[data-kstar-review-receipt]')}?.textContent.includes('已确认')`));
    pass('accepted review becomes read-only', await run(`!${query('[data-kstar-verdict="met"]')} && Boolean(${query('[data-kstar-review-readonly="terminal"]')})`));

    // A different review with a reason preserves its own record and verdict.
    await click(`[data-kstar-episode-id="${ids.notMet}"]`);
    await waitFor('not-met review selection', () => run(`Boolean(${query('[data-kstar-verdict="not_met"]')})`));
    await click('[data-kstar-verdict="not_met"]');
    await waitFor('not-met reason dialog', () => run(`Boolean(${query('[data-kstar-decision-reason]')})`));
    await setInput('[data-kstar-decision-reason]', 'The actual output was incomplete.');
    await click('[data-kstar-decision-confirm]');
    await waitFor('not-met receipt', () => run(`Boolean(${query('[data-kstar-review-receipt]')})`));
    const notMetReview = await load('features/kstar/review-service.ts').readKstarReview(uid, ids.notMet);
    const metAfterNotMet = await load('features/kstar/review-service.ts').readKstarReview(uid, ids.met);
    pass('not-met writes its own reason and preserves another episode', notMetReview?.reviewState === 'confirmed' && notMetReview?.reason.includes('incomplete') && metAfterNotMet?.reviewState === 'confirmed');

    // Skip is a distinct host disposition: no success as confirmed.
    await click(`[data-kstar-episode-id="${ids.skip}"]`);
    await waitFor('skip review selection', () => run(`Boolean(${query('[data-kstar-verdict="skip"]')})`));
    await click('[data-kstar-verdict="skip"]');
    await waitFor('skip decision dialog', () => run(`Boolean(${query('[data-kstar-decision-dialog]')})`));
    await click('[data-kstar-decision-confirm]');
    await waitFor('skip receipt', () => run(`Boolean(${query('[data-kstar-review-receipt]')})`));
    const skipReview = await load('features/kstar/review-service.ts').readKstarReview(uid, ids.skip);
    pass('skip preserves the skipped disposition', skipReview?.reviewState === 'unknown' && skipReview?.reviewStatus === 'skipped');

    // The host rejects a stale revision even when the review is still pending.
    await click(`[data-kstar-episode-id="${ids.stale}"]`);
    await waitFor('stale review selection', () => run(`Boolean(${query('[data-kstar-verdict="met"]')})`));
    const staleEpisode = await load('features/kstar/episode-store.ts').readKstarEpisode(uid, ids.stale);
    const staleBefore = await load('features/kstar/review-service.ts').readKstarReview(uid, ids.stale);
    await load('features/kstar/review-service.ts').saveKstarReviewRecord(uid, {
      ...staleBefore, actualResult: 'Revised evidence from original store',
    }, staleEpisode.evidenceRefs);
    const confirmBeforeStale = calls.confirm.length;
    await click('[data-kstar-verdict="met"]');
    await waitFor('stale decision dialog', () => run(`Boolean(${query('[data-kstar-decision-dialog]')})`));
    await click('[data-kstar-decision-confirm]');
    await waitFor('stale decision rejected', () => run(`Boolean(${query('[data-kstar-review-error]')})`));
    const staleAfter = await load('features/kstar/review-service.ts').readKstarReview(uid, ids.stale);
    pass('host rejects stale evidence and keeps pending review', calls.confirm.length === confirmBeforeStale + 1
      && staleAfter.reviewState === 'needs_confirmation' && staleAfter.actualResult === 'Revised evidence from original store');
    await waitFor('refreshed review evidence', () => run(`!${query('[data-kstar-decision-dialog]')} && document.body.textContent.includes('Revised evidence from original store')`));

    // A failed original write is followed by a fresh read, not a local success.
    await click(`[data-kstar-episode-id="${ids.fail}"]`);
    await waitFor('failure review selection', () => run(`Boolean(${query('[data-kstar-verdict="met"]')})`));
    failNextConfirm = true;
    await click('[data-kstar-verdict="met"]');
    await waitFor('failure decision dialog', () => run(`Boolean(${query('[data-kstar-decision-dialog]')})`));
    await click('[data-kstar-decision-confirm]');
    await waitFor('failed write and review refresh are settled', () => run(`
      !${query('[data-kstar-review-receipt]')} && Boolean(${query('[data-kstar-review-error]')})
      && ${query(`[data-kstar-episode-id="${ids.empty}"]`)}?.disabled === false
    `));
    const failedReview = await load('features/kstar/review-service.ts').readKstarReview(uid, ids.fail);
    pass('failed write keeps the original pending review and reports failure', failedReview?.reviewState === 'needs_confirmation');

    // Missing review and legacy record are readable but not writable.
    await click(`[data-kstar-episode-id="${ids.empty}"]`);
    await waitFor('missing review selected', () => run(`${query('[data-kstar-review-state]')}?.textContent === '无审阅记录'`));
    pass('missing review exposes no write action', await run(`!${query('[data-kstar-verdict]')}`));
    await click(`[data-kstar-episode-id="${ids.legacy}"]`);
    await waitFor('legacy review selected', () => run(`${query('[data-kstar-review-state]')}?.textContent === '已记录'`));
    pass('legacy review without state exposes no write action', await run(`!${query('[data-kstar-verdict]')}`));

    async function capture(label) {
      const evidence = process.env.COGSEED_KSTAR_EVIDENCE_DIR;
      if (!evidence) return;
      fs.mkdirSync(evidence, { recursive: true });
      await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      const image = await window.webContents.capturePage();
      fs.writeFileSync(path.join(evidence, label + '.png'), image.toPNG());
    }
    await click(`[data-kstar-episode-id="${ids.met}"]`);
    await waitFor('desktop trace', () => run(`Boolean(${query('[data-kstar-trace-stage="task"]')})`));
    await capture('kstar-review-desktop');
    window.setContentSize(760, 720);
    await waitFor('narrow layout', () => run('matchMedia("(max-width: 800px)").matches'));
    await waitFor('horizontal cognition tabs', () => run(`${query('[data-cognition-tab="episodes"]')}?.closest('[role="tablist"]').getAttribute('aria-orientation') === 'horizontal'`));
    pass('cognition navigation becomes horizontal on a compact desktop window', true);
    await click('[data-kstar-back]');
    await click(`[data-kstar-episode-id="${ids.fail}"]`);
    await waitFor('narrow review detail', () => run(`Boolean(${query('[data-kstar-review-panel]')})`));
    pass('narrow detail keeps the list out of the flow and focuses Back', await run(`getComputedStyle(${query('.recall-kstar-list')}).display === 'none' && document.activeElement === ${query('[data-kstar-back]')}`));
    await waitFor('narrow review action', () => run(`Boolean(${query('[data-kstar-verdict="met"]')})`));
    await click('[data-kstar-verdict="met"]');
    await waitFor('narrow decision dialog', () => run(`Boolean(${query('[data-kstar-decision-dialog]')})`));
    await capture('kstar-review-narrow');
    await click('[data-kstar-decision-cancel]');
    await click('[data-kstar-back]');
    await waitFor('focus returned to narrow list', () => run(`document.activeElement === ${query(`[data-kstar-episode-id="${ids.fail}"]`)}`));

    // Account generation: a held state read cannot appear in the next account.
    holdReviewPath = ids.fail;
    await click(`[data-kstar-episode-id="${ids.fail}"]`);
    await waitFor('account review hold', () => run(`${query('[data-kstar-review-state]')}?.textContent === '正在读取审阅状态…'`));
    load('features/users.ts').activateUser(otherUid);
    window.webContents.send('hub-account:login-result', { result: 'success' });
    await waitFor('account reset', () => run(`!${query('[data-kstar]')}`));
    holdReviewPath = null;
    releaseReviewRead?.();
    releaseReviewRead = null;
    await new Promise(resolve => setTimeout(resolve, 100));
    pass('account switch drops the old review view', await run(`!${query('[data-kstar]')}`));
    window.destroy();
    console.log(JSON.stringify(report));
    process.exit(report.failed.length ? 1 : 0);
  } catch (error) {
    report.failed.push({ label: 'fixture exception', detail: String(error?.stack || error) });
    console.log(JSON.stringify(report));
    window?.destroy();
    process.exit(1);
  }
}).catch(error => { console.error(error); process.exit(1); });
