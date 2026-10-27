# Implementation Notes: S5 Hub 模板（客户端侧）

实施过程中的共享结论与验证记录。自动化检查、人工验收、上线三种状态分开写，不互相替代。

## 基线（T001，2026-10-26）

- 代码：`origin/develop@baa14e85b`，分支 `feat/s5-hub-templates`（未设上游）。
- 命令：`npm run test:js -- test/main/features/spaces.test.ts test/main/features/auto_tasks.test.ts test/main/features/auto_tasks-sync.test.ts test/main/features/connectors test/main/features/security`
- 结果：52 个文件中 2 个失败，718 个用例中 3 个失败。改动之前就存在，不是本功能引入的：
  - `auto_tasks.test.ts` › messaging recipient › 简报任务 fire：assembleBriefingText 组装文本后投递，幂等键 briefing 前缀
  - `connectors/tencent-survey-runtime.test.ts` › preserves the final dispatch gate for tencent-survey
  - `connectors/tencent-survey-runtime.test.ts` › preserves the final dispatch gate for native-survey
- 后续验证都要和这份基线对比，只看新增的失败。

## US6 内置清单（T041–T044）

- 交付：`src/main/features/template_ref_manifest.ts`（纯函数汇总）、`scripts/export-template-ref-manifest.ts`、`npm run template-refs:manifest(:check)`、入库副本 `contracts/builtin-template-refs.json`；`/build/hub-export/` 已加入 `.gitignore`，且不在 electron-builder 的 `files` 白名单内，不进安装包。
- 当前内容：角色模板 9 个、随包智能体 33 个、随包技能 54 个、连接器类型 31 个、内置能力 0 个。
- **更正**：对接回复（已发给 Hub）里写的「角色模板 6 个、版本都是 `0.2.0-review.1`」「连接器 28 个」有误。实际角色模板是 9 个（`ecommerce_ops` 为 `1.0.0`）；连接器是 31 个，邮箱、谷歌、腾讯问卷分文件登记，当时漏数了。交清单时需要告诉 Hub。
- 内置能力按发布默认（关闭）导出，脚本会清掉 `COGSEED_ENABLE_BUILTIN_CAPABILITIES`，所以结果不随本机环境变化。

## 验证记录

| 日期 | 命令 | 结果 |
|---|---|---|
| 2026-10-26 | `npm run test:js -- test/main/features/template_ref_manifest.test.ts test/main/features/agent_builtin_capabilities.test.ts test/main/features/role_template_baseline.test.ts` | passed（3 个文件 / 24 个用例） |
| 2026-10-26 | `npm run template-refs:manifest:check`（含设置了 `COGSEED_ENABLE_BUILTIN_CAPABILITIES=1` 时） | passed；入库副本被故意改动后 exit 1，并列出 `role_templates: ~ student`、`connector_types: + airtable` |
| 2026-10-26 | Develop Gate 9 项（typecheck、lint、tokens、class-names、builtin manifest、readme、community skills、opensource、skipped-tests） | passed |
| 2026-10-26 | `npm run check:line-endings` | passed |
| — | `scripts/`、`test/` 下 TS 的类型检查 | not run：`tsconfig.json` 只包含 `src/main`，与仓库里其他 `scripts/*.ts` 的情况相同；脚本已用 `tsx` 实际运行，eslint 也通过 |
