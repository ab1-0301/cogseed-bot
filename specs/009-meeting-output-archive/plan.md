# Implementation Plan: 会议产物自动沉淀 —— 阶段即入库 + 终态兜底整合

**Branch**: `009-meeting-output-archive` | **Date**: 2026-10-14 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/009-meeting-output-archive/spec.md`

## Summary

为会议域建立**宿主侧沉淀通道**，使「智能会议Agent」产出的四类成果（原始转写、纠错后转写、纪要、待办）在对应环节完成时自动、实时进入用户知识库，并在会话终态做一次补齐与归集。

技术路线的核心判断来自现状调查：**现有自动归档（`kb_task_auto_archive.ts`）收不到会议产物** —— 它唯一的输入是模型调用 `publish_outputs` 写下的消息 `produced[]`，而会议四件套全部由 feature 层直接落盘或走 `contexts.writeContextFile`，**不经过产物登记**。会议域又**没有事件总线**，"7 步阶段"只存在于 Agent 提示词。因此本计划不是"给归档加个触发时机"，而是**新建触发源 + 新建取数 + 新建幂等账本**，只复用既有的拷贝原语与索引队列。

按 Q4 裁定（方案 D），触发源三层并存：**会议域环节事件（主）+ 既有 IPC 动作落点（辅）+ 任务终态兜底**。

## Technical Context

**Language/Version**: TypeScript（Electron 主进程，`tsc --noEmit` 门禁）；渲染层为原生 HTML/CSS/JavaScript（classic scripts，无打包器）

**Primary Dependencies**: 既有内部模块 —— `features/contexts`（知识库写入 + 索引入队）、`features/project_files`（空间库写入）、`features/kb_indexer`（向量化队列）、`features/meeting_*`（会议域五个模块）、`features/group_chat/bus`（任务终态订阅）、`features/local_agents/bridge`（MCP 工具面）。**不新增任何 npm 依赖**（宪章要求事先讨论）

**Storage**:
- 知识库原文：`cloud/contexts/<库名>/`（个人库）与 `cloud/spaces/<sid>/contexts/`（空间库）
- 派生向量：`local/contexts/.kb/vector.db`、`local/spaces/<sid>/contexts/.kb/vector.db`（机器私有、不随云同步）
- 会议记录：`userMeetingDocsDir` / `userMeetingRefsDir` / `userMeetingActionDraftsDir` / `userMeetingMetricsFile`（`paths.ts:161-167`）
- **新增**沉淀账本：机器私有 JSONL，用于跨进程重启的幂等判定（替代现有纯内存去重）

**Testing**: 既有 Vitest 运行器 —— `npm run typecheck`、`npm run test:js`（经 `scripts/run-tests.mjs`，以 Electron 二进制承载）。⚠️ **前置条件**：该仓库当前 `node_modules` 为空，测试与类型检查在安装依赖前**无法执行**（见 §Complexity Tracking）

**Target Platform**: macOS / Windows 桌面（Electron；平台分支须分别验证）

**Project Type**: 单项目桌面应用（主进程 TS + 渲染层原生 JS，IPC 为唯一应用内通信路径）

**Performance Goals**: 沉淀动作对会议主流程的用户可感知耗时增幅 ≤5%，或完全异步于主流程（SC-006）；阶段完成到可检索的延迟 ≤1 分钟（SC-001）

**Constraints**: 主进程不得引入 HTTP 服务或监听端口；渲染层不得引入 TS/JSX/打包器；`preload.js` 必须保持 JS；不得绕过路径沙箱、锁、索引器或同步传输；日志与遥测不得泄露用户私有内容

**Scale/Scope**: 单用户单机；四类产物 × 七类场景 × 两个存储分支（个人库 / 空间库）。**不含**多用户协作、共享知识库成员与分享

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| 原则 | 本计划的满足方式 | 判定 |
|---|---|---|
| **I. 保持桌面运行边界** | 全部改动在主进程 TS 与既有 IPC 通道内；新增反馈走既有 `contextBridge` 白名单事件，不新增 HTTP、不占端口；`preload.js` 不动；`#core-agent` 仍动态导入 | ✅ 通过 |
| **II. 遵守分层与统一执行入口** | IPC 只做参数校验并调用 feature；沉淀业务全部落在新 feature 模块；**复用** `contexts` / `project_files` 的写入原语与 `kb_indexer.enqueue`，不自建第二套索引与锁；路径一律经既有沙箱校验 | ✅ 通过 |
| **III. 保持用户数据隔离与隐私** | 只写当前用户的 cloud/local 域；uid 保持不透明路径段、不派生缓存为模块常量；沉淀账本落 `local/`（机器私有，不进云同步）；账本与日志只记相对路径与计数，**不记会议正文** | ✅ 通过 |
| **IV. 复用共享界面与国际化机制** | 用户可见反馈复用既有共享控件与层级 token；文案进 `src/main/locales` 与 `src/renderer/locales` 并经 `t(...)` 渲染；改动可见控件须遵循 `.agents/skills/cogseed-component-change/SKILL.md` 并补真实页面集成覆盖；耗时不阻塞 UI | ⚠️ 通过，**附条件**：若反馈形态需要改可见控件，须先加载 component-change 技能并按其实施 |
| **V. 用实际证据验证改动** | 覆盖业务不变量（幂等、不覆盖历史、不静默迁移）、恢复路径（失败持久化 + 单项重试）、并发（事件与落点双触发收敛）；测试矩阵含个人库与空间库两分支；`npm run typecheck` + `npm run test:js` 为门禁；**未执行的检查逐一记录**（依赖安装前无法执行，须在实现后补跑） | ⚠️ 通过，**附条件**：依赖安装完成后必须补齐两项门禁证据，未跑不得声明通过 |
| **架构与兼容** | 不新增 npm 依赖；不改 `chat_commander.md` 等提示词；平台内置 agents/skills 是产品内容，宿主逻辑**不直接依赖**其实现 | ✅ 通过 |
| **工作流与质量门禁** | 需求已按 specify → plan 形成可追溯工件；事实/假设/待确认已分级；未覆盖任何既有规格；分支策略见下 | ⚠️ 见 §Complexity Tracking 分支项 |

**门禁结论**：无 ERROR 级违规。两项附条件（IV、V）与一项流程偏差（分支）在 §Complexity Tracking 中记录并给出处置。

## Project Structure

### Documentation (this feature)

```text
specs/009-meeting-output-archive/
├── plan.md              # 本文件
├── spec.md              # 规格（含已裁定 Q1–Q4）
├── research.md          # Phase 0 产出：技术决策与备选方案
├── data-model.md        # Phase 1 产出：实体、字段、状态迁移
├── quickstart.md        # Phase 1 产出：可复现的端到端验收指南
├── contracts/           # Phase 1 产出：对外接口契约
├── checklists/
│   └── requirements.md  # 规格质量校验（已通过）
└── tasks.md             # Phase 2 产出（由 speckit-tasks 生成，非本命令）
```

### Source Code (repository root)

```text
src/main/features/
├── meeting_stage_events.ts        # 新增：会议环节完成事件（冻结不可变事件 + 订阅；镜像 bus 的任务终态模式）
├── meeting_artifact_ledger.ts     # 新增：沉淀账本（机器私有 JSONL，跨重启幂等；记录相对路径与计数，不记正文）
├── meeting_kb_precipitate.ts      # 新增：沉淀编排（触发收敛 + 目标判定 + 拷贝 + 入队 + 结果汇总 + 失败可重试）
├── meeting_archive_target.ts      # 新增：归档目标判定（会话归属默认 + 用户显式指定 + 可解释判定依据）
├── meeting_doc.ts                 # 改：在记录状态到达时发出环节事件（docKey 作为稳定归集标识）
├── meeting_conclusions.ts         # 改：纪要条目 confirmed 时发事件（注意：与引用包共用同一 JSON，写入须保事务性）
├── meeting_action_drafts.ts       # 改：待办 confirmed / discarded 时发事件（discarded 按 FR-029 不沉淀）
├── kb_task_auto_archive.ts        # 改：终态兜底扩展到 cancelled；接入新的归集根；补空间库分支
├── kb_indexer.ts                  # 复用：仅通过既有 enqueue 接口驱动，不改内部语义
├── contexts.ts                    # 复用：writeContextFile / copyContextEntryFromPath / createContextDir
└── project_files.ts               # 复用：uploadSpaceFile（空间库分支）

src/main/features/transcript_correction_runs.ts   # 改：纠错 applied 与清理版另存时发事件
src/main/ipc/transcript.ts                          # 改：动作落点附加沉淀触发（旁路覆盖）
src/main/ipc/meeting.ts                             # 改：动作落点附加沉淀触发（旁路覆盖）
src/main/ipc/index.ts                               # 改：新增沉淀结果查询 / 失败项重试 / 目标指定与查询通道
src/main/index.ts                                   # 改：注册沉淀 orchestrator（与既有 task-auto-archive 并列）
src/main/preload.js                                 # 改（最小）：暴露沉淀结果查询与重试的白名单调用
src/main/locales/zh.json, en.json                   # 改：新增文案键
src/renderer/modules/*.js                           # 改：会话内沉淀结果提示（共享控件 + t(...)）
src/renderer/locales/zh.json, en.json               # 改：新增文案键

test/main/features/
├── meeting_stage_events.test.ts      # 新增：事件发出、不可变、订阅与退订、无监听者不抛
├── meeting_artifact_ledger.test.ts   # 新增：幂等判定、跨重启存活、损坏账本降级
├── meeting_kb_precipitate.test.ts    # 新增：四类产物 × 七场景 × 两分支矩阵
├── meeting_archive_target.test.ts    # 新增：目标判定优先级与可解释性、改判不迁移
├── kb_task_auto_archive.test.ts      # 改：补空间库分支 + cancelled 兜底用例
└── ...（既有 meeting_* / kb_* 测试须保持全绿，作为回归证据）
```

**Structure Decision**: 采用单项目结构。新增能力全部落在 `src/main/features/`（宪章 §II 要求业务流程属于 features），通过既有 IPC 通道暴露，渲染层只做展示。**不新建目录层级、不新建构建目标。**

## Complexity Tracking

| 项 | 说明 | 处置 |
|---|---|---|
| **依赖与门禁** | 目标仓库 `/Users/zhanghao/Downloads/国信项目/cogseed+教育/cogseed-internal`（cogseed 1.3.0）依赖已安装（540 包），`packages.ts` **完好**（29,330 字节 / 755 行 / 零 NUL）→ 门禁直接可用 | `npm run typecheck` **零错误**；本次新增 27 个测试 **全绿**。**嵌入模型仍需确认**，否则 SC-001 的"可检索"部分只能标注未验证（quickstart §0.1） |
| **分支策略** | 目标仓库当前在分支 `feat/account-switch-deeplink`，最新提交 `50a66fcf merge: 合入 codex/meeting-minutes（录制权限申请 + 会议纪要工作流 + MeshSeed 集成）`；远端 `old` 指向本机 `cogseed-dev` | 工作区建档前**干净**（0 项改动）。为不改动所有者当前分支状态，改动保留在工作区、**不新建分支、不推送**；是否切分支或提交由所有者决定（宪章要求"通过 MR 合入"，本会话无可用远端） |
| **待办环节当前不可达** | `meeting.actions.save` 通道缺失、`saveActionDraft` 无生产调用方 → 待办草稿**无法被创建** | 按 FR-030 明确标注该环节不可沉淀；**补齐该通道属独立缺陷/需求，不在本计划内实现**。本计划只保证：一旦该通道存在，沉淀自动生效（事件钩子就位） |
| **Agent 与技能不在本仓库** | 运行中的「智能会议Agent」与其技能 `meeting-minutes` / `meeting-task-breakdown` 来自市场，**不在本仓库资源内**（仓库内置的是「会议纪要Agent」+ `meeting-actions`） | 本计划的沉淀**全部在宿主侧**，因此对两种 Agent 形态同样生效；**不对市场内容做任何修改**。验收时须说明所用 Agent 来源 |
| **用户可见反馈形态待定** | FR-003 要求会话内非阻塞提示，而现状归档对渲染层完全不可见 | 优先复用现有提示机制（若存在）；若需改可见控件，先加载 `.agents/skills/cogseed-component-change/SKILL.md` 并按其要求补真实页面集成覆盖 |
| **会议域写入非事务** | 纪要与引用包**共用同一份 JSON**；事件从写入路径内部发出时，须避免在写入失败后误报成功 | 事件仅在写入成功返回后发出；账本记录以"写入结果 ok"为前提 |
| **账本与磁盘可能漂移** | 账本记的是"曾经沉淀过"，用户可能在知识库里手动删除该条目 | 幂等判定以**目标是否存在**为准，账本仅作加速与失败记录；两者不一致时以磁盘为准并记录漂移，不因账本而跳过真实缺失 |

## Gate Failures & Mitigation —— **本仓库不适用**

本计划最初在另一份**损坏的仓库快照**（`~/Downloads/cogseed-internal`，其 `packages.ts` 被截断并被 NUL 填充）
上起草，故曾记录一项使能性修复。**目标仓库已由所有者于 2026-10-14 更正为**
`/Users/zhanghao/Downloads/国信项目/cogseed+教育/cogseed-internal`。该仓库 `packages.ts` **完好**
（29,330 字节 / 755 行 / 零 NUL），**不存在该缺陷**，因此：

- **无需任何使能性修复**；
- `npm run typecheck` 与 `npm run test:js` 迁移后即**直接可用**（已实测：typecheck 零错误、
  本次新增 27 个测试全绿）。

**如实记录**：曾在一份错误基线上执行过一次文件恢复操作；该操作**只发生在错误仓库**，
未触及目标仓库（迁移前目标仓库 `git status` 为 0 项改动）。

**交付纪律（不变）**：交付时仍须逐项对照基线说明“新增通过 / 新增失败 / 未执行”，
且**不得**把“检查通过”表述为“验收通过”（宪章 §V）。

## AI Product Implementation Addendum

### Model, data and tool boundaries

- **本功能不使用模型判断。** 沉淀是确定性管道（事件 → 取数 → 判定目标 → 写入 → 入队索引），故不引入新的模型调用、不新增提示词依赖。
- **不新增工具面。** 不为沉淀新增 agent 工具；MCP 工具面（`cogseed_kb_*` 只读三件套）保持不变 —— 模型仍只能读知识库，写入由宿主在既有环节触发。
- **数据边界**：只读当前用户的会议记录目录与会话产物；只写当前用户的知识库域；沉淀账本落机器私有 `local/`。**禁止**向外部服务发送会议正文（FR-027）。
- **权限最小化**：沉淀不提升任何能力等级；不替用户创建任务；不改变任务创建的任何确认边界。

### Evaluation contract

- **数据集**：四类产物（原始转写 / 纠错转写 / 纪要 / 待办）× 七类场景（首次沉淀、重复沉淀、同内容冲突、目标改判、中途取消、回退后沉淀、无写入路径的环节）× 两个存储分支（个人库 / 空间库）。
- **阈值**（对齐 spec §Success Criteria）：SC-002 覆盖 100%、SC-003 重复触发增量恒为 0、SC-004 失败率 ≤1% 且失败项可 100% 重试成功、SC-005 分 3 次处理的目录不分裂 100%、SC-006 主流程耗时增幅 ≤5% 或完全异步。
- **停止条件**：任一"must-not-happen"（覆盖历史版本 / 静默丢弃同内容不同来源 / 静默迁移既有条目 / 把未确认呈现为已确认 / 沉淀失败拖垮主流程 / 越权写入 / 沉淀已回退或已丢弃的版本 / 假装已沉淀）在验收中出现即停止，回到规格修订。
- **不可由测试证明的部分（须人工验收）**：SC-001 与 SC-008 涉及"用户是否真的无需操作、仅凭提示即能理解"，测试只能证明"可检索"与"提示已发出"，**不能证明用户理解**。本计划不把测试通过等同于验收通过。

### Rollback and change routing

- **回滚**：全部改动在主进程 feature 层与 IPC 层，无数据迁移、无 schema 变更 → 回滚即回退代码。已沉淀进知识库的条目**不回滚**（用户可见、可自行删除）；沉淀账本为新增文件，残留无害且可安全删除。
- **幂等保证**：即使回滚后重新启用，账本 + "目标是否存在"双重判定保证不产生重复条目。
- **变更路由**：若实现过程中出现"需要合并/删除版本"或"需要沉淀平台纪要"的需求，属**范围变化** → 回到规格修订，不在 plan/tasks 内自行扩范围（spec Q1/Q2 已明确排除）。
