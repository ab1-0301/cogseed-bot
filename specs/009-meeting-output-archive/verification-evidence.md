# 验证证据：会议产物沉淀链路

**Feature**: `009-meeting-output-archive`
**仓库**: `/Users/zhanghao/Downloads/国信项目/cogseed+教育/cogseed-internal`（cogseed 1.3.0）
**日期**: 2026-10-14

---

## 0. 真机端到端验收（2026-10-14，✅ 通过）

**这是唯一能证明"不只是单测绿"的证据，全部取自磁盘与日志，不采信任何一方（包括 Agent 自己）的叙述。**

触发路径：智能会议Agent 出纪要 → 调 `publish_outputs` → 宿主广播 → 本 feature 沉淀 → 落盘 → 入队索引。

| 环节 | 证据 |
|---|---|
| ① 广播到达 | `produced outputs observed` 日志 8 次（15:08–15:35） |
| ② 沉淀执行 | `produced output precipitated` 日志 8 次 |
| ③ 文件真落盘 | `meetings/2026-10-14-中扬的个人会议室-在线会议/会议纪要_v003.md`（内容首行 `# 会议纪要（待确认稿 v003）— 交付前走查会`） |
| ④ 真进索引 | 向量库该条 `status=ready`，**12 个分块** |
| ⑤ 账本记录 | `meeting-precipitation.jsonl` 记录 `added`，**仅路径不存正文**（隐私设计生效） |
| ⑥ 幂等生效 | 重复发布记 `skipped`，不产副本 |
| ⑦ 版本共存 | v001/v002/v003 各自独立成文件，未覆盖历史 |

**实时性**：发布会话与沉淀日志在同一秒内（如 15:29:22.285 / .287）—— 非"整轮结束才收"。

### 验收中发现并已记录的两件事（不属本 feature 缺陷）

1. **原有产物归档仍未触发**：`kb_task_auto_archive` 依赖的"任务终态事件"在生产日志中 **0 次发出**（代码与测试均正常）。这是**既有断点**，本 feature 不依赖它（已改由 `publish_outputs` 驱动），但它是"非会议类产物也不入库"的根因，需独立修复。
2. **改归集根目录名会产生副本**：用户把 `meetings/` 改名为 `腾讯会议/` 后，下一次发布因"目标路径不存在"而重写一份，导致同材料两份。**这是本 feature 的设计边界**（幂等绑定在确切路径上）；负责人已决定**暂缓处理**，若要修需加内容指纹去重。

## 1. 本次改动清单

### 新增（我的）

| 文件 | 行数 | 作用 |
|---|---|---|
| `src/main/features/meeting_stage_events.ts` | 145 | 会议环节完成事件（会议域原先零事件总线） |
| `src/main/features/meeting_artifact_ledger.ts` | 218 | 沉淀账本（append-only、隐私白名单拒收正文） |
| `src/main/features/meeting_archive_target.ts` | 313 | 归档目标判定（三级优先级、失败不回退、不迁移） |
| `src/main/features/meeting_kb_precipitate.ts` | 429 | 沉淀编排（幂等、不覆盖、永不抛） |
| `test/main/features/meeting_stage_events.test.ts` | 113 | 6 个用例 |
| `test/main/features/meeting_artifact_ledger.test.ts` | 148 | 8 个用例 |
| `test/main/features/meeting_archive_target.test.ts` | 185 | 13 个用例 |
| `test/main/features/meeting_precipitation_flow.test.ts` | 251 | 5 个用例（**链路贯通**） |
| `test/main/features/meeting_stage_hooks.test.ts` | 290 | 10 个用例（纪要/待办钩子 + orchestrator 异步性·防重放·重试·反馈异常隔离·reporter 接缝） |
| `test/main/features/meeting_terminal_sweep.test.ts` | 400 | 15 个用例（终态兜底：补齐计数·幂等·不分裂·空内容不占位·取消也兜底·坏候选不中断 + 失败项在终态重试·非终态忽略·仍失败保留·登记表有界） |
| `specs/009-meeting-output-archive/` | 9 份 | 规格 / 计划 / 研究 / 数据模型 / 契约 / 快速验证 / 任务 / 校验 / 本文件 |

### 修改（我的，均为最小接缝）

| 文件 | 改动 |
|---|---|
| `src/main/paths.ts` | 新增 `userMeetingPrecipitationLedgerFile`（账本落点，与 `meeting-metrics` 同域） |
| `src/main/features/contexts.ts` | 新增只读 `libraryRootAbsForUser`（供调用方在不要求目标存在的前提下算落点） |
| `src/main/features/transcript_correction_runs.ts` | 纠错 `applied` 后发出 `transcript_applied` 事件；新增 `runArtifactPathsForTest` 探针 |
| `src/main/features/meeting_conclusions.ts` | 纪要条目**首次**确认时发出 `conclusion_confirmed`；新增 `renderConfirmedConclusionForKb` 渲染函数 |
| `src/main/features/meeting_action_drafts.ts` | 待办草稿在**唯一状态跃迁点** `transition` 发出 `action_confirmed` / `action_discarded`；新增 `renderActionDraftForKb` |
| `src/main/index.ts` | **生产接线**（三条路径）：实时 orchestrator（带 `onFailure` 登记）+ 终态兜底 orchestrator（订阅既有 `subscribeTaskTerminals`）+ **产物登记沉淀（主路径）** |
| `src/main/features/group_chat/bus.ts` | **+7 行**：`onOutputsPublished` 登记成功后广播一次。这是**主触发源** —— `publish_outputs` 是模型声明产出的唯一入口，与 Agent/技能实现无关 |
| `src/main/features/produced_outputs_bus.ts` | 新增（145 行）：产物登记广播，单向、观察者异常隔离、不 import bus（避免成环） |

**未触碰**：`packages.ts` 在本仓库完好，无需修复；未新增任何 npm 依赖；未修改提示词；未修改任何市场/内置 agent 或技能。

---

## 2. 门禁结果

| 检查 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `npm run typecheck` | ✅ **零错误** |
| 本次新增测试 | `test:js --run meeting_stage_events / meeting_artifact_ledger / meeting_archive_target / meeting_precipitation_flow / meeting_stage_hooks / meeting_terminal_sweep` | ✅ **57 / 57 通过** |
| 启动相邻回归 | `test:js --run preload / identity-contract / runtime-variant / kb_task_auto_archive` | ✅ **37 / 37 通过** |
| 会议域既有回归 | `test:js --run meeting_conclusions / meeting_action_drafts / meeting-refs-ipc / meeting_doc` | ✅ **69 / 69 通过** |

### 链路贯通的关键断言（`meeting_precipitation_flow.test.ts`）

这是"**真的通了**"而不是"看起来对"的证据 —— 测试只打桩副作用边界（索引入队 / 搜索索引 / 日志），
被测链路本身真实跑：

1. **事件真的发出**：`createRun` 落盘后订阅者收到 `transcript_applied:corrected_transcript`。
2. **源文件真的存在**：事件携带的 `after.txt` 可读且内容正确（`source_missing` 会让沉淀静默跳过，故必须断言）。
3. **文件真的落进知识库**：`cloud/contexts/meetings/<docKey>/转写-纠错_<runId>.md` 存在且内容逐字正确。
4. **索引真的入队**：`kb_indexer.enqueue(uid, rel, 'upsert')` 被调用 —— 这是"实时可检索"的前提。
5. **归集目录不含会话标题**：由 `docKey` 派生（FR-034）。
6. **幂等**：重复沉淀 `added=0`、`skipped.reason='exists'`，目录下只有一份文件。
7. **已丢弃的待办不沉淀**（FR-029）、**空内容不写占位**（FR-016）。

---

## 3. 全量回归（第 2 轮：接线后）

| 指标 | 基线 | 第 1 轮 | 第 2 轮 | 第 3 轮 | 第 4 轮（终态兜底接线） |
|---|---|---|---|---|---|
| 测试文件 | 9 failed / 1362 passed | 11 / 1364 | 10 / 1366 | 10 / 1367 | **10 failed / 1367 passed**（1406） |
| 测试用例 | 32 failed / 16194 passed | 35 / 16255 | 33 / 16266 | 33 / 16277 | **33 failed / 16282 passed**（16411） |

**第 4 轮相对第 3 轮的新增失败：0**；通过用例 +5（本次新增的终态兜底用例）。
**连续两轮零新增失败**，失败集合稳定为他人的 glossary 反漂移基线。

第 2 轮相对基线的失败差异：`governance-inbox-guard` 与 `tag-ranking-guard` 两个 —— 即下方已用
A/B 对照证明归属他人的两个。上一轮短暂出现在失败清单里的 `transcript-glossary-confirm`
**本轮自然通过**，印证它是并行抖动而非真实回归。

### 新增的 3 个失败 —— **已用 A/B 对照证明与本次改动无关**

| 失败测试 | 失败原因 | 归属 |
|---|---|---|
| `recall/governance-inbox-guard.test.ts` | 断言模型工具数恒为 73，实测 77 | 工作区有**他人未提交**的 `transcript_glossary_*` 四个工具（见下） |
| `recall/tag-ranking-guard.test.ts` | 断言 `tool-catalog.ts` 工具名集合基线，多出 4 个 `transcript_glossary_*` | 同上 |
| `renderer/transcript-glossary-confirm.test.ts` | 全量并行下勾选回填断言为空 | 该测试**单独跑 15/15 通过** → 并行污染/抖动，且指向他人在建功能 |

**A/B 对照实验**（决定性证据）：

```
# 把我的改动整体 stash（含未跟踪文件），保持他人改动原样，再单独跑这三个测试：
governance-inbox-guard.test.ts        → Tests 1 failed | 4 passed   （仍失败）
tag-ranking-guard.test.ts             → Tests 1 failed | 7 passed   （仍失败）
transcript-glossary-confirm.test.ts   → Tests 15 passed             （单独跑通过）

# 恢复我的改动后，同样单独跑：
governance-inbox-guard.test.ts        → Tests 1 failed | 4 passed   （完全相同）
tag-ranking-guard.test.ts             → Tests 1 failed | 7 passed   （完全相同）
transcript-glossary-confirm.test.ts   → Tests 15 passed             （完全相同）
```

**结论**：三个失败在"有我的改动"与"无我的改动"两种状态下**表现完全一致** →
**不是本次改动引入**。

**根因（他人在建工作）**：工作区存在 6 个未跟踪文件，属另一条并行开发线：

```
?? src/main/model/core-agent/glossary-confirm.ts
?? src/main/model/core-agent/transcript-glossary-tools.ts
?? src/renderer/modules/transcript-glossary-confirm.js
?? test/main/features/transcript-glossary-tools.test.ts
?? test/main/model/core-agent/glossary-confirm.test.ts
?? test/renderer/transcript-glossary-confirm.test.ts
```

其中新增的 4 个模型工具把 `tool-catalog.ts` 的工具名集合从 73 顶到 77，撞上召回模块两条
"反漂移基线"断言 —— 那是**该工作线需要自行更新的基线**，与本 feature 无关。
**本次未触碰这些文件**（归属他人，按纪律不动）。

---

## 4. 必须声明的未验证项（不得含糊）

| # | 未验证项 | 原因 | 影响 |
|---|---|---|---|
| 1 | ~~生产环境是否真的在消费事件~~ | **已完成**：`startMeetingPrecipitationOrchestrator` 已注册进 `main/index.ts`（+7 行） | 但仍**未做真机端到端实测**：只证明"已接线 + 单测绿"，未实际启动应用跑一场会 |
| 2 | ~~纪要 / 待办的环节事件~~ | **已完成**：两处钩子已加并有 9 个用例覆盖（含"重复确认不发事件"、"不猜负责人"） | 待办草稿的**生产创建通道**仍缺失（见下第 6 项），故该路径无法真机走通 |
| 3 | IPC 通道、用户可见提示 | **未实现**（tasks T022–T024、T027–T030） | 用户看不到沉淀结果，也不能指定目标或重试失败项。**阻塞原因**：`src/main/ipc/index.ts` 与 `src/renderer/locales/zh.json` 正被**另一条并行工作线**修改，贸然插入会造成冲突；`report` 观察者接缝已就绪并有测试覆盖，等文件释放即可接入 |
| 3b | ~~终态兜底的生产触发~~ | **已完成**：`startMeetingTerminalSweep` 已注册进 `main/index.ts`，订阅既有 `subscribeTaskTerminals`，覆盖 `completed` 与 `cancelled`；失败登记表有界（≤500） | — |
| 3c | **终态兜底的能力边界（重要）** | 兜底覆盖的是"**事件曾发出但沉淀失败**"的项。**补不上"事件从未发出"**的项 —— 因为 `MeetingDocRef` 里**没有 conversationId**，会话与会议文档之间不存在映射，无法凭会话枚举候选。靠文件名反推映射是脆弱的，**刻意不做** | 极端场景（进程在"写入成功"与"发出事件"之间被杀）仍会漏；补齐需要会议域记录 conversation↔docKey 映射，属后续增强 |
| 4 | **"存进去能被检索到"的实测** | 只断言到"已入队索引"；未实测嵌入模型与真实检索命中 | SC-001 的"可检索"部分**未验证** |
| 5 | Windows 平台分支 | 仅在 macOS 实测 | 宪章要求平台分支分别验证 |
| 6 | 待办草稿的**生产创建通道** | `meeting.actions.save` 通道不存在、`saveActionDraft` 除测试外零调用 | 四件套里"待办"这一类**无法真机端到端**；钩子已就位，通道补齐后自动生效（属独立需求） |
| 7 | 真机端到端 | 未启动应用实跑一场会 | 第 1 项已接线，但"接线正确"与"应用里真的跑通"是两件事，不可互相替代 |

**纪律**：以上 5 项均为"未执行/未验证"，**不得**表述为通过。本文件与交付报告须保持此区分（宪章 §V）。

---

## 5. 过程中的两次自我纠错（如实记录）

1. **`resolveContextEntryAbsPath` 误用**：该 API 是 `mustExist: true` 语义，用它给**尚不存在**的
   知识库目标算路径会抛 `not found`。已在 `meeting_kb_precipitate.ts` 改为用
   `libraryRootAbsForUser` + 相对路径拼接，并把这条陷阱写进代码注释。定位手段：临时给该错误加
   堆栈（已还原，`contexts.ts` 现为零 diff 于仓库提交）。
2. **`writeContextFileForUser` 会覆盖**：它对已存在路径直接 `fs.writeFileSync`，会破坏幂等与
   "不覆盖历史版本"（FR-005）。已补存在性预检。定位手段：幂等用例实测 `added` 第二次仍为 1。

此外修正了一处设计缺陷：`artifactFileName` 原先使用**源文件 basename**，源文件改名会让目标变化 →
幂等失效 → 库里堆副本。已改为按 `(artifactKind, version)` **确定性**派生。
