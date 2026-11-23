# 个人 Bot 本地电脑 · 实施记录

2026 年 11 月 23 日 · 基于 `origin/develop` `9418d4a4` 的分支 `feat/personal-bot-local-computer` · P0 第一纵切

配套设计：产品侧《CogSeed 个人 Bot 本地电脑方案 / PRD / 技术设计 / 实施计划》（评审稿）。本文只记录**本分支实际落地的东西、踩到的约束和剩余缺口**，不重复产品设计。

## 1. 落地范围

| 工作包 | 状态 | 落点 |
| --- | --- | --- |
| A1 · 个人 Bot 会话入口 | 已完成 | `Conversation.personal_bot_agent_id`、`features/personal_bot.ts`、`ipc/personal-bot.ts`、`renderer/modules/personal-bot.js` |
| A2 · 本机派发与授权 | 已完成（首轮路由） | `group_chat/index.ts::send` 的个人 Bot 分支、楼层校正 |
| A3 · 任务与设备投影 | 已完成（含停止/重试/恢复入口） | `ipc-service.ts::conversationTaskProjection`、`cogseed.task.conversation`、`personal_bot.binding`、右侧工作台面板（`#chat-side-workbench`） |
| A4 · 浏览器与双产物 | 证据投影与面板展示已完成；真机网页任务未跑 | `ipc-service.ts::taskEvidenceProjection`、`cogseed.task.evidence`、面板证据区；发版审计 Skill 与确定性校验本来就在 `develop` |
| A5 · KSTAR 规则复用 | 已完成（确认入口在工作台证据区） | `features/personal_bot_rules.ts`、`runtime-asset-context.ts` 装配钩子、`personal_bot.{list,confirm,revoke}_rule` |
| B2 · 例程派发记录与配置 | 核心、调度接线、唤醒核对、读/核对/补跑 IPC、按 Bot 的例程投影与工作台展示已做；补跑按钮未做 | `features/personal_bot_routine_runs.ts`、`AutoTask.personal_bot` 可选配置段 |
| B1 · 托盘驻留 | 能力投影、IPC 与工作台展示已做；例程页展示未做 | `background_run.ts::describeBackgroundCapability`、`personal_bot.background`；偏好本身复用既有 `prefs.getCloseToTray` |
| C1 · P3394 委派 | 绑定/去重/载荷护栏/发送接线、IPC 与工作台状态展示已做；确认页未做 | `features/personal_bot_delegation.ts`、`personal_bot.{delegation_payload,bind_delegation,delegation_receipt}` |

## 2. 关键结论

**会话归属必须是显式字段，不能靠参与者推断。** `Conversation` 行写入是 spread、读取却走 `_normaliseConversation` 的字段白名单。少写一行的后果不是"某个会话丢字段"，而是**每个索引根在下次整根重写时被清字段**（`commitRoots` 用归一化后的行重写整个 `_index.json`）。因此新字段必须同时进接口、创建字面量和归一化白名单，并用"无关活动触发整根重写后仍在"的用例守住。

**首轮必须满足 `implicitFloor`，否则会落到 Group Chat 执行器。** 用户消息若带 `userRoute`（结构化收件人）或 `forceTo`，`followup-routing` 的首轮分支就不成立，任务变成 `group-chat` 投影任务且没有 runtime session；此后每一轮都被"所有者原则"留在 Group Chat。个人 Bot 因此改为：打开即写入楼层 `active_recipient`，发送时**不附加**结构化路由，让既有 `隐含楼层 → 原生 Runtime` 链路接管首轮，追问自然复用同一个 runtime session。没有新增 enqueue 路径。

**右侧面板必须挂进既有 `chat-side-host`，不能自建侧栏。** 宿主按 `#chat-side-tab-<paneId>` 查找标签元素并自己管显隐与选中，这个形状就是接口契约；仓库里没有共享的「侧栏标签」seam，所以补一个同形状标签并把面板内容全部交给共享件（`uiCard` / `uiStatusPill` / `uiEmptyState` / `uiButton`）。在 `docs/renderer-structural-registry.md` 记为 `COG-PV-029`（Proposed）。

**执行证据不在任务记录上。** 浏览器动作与 `publish_outputs` 的逐文件回执只存在于该任务 runtime session 的工具调用记录里，任务行上只有 host 校验过的 milestone 回执。所以证据必须按 taskId 懒读（新通道），列表调用不去读每个任务的 session；session 已删则报"不可读"，而不是"没有证据"。公开页面还要再过一次 `publicUrl` 闸门，本机地址不进证据。

**规则只存引用，不存正文。** 正文与版本留在既有 Recall 资产记录里；Bot 侧只存 `{assetId, assetVersion, purpose, sourceTaskId}`。确认时用既有派发装配路径复核"当前能不能注入、当前是哪一版"，两者不一致就拒绝——既不能把用户没看过的版本记成已确认，也不能把不可注入的资产记成已确认。装配时按"撤销 → 版本是否仍等于确认版本 → Recall 是否仍允许注入"三级过滤，任一条不过就只丢那一条；没有实际注入就不会有"规则已复用"。

**执行设备只能记录、不能推断。** 任务受理时把机器标识写进 `deviceId`；旧记录没有该字段就报未知，绝不用"今天这台机器"顶替历史任务的执行设备——否则工作台会给出错误归属。

## 3. 已验证

定向用例（均通过）：

- `test/main/features/personal_bot.test.ts` — 归属、并发只建一条、显式新会话、改名与重启后仍回到同一会话、停用后仍可看历史、双 Bot 隔离、删除后不再命中、准入拒绝、整根重写后字段存活、楼层校正、普通会话不受影响。
- `test/renderer/personal-bot-entry.test.ts` — 入口只对自建原生 Bot 显示、渲染为共享 `uiButton` 且不重复、点击只调一次 IPC、新建会话后先刷新侧栏再切换、失败不进会话。
- `test/main/features/cogseed_backend/conversation-task-projection.test.ts` — 单会话过滤与排序、归档排除、只投影 host 校验过的文件回执、设备标识与"未知"、非法 cid 拒绝。
- `test/main/features/personal_bot_rules.test.ts` — 只记录用户确认的版本、拒绝版本漂移与不可注入资产、同一 (任务, 资产) 只有一条引用、上限拒绝而不是静默淘汰、撤销留墓碑且不再注入、装配只保留仍匹配的引用并给出丢弃原因。
- `test/main/features/cogseed_backend/personal-bot-rule-injection.test.ts` — 已确认规则只注入 Bot 会话（同 Agent 的普通会话不注入）、撤销后停止注入、资产升版后停止注入。
- `test/main/features/cogseed_backend/task-evidence.test.ts` — 只记录真正打开过的公开页面（localhost / file:// 被排除）、快照与截图分开且校验文件是否还在、逐文件发布回执按实际状态读出（失败不被说成已交付）、session 不可读报不可读、非法 taskId 拒绝。
- 面板证据渲染 3 例：页面/快照/发布结果分区、加载/失败/不可读/真空四态区分、每个任务都有证据开关。
- 面板规则区 4 例：生效规则展示适用范围/版本/来源并可撤销、已撤销保留但不给撤销按钮、空列表与读失败区分、规则区排在任务之后。
- 回归：`chats.test.ts`(60)、`conversation-copy-merge.test.ts`(15)、`group_chat/bus.test.ts`(85)、`group_chat/bus-integration.test.ts`(230)、`cogseed-interactive-followup`(4)、`lifecycle`、`task-run-convergence`、`ipc-service.test.ts`(23)、`ipc/cogseed-backend.test.ts`(5)，以及渲染层护栏（`chat-side-host` 27、`chat-side-browser` 24、脚本完整性、共享组件基线、同步面、i18n 切换共 83 例）。

本轮末汇总：个人 Bot 相关 7 个测试文件（含 `personal_bot`(22)、`personal_bot_rules`(9)、`personal_bot_routine_runs`(12)、`personal_bot_delegation`(9)、`task-evidence`(6)、`conversation-task-projection`(4)、面板渲染(20)）与 `auto_tasks`(72)、`background_run`(46)、IPC(5) 一起跑全绿；`personal_bot.test.ts` 曾因"同一毫秒内 `updated_at` 相等"偶发，已改为固定 Date 时钟，连续 3 次重跑稳定。

未验证：真实 Electron 里的入口点击、面板展开与产物打开（本会话无法启动桌面应用，也没有做真机走查）；端到端首轮落到 runtime 的链路目前由既有 `followup-routing` 用例与本次定向用例间接背书，尚未在真机跑一次完整任务。面板已注册进 `chat-side-host` 并有纯渲染与宿主契约用例，但**视觉与交互验收仍待补**。

**规则确认要用户看得见版本。** 确认入口不做"填资产 ID"，而是放在工作台的证据区：`cogseed.task.evidence` 现在同时给出这次任务**实际带入**的资产与版本（来自注入回执，只取 `injected` 且按 asset+version 去重）。用户对"自己这一跑用过的版本"点「用于此 Bot 的同类任务」，主进程再用 Recall 复核一次才写入引用。

**委派是一笔只能收一次的账。** 绑定（父任务 → 对端 → 协议任务号 → 幂等键）先落盘再发出；同一个终态事件重复回传只应用一次；终态不可被后到的不同结果覆盖；超时/断线停在待核对并沿用原协议任务号查询，而不是新开一个。载荷另有护栏：本机路径、`file://` 与私有资产引用一律拒发，且只记录被拒字段名、不记录值。

**"关窗口还能不能跑"要如实回答。** 只有"平台支持 + 托盘真的起来了 + 用户开着最小化到托盘"三者同时成立才敢说会继续调度；托盘创建失败（图标缺失、原生创建抛错）时 `startBackgroundRun` 会退回 noop，能力投影据此回答 `tray_unavailable`，而不是照着偏好撒谎。

**例程去重靠"先落盘再派发"。** 同一触发点（`routineId + plannedAtUtc`）只允许占位一次；占位失败就不派发，宁可这次不跑也不跑两次。重启后只核对 `reserved` / `dispatched` 记录：查到原任务补 `taskId`，确认没发出就关闭该触发点，确认不了就停在 `awaiting_reconciliation`——只能查，不能重发。人工试跑用不同 source，不消耗下一个计划触发点。

## 4. 剩余缺口

见第 7 节「交付摘要」末尾的未完成清单。一句话：C1 的入站终态接线与真实对端联调、Windows 走查、旧触发点合并展示。

## 5. FR 对照

以 PRD 的功能编号逐条对照本分支的实际情况。"代码齐"指主进程契约 + 定向用例；"界面齐"指工作台里点得到；两者都不等于真机验收。

| 编号 | 优先级 | 代码 | 界面 | 真机 | 说明 |
| --- | --- | --- | --- | --- | --- |
| FR-01 打开个人 Bot / 继续最近会话 / 显式新建 | P0 | ✅ | ✅ | ❌ | 打开不产生模型请求；并发打开只建一条 |
| FR-02 选择工作区 / 附件隔离 | P0 | ✅ 复用既有 | ✅ 复用既有 | ❌ | 目录校验与按 cid 的受管工作区沿用 `conv_workspace` |
| FR-03 聊天与工作台显示同一任务 | P0 | ✅ | ✅ | ❌ | 任务 ID、状态、产物来自同一份记录 |
| FR-04 按需隔离浏览器与快照 | P0 | ✅ | ✅ | ❌ | 页面/截图/发布回执按任务懒读；文件任务不起浏览器（由 Runtime 决定） |
| FR-05 确认、拒绝、停止 | P0 | ✅ | ✅ | ❌ | 动作集由任务记录给出；停止不写乐观终态 |
| FR-06 重启后恢复或核对 | P0 | ✅ 复用既有 | ✅ 状态可见 | ❌ | 恢复走既有 boot recovery；待核对不重放 |
| FR-07 双产物逐项核对 | P0 | ✅ Skill 既有 | 产物列表 ✅ | ❌ | 一致性校验是发版审计 Skill 的确定性实现 |
| FR-08 规则确认与跨会话复用 | P0 | ✅ | ✅ | ❌ | 确认入口在证据区；版本来自注入回执 |
| FR-09 设备与能力可见 | P0 | ✅ | ✅ | ❌ | 设备只在记录里存在时才显示；能力来自能力投影 |
| FR-10 例程与试跑 | P1 | ✅ | 例程列表 ✅ / 试跑走既有入口 | ❌ | 新建默认暂停由既有自动任务弹窗负责 |
| FR-11 P3394 单次委派 | P1 | ✅ | ✅ | 部分（macOS） | 确认区已接真实注册表；一次真实委派被正确置为 `awaiting_reconciliation`。对端成功回执/取消仍需可用对端联调 |
| FR-12 后台驻留或彻底退出 | P1 | ✅ | ✅ | ❌ | 能力三项同时成立才承诺继续调度 |
| FR-13 漏跑记录与补跑 | P1 | ✅ | ✅ | ✅（macOS） | 补跑受同一账本约束，重复点被拒；真机验证过一次补跑落账；设备/时区变更显示为"已暂停" |

## 6. 真机验收记录（2026-11-24）

用 `Electron --remote-debugging-port` 直接驱动真实渲染层走查（真实视图切换、真实详情页、真实输入框与发送按钮、真实 IPC 通道），18 项全部通过，并在过程中修掉 4 个只有真跑才会暴露的问题。

| # | 走查项 | 结果 |
| --- | --- | --- |
| 1 | 详情页出现「进入个人工作台」入口，排在「使用」之前 | 通过 |
| 2 | 点击入口 → 进入 Bot 会话（`view=conversation`） | 通过 |
| 3 | 右侧出现工作台标签并展开 | 通过 |
| 4 | 面板渲染任务 / 已确认的规则 / 例程 / 后台能力四段 | 通过 |
| 5 | 主进程确认会话归属（`personal_bot.binding`） | 通过 |
| 6 | 任务投影可读（空闲时为 0 条） | 通过 |
| 7 | 后台能力回答「关窗口后仍会继续调度」 | 通过 |
| 8 | 规则与例程初始为空 | 通过 |
| 9 | 普通会话不出现工作台标签 | 通过 |
| 10 | 重新打开仍是同一条会话（不新建） | 通过 |
| 11 | 真实输入框发任务 → 首轮落到**原生 Runtime**（`executionKind=cogseed-native`、设备为本机、`waiting_user`），模型实际调用 4 次工具 | 通过 |
| 12 | 任务卡出现停止/证据按钮；停止后 `waiting_user → cancelled` 且面板自动刷新 | 通过 |
| 13 | 通过真实 IPC 建个人 Bot 例程（周报 / Asia/Shanghai / 漏跑补一次）→ 例程区显示标题、启用、时区、策略、「还没运行过」，派发记录可读 | 通过 |
| 14 | 「页面观察员」Bot 跑真实网页任务 → 证据区显示公开页面 `https://example.com/`、页面文本快照、截图 `example_com.png`（文件真实存在、可点开） | 通过 |
| 15 | 同一任务的发布结果如实显示 `not_written`（截图是观察证据，不是交付物） | 通过 |
| 16 | 确认规则 `aa-d386… v2`（「代码注释惯例」）→ 规则区显示「生效中 / 版本 2 / 来源任务 / 撤销」 | 通过 |
| 17 | 该 Bot **新开一条会话**发任务 → 完成，`task.evidence.assets` 正是本次注入的 `aa-d386… v2`（channel=runtime） | 通过 |
| 18 | 例程行的「补跑最近一次」只在启用且策略非跳过时出现；候选时间点为上一个计划周一 09:00（本地） | 通过 |
| 19 | 点击补跑（确认后）→ 派发一次，账本记 `manual_replay / dispatched`，同一时间点不会再提供 | 通过 |
| 20 | 委派区：选对端（真实注册表 4 个：CogSeed / WorkBuddy / Codex / Hermes）、写公开输入、发送 | 通过 |
| 21 | 真实委派一次 → 绑定先落盘（`protocolTaskId=tsk-msg-…`）；发送未确认时状态为 `awaiting_reconciliation`，既不说已交付也不丢记录 | 通过 |
| 22 | 两个 Bot 各自打开 → 最新会话不同、会话历史无交集、规则无交集、各看各的任务 | 通过 |

第 16–17 条合起来就是 FR-08 的完整串：用户确认的版本 → 新会话真的注入了同一版本。撤销后不再注入由 `personal-bot-rule-injection.test.ts` 覆盖，未在真机重跑。

第 14 条的网页任务本身以 `failed` 结束（`runtime_current_receipt_authorization_required`，4 次工具调用均已成功）。这是 Runtime 侧的授权要求、与本分支无关，记录在此以免被误读成「任务完成」。

真跑修掉的问题：

1. **首轮被 enqueue 拒绝**：`stable dispatch turn ids do not cover every executable recipient`。个人 Bot 会话不生成结构化路由，而稳定派发 turn id 只覆盖路由/成员/点名收件人，漏了楼层里的 Bot。不修这条首轮根本发不出去。
2. **管理专用 Agent 被当成 Bot**：`management_only` 的 Agent 有独立管理界面。渲染层与主进程两侧排除，新错误码 `agent_management_only`。
3. **工作台不随任务变化刷新**：任务在面板打开后才创建/变更时一直显示「还没有任务」。改为订阅既有 `conversations:updated` 推送并按会话防抖刷新。
4. **例程配置没有入口**：`autoTasks.create` 的入参白名单没有 `personal_bot`，任何客户端都建不出 Bot 例程。已补齐创建与更新透传。

## 7. 交付摘要

**分支**：`feat/personal-bot-local-computer`，从 `origin/develop` `9418d4a4` 拉出，35 个本地提交、40 个文件、约 +6600 行。

**已实现**（主进程契约 + IPC + 工作台界面）：

- A1 会话归属与入口（`personal_bot_agent_id`、`personal_bot.*`、智能体详情页入口）
- A2 首轮走既有「隐含楼层 → 原生 Runtime」链路，不新增 enqueue 路径；个人 Bot 会话的收件人由绑定决定
- A3 会话任务投影（设备 + 里程碑产物）、任务动作（停止/重试/恢复）
- A4 按任务懒读执行证据（公开页面、快照、截图存在性、逐文件发布状态）
- A5 规则引用（只存资产 ID + 确认版本 + 用途），确认入口在证据区，装配经 Recall 复核
- B1 后台驻留能力投影（平台 + 托盘 + 偏好三者同时成立才承诺）
- B2 例程：`(routineId, plannedAtUtc)` 派发记录、到点/唤醒闸门、重启核对、一次补跑、设备/时区暂停显示
- C1 委派：先绑定后发送、终态去重、载荷护栏、发送失败分「确定未发」与「待核对」、反查入口与确认区

**验证**：`tsc --noEmit` 与 `eslint` 干净；本轮最终回归 **460 例全绿**（个人 Bot 123 + 共享区 200 + bus/渲染护栏 137）；真机验收 **22 项**，覆盖入口、派发、停止、证据、规则复用、例程、补跑、委派与双 Bot 隔离。

**未完成**（都需要本机之外的条件）：

1. C1 入站终态接线：`applyDelegationReceiptByProtocol` 已就绪，尚未挂到共享入站管道（该管道为全部 P3394 服务，需真机联调后再接）。
2. C1 成功回执、超时、取消：需要可用的 P3394 对端。
3. Windows 走查：仅在 macOS 验过。
4. 旧触发点合并成次数的展示。

## 8. 待真机确认清单

以下每条都已有代码与定向用例，但**没有一条真实运行记录**。真机走查时按序执行，失败就记下实际现象、影响范围与下次验证点。

1. **入口与会话**：智能体详情页出现「进入个人工作台」→ 点一次进入最近会话；再点一次仍是同一条；点「新会话」得到另一条；改名后仍回到原会话。
2. **首轮派发**：在 Bot 会话里发一句任务 → 右侧出现任务卡且状态从运行中走到完成 → 点「使用智能体」起一条普通会话做对照，确认两者任务归属不同。
3. **隔离**：两个 Bot 各派一个文件任务，确认 A 的产物在 B 的工作台里查不到；未授权目录的会话派发应结束于授权反馈。
4. **证据**：一个公开网页任务（`browser_open`）→ 证据区出现页面 URL；截图存在/删除后分别显示可打开与「文件已不存在」；双产物任务里 JSON 与 Markdown 两行状态可核对。
5. **停止与恢复**：运行中点停止 → 显示取消中 → 收到执行端确认后转终态；杀进程重开后任务按检查点显示可恢复，且不会重放已生效的外部动作。
6. **规则复用**：第一条任务完成后在证据区点「用于此 Bot 的同类任务」→ 规则区出现该规则（版本 = 本次运行版本）→ 新会话派同类任务，确认注入回执里有该资产；撤销后再派一次，确认不再注入。
7. **例程**：建一条个人 Bot 例程（绑定当前设备时区）→ 到点前手动试跑（不改变下次计划）→ 到点派发一次 → 把同一触发点在账本里占位后确认不会二次派发；`personal_bot.background` 在关托盘偏好时回答 `tray_off`。
8. **睡眠与退出**：合盖跨过一个触发点 → 唤醒后该点记为错过、周期任务沿原计划继续；彻底退出期间不派发；重开应用核对账本无重复。
9. **平台**：macOS 与 Windows 各走一遍 1–4；Windows 额外确认托盘提示与「显示窗口」。

未做界面接线的部分（B1 例程页能力展示、B2 漏跑/补跑入口、C1 确认页）见第 4 节；这些没有 UI 时可以用对应 IPC 直接走查，但产品验收仍以界面为准。

## 9. 回退

隐藏 `personal-bot.js` 的入口即可停止新入口；面板在非 Bot 会话不会出现标签，宿主本身未改动；`personal_bot_agent_id` 是可选字段，旧客户端读不到该字段时按普通会话处理，存量会话、任务与产物不受影响。A2 的分支只在"会话带归属字段"时生效，普通会话路由逐字未变（`group_chat/bus.test.ts` 85 例全绿）。
