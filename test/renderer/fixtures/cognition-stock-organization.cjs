// Production renderer, preload and registered IPC against disposable synthetic data.
const { app, BrowserWindow, ipcMain, session } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const repo = path.resolve(__dirname, '../../..');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'cognition-stock-'));
process.env.COGSEED_WORKSPACE_ROOT = temporary;
process.env.CORE_AGENT_AUTH_DIR = path.join(temporary, 'sdk-auth');
for (const key of Object.keys(process.env)) if (/(?:API_KEY|AUTH_TOKEN|ACCESS_TOKEN)$/.test(key)) delete process.env[key];
app.setPath('userData', path.join(temporary, 'electron'));
require('tsx/cjs'); require('tsx/esm/api').register();
const load = file => require(path.join(repo, 'src/main', file));
const uid = 'synthetic-stock-ui-user', cid = 'synthetic-detail-cache-source';
const outcome = { dataRoot: temporary, passed: [], failed: [], screenshots: [], evidenceReads: 0, actions: [] };
const denied = () => { throw new Error('network unavailable in isolated detail-cache acceptance'); };
globalThis.fetch = async () => denied();
for (const protocol of ['node:http', 'node:https']) { const client = require(protocol); client.request = client.get = denied; }
let window, bootComplete;
const bootReady = new Promise(resolve => { bootComplete = resolve; });
const originalHandle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, listener) => originalHandle(channel, channel === 'cogseed.invoke' ? async (event, envelope) => {
  if (envelope?.channel === 'log.record' && envelope.payload?.module === 'boot' && /^boot total/.test(envelope.payload.message)) bootComplete();
  if (envelope?.channel === 'recall.reviewEvidence.read') outcome.evidenceReads++;
  const result = await listener(event, envelope);
  if (envelope?.channel?.startsWith('recall.candidates.')) outcome.actions.push({ channel: envelope.channel, ok: result.ok, error: result.error });
  return result;
} : listener);
load('ipc/index.ts').register(); ipcMain.handle = originalHandle;
originalHandle('cogseed.env', () => ({ ok: true, platform: process.platform, isDev: true }));
originalHandle('cogseed.ping', () => ({ ok: true, pong: 'pong' }));
const table = JSON.parse(fs.readFileSync(path.join(repo, 'src/renderer/locales/zh.json'), 'utf8'));
ipcMain.on('cogseed:bootI18n', event => { event.returnValue = { ok: true, lang: 'zh', tables: { zh: table } }; });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms || 60));
const js = async code => {
  const result = await window.webContents.executeJavaScript(`(async()=>{try{return {value:await (${code})};}catch(e){return {error:e.stack||String(e)};}})()`);
  if (result.error) throw new Error(result.error); return result.value;
};
const check = (name, ok) => (ok ? outcome.passed : outcome.failed).push(name);
async function waitFor(name, predicate) {
  const until = Date.now() + 12000;
  while (Date.now() < until) { if (await predicate()) return; await delay(); }
  throw new Error('UI did not settle: ' + name);
}
async function key(keyCode) {
  window.webContents.sendInputEvent({ type: 'keyDown', keyCode });
  if (keyCode === 'Enter') window.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
  window.webContents.sendInputEvent({ type: 'keyUp', keyCode });
  await delay();
}
async function activate(selector) {
  await js(`document.querySelector(${JSON.stringify(selector)}).focus()`);
  await js(`document.querySelector(${JSON.stringify(selector)}).click()`);
  await delay();
}
async function capture(name) {
  await js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  const file = path.join(temporary, name + '.png');
  fs.writeFileSync(file, (await window.webContents.capturePage()).toPNG()); outcome.screenshots.push(file);
}
app.whenReady().then(async () => {
  try {
    load('features/users.ts').activateUser(uid); load('features/onboarding_state.ts').setOnboardingCompleted(true);
    load('i18n.ts').setCurrentLang('zh'); load('i18n.ts').setCurrentUiLang('zh');
    const at = new Date().toISOString(), store = load('features/recall/store.ts');
    await load('features/cognition_bridge.ts').replaceCognitionSources(uid, { mode: 'unified', revision: 1,
      records: { 'ability-assets': {}, candidates: {} }, po: { groups: [], trash: [] }, pendingProjection: false, migratedAt: at });
    const before = '提交报告前，必须核对 3 项来源；不得省略失败结果。仅当来源可读时使用；例外：离线草稿。目标：{{目标}}。';
    const after = '提交报告前，必须核对 3 项来源。不得省略失败结果。\n仅当来源可读时使用；例外：离线草稿。\n目标：{{目标}}。';
    const value = '编写报告时核对来源、失败结果和目标字段，防止遗漏。';
    const asset = { schemaVersion: 2, ownerId: uid, id: 'stock-asset', candidateId: 'synthetic-candidate', reviewDecisionId: 'rd_syntheticseed',
      type: 'rule', contentCategory: 'rule', title: '报告核对要求', statement: before, value, evidenceRefs: [], origin: 'manual',
      status: 'active', maturity: 'bud', lifecycleStatus: 'user_confirmed_unverified', scope: 'general', version: '1',
      applicableWhen: ['来源可读'], forbiddenWhen: ['离线草稿作为正式报告'], createdAt: at, updatedAt: at };
    await store.writeRecallJsonRecord(uid, 'ability-assets', asset.id, asset);
    const assets = load('features/recall/asset-service.ts'); await assets.initializeAbilityAsset(uid, asset, { actor: 'user', reason: 'Synthetic saved record' });
    const unit = (await load('features/recall/stock-organization.ts').inventoryStockOrganization(uid))[0];
    if (!unit) throw new Error('Synthetic stock inventory empty');
    const candidates = load('features/recall/candidate-service.ts'), jobId = 'stock-ui-job';
    const candidateId = candidates.candidateIdForCaptureKey(jobId);
    const prepared = { proposalTarget: 'cognition', captureKey: jobId, judgment: after, summary: asset.title, value,
      evidenceSummary: '按核对要求、条件与例外、模板字段分段，保留数值和否定。',
      suggestedType: 'rule', suggestedScope: 'general', suggestedAction: 'update', risk: 'low', sourceRefs: [], evidenceRefs: [],
      applicableWhen: asset.applicableWhen, forbiddenWhen: asset.forbiddenWhen, targetAssetId: asset.id, targetVersionUsed: '1',
      stockOrganizationProvenance: { kind: 'stock_organization', schemaVersion: 1, ownerId: uid, jobId, unitKey: unit.key,
        policyVersion: 1, checkedAt: at, assetId: asset.id, headVersion: '1', activeVersion: '1', originalSourceUnrecorded: true } };
    await store.writeRecallJsonRecord(uid, 'stock-organization', jobId, { schemaVersion: 1, ownerId: uid, id: jobId, unit,
      fingerprint: 'synthetic-checkpoint', state: 'prepared', candidateId, prepared, updatedAt: at });
    await load('features/recall/stock-organization-provenance.ts').withStockOrganizationWrite(uid, prepared, () => candidates.saveRecallCandidate(uid, prepared));
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, callback) => callback({ cancel: true }));
    window = new BrowserWindow({ show: false, width: 1440, height: 960, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false, preload: path.join(repo, 'src/main/preload.js') } });
    load('features/recall/store-events.ts').setCognitionChangeBroadcaster(notice => window.webContents.send('cognition:changed', notice));
    await window.loadFile(path.join(repo, 'src/renderer/index.html'));
    await Promise.race([bootReady, delay(15000).then(() => { throw new Error('Renderer boot did not complete'); })]);
    await js(`(async()=>{await loadRendererFeature('recall');setView('recall');await CogAssets.loadRoute();CogAssets.router.go({name:'activity',candidateId:${JSON.stringify(candidateId)}});})()`);
    await waitFor('stock activity', () => js(`!!document.querySelector('[data-act="cand-adopt-with-form"]:not([disabled])')`));
    check('activity contains full purpose, baseline and missing-source disclosure', await js(`document.querySelector('#panel-recall').textContent.includes('原始来源未记录') && !document.querySelector('[data-f]') && document.querySelector('.ca-activity-detail').textContent.includes(${JSON.stringify(value)}) && document.querySelector('.ca-activity-detail').textContent.includes(${JSON.stringify(after)})`));
    check('stock comparison shows the recorded body and the proposed body', await js(`document.querySelector('.ca-review-changes').textContent.includes(${JSON.stringify(before)}) && !document.querySelector('.ca-review-changes').textContent.includes(${JSON.stringify(after)})`));
    await capture('stock-review-desktop');
    await activate('[data-act="activity-edit"]');
    window.setSize(900, 740); await delay(100);
    await activate('[data-act="activity-select"]');
    await waitFor('visible narrow drawer', () => js(`document.querySelector('[data-act="activity-save-draft"]').getBoundingClientRect().height > 0`));
    await capture('stock-review-narrow');
    await js(`document.querySelector('.ca-review-evidence').scrollIntoView({block:'center'})`); await capture('stock-review-changes');
    check('narrow review retains draft and visible save action', await js(`document.querySelector('textarea[data-f="judgment"]').value===${JSON.stringify(after)} && document.querySelector('[data-act="activity-save-draft"]').getBoundingClientRect().height > 0 && document.querySelector('[data-act="activity-save-draft"]').getBoundingClientRect().bottom <= innerHeight`));
    window.setSize(1200, 480); await delay(100);
    check('low window preserves draft and reachable action', await js(`document.querySelector('textarea[data-f="judgment"]').value===${JSON.stringify(after)} && document.querySelector('[data-act="activity-save-draft"]').getBoundingClientRect().height>0 && document.querySelector('[data-act="activity-save-draft"]').getBoundingClientRect().bottom<=innerHeight`));
    await capture('stock-review-low');
    await activate('[data-act="activity-save-draft"]');
    await waitFor('saved review draft', async () => !!(await candidates.readRecallCandidate(uid, candidateId)).userModifiedAt);
    await waitFor('reading after draft save', () => js(`!!document.querySelector('[data-act="cand-adopt-with-form"]') && !document.querySelector('[data-f]')`));
    check('draft editing preserves the original scope', (await candidates.readRecallCandidate(uid, candidateId)).suggestedScope === 'general');
    await activate('[data-act="cand-adopt-with-form"]');
    await waitFor('saved version', async () => (await assets.readAbilityAsset(uid, asset.id)).version === '2');
    check('confirmation saves exactly the displayed content and purpose', (await assets.readAbilityAsset(uid, asset.id)).statement === after && (await assets.readAbilityAsset(uid, asset.id)).value === value);
    window.setSize(1440, 960);
    await js(`CogAssets.router.go({name:'overview',assetId:'stock-asset'})`);
    await waitFor('saved detail', () => js(`document.querySelector('.ca-library-detail')?.textContent.includes('v2')`));
    check('saved detail displays purpose and version', await js(`document.querySelector('.ca-library-detail').textContent.includes(${JSON.stringify(value)})`));
    await capture('stock-saved-detail');
  } catch (error) { outcome.failed.push(error.stack || String(error));
    if (window) { outcome.pageError = await js(`Array.from(document.querySelectorAll('[role=dialog], .ui-toast')).map(el=>el.textContent).join('\\n')`).catch(()=>''); await capture('stock-failure').catch(()=>{}); }
  }
  finally {
    fs.writeFileSync(path.join(temporary, 'result.json'), JSON.stringify(outcome, null, 2));
    window?.destroy(); process.stdout.write('@@STOCK_UI@@' + JSON.stringify(outcome) + '\n', () => app.exit(outcome.failed.length ? 1 : 0));
  }
});
