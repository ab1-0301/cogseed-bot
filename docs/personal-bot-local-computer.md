# 个人 Bot 本地电脑 · 实施记录

2026 年 11 月 23 日 · 基于 `origin/develop` `9418d4a4` 的分支 `feat/personal-bot-local-computer` · P0 第一纵切

配套设计：产品侧《CogSeed 个人 Bot 本地电脑方案 / PRD / 技术设计 / 实施计划》（评审稿）。本文只记录**本分支实际落地的东西、踩到的约束和剩余缺口**，不重复产品设计。

## 1. 落地范围

| 工作包 | 状态 | 落点 |
| --- | --- | --- |
| A1 · 个人 Bot 会话入口 | 已完成 | `Conversation.personal_bot_agent_id`、`features/personal_bot.ts`、`ipc/personal-bot.ts`、`renderer/modules/personal-bot.js` |
| A2 · 本机派发与授权 | 已完成（首轮路由） | `group_chat/index.ts::send` 的个人 Bot 分支、楼层校正 |
| A3 · 任务与设备投影 | 已完成 | `ipc-service.ts::conversationTaskProjection`、`cogseed.task.conversation`、`personal_bot.binding`、右侧工作台面板（`#chat-side-workbench`） |
| A4 · 浏览器与双产物 | 未做（发版审计 Skill 与校验已在 `develop`） | — |
| A5 · KSTAR 规则复用 | 未做 | — |
| B1 / B2 / C1 | 未做 | — |

## 2. 三个关键结论

**会话归属必须是显式字段，不能靠参与者推断。** `Conversation` 行写入是 spread、读取却走 `_normaliseConversation` 的字段白名单。少写一行的后果不是"某个会话丢字段"，而是**每个索引根在下次整根重写时被清字段**（`commitRoots` 用归一化后的行重写整个 `_index.json`）。因此新字段必须同时进接口、创建字面量和归一化白名单，并用"无关活动触发整根重写后仍在"的用例守住。

**首轮必须满足 `implicitFloor`，否则会落到 Group Chat 执行器。** 用户消息若带 `userRoute`（结构化收件人）或 `forceTo`，`followup-routing` 的首轮分支就不成立，任务变成 `group-chat` 投影任务且没有 runtime session；此后每一轮都被"所有者原则"留在 Group Chat。个人 Bot 因此改为：打开即写入楼层 `active_recipient`，发送时**不附加**结构化路由，让既有 `隐含楼层 → 原生 Runtime` 链路接管首轮，追问自然复用同一个 runtime session。没有新增 enqueue 路径。

**右侧面板必须挂进既有 `chat-side-host`，不能自建侧栏。** 宿主按 `#chat-side-tab-<paneId>` 查找标签元素并自己管显隐与选中，这个形状就是接口契约；仓库里没有共享的「侧栏标签」seam，所以补一个同形状标签并把面板内容全部交给共享件（`uiCard` / `uiStatusPill` / `uiEmptyState` / `uiButton`）。在 `docs/renderer-structural-registry.md` 记为 `COG-PV-029`（Proposed）。

**执行设备只能记录、不能推断。** 任务受理时把机器标识写进 `deviceId`；旧记录没有该字段就报未知，绝不用"今天这台机器"顶替历史任务的执行设备——否则工作台会给出错误归属。

## 3. 已验证

定向用例（均通过）：

- `test/main/features/personal_bot.test.ts` — 归属、并发只建一条、显式新会话、改名与重启后仍回到同一会话、停用后仍可看历史、双 Bot 隔离、删除后不再命中、准入拒绝、整根重写后字段存活、楼层校正、普通会话不受影响。
- `test/renderer/personal-bot-entry.test.ts` — 入口只对自建原生 Bot 显示、渲染为共享 `uiButton` 且不重复、点击只调一次 IPC、新建会话后先刷新侧栏再切换、失败不进会话。
- `test/main/features/cogseed_backend/conversation-task-projection.test.ts` — 单会话过滤与排序、归档排除、只投影 host 校验过的文件回执、设备标识与"未知"、非法 cid 拒绝。
- 回归：`chats.test.ts`(60)、`conversation-copy-merge.test.ts`(15)、`group_chat/bus.test.ts`(85)、`ipc-service.test.ts`(23)、`ipc/cogseed-backend.test.ts`，以及渲染层护栏（`chat-side-host` 27、`chat-side-browser` 24、脚本完整性、共享组件基线、同步面、i18n 切换共 83 例）。

未验证：真实 Electron 里的入口点击、面板展开与产物打开（本会话无法启动桌面应用，也没有做真机走查）；端到端首轮落到 runtime 的链路目前由既有 `followup-routing` 用例与本次定向用例间接背书，尚未在真机跑一次完整任务。面板已注册进 `chat-side-host` 并有纯渲染与宿主契约用例，但**视觉与交互验收仍待补**。

## 4. 剩余缺口（按依赖顺序）

1. **真机验收**：`scripts/restart-cogseed.sh` 起应用后走一遍「进入工作台 → 派一个文件任务 → 看面板状态/设备/产物」，并做桌面与窄宽度检查（面板、标签、键盘焦点）。
2. **A4**：浏览事件与快照接进面板；产物打开前重校验可读性；`publish_outputs` 的逐文件回执从 `readNativeRuntimeSession(uid, task.runtimeSessionId).records[].tool` 读，任务上只有 milestone 回执。
3. **A5**：规则确认与跨会话复用（`kstar/task-closure.ts` + `runtime-asset-context.ts` + `recall/injection-receipt.ts`），Bot 侧只存"资产 ID + 确认版本 + 用途"的引用。
4. **B1/B2/C1**：托盘驻留、例程与漏跑对账、P3394 单次委派。

## 5. 回退

隐藏 `personal-bot.js` 的入口即可停止新入口；面板在非 Bot 会话不会出现标签，宿主本身未改动；`personal_bot_agent_id` 是可选字段，旧客户端读不到该字段时按普通会话处理，存量会话、任务与产物不受影响。A2 的分支只在"会话带归属字段"时生效，普通会话路由逐字未变（`group_chat/bus.test.ts` 85 例全绿）。
