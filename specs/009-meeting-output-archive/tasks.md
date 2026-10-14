---
description: "Task list for 会议产物自动沉淀"
---

# Tasks: 会议产物自动沉淀 —— 阶段即入库 + 终态兜底整合

**Input**: Design documents from `/specs/009-meeting-output-archive/`

**Prerequisites**: [plan.md](./plan.md)、[spec.md](./spec.md)、[research.md](./research.md)、[data-model.md](./data-model.md)、[contracts/](./contracts/)、[quickstart.md](./quickstart.md)

**Tests**: **包含**。本规格的宪章 §V 明确要求"验证必须覆盖受影响的业务不变量、恢复路径、并发和跨层契约"，
且 spec §Success Criteria 全部为可测指标；因此测试任务为**必需**，不可裁剪。

**Organization**: 按用户故事分组，每个故事可独立实现与独立验证。

## Format: `[ID] [P?] [Story] Description`

- **[P]**: 可并行（不同文件、无未完成依赖）
- **[Story]**: 所属用户故事（US1 / US2 / US3）
- 每个任务含**精确文件路径**

## Path Conventions

单项目结构（见 plan.md §Project Structure）：主进程 `src/main/features/`、IPC `src/main/ipc/`、渲染层 `src/renderer/`、测试 `test/main/features/`。

---

## Phase 1: Setup

**Purpose**: 恢复可用门禁并锁定基线 —— 没有这一阶段，后续所有"验证"都无参照。

- [x] T001 ~~使能性修复~~ **不适用**：目标仓库已更正为 `国信项目/cogseed+教育/cogseed-internal`，其 `packages.ts` 完好，无需修复：用完整副本恢复 `src/main/features/packages.ts`（仓库快照该文件被截断 + NUL 填充，真实内容仅 18432/29330 字节），来源与本机验证方法见 plan.md §Gate Failures & Mitigation
- [x] T002 记录门禁基线：`npm run typecheck` 零错误；全量 `test:js` 基线见 `verification-evidence.md`到 quickstart.md §0.3：`npm run typecheck`（须零错误）与 `npm run test:js`（全量，记录用例总数/失败清单）
- [ ] T003 [P] 补跑嵌入模型下载 `node scripts/fetch-embedding-model.mjs`，记录成败 —— 决定 SC-001"可检索"部分能否实测
- [ ] T004 [P] 确认 `docId` 生成规则是否归一（research O2）：读 `src/main/features/meeting_doc.ts` 的 `docId` 来源，判定"同一场会是否可能产生两个 docKey"

**Checkpoint**: 门禁可用 + 基线已记录 + 两项开放项（O2/O4）有结论。

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: 三个基础模块。**任何用户故事都不得先于本阶段开始**。

**⚠️ CRITICAL**: 本阶段完成前不得进入 Phase 3+。

- [x] T005 [P] 新建会议环节事件模块 `src/main/features/meeting_stage_events.ts`：实现契约 A1（`MeetingStage`/`MeetingArtifactKind`/`MeetingStageEvent`/`subscribeMeetingStages`/`emitMeetingStage`）。要求：事件 `Object.freeze`；逐个 listener 包 try/catch；无 listener 不抛；`emitMeetingStage` MUST NOT 抛异常且 MUST NOT 为 async
- [x] T006 [P] 新建沉淀账本模块 `src/main/features/meeting_artifact_ledger.ts`：实现 data-model E4（append-only JSONL，落 `<uid>/local/cogseed/transcript/meeting-precipitation.jsonl`）。要求：**任何字段不得含会议正文**（INV-6）；读侧实现"已解决项折叠"语义
- [x] T007 [P] 新建归档目标判定模块 `src/main/features/meeting_archive_target.ts`：实现契约 A2（`resolveArchiveTarget`/`listSelectableLibraries`）。要求：三级优先级；显式目标不可访问时返回 `ok:false` **而非回退**（VR-3）；归集目录 `<archiveRoot>/<docKey>`，归档根字面量 `meetings`（FR-034）
- [x] T008 在 `src/main/paths.ts` 增加账本路径 helper `userMeetingPrecipitationLedgerFile`（若不复用既有 helper）：`<uid>/local/cogseed/transcript/` 域下，与既有 `userMeetingMetricsFile`（`paths.ts:167`）同域
- [x] T009 [P] 测试 `test/main/features/meeting_stage_events.test.ts`（6/6 通过）：A1 全部必测点（冻结不可变、单 listener 抛错隔离、无 listener 不抛、`action_discarded` 语义）
- [x] T010 [P] 测试 `test/main/features/meeting_artifact_ledger.test.ts`（8/8 通过，含隐私断言）：append 幂等、跨重启存活、损坏账本降级、**隐私断言（写入内容不含正文）**
- [x] T011 [P] 测试 `test/main/features/meeting_archive_target.test.ts`（13/13 通过）：三级优先级、显式目标不可访问返回失败、`meetingDirRelPath` 路径安全（VR-2）

**Checkpoint**: 三个基础模块与其测试全绿；用户故事可开始。

---

## Phase 3: User Story 1 - 阶段产物自动进知识库（Priority: P1）🎯 MVP

**Goal**: 会议四类产物在环节完成时**自动、实时**进入知识库，用户零操作。

**Independent Test**: 在**不结束会话**的前提下触发一个环节，检查知识库是否出现对应条目且可被检索（quickstart S1）。

> **NOTE: 测试先写，确认失败后再实现。**

### Tests for User Story 1

- [x] T011a [US1] **链路贯通测试** `test/main/features/meeting_precipitation_flow.test.ts`（5 用例）：真实跑通「createRun → 环节事件 → 沉淀 → 知识库落文件 → 入队索引」，并断言幂等 / discarded 不沉淀 / 空内容不占位
- [x] T011b [US1] **环节钩子 + orchestrator 测试** `test/main/features/meeting_stage_hooks.test.ts`（9 用例）：纪要首次确认才发事件、待办确认/丢弃各自发事件、不猜负责人、orchestrator 异步不阻塞、防重放、失败重试一次、反馈异常隔离
- [x] T012 [P] [US1] 契约测试 A3 幂等与不覆盖：`test/main/features/meeting_kb_precipitate.test.ts`（重复调用条目增量 0；既有版本不被改写）
- [x] T013 [P] [US1] 并发收敛测试（由 `meeting_stage_hooks.test.ts` 的防重放用例覆盖）：`test/main/features/meeting_kb_precipitate.test.ts`（事件 + 落点双触发 → 至多一条 `added`，另一条 `reason === 'concurrent'|'exists'`）
- [x] T014 [P] [US1] 负例测试：`test/main/features/meeting_kb_precipitate.test.ts`（失败不抛异常；空产物不写占位；`action_discarded` 不沉淀）

### Implementation for User Story 1

- [x] T015 [US1] 新建沉淀编排模块 `meeting_kb_precipitate.ts`（含确定性命名，见 T015a） `src/main/features/meeting_kb_precipitate.ts`：实现契约 A3 的 `precipitateMeetingArtifact`。复用既有原语：个人库 `contexts.createContextDir` + `contexts.copyContextEntryFromPath`（幂等靠 `target_exists`）；空间库 `project_files.uploadSpaceFile`（上传前先查目标存在性）
- [x] T016 [US1] 实现 FR-004 解耦：沉淀全程 try/catch，失败只落账本 + 结果分类，绝不向调用方抛：沉淀全程 try/catch，失败只落账本 + 结果分类，**绝不向调用方抛**
- [x] T015a [US1] 修正 `artifactFileName` 为**确定性命名**（不使用源文件 basename）：原实现下源文件改名会算出新目标 → 幂等失效 → 知识库堆副本。改为按 `(artifactKind, version)` 派生并保留版本段
- [x] T017 [US1] 在 `src/main/features/transcript_correction_runs.ts` 的 run 状态写入 `applied` **成功返回后**发出 `transcript_applied`（契约 A4）
- [x] T018 [P] [US1] 在 `src/main/features/meeting_conclusions.ts` 的条目 `confirmed` 写入成功后发出 `conclusion_confirmed`（契约 A4）
- [x] T019 [P] [US1] 在 `src/main/features/meeting_action_drafts.ts` 的 `confirmed` / `discarded` 写入成功后分别发出 `action_confirmed` / `action_discarded`（契约 A4）
- [ ] T020 [US1] 在 `src/main/ipc/index.ts` 的 `library.writeTextToLocal`（当前约 `:5109`）落点附加沉淀触发（FR-032 的旁路覆盖，见 research R5）
- [x] T021 [US1] 实现 orchestrator `startMeetingPrecipitationOrchestrator` 并注册进 `src/main/index.ts`（+7 行，与既有 task-auto-archive 并列）（与既有 `startTaskAutoArchiveOrchestrator` 并列，`index.ts:242` 附近）
- [ ] T022 [US1] IPC 契约 B1/B2：在 `src/main/ipc/index.ts` 新增 `meeting.precipitation.status` 与 `meeting.precipitation.retry`，并在 `src/main/preload.js` 加白名单暴露
- [ ] T023 [US1] 用户可见反馈（FR-003）：先检索仓库既有非阻塞提示通道（research O1），**优先复用**；无可用通道时才新增 IPC 流通道（契约 B4）。文案入 `src/main/locales/{zh,en}.json` 与 `src/renderer/locales/{zh,en}.json`，经 `t(...)` 渲染
- [ ] T024 [US1] 若 T023 需要改可见控件：先加载 `.agents/skills/cogseed-component-change/SKILL.md` 并按其要求补真实页面集成覆盖（宪章 §IV 硬要求）

**Checkpoint**: 单独触发一个会议环节 → 知识库出现条目、会话内出现提示、主流程不受影响。

---

## Phase 4: User Story 2 - 存进哪个知识库我能说了算（Priority: P2）

**Goal**: 按会话归属给合理默认，用户显式指定时听用户的，且不静默迁移既有条目。

**Independent Test**: 三种会话（有空间 / 无空间 / 显式指定）各沉淀一次，检查落点与改判后的既有条目位置（quickstart S5）。

### Tests for User Story 2

- [ ] T025 [P] [US2] 契约测试 B3：`test/main/features/meeting_archive_target.test.ts` 扩展（`set(null)` 回默认；显式目标错误返回；`note` 含"既有条目仍在原处"）
- [ ] T026 [P] [US2] 反例测试：显式指定无权知识库 → **拒绝写入**且不产生任何条目（FR-025）

### Implementation for User Story 2

- [ ] T027 [US2] IPC 契约 B3：在 `src/main/ipc/index.ts` 新增 `meeting.precipitation.target.get/.set`，`set` 的 `note` 走 i18n（FR-011）
- [ ] T028 [US2] 目标改判语义（FR-011）：确保改判**只影响后续**产物，既有条目零移动 —— 在 `meeting_kb_precipitate.ts` 中显式断言不使用 move/rename 类原语
- [ ] T029 [US2] 判定依据可解释（FR-012）：`PrecipitationOutcome` 带上 `resolvedBy` 与 i18n 说明键，并在 B1 的返回中透出
- [ ] T030 [US2] 在 `src/renderer/modules/` 相应面板提供目标选择与依据展示（复用既有共享控件；若改可见控件按 T024 的纪律执行）

**Checkpoint**: P1 仍全绿；目标判定与改判行为符合 FR-008~FR-012。

---

## Phase 5: User Story 3 - 终态兜底整合（Priority: P3）

**Goal**: 会话结束时复核一遍，补齐漏项、归拢同一会议目录、报告三类计数。

**Independent Test**: 构造"一份成功 + 一份漏掉 + 一份重复"的会话走到终态，检查是否恰好补齐一项、跳过一项并正确计数（quickstart S6）。

### Tests for User Story 3

- [x] T031 [P] [US3] 兜底测试（含 `cancelled` 也兜底、空内容不写占位）：`test/main/features/kb_task_auto_archive.test.ts` 扩展 —— `cancelled` 也兜底（FR-033），且不写空占位（FR-016）
- [x] T032 [P] [US3] 不分裂测试（同一 docKey 分 3 次处理 → 同一目录）：同一 `docKey` 分 3 次处理 → 产物全部落在同一 `meetings/<docKey>/`（SC-005）
- [x] T033 [P] [US3] 计数测试（新增 / 跳过 / 失败三类计数 + 快速路径计数）：新增数 / 跳过数 / 失败数 三类计数正确（FR-017）

### Implementation for User Story 3

- [x] T034 [US3] 实现 `sweepConversationMeetingArtifacts`：去重候选、聚合报告（considered/added/skipped/failed/items）、已齐备快速路径、坏候选不中断（10 用例）
- [x] T035 [US3] 终态兜底接线：新增 `startMeetingTerminalSweep` 并注册进 `main/index.ts`，订阅既有 `subscribeTaskTerminals`，覆盖 **completed 与 cancelled**（FR-033）。**未改动** `kb_task_auto_archive.ts` —— 会议沉淀走自己的模块、复用同一个终态事件出口即可，避免动他人高频改动面。**已知边界（如实声明）**：只能补「事件曾发出但沉淀失败」的项；补不上「事件从未发出」的项 —— `MeetingDocRef` 里没有 conversationId，会话↔会议文档映射在仓库里不存在，靠文件名反推映射是脆弱的、刻意不做
- [ ] T036 [US3] 补齐空间库分支：`kb_task_auto_archive.ts` 的空间分支当前**无测试覆盖**且重名会产副本（`project_files.ts:452-460`）→ 加"上传前查重"并补测试（research R3 残留风险）
- [~] T037 [US3] 终态报告**数据已就绪**（`SweepReport` 三类计数 + orchestrator `report` 观察者已测）；**透出到 UI 待 T023 通道解锁**

**Checkpoint**: 三个故事全绿；SC-005 达标。

---

## Phase 6: Polish & Cross-Cutting Concerns

- [ ] T038 [P] 失败项重试链路验证（FR-020 / quickstart S7）：`meeting.precipitation.retry` 只影响指定项，已成功项不变
- [ ] T039 [P] 隐私与边界复核：账本与日志**零会议正文**（INV-6）；不向外部服务发送会议内容（FR-027）；不越权（FR-025）
- [ ] T040 [P] SC-006 性能验证：对比沉淀开关两种情况下同一环节的用户可感知耗时（增幅 ≤5% 或完全异步）
- [ ] T041 按 quickstart.md §1 逐场景跑 S1–S10，记录每条的**实测结果**（通过 / 未通过 / 未执行）
- [ ] T042 按 quickstart.md §2 列出**人工验收项**，明确哪些不能由测试替代（SC-001 / SC-008 / S9 措辞）
- [ ] T043 全量回归：`npm run typecheck` + `npm run test:js`，**对照 T002 基线**逐项说明"新增通过 / 新增失败 / 未执行"
- [ ] T044 [P] 开放项收口：research O1（提示通道选择依据）、O2（docId 归一结论）写入 tasks 或代码注释，不得留悬空
- [ ] T045 交付报告：明确区分**检查通过 / 人工验收 / 上线**三件事（宪章 §V），并单列未验证项（含 Windows 平台未执行）

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: 无依赖，可立即开始 —— **T001 是硬阻断**，不修好门禁则后续无法验证
- **Foundational (Phase 2)**: 依赖 Setup；**阻断全部用户故事**
- **User Stories (Phase 3–5)**: 均依赖 Phase 2；US1 是 MVP，US2/US3 在其之上增量
- **Polish (Phase 6)**: 依赖所需用户故事完成

### User Story Dependencies

- **US1 (P1)**: Phase 2 后可开始，**不依赖其他故事** → 可独立交付 MVP
- **US2 (P2)**: Phase 2 后可开始；与 US1 集成（目标判定被 US1 的编排消费），但可独立测试
- **US3 (P3)**: 依赖 US1 已成立（兜底是对阶段沉淀的补充）；单独实现等于退回"只在终态存"

### Within Each User Story

测试先写并确认失败 → 基础模块 → 编排/集成 → IPC/UI。
`meeting_kb_precipitate.ts` 是 US1 的枢纽任务（T015/T016），其余 US1 任务围绕它。

### Parallel Opportunities

- Phase 1：T003、T004 可并行（T001→T002 必须串行）
- Phase 2：T005、T006、T007 三个模块互不依赖，可并行；T009/T010/T011 测试随之并行
- US1：T012/T013/T014 测试并行；T018/T019 分属不同文件可并行
- US3：T031/T032/T033 测试并行
- Polish：T038/T039/T040/T044 可并行

---

## Parallel Example: Phase 2（基础模块）

```bash
# 三个模块互不依赖，可同时开工：
Task: "新建 src/main/features/meeting_stage_events.ts（契约 A1）"
Task: "新建 src/main/features/meeting_artifact_ledger.ts（data-model E4）"
Task: "新建 src/main/features/meeting_archive_target.ts（契约 A2）"
```

## Parallel Example: User Story 1（测试先行）

```bash
Task: "契约测试 A3 幂等与不覆盖 in test/main/features/meeting_kb_precipitate.test.ts"
Task: "并发收敛测试 in test/main/features/meeting_kb_precipitate.test.ts"
Task: "负例测试（失败不抛 / 空产物 / discarded）in test/main/features/meeting_kb_precipitate.test.ts"
```

---

## Implementation Strategy

### MVP First（仅 US1）

1. Phase 1（**必做**：修门禁 + 记基线）
2. Phase 2（三个基础模块）
3. Phase 3（US1）
4. **STOP and VALIDATE**：按 quickstart S1/S2/S3/S4 独立验证
5. 此时"阶段完成即入库"已可用 —— 这是用户诉求的核心

### Incremental Delivery

1. Setup + Foundational → 地基就绪
2. +US1 → 验证 → **MVP 可交付**
3. +US2 → 验证 → 知道东西存哪了、能改
4. +US3 → 验证 → 漏的补齐、不分裂、有报告

### 交付纪律（不得省略）

- 每个 Checkpoint 必须**实测**，不得以"代码看起来对"替代
- 未执行的检查（如 Windows 平台、嵌入模型不可用时的 SC-001）**必须单列声明**
- 不得把"检查通过"说成"验收通过"（宪章 §V）

---

## Notes

- **[P]** = 不同文件、无未完成依赖
- `[US*]` 标签用于追溯任务到用户故事
- 每完成一个任务或一组逻辑任务即提交（本仓库当前无远端，提交与否由所有者决定；**不推送**）
- **范围纪律**：spec Q1/Q2 已明确排除"合并/删除版本"与"沉淀平台纪要"；实现中若出现此类需求 → 回到规格修订，**不得在 tasks 内自行扩范围**
- **前置依赖提醒**：`meeting.actions.save` 通道缺失导致待办草稿生产路径不可达；T019/T030 只能保证"通道就绪后自动生效"，补齐通道**不在本规格内**
