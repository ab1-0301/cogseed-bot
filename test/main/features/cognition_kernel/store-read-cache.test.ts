/** 读缓存的失效正确性：同进程写、外部进程写（mtime/size）、坏档→修复、
 * 多用户隔离与 validate-once 的对象身份语义。性能收益由检索压测件测量。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let root: string;
let previousRoot: string | undefined;
const userId = 'store-cache-user';
const otherUserId = 'store-cache-other';

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-store-cache-'));
  previousRoot = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = root;
  vi.resetModules();
});

afterEach(() => {
  vi.restoreAllMocks();
  if (previousRoot === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previousRoot;
  fs.rmSync(root, { recursive: true, force: true });
});

async function seedOntology(uid: string, name: string) {
  const { commitOntologyCommand } = await import('../../../../src/main/features/cognition/ontology/service');
  await commitOntologyCommand(uid, {
    commandId: `cache-seed-${name}`, expectedRevision: 0,
    actions: [{ intent: 'create', recordId: `mod-${name}`, record: { kind: 'module', name, description: '', scope: { kind: 'personal' } }, sourceLabel: '缓存测试' }],
  });
}

describe('cognition store read cache', () => {
  it('same-process writes invalidate immediately and reads see the new version', async () => {
    await seedOntology(userId, 'one');
    const store = await import('../../../../src/main/features/cognition_kernel/store');
    const service = await import('../../../../src/main/features/cognition/ontology/service');
    const first = store.loadCognitionStoreSync(userId);
    const revisionBefore = service.readOntologyDocument(userId).revision;
    expect(service.readOntologyDocument(userId)).toBe(service.readOntologyDocument(userId));
    await store.applyCognitionDeltas(userId, { kind: 'ontology', command: {
      commandId: 'cache-second', expectedRevision: 1,
      actions: [{ intent: 'create', recordId: 'mod-2', record: { kind: 'module', name: '二号', description: '', scope: { kind: 'personal' } }, sourceLabel: '缓存测试' }],
    } });
    const after = store.loadCognitionStoreSync(userId);
    expect(after).not.toBe(first);
    expect(service.readOntologyDocument(userId).revision).toBe(revisionBefore + 1);
    expect(service.readOntologyDocument(userId).records['mod-2']).toBeTruthy();
  });

  it('out-of-process rewrites (mtime/size change) invalidate the cached document', async () => {
    await seedOntology(userId, 'one');
    const store = await import('../../../../src/main/features/cognition_kernel/store');
    const filePath = store.cognitionStorePath(userId);
    const cached = store.loadCognitionStoreSync(userId);
    // Simulate another process swapping in a different but internally
    // consistent document: hand-added records fail records↔history validation,
    // so reuse a document produced by the real command path under another uid.
    await seedOntology(otherUserId, 'other');
    const replacement = JSON.parse(fs.readFileSync(store.cognitionStorePath(otherUserId), 'utf8'));
    replacement.ontology.ownerId = userId;
    fs.writeFileSync(filePath, JSON.stringify(replacement, null, 2));
    const reloaded = store.loadCognitionStoreSync(userId);
    expect(reloaded).not.toBe(cached);
    expect(reloaded.ontology?.records['mod-other']).toBeTruthy();
    expect(reloaded.ontology?.records['mod-one']).toBeUndefined();
    expect(store.loadCognitionStoreSync(userId)).toBe(reloaded);
  });

  it('corrupt files are never cached and a repaired file reloads cleanly', async () => {
    await seedOntology(userId, 'one');
    const store = await import('../../../../src/main/features/cognition_kernel/store');
    const filePath = store.cognitionStorePath(userId);
    const good = fs.readFileSync(filePath, 'utf8');
    fs.writeFileSync(filePath, 'not a json store');
    expect(store.loadCognitionStoreSync(userId).ontology).toBeUndefined();
    expect(store.loadCognitionStoreSync(userId).ontology).toBeUndefined();
    fs.writeFileSync(filePath, good);
    expect(store.loadCognitionStoreSync(userId).ontology?.records['mod-one']).toBeTruthy();
  });

  it('caches stay isolated per user', async () => {
    await seedOntology(userId, 'one');
    await seedOntology(otherUserId, 'other');
    const store = await import('../../../../src/main/features/cognition_kernel/store');
    const mine = store.loadCognitionStoreSync(userId);
    const theirs = store.loadCognitionStoreSync(otherUserId);
    expect(mine.ontology?.records['mod-one']).toBeTruthy();
    expect(mine.ontology?.records['mod-other']).toBeUndefined();
    expect(theirs.ontology?.records['mod-other']).toBeTruthy();
    expect(theirs.ontology?.records['mod-one']).toBeUndefined();
  });
});
