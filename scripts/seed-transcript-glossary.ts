/**
 * 一次性种子脚本：把 26 条出厂种子 + 13 个人名灌进词表。
 *
 * 为什么写成脚本而不是手搓 JSON：
 *   词表条目的 22 个字段里有派生逻辑——风险等级（`effectiveRiskLevel` 的不可下调
 *   下限）、边界模式（`defaultBoundary`）、作用域归一化、幂等去重、ID 生成、
 *   以及"纯数字变体 / 单姓敬称"的拒绝入册。手写 JSON 会绕过这一整层，
 *   写出一份引擎读起来语义不对的文件。所以直接调 `features/transcript_glossary`
 *   的公开函数——与 App 运行时**走同一条代码路径**。
 *
 * 数据根：`COGSEED_WORKSPACE_ROOT` 必须指向真实数据根，否则 `paths.ts` 的
 *   `WS_ROOT` 会解析成别处，词表就写进了一个 App 不会读的目录。
 *
 * 用法：
 *   COGSEED_WORKSPACE_ROOT=<数据根> npx tsx scripts/seed-transcript-glossary.ts <uid>
 */

import {
  listEntries,
  upsertEntry,
  type GlossaryKind,
  type RiskLevel,
} from '../src/main/features/transcript_glossary';
import { INITIAL_GLOSSARY_SEED, seedInitialEntries } from '../src/main/features/transcript_glossary_seed';

/**
 * 13 个人名。**注意形态**：这些是「正确写法」，不是「误听形」。
 *
 * 灌正名的效果是"引擎认识这些人名"，而不是"能把错的改对"：
 *   - 2 字名字（张浩）→ 引擎派生 high → 每次都要用户确认，不会自动改；
 *   - 3 字名字（尹振宇…）→ low，但只有转写里出现**完全相同的三个字**才命中，
 *     而那时它本来就是对的，所以实际不产生替换。
 * 要真正纠错，需要后续补「误听形 → 正名」（如 `章浩 → 张浩`）。
 */
const PEOPLE: Array<{ name: string; kind: GlossaryKind }> = [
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

function main(): void {
  const uid = process.argv[2];
  if (!uid) {
    console.error('[seed-glossary] 缺少 uid 参数');
    process.exit(2);
  }
  const root = process.env.COGSEED_WORKSPACE_ROOT;
  if (!root) {
    console.error('[seed-glossary] 必须设置 COGSEED_WORKSPACE_ROOT（否则会写到错误的数据根）');
    process.exit(2);
  }
  console.log(`[seed-glossary] 数据根: ${root}`);
  console.log(`[seed-glossary] uid   : ${uid}`);

  const before = listEntries(uid).length;
  console.log(`[seed-glossary] 灌入前词表条目数: ${before}`);

  // ① 26 条出厂种子（幂等：已存在的只更新规则字段，不改用户既有词条的写法与作用域）
  const seedResult = seedInitialEntries(uid);
  console.log(
    `[seed-glossary] 出厂种子: 新建 ${seedResult.created}，更新 ${seedResult.updated}，`
    + `跳过 ${seedResult.skipped.length}`,
  );
  for (const s of seedResult.skipped) {
    console.log(`[seed-glossary]   跳过 「${s.wrong}」: ${s.reason}`);
  }

  // ② 13 个人名
  let created = 0;
  let updated = 0;
  const rejected: Array<{ name: string; reason: string }> = [];
  for (const p of PEOPLE) {
    try {
      // wrong 与 correct 同形：只表达"这是本团队的人名"，
      // 真正的纠错要靠后续补的误听形。风险等级交给引擎派生。
      const res = upsertEntry(uid, {
        wrong: p.name,
        correct: p.name,
        kind: p.kind,
        source: 'import',
      });
      if (!res.entry) {
        rejected.push({ name: p.name, reason: res.skippedReason ?? 'rejected' });
        continue;
      }
      if (res.created) created += 1;
      else updated += 1;
    } catch (err) {
      rejected.push({ name: p.name, reason: err instanceof Error ? err.message : String(err) });
    }
  }
  console.log(`[seed-glossary] 人名: 新建 ${created}，更新 ${updated}，拒绝 ${rejected.length}`);
  for (const r of rejected) console.log(`[seed-glossary]   拒绝 「${r.name}」: ${r.reason}`);

  // ③ 汇总（按风险等级分组，让"哪些会自动化"一目了然）
  const entries = listEntries(uid);
  const byRisk: Record<string, number> = {};
  for (const e of entries) byRisk[e.riskLevel] = (byRisk[e.riskLevel] ?? 0) + 1;
  console.log(`[seed-glossary] 灌入后条目数: ${entries.length}`);
  console.log(
    `[seed-glossary] 风险分布: ${Object.entries(byRisk).map(([k, v]) => `${k}=${v}`).join(' ')}`,
  );

  const names = new Set(PEOPLE.map((p) => p.name));
  const fromSeed = entries.filter((e) => !names.has(e.wrong));
  console.log(`[seed-glossary] 出厂种子实际入册: ${fromSeed.length} / ${INITIAL_GLOSSARY_SEED.length}`);

  console.log('[seed-glossary] 完成');
}

main();
