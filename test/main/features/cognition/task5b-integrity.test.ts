import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
vi.mock('../../../../src/main/logger', () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock('../../../../src/main/features/kb_embed', () => ({
  embedQuery: vi.fn(() => { throw new Error('unexpected embedding in integrity fixture'); }),
  embedTexts: vi.fn(() => { throw new Error('unexpected embedding in integrity fixture'); }),
  closeEmbedder: vi.fn(),
}));
const profile = vi.hoisted(() => ({ schedulePersonalProfileSync: vi.fn(async () => ({ ok: true })), removePersonalProfileProjectionForAsset: vi.fn(async () => ({ ok: true })) }));
vi.mock('../../../../src/main/features/recall/personal-profile-sync', () => profile);
let root: string;
let previous: string | undefined;
const uid = 'integrity-user';
beforeEach(() => {
  vi.clearAllMocks();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'task5b-integrity-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT; process.env.COGSEED_WORKSPACE_ROOT = root; vi.resetModules();
});
afterEach(() => {
  vi.restoreAllMocks();
  if (previous === undefined) delete process.env.COGSEED_WORKSPACE_ROOT; else process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(root, { recursive: true, force: true });
});
const row = (id: string, more: Record<string, unknown> = {}) => ({ schemaVersion: 2, ownerId: uid, id, ...more });
it('removes matching history from both homes when one stream is absent, without resurrecting duplicates', async () => {
  const store = await import('../../../../src/main/features/recall/store');
  await store.appendRecallJsonlRecord(uid, 'ability-asset-audit', 'asset', row('one'));
  const removed = await store.removeRecallJsonlRecords(uid, 'ability-asset-audit', 'asset', r => r.id !== 'one');
  expect(removed).toEqual({ kept: 0, removed: 1 });
  expect(await store.listRecallJsonlRecords(uid, 'ability-asset-audit', 'asset')).toEqual([]);
});
it.each([
  ['malformed JSON', '{broken'],
  ['absent id', JSON.stringify({ schemaVersion: 2, ownerId: uid })],
  ['absent owner', JSON.stringify({ schemaVersion: 2, id: 'one' })],
  ['future schema', JSON.stringify(row('one', { schemaVersion: 3 }))],
  ['wrong owner', JSON.stringify(row('one', { ownerId: 'other' }))],
  ['interior blank', JSON.stringify(row('one')) + '\n\n' + JSON.stringify(row('two'))],
])('history treats %s as unresolved', async (_label, text) => {
  const { readAssetHistory } = await import('../../../../src/main/features/cognition/asset-migration-integrity');
  const file = path.join(root, 'history.jsonl'); fs.writeFileSync(file, text);
  expect(() => readAssetHistory(uid, file)).toThrow(); expect(fs.readFileSync(file, 'utf8')).toBe(text);
});
it('preserves actual optional-field absence and equal duplicates without inventing a version', async () => {
  const { readAssetHistory, mergeAssetHistory } = await import('../../../../src/main/features/cognition/asset-migration-integrity');
  const file = path.join(root, 'history.jsonl'); const record = row('real-id', { action: 'approved' });
  fs.writeFileSync(file, JSON.stringify(record) + '\n');
  const records = mergeAssetHistory(readAssetHistory(uid, file), [record]);
  expect(records).toEqual([record]); expect(records[0]).not.toHaveProperty('version');
  expect(readAssetHistory(uid, path.join(root, 'absent.jsonl'))).toEqual([]);
  expect(() => readAssetHistory(uid, root)).toThrow();
});
it('malformed and old leases cannot be stolen by asset migration', async () => {
  const { acquireAssetMigrationLease } = await import('../../../../src/main/features/cognition/asset-migration-integrity');
  const { cogseedResultDeliveryLeaseFile } = await import('../../../../src/main/features/cogseed_backend/paths');
  const file = cogseedResultDeliveryLeaseFile(uid, 'cogseed-exec-asset-migration');
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, '{broken');
  fs.utimesSync(file, new Date(0), new Date(0));
  await expect(acquireAssetMigrationLease(uid)).rejects.toThrow();
  expect(fs.readFileSync(file, 'utf8')).toBe('{broken');
});
it('does not route a different user or a legacy/unresolved receipt as migrated', async () => {
  const { assetHistoryMigrated } = await import('../../../../src/main/features/cognition/asset-migration-integrity');
  const file = path.join(root, uid, 'local', 'migrations', 'cognition-asset-retirement-v1.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 1 })); expect(assetHistoryMigrated(uid)).toBe(false);
  fs.writeFileSync(file, JSON.stringify({ version: 2, uid: 'other', historyVerified: true, verifiedAt: '2026-11-01', inventory: {} }));
  expect(() => assetHistoryMigrated(uid)).toThrow();
  expect(assetHistoryMigrated('other')).toBe(false);
  fs.writeFileSync(file, '{broken'); expect(() => assetHistoryMigrated(uid)).toThrow();
});

it('public version history preserves same-version rows by actual id and refuses ambiguous snapshot reads', async () => {
  const store = await import('../../../../src/main/features/recall/store');
  const assets = await import('../../../../src/main/features/recall/asset-service');
  const snapshot = { title: 'Historical value', statement: 'first', type: 'personal', scope: 'personal', status: 'active', maturity: 'bud', version: '1', evidenceRefs: [] };
  await store.appendRecallJsonlRecord(uid, 'ability-asset-versions', 'asset', row('actual-one', { assetId: 'asset', version: '1', at: '2026-11-01', snapshot }));
  await store.appendRecallJsonlRecord(uid, 'ability-asset-versions', 'asset', row('actual-two', { assetId: 'asset', version: '1', at: '2026-11-02', snapshot: { ...snapshot, statement: 'second' } }));
  expect((await assets.listAbilityAssetVersions(uid, 'asset')).map(r => r.id)).toEqual(['actual-one', 'actual-two']);
  await expect(assets.readAbilityAssetVersionSnapshot(uid, 'asset', '1')).rejects.toThrow(/ambiguous|conflict/);
});

it('initialization recognizes an equal immutable snapshot already in the old home', async () => {
  const store = await import('../../../../src/main/features/recall/store');
  const assets = await import('../../../../src/main/features/recall/asset-service');
  const record = { schemaVersion: 2, ownerId: uid, id: 'asset', candidateId: 'cand-one', reviewDecisionId: 'rd-one', type: 'personal',
    title: 'Historical preference', statement: 'Keep this original preference.', scope: 'personal', status: 'active',
    lifecycleStatus: 'user_confirmed_unverified', maturity: 'bud', version: '1', evidenceRefs: [], createdAt: '2026-11-01', updatedAt: '2026-11-01' };
  await store.writeRecallJsonRecord(uid, 'ability-assets', 'asset', record);
  const raw = await store.readRecallJsonRecord(uid, 'ability-assets', 'asset');
  const pending = raw!.pendingVersionSnapshots as Record<string, unknown>[];
  await store.appendRecallJsonlRecord(uid, 'ability-asset-versions', 'asset', { ...pending[0], at: '2026-10-31' } as never);
  await assets.initializeAbilityAsset(uid, await assets.readAbilityAsset(uid, 'asset'), { actor: 'system', reason: 'retry only' });
  const after = await store.readRecallJsonRecord(uid, 'ability-assets', 'asset');
  expect(after).not.toHaveProperty('pendingVersionSnapshots');
  expect((await store.listRecallJsonlRecords(uid, 'ability-asset-versions', 'asset')).length).toBe(1);
});
it('residual cleanup discovers an orphan history stream in the old home', async () => {
  const { recallJsonlPath } = await import('../../../../src/main/features/recall/paths');
  const assets = await import('../../../../src/main/features/recall/asset-service');
  const file = recallJsonlPath(uid, 'ability-asset-versions', 'orphan');
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(row('orphan-v1', { assetId: 'orphan', version: '1', at: '2026-11-01', snapshot: { title: 'Orphan history', statement: 'Retained content', type: 'personal', scope: 'personal', status: 'active', maturity: 'bud', version: '1', evidenceRefs: [] } })) + '\n');
  await assets.sweepPurgedAbilityAssetVersionStreams(uid);
  expect(fs.existsSync(file)).toBe(false);
});
it('purged audit cleanup covers old and new homes so retained history cannot expose source text', async () => {
  const store = await import('../../../../src/main/features/recall/store');
  const { recallJsonlPath, assetAuditLedgerPath } = await import('../../../../src/main/features/recall/paths');
  const assets = await import('../../../../src/main/features/recall/asset-service');
  await store.writeRecallJsonRecord(uid, 'ability-assets', 'purged', row('purged', { status: 'purged', type: 'personal', title: 'Purged asset', statement: '', version: '1',
    candidateId: 'cand-purged', reviewDecisionId: 'rd-purged', scope: 'personal', evidenceRefs: [], maturity: 'bud', lifecycleStatus: 'user_confirmed_unverified', createdAt: '2026-11-01', updatedAt: '2026-11-01' }));
  const files = [recallJsonlPath(uid, 'ability-asset-audit', 'purged'), assetAuditLedgerPath(uid, 'purged')];
  for (const file of files) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(row('audit-row', { assetId: 'purged', action: 'updated', note: 'private-source-text' })) + '\n'); }
  await assets.sweepPurgedAbilityAssetVersionStreams(uid);
  for (const file of files) expect(fs.readFileSync(file, 'utf8')).not.toContain('private-source-text');
});
it('an unbound receipt cannot route histories as successfully migrated', async () => {
  const { assetHistoryMigrated } = await import('../../../../src/main/features/cognition/asset-migration-integrity');
  const file = path.join(root, uid, 'local', 'migrations', 'cognition-asset-retirement-v1.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 2, uid, historyVerified: true, verifiedAt: '2026-11-01', inventory: {} }));
  expect(() => assetHistoryMigrated(uid)).toThrow(/unresolved/);
});

it.each([
  ['selectAbilityAssetVersion', 'preflight'], ['rollbackAbilityAsset', 'preflight'], ['deleteAbilityAssetVersion', 'preflight'],
  ['selectAbilityAssetVersion', 'lock-time'], ['rollbackAbilityAsset', 'lock-time'],
] as const)('SPEC F2 %s refuses ambiguous version at %s without mutation', async (method, timing) => {
  const store = await import('../../../../src/main/features/recall/store');
  const assets = await import('../../../../src/main/features/recall/asset-service');
  const paths = await import('../../../../src/main/features/recall/paths');
  const record = row('asset', { candidateId: 'cand-one', reviewDecisionId: 'rd-one', type: 'personal',
    title: 'Historical preference', statement: 'Current content', scope: 'personal', status: 'active',
    lifecycleStatus: 'user_confirmed_unverified', maturity: 'bud', version: '2', activeVersion: '2', evidenceRefs: [],
    createdAt: '2026-11-01', updatedAt: '2026-11-01' });
  await store.writeRecallJsonRecord(uid, 'ability-assets', 'asset', record);
  await assets.initializeAbilityAsset(uid, await assets.readAbilityAsset(uid, 'asset'), { actor: 'system', reason: 'fixture snapshot' });
  const snapshot = { title: record.title, statement: 'First historical content', type: 'personal', scope: 'personal', status: 'active', maturity: 'bud', version: '1', evidenceRefs: [] };
  await store.appendRecallJsonlRecord(uid, 'ability-asset-versions', 'asset', row('actual-one', { assetId: 'asset', version: '1', at: '2026-11-01', snapshot }));
  const conflict = row('actual-two', { assetId: 'asset', version: '1', at: '2026-11-02', snapshot: { ...snapshot, statement: 'Other historical content' } });
  const target = paths.assetVersionLedgerPath(uid, 'asset');
  const inject = () => { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.appendFileSync(target, JSON.stringify(conflict) + '\n'); };
  let reachedMutation = false;
  if (timing === 'preflight') inject();
  const originalUpdate = store.updateRecallJsonRecord;
  vi.spyOn(store, 'updateRecallJsonRecord').mockImplementation(async (...args) => {
    reachedMutation = true;
    if (timing === 'lock-time') inject();
    return originalUpdate(...args);
  });
  const mainFile = paths.recallJsonRecordPath(uid, 'ability-assets', 'asset');
  const oldFile = paths.recallJsonlPath(uid, 'ability-asset-versions', 'asset');
  const beforeMain = fs.readFileSync(mainFile);
  const beforeOld = fs.readFileSync(oldFile);
  const audits = await assets.listAbilityAssetAudit(uid, 'asset');
  await expect(assets[method](uid, 'asset', '1', { actor: 'user', reason: 'explicit selection' })).rejects.toThrow(/ambiguous|conflict/);
  expect(reachedMutation).toBe(timing === 'lock-time');
  expect(fs.readFileSync(mainFile)).toEqual(beforeMain);
  expect(fs.readFileSync(oldFile)).toEqual(beforeOld);
  expect(fs.readFileSync(target, 'utf8')).toBe(JSON.stringify(conflict) + '\n');
  expect(await assets.listAbilityAssetAudit(uid, 'asset')).toEqual(audits);
  expect((await assets.listAbilityAssetVersions(uid, 'asset')).filter(r => r.version === '1').map(r => r.id)).toEqual(['actual-one', 'actual-two']);
});

it.each(['selectAbilityAssetVersion', 'rollbackAbilityAsset', 'deleteAbilityAssetVersion'] as const)('supported version action %s accepts equal snapshots with distinct actual IDs', async method => {
  const store = await import('../../../../src/main/features/recall/store');
  const assets = await import('../../../../src/main/features/recall/asset-service');
  const record = row('asset', { candidateId: 'cand-one', reviewDecisionId: 'rd-one', type: 'personal',
    title: 'Historical preference', statement: 'Current content', scope: 'personal', status: 'active',
    lifecycleStatus: 'user_confirmed_unverified', maturity: 'bud', version: '2', activeVersion: '2', evidenceRefs: [],
    createdAt: '2026-11-01', updatedAt: '2026-11-01' });
  await store.writeRecallJsonRecord(uid, 'ability-assets', 'asset', record);
  await assets.initializeAbilityAsset(uid, await assets.readAbilityAsset(uid, 'asset'), { actor: 'system', reason: 'fixture snapshot' });
  const snapshot = { title: record.title, statement: 'Same historical content', type: 'personal', scope: 'personal', status: 'active', maturity: 'bud', version: '1', evidenceRefs: [] };
  for (const id of ['actual-one', 'actual-two']) await store.appendRecallJsonlRecord(uid, 'ability-asset-versions', 'asset', row(id, { assetId: 'asset', version: '1', at: '2026-11-01', snapshot }));
  const result = await assets[method](uid, 'asset', '1', { actor: 'user', reason: 'explicit history action' });
  if (method === 'selectAbilityAssetVersion') expect(result).toMatchObject({ version: '2', activeVersion: '1', statement: snapshot.statement });
  if (method === 'rollbackAbilityAsset') expect(result).toMatchObject({ version: '3', activeVersion: '3', statement: snapshot.statement });
  const history = await assets.listAbilityAssetVersions(uid, 'asset');
  expect(history.filter(r => r.version === '1').map(r => r.id)).toEqual(method === 'deleteAbilityAssetVersion' ? [] : ['actual-one', 'actual-two']);
  if (method === 'deleteAbilityAssetVersion') expect(await assets.readAbilityAsset(uid, 'asset')).toMatchObject({ version: '2', activeVersion: '2', statement: record.statement });
});

it('R2 competing delete and update settle and leave owners recoverable', async () => {
  const store = await import('../../../../src/main/features/recall/store');
  const assets = await import('../../../../src/main/features/recall/asset-service');
  const paths = await import('../../../../src/main/features/recall/paths');
  const { userCognitionDir } = await import('../../../../src/main/paths');
  const { fileEditLock } = await import('../../../../src/main/util/locks');
  const record = row('asset', { candidateId: 'cand-one', reviewDecisionId: 'rd-one', type: 'personal',
    title: 'Historical preference', statement: 'Current content', scope: 'personal', status: 'active',
    lifecycleStatus: 'user_confirmed_unverified', maturity: 'bud', version: '2', activeVersion: '2', evidenceRefs: [],
    createdAt: '2026-11-01', updatedAt: '2026-11-01' });
  await store.writeRecallJsonRecord(uid, 'ability-assets', 'asset', record);
  await assets.initializeAbilityAsset(uid, await assets.readAbilityAsset(uid, 'asset'), { actor: 'system', reason: 'fixture snapshot' });
  await store.appendRecallJsonlRecord(uid, 'ability-asset-versions', 'asset', row('actual-one', { assetId: 'asset', version: '1', at: '2026-11-01',
    snapshot: { title: record.title, statement: 'Historical content', type: 'personal', scope: 'personal', status: 'active', maturity: 'bud', version: '1', evidenceRefs: [] } }));
  const recordLock = fileEditLock(paths.recallJsonRecordPath(uid, 'ability-assets', 'asset'));
  const transitionLock = fileEditLock(path.join(userCognitionDir(uid), 'cognition-transition'));
  const owner = new AsyncLocalStorage<'delete' | 'update'>();
  const gate = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; };
  const deleteHeld = gate(), releaseDelete = gate(), updateTransition = gate(), updateRecord = gate(), deleteTransition = gate();
  // Watchdogs diagnose missing harness gates only; no timeout releases production locks.
  const ready = async (promise: Promise<unknown>) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('concurrency fixture gate missing')), 2_000); })]); }
    finally { clearTimeout(timer); }
  };
  let deleteOwnsTransition = false, paused = false;
  const events: string[] = [];
  const runTransition = transitionLock.runExclusive.bind(transitionLock);
  vi.spyOn(transitionLock, 'runExclusive').mockImplementation((work, priority) => {
    const actor = owner.getStore();
    const result = runTransition(async () => {
      if (actor === 'delete') deleteOwnsTransition = true;
      events.push(`${actor}:transition-held`);
      return work();
    }, priority);
    // Signal after the real acquisition has been queued, so cancellation can drain it.
    if (actor === 'update') updateTransition.resolve();
    if (actor === 'delete') deleteTransition.resolve();
    return result;
  });
  const runRecord = recordLock.runExclusive.bind(recordLock);
  vi.spyOn(recordLock, 'runExclusive').mockImplementation((work, priority) => {
    const actor = owner.getStore();
    const result = runRecord(async () => {
      if (actor === 'delete' && !paused) {
        paused = true; events.push('delete:record-held'); deleteHeld.resolve();
        await releaseDelete.promise;
      }
      return work();
    }, priority);
    if (actor === 'update') { events.push('update:record-requested'); updateRecord.resolve(); }
    return result;
  });
  const running: Promise<unknown>[] = [];
  try {
    const deleting = owner.run('delete', () => assets.deleteAbilityAssetVersion(uid, 'asset', '1', { actor: 'user', reason: 'delete old history' }));
    running.push(deleting);
    await ready(deleteHeld.promise);
    const updating = owner.run('update', () => assets.updateAbilityAsset(uid, 'asset', { statement: 'Concurrent updated content', actor: 'user', reason: 'edit current body' }));
    running.push(updating);
    const outcomes = Promise.allSettled([deleting, updating]);
    await ready(updateTransition.promise);
    const inverted = !deleteOwnsTransition;
    if (inverted) await ready(updateRecord.promise); // Update owns T and has queued for R.
    releaseDelete.resolve();
    if (inverted) {
      await ready(deleteTransition.promise); // Delete owns R and has queued for T.
      events.push('wait-cycle:T-update/R-delete');
      // RED recovery only: cancel the queued delete acquisition, releasing R so
      // the real update completes. Never leave a deadlocked owner in the runner.
      transitionLock.cancel();
    }
    const settled = await ready(outcomes) as PromiseSettledResult<unknown>[];
    expect(recordLock.isLocked()).toBe(false);
    expect(transitionLock.isLocked()).toBe(false);
    // A cancelled RED delete must be retryable after the fixture drains the cycle.
    if (settled[0].status === 'rejected') await assets.deleteAbilityAssetVersion(uid, 'asset', '1', { actor: 'user', reason: 'recovered fixture retry' });
    expect((await assets.listAbilityAssetVersions(uid, 'asset')).some(r => r.version === '1')).toBe(false);
    expect(await assets.readAbilityAsset(uid, 'asset')).toMatchObject({ version: '3', statement: 'Concurrent updated content' });
    expect(await assets.updateAbilityAsset(uid, 'asset', { statement: 'Recovered next edit', actor: 'user', reason: 'prove next owner can commit' })).toMatchObject({ version: '4', statement: 'Recovered next edit' });
    expect({ events, settled: settled.map(r => r.status) }).toMatchObject({ settled: ['fulfilled', 'fulfilled'] });
  } finally {
    releaseDelete.resolve();
    transitionLock.cancel(); recordLock.cancel();
    await Promise.allSettled(running);
    expect(recordLock.isLocked()).toBe(false);
    expect(transitionLock.isLocked()).toBe(false);
  }
});

function qualityCloudBytes(): Record<string, string> {
  const out: Record<string, string> = {};
  const cloud = path.join(root, uid, 'cloud');
  const walk = (dir: string) => { if (!fs.existsSync(dir)) return; for (const name of fs.readdirSync(dir).sort()) {
    const file = path.join(dir, name); if (fs.statSync(file).isDirectory()) walk(file); else out[path.relative(cloud, file)] = fs.readFileSync(file).toString('base64');
  } };
  walk(cloud); return out;
}
async function qualityAsset(id: string, type = 'cognition', version = '1', updatedAt = '2026-11-05T00:00:00Z') {
  const store = await import('../../../../src/main/features/recall/store');
  const assets = await import('../../../../src/main/features/recall/asset-service');
  await store.writeRecallJsonRecord(uid, 'ability-assets', id, row(id, { candidateId: 'cand-quality', reviewDecisionId: 'rd_quality_anchor', type,
    title: 'Historical preference', statement: 'Current source body', scope: 'general', status: 'active', contentCategory: 'preference',
    lifecycleStatus: 'user_confirmed_unverified', maturity: 'bud', version, activeVersion: version, evidenceRefs: [], createdAt: '2026-11-01T00:00:00Z', updatedAt }));
  await assets.initializeAbilityAsset(uid, await assets.readAbilityAsset(uid, id), { actor: 'system', reason: 'fixture' });
  return assets.readAbilityAsset(uid, id);
}
async function qualityMixed(id: string, snapshot: Record<string, unknown>, other: Record<string, unknown>, version = '1') {
  const paths = await import('../../../../src/main/features/recall/paths');
  for (const [file, entry] of [
    [paths.recallJsonlPath(uid, 'ability-asset-versions', id), row('old-v' + version, { assetId: id, version, at: '2026-11-01T00:00:00Z', actor: 'user', reason: 'review_decision:rd_quality_anchor', snapshot })],
    [paths.assetVersionLedgerPath(uid, id), row('fresh-v' + version, { assetId: id, version, at: '2026-11-02T00:00:00Z', actor: 'user', reason: 'review_decision:rd_quality_anchor', snapshot: other })],
  ] as const) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(entry) + '\n'); }
}
it.each([false, true])('QUALITY Q2 merge conflict=%s validates source history before any writes', async conflict => {
  const assets = await import('../../../../src/main/features/recall/asset-service');
  const { assetVersionSnapshot } = await import('../../../../src/main/features/recall/asset-version-journal');
  const source = await qualityAsset('source');
  await qualityAsset('target', 'cognition', '1', '2026-10-01T00:00:00Z');
  const snapshot = assetVersionSnapshot(source);
  await qualityMixed('source', { ...snapshot, statement: conflict ? 'Older conflicting body' : source.statement }, snapshot);
  const before = qualityCloudBytes();
  if (conflict) {
    await expect(assets.mergeAbilityAssets(uid, 'source', 'target', { actor: 'user', reason: 'merge same boundary' })).rejects.toThrow(/ambiguous|conflict/);
    expect(qualityCloudBytes()).toEqual(before);
  } else {
    expect(await assets.mergeAbilityAssets(uid, 'source', 'target', { actor: 'user', reason: 'merge same boundary' })).toMatchObject({ statement: source.statement });
    expect(await assets.readAbilityAsset(uid, 'source')).toMatchObject({ status: 'archived', mergedIntoAssetId: 'target' });
  }
  expect((await assets.listAbilityAssetVersions(uid, 'source')).map(r => r.id)).toEqual(['old-v1', 'fresh-v1']);
});
it.each([false, true])('QUALITY Q2 personal ancestry conflict=%s cannot falsely schedule profile synchronization', async conflict => {
  const assets = await import('../../../../src/main/features/recall/asset-service');
  const { assetVersionSnapshot } = await import('../../../../src/main/features/recall/asset-version-journal');
  const asset = await qualityAsset('asset', 'personal', '2');
  const snapshot = { ...assetVersionSnapshot(asset), version: '1' };
  await qualityMixed('asset', snapshot, conflict ? { ...snapshot, type: 'cognition' } : snapshot);
  const before = qualityCloudBytes();
  expect(await assets.hasReviewAnchoredPersonalType(uid, asset)).toBe(!conflict);
  await assets.reconcilePersonalProfileProjection(uid, asset);
  expect(profile.schedulePersonalProfileSync).toHaveBeenCalledTimes(conflict ? 0 : 1);
  expect(profile.removePersonalProfileProjectionForAsset).toHaveBeenCalledTimes(conflict ? 1 : 0);
  expect(qualityCloudBytes()).toEqual(before);
  expect((await assets.listAbilityAssetVersions(uid, 'asset')).map(r => r.id)).toEqual(['old-v1', 'fresh-v1']);
});
it.each([false, true])('QUALITY Q2 standing ancestry conflict=%s guards details-save permits', async conflict => {
  const { assetVersionSnapshot } = await import('../../../../src/main/features/recall/asset-version-journal');
  const asset = await qualityAsset('asset');
  const snapshot = assetVersionSnapshot(asset);
  await qualityMixed('asset', snapshot, conflict ? { ...snapshot, statement: 'Conflicting standing contract' } : snapshot);
  const authority = await import('../../../../src/main/features/recall/standing-preference-authority');
  const write = vi.fn(async () => 'would mutate');
  if (conflict) {
    await expect(authority.withHumanStandingPreferenceDetailsSave(uid, asset, write)).rejects.toThrow(/ambiguous|conflict/);
    expect(write).not.toHaveBeenCalled();
  } else expect(await authority.withHumanStandingPreferenceDetailsSave(uid, asset, write)).toBe('would mutate');
});
it.each([false, true])('QUALITY Q2 handoff recovery conflict=%s guards reviewed commit authority', async conflict => {
  const store = await import('../../../../src/main/features/recall/store');
  const { assetVersionSnapshot } = await import('../../../../src/main/features/recall/asset-version-journal');
  const asset = await qualityAsset('asset');
  await store.writeRecallJsonRecord(uid, 'candidates', 'cand-quality', row('cand-quality', { contentFormatVersion: 1, taxonomyVersion: 2,
    status: 'confirmed', judgment: asset.statement, summary: asset.title, suggestedType: 'cognition', suggestedScope: 'general', suggestedAction: 'create',
    risk: 'low', sourceRefs: [{ kind: 'conversation', subtype: 'session', id: 'quality-explicit-review', scope: 'conversation' }], evidenceRefs: [{ kind: 'conversation', subtype: 'session', id: 'quality-explicit-review', scope: 'conversation' }], reviewDecisionId: 'rd_quality_anchor', promotedAssetId: 'asset', createdAt: asset.createdAt, updatedAt: asset.updatedAt }));
  const snapshot = assetVersionSnapshot(asset);
  await qualityMixed('asset', snapshot, conflict ? { ...snapshot, statement: 'Conflicting committed content' } : snapshot);
  const candidates = await import('../../../../src/main/features/recall/candidate-service');
  const before = qualityCloudBytes();
  if (conflict) {
    await expect(candidates.readRecallAssetHandoffReceipt(uid, 'cand-quality', 'rd_quality_anchor')).rejects.toThrow(/ambiguous|conflict/);
    expect(qualityCloudBytes()).toEqual(before);
  } else expect(await candidates.readRecallAssetHandoffReceipt(uid, 'cand-quality', 'rd_quality_anchor')).toMatchObject({ assetId: 'asset', version: '1' });
});
it.each([false, true])('QUALITY Q2 approval reconciliation conflict=%s guards applied versions', async conflict => {
  const approvals = await import('../../../../src/main/features/recall/asset-approval-service');
  const { assetVersionSnapshot } = await import('../../../../src/main/features/recall/asset-version-journal');
  const asset = await qualityAsset('asset', 'cognition', '2');
  const { proposal } = await approvals.createAssetChangeProposal(uid, { assetId: 'asset', baselineVersion: '1', fields: ['statement'], payload: { statement: 'Proposed body' }, before: 'Old', after: 'Proposed', reason: 'fixture proposal' });
  const snapshot = assetVersionSnapshot(asset);
  await qualityMixed('asset', snapshot, conflict ? { ...snapshot, statement: 'Conflicting proposal content' } : snapshot, '2');
  const paths = await import('../../../../src/main/features/recall/paths');
  for (const file of [paths.recallJsonlPath(uid, 'ability-asset-versions', 'asset'), paths.assetVersionLedgerPath(uid, 'asset')]) {
    const line = JSON.parse(fs.readFileSync(file, 'utf8')); line.reason = `proposal=${proposal.id}`; fs.writeFileSync(file, JSON.stringify(line) + '\n');
  }
  const before = qualityCloudBytes();
  if (conflict) {
    await expect(approvals.decideAssetChangeProposal(uid, proposal.id, 'confirm')).rejects.toThrow(/ambiguous|conflict/);
    expect(qualityCloudBytes()).toEqual(before);
  } else expect(await approvals.decideAssetChangeProposal(uid, proposal.id, 'confirm')).toMatchObject({ ok: true, state: 'confirmed', appliedVersion: '2' });
});
it.each([false, true])('QUALITY Q2 KSTAR evidence conflict=%s guards snapshot selection', async conflict => {
  const store = await import('../../../../src/main/features/recall/store');
  const { assetVersionSnapshot } = await import('../../../../src/main/features/recall/asset-version-journal');
  const asset = await qualityAsset('asset'); const snapshot = assetVersionSnapshot(asset);
  await qualityMixed('asset', snapshot, conflict ? { ...snapshot, statement: 'Conflicting execution evidence' } : snapshot);
  const requirements = await import('../../../../src/main/features/kstar/requirement-store');
  const episodes = await import('../../../../src/main/features/kstar/episode-store');
  vi.spyOn(requirements, 'readKstarTask').mockResolvedValue({ id: 'task', conversationId: 'conv', requirementIds: ['requirement'] } as never);
  vi.spyOn(requirements, 'readKstarRequirement').mockResolvedValue({ id: 'requirement', taskId: 'task', conversationId: 'conv', episodeIds: ['episode'], projectionIds: ['projection'] } as never);
  vi.spyOn(episodes, 'readKstarEpisode').mockResolvedValue({ id: 'episode', taskId: 'task', requirementId: 'requirement', taskRunId: 'run', projectionId: 'projection', reuseTurnIds: [], r: { status: 'completed' } } as never);
  await store.writeRecallJsonRecord(uid, 'projections', 'projection', row('projection', { taskRunId: 'task', purpose: 'evidence', authorization: 'workspace_policy', status: 'confirmed', sourceRefs: [], omittedRefs: [], createdAt: '2026-11-01', assetIds: ['asset'], assetVersions: { asset: '1' } }));
  const evidence = await import('../../../../src/main/features/kstar/run-evidence');
  if (conflict) await expect(evidence.readKstarRunEvidence(uid, { taskId: 'task', taskRunId: 'run' })).rejects.toThrow(/ambiguous|conflict/);
  else expect(await evidence.readKstarRunEvidence(uid, { taskId: 'task', taskRunId: 'run' })).toMatchObject({ assets: [expect.objectContaining({ assetId: 'asset', assetVersion: '1', snapshot: expect.objectContaining({ statement: asset.statement }) })] });
});

it('QUALITY Q2 group preflight rejects a later ambiguous source before merging earlier sources', async () => {
  const assets = await import('../../../../src/main/features/recall/asset-service');
  const { assetVersionSnapshot } = await import('../../../../src/main/features/recall/asset-version-journal');
  await qualityAsset('first-source');
  const source = await qualityAsset('later-source');
  await qualityAsset('target', 'cognition', '1', '2026-10-01T00:00:00Z');
  const snapshot = assetVersionSnapshot(source);
  await qualityMixed('later-source', snapshot, { ...snapshot, statement: 'Conflicting later source' });
  const before = qualityCloudBytes();
  expect(await assets.mergeAbilityAssetGroup(uid, { sourceAssetIds: ['first-source', 'later-source'], targetAssetId: 'target' }, { actor: 'user', reason: 'atomic preflight' })).toMatchObject({ ok: false });
  expect(qualityCloudBytes()).toEqual(before);
});
