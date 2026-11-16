import { describe, expect, it } from 'vitest';

/**
 * 按需 loader 读取失败保留 stale，使显式重试可以再次请求。
 * loadDeletedAssets 成功后恢复缓存；失败保留 stale，使显式重试可以再次请求。
 */

const globalScope = globalThis as unknown as Record<string, unknown>;
type Invoke = (channel: string, payload: Record<string, unknown>) => Promise<unknown>;
let invokeImpl: Invoke = async () => ({ ok: true });
const ipcCounts = new Map<string, number>();
const invoke = (channel: string, payload: Record<string, unknown>) => {
  ipcCounts.set(channel, (ipcCounts.get(channel) || 0) + 1);
  return invokeImpl(channel, payload);
};
const count = (channel: string) => ipcCounts.get(channel) || 0;

const NS = (() => {
  const stub: Record<string, unknown> = {};
  globalScope.window = {
    CogAssets: stub,
    cogseed: { invoke },
  };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('../../src/renderer/modules/cognition-assets/core.js');
  return stub as unknown as {
    store: Record<string, unknown>;
    actions: {
      loadDeletedAssets: () => Promise<void>;
    };
  };
})();

async function settle() {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 10));
}

describe('按需 loader 失败置 stale', () => {
  it('loadDeletedAssets 失败置 stale，第二次调用自愈重拉；成功后不 stale、缓存判重照旧', async () => {
    invokeImpl = async (channel) => (channel === 'recall.assets.deleted.list'
      ? { ok: false, error: 'deleted list unreadable', code: 'E_IO' }
      : { ok: true });
    NS.store.deletedAssets = null;
    ipcCounts.delete('recall.assets.deleted.list');
    await NS.actions.loadDeletedAssets();
    await settle();
    expect(NS.store.deletedAssets).toMatchObject({ loading: false, stale: true }); // 修前：无 stale 键
    await NS.actions.loadDeletedAssets(); // 修前：守卫 !stale 判重直接 return，IPC 不再发
    await settle();
    expect(count('recall.assets.deleted.list')).toBe(2);
    // 成功路径：stale=false，后续调用走缓存。
    invokeImpl = async () => ({ ok: true, items: [{ id: 'a1' }], total: 1 });
    await NS.actions.loadDeletedAssets();
    await settle();
    expect(NS.store.deletedAssets).toMatchObject({ loading: false, stale: false, total: 1 });
    const settled = count('recall.assets.deleted.list');
    await NS.actions.loadDeletedAssets();
    await settle();
    expect(count('recall.assets.deleted.list')).toBe(settled); // 健康态缓存判重照旧
  });

});
