/**
 * transcript_glossary_people_seed — 个人名册种子（开机自动入册）
 *
 * 与 `transcript_glossary_seed.ts`（方案附 A 的术语种子）**刻意分开**：
 *   - 附 A 是**方案文档的一部分**，每行的 kind/riskLevel 照抄方案，不能随手加行；
 *   - 这里是**本团队的人名**，来自 2026-09 / 10 的实际会议转写，性质不同。
 * 分成两份，是为了让「方案附 A 变更」和「人员变动」互不干扰。
 *
 * 灌的是**正确写法**，不是误听形。效果是"引擎认识这些人名"，不是"能把错的改对"：
 *   - 2 字名字（张浩）→ 引擎派生 high → 每次都要用户确认，不会自动改；
 *   - 3 字名字（尹振宇…）→ low，但只有转写里出现**完全相同的三个字**才命中，
 *     而那时它本来就是对的，所以实际不产生替换。
 * 要真正纠错，需要后续补「误听形 → 正名」（如 `章浩 → 张浩`）。
 *
 * 幂等：走 `upsertEntry` 的同一路径，重复入册只更新不新增，且不覆盖用户已改的作用域。
 */

import { upsertEntry, type GlossaryEntry, type GlossaryKind } from './transcript_glossary';

export interface PeopleSeedRow {
  name: string;
  kind: GlossaryKind;
}

/** 本团队人名。变动时直接增删本数组即可，开机自动补齐。 */
export const INITIAL_PEOPLE_SEED: PeopleSeedRow[] = [
  { name: '张浩', kind: 'people' },
  { name: '尹振宇', kind: 'people' },
  { name: '冯静雯', kind: 'people' },
  { name: '牛保康', kind: 'people' },
  { name: '陈万康', kind: 'people' },
  { name: '张照航', kind: 'people' },
  { name: 'Richard', kind: 'people' },
  { name: '赵丽霞', kind: 'people' },
  { name: '樊中扬', kind: 'people' },
  { name: '刘海运', kind: 'people' },
  { name: '吴嘉宇', kind: 'people' },
  { name: '刘婷婷', kind: 'people' },
  { name: '史雨萱', kind: 'people' },
];

export interface PeopleSeedResult {
  created: number;
  updated: number;
  skipped: Array<{ name: string; reason: string }>;
}

/** 把个人名册灌进词表。幂等；单条异常不影响其余条目。 */
export function seedInitialPeople(userId: string): PeopleSeedResult {
  let created = 0;
  let updated = 0;
  const skipped: PeopleSeedResult['skipped'] = [];
  for (const row of INITIAL_PEOPLE_SEED) {
    try {
      // wrong 与 correct 同形：只表达"这是本团队的人名"，
      // 真正的纠错要靠后续补的误听形。风险等级交给引擎派生。
      const res = upsertEntry(userId, {
        wrong: row.name,
        correct: row.name,
        kind: row.kind,
        source: 'import',
      });
      const entry: GlossaryEntry | null = res.entry;
      if (!entry) {
        skipped.push({ name: row.name, reason: res.skippedReason ?? 'rejected' });
        continue;
      }
      if (res.created) created += 1;
      else updated += 1;
    } catch (err) {
      skipped.push({ name: row.name, reason: err instanceof Error ? err.message : String(err) });
    }
  }
  return { created, updated, skipped };
}
