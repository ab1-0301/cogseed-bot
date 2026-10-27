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

## Phase 2 共用基础（T004–T012）

- `template_refs.ts`：判定是纯函数，加一个读盘的探测接口。角色模板展开为随包的智能体和技能（已核对：9 个角色模板附带的 ID 全是随包内容）；已安装的智能体按 S4 依赖规划展开。为此把 `agent_dependency_state.ts` 里的 `localSkillState`、`privateSkillIds` 改为导出，行为不变。
- `connectors/readiness.ts`：判定为纯函数；`degraded` 状态也算可用（与 `isConnectorUsable` 一致）。
- `instruction-audit.ts`：抽出 `prefilterInstructionText`，原有的目录入口改为调用它，原有 46 个用例全部保持通过（新增 7 个，共 53 个）。
- `marketplace/template-catalog.ts`：映射层、错误归类、本机缓存（`<uid>/local/marketplace/template-catalog-cache.json`）。未登录时不发请求；版本门槛在读缓存时按当前客户端重算；`project_dir` 遇到不认识的取值按 `required` 处理；`weekday` 为 7 时按周日处理。
- IPC：注册了 `templates.catalog.list`、`templates.catalog.detail`、`templates.refs.resolve`，并登记进通道基线。
- 契约随实现细化：列表结果加了 `signed_out` / `hidden`，详情结果加了 `creatable` / `blocked_reason` / `risk`，错误归类新增 `invalid_template`，`TemplateRef` 新增 `hub_availability`。
- 说明：T004、T005 的测试是在实现之后补写的，没有先确认测试失败。

## 验证记录

| 日期 | 命令 | 结果 |
|---|---|---|
| 2026-10-26 | `npm run test:js -- test/main/features/template_ref_manifest.test.ts test/main/features/agent_builtin_capabilities.test.ts test/main/features/role_template_baseline.test.ts` | passed（3 个文件 / 24 个用例） |
| 2026-10-26 | `npm run template-refs:manifest:check`（含设置了 `COGSEED_ENABLE_BUILTIN_CAPABILITIES=1` 时） | passed；入库副本被故意改动后 exit 1，并列出 `role_templates: ~ student`、`connector_types: + airtable` |
| 2026-10-26 | Develop Gate 9 项（typecheck、lint、tokens、class-names、builtin manifest、readme、community skills、opensource、skipped-tests） | passed |
| 2026-10-26 | `npm run check:line-endings` | passed |
| — | `scripts/`、`test/` 下 TS 的类型检查 | not run：`tsconfig.json` 只包含 `src/main`，与仓库里其他 `scripts/*.ts` 的情况相同；脚本已用 `tsx` 实际运行，eslint 也通过 |
| 2026-10-26 | `npm run test:js -- test/main/features/template_refs.test.ts test/main/features/connectors/readiness.test.ts test/main/features/template_catalog.test.ts test/main/features/security/instruction-audit.test.ts test/main/features/recall/ontology-step2-guard.test.ts test/main/features/template_ref_manifest.test.ts test/main/features/agent_dependency_state.test.ts` | passed（7 个文件 / 116 个用例） |
| 2026-10-26 | `npm run typecheck`、`npm run lint` | passed |
| 2026-10-26 | 基线对比：`npm run test:js -- test/main/features/spaces.test.ts test/main/features/auto_tasks.test.ts test/main/features/auto_tasks-sync.test.ts test/main/features/connectors test/main/features/security test/main/ipc` | 109 个文件 / 1104 个用例，3 个失败，与 T001 基线相同，没有新增 |

## US1（T013–T022）：实施与自动化证据（2026-10-27）

- **实现**：`spaces.createSpaceFromTemplate` / `readSpaceOrigin` / `<sid>.origin.json`（列表扫描跳过、删除空间一并删除、详情返回 `origin`）；IPC `spaces.createFromTemplate`；渲染层「从模板创建」平台模板并入场景组、未登录 / 缓存 / 错误提示、留空清单与定位、能力芯片「未安装 / 暂不可用」、风险预检摘录、一步创建、空间设置来源行；`template-install.js` 共享确认框；43 个新文案键。

| 命令 | 结果 |
|---|---|
| `npm run test:js -- test/main/features/spaces.test.ts test/renderer/workspace-template-create.test.ts test/main/features/template_refs.test.ts test/main/features/template_catalog.test.ts` | passed（4 文件 / 96 用例） |
| `npm run test:js -- test/renderer/template-install-dom.test.ts` | passed（1 用例，19 项断言） |
| 四语键集比对（新增键） | zh / en / ja / pt 完全一致，43 键 |

- **环境限制（不是代码问题）**：`template-install-dom.test.ts` 在受限文件沙箱里会以 `sandbox initialization failed: Operation not permitted` 失败——Chromium 需要创建渲染 / GPU 进程。改用未改动的既有 `test/renderer/auto-run-now-dom.test.ts` 复跑，同样失败，确认是沙箱环境所致；在沙箱外运行两者都通过。以后跑 Electron DOM 类测试要放在沙箱外。
- **未做到 / 已知缺口**（已转成 T052 或记录在案）：
  - T016 要求的「写入复用 `_writeSpace` 的原子写和空间锁」没做到：本模块本来没有空间锁，`_writeSpace` 只是 `writeJson` + `_notifyDirty`；来源文件由创建函数直接 `writeJson`，没有导出 `writeSpaceOrigin`，也没有触发 dirty。
  - `request_id` 幂等是「先查再建」，并发同 id 两次调用存在竞态，现有用例只覆盖串行重试。
  - 创建函数在 `createSpace` 之后又写一次 `extra_agents` / `extra_skills`，第二次写失败会留下「空间已建、资源没写全」的中间状态。
  - Checkpoint 要求的「真实客户端用模拟数据走 quickstart 场景 1–3」没做，目前只有源码级契约测试和 Chromium fixture。

## T052：写入与并发收敛（2026-10-27）

- `writeSpaceOrigin(uid, spaceId, origin)`：导出函数，走 `writeJson` 原子写并触发 `_notifyDirty`，与 `_writeSpace` 同一套写盘；本模块确实没有跨进程空间锁，注释里写明不假装有，并发安全交给调用方的串行。
- `_withCreateQueue`：同一 `uid + request_id` 在进程内串行，覆盖「连点 / 重试与首次请求重叠」；不同 request 互不阻塞。只在本进程内生效，空间是单机私有数据，不需要跨设备协调。
- `createSpace` 新增 `space_id`（预分配）、`extra_agents`、`extra_skills` 三个可选入参：资源随空间一次写进 meta，不再「先建后补写」。资源列表经 `_normaliseRefIdList` 去空、去重、限 50 条。
- 顺序改为「先写来源 → 建空间 → 失败清来源」：孤儿来源会被 `_spaceIdForRequest` 忽略（它要求空间也在），而「空间在、来源没了」会让重试撞上重名而无法自愈。

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | passed |
| `npm run test:js -- test/main/features/spaces.test.ts` | passed（51 用例，含新增 2 个） |
| `npm run test:js -- test/main/features/spaces.test.ts test/renderer/workspace-template-create.test.ts test/main/features/template_refs.test.ts test/main/features/template_catalog.test.ts test/main/features/auto_tasks.test.ts` | 155 passed / 1 failed；失败项是 `auto_tasks` 简报任务那条，与 T001 基线同名同错，不是本次引入 |

