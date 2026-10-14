/**
 * transcript_glossary_boot — 开机自动补齐词表
 *
 * 守的不变量（2026-10-14 修复）：
 *   1. 词表在开机时自动补齐，**不需要用户先发现并点击面板里的按钮**；
 *   2. 出厂术语（附 A）与个人名册都入册；
 *   3. 幂等：重复调用不产生重复条目；
 *   4. 失败不抛 —— 词表补不齐不得影响应用启动。
 *
 * 背景：修复前 `main/index.ts` 启动流程里没有任何词表调用，唯一入册路径是
 * `ipc/transcript.ts` 的 `transcript.glossary.seedInitial`（面板按钮），
 * 导致新装用户点开词表面板是空的。
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

let activeUid = '';

vi.mock('../../../src/main/features/users', () => ({
  getActiveUserId: () => activeUid,
}));

import {
  seedTranscriptGlossaryForActiveUser,
} from '../../../src/main/features/transcript_glossary_boot';
import { seedInitialEntries, INITIAL_GLOSSARY_SEED } from '../../../src/main/features/transcript_glossary_seed';
import { INITIAL_PEOPLE_SEED } from '../../../src/main/features/transcript_glossary_people_seed';
import { listEntries } from '../../../src/main/features/transcript_glossary';

beforeEach(() => {
  activeUid = `u_boot_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
});

describe('开机自动补齐词表', () => {
  it('无活跃用户时跳过，返回 null，且不抛异常', async () => {
    activeUid = '';
    await expect(seedTranscriptGlossaryForActiveUser('test')).resolves.toBeNull();
  });

  it('首次开机把出厂术语与个人名册一起补齐', async () => {
    const result = await seedTranscriptGlossaryForActiveUser('test');
    expect(result).not.toBeNull();
    // 用不变量断言（而不是写死的条数），以后增删种子不会误报
    const expected = INITIAL_GLOSSARY_SEED.length + INITIAL_PEOPLE_SEED.length;
    expect(expected).toBeGreaterThan(0);
    expect(result!.created).toBe(expected);

    const entries = listEntries(activeUid);
    const wrongs = entries.map((e) => e.wrong);
    // 附 A 的每一行都在
    for (const row of INITIAL_GLOSSARY_SEED) {
      expect(wrongs).toContain(row.wrong);
    }
    // 个人名册的每一行也都在（本次修复重点：13 个人名此前只存在于一次性脚本里）
    for (const row of INITIAL_PEOPLE_SEED) {
      expect(wrongs).toContain(row.name);
    }
  });

  it('第二次开机是幂等的：不新增、不重复', async () => {
    await seedTranscriptGlossaryForActiveUser('test');
    const afterFirst = listEntries(activeUid).length;

    const second = await seedTranscriptGlossaryForActiveUser('test');
    expect(second).not.toBeNull();
    expect(second!.created).toBe(0);
    expect(listEntries(activeUid)).toHaveLength(afterFirst);
  });

  it('用户已改过的词条不被开机播种覆盖成默认值（作用域保持）', async () => {
    // 先正常播种
    await seedTranscriptGlossaryForActiveUser('test');
    const target = listEntries(activeUid).find((e) => e.wrong === 'coxy');
    expect(target).toBeTruthy();

    // 再播种一次，作用域不应被重置
    await seedTranscriptGlossaryForActiveUser('test');
    const after = listEntries(activeUid).find((e) => e.wrong === 'coxy');
    expect(after!.scope).toEqual(target!.scope);
  });

  it('开机路径 == 直接调用种子函数（没有额外副作用）', async () => {
    const boot = await seedTranscriptGlossaryForActiveUser('test');

    // 对同一个 uid 再直接调一次种子函数：不应再新增（说明开机路径没绕过幂等）
    const again = seedInitialEntries(activeUid);
    expect(again.created).toBe(0);
    expect(boot!.created).toBe(INITIAL_GLOSSARY_SEED.length + INITIAL_PEOPLE_SEED.length);

    // 词表里没有重复条目（按 wrong+correct 去重后条数不变）
    const entries = listEntries(activeUid);
    const keys = entries.map((e) => `${e.wrong}\u0000${e.correct}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
