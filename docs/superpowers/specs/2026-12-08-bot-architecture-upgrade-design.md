# CogSeed BOT 总体详细架构设计

**目标**　以原版 BOT 为产品和数据基准，在升级分支实现并验收完整的新架构。交付范围包括原版导航与工作台、会话及空间、Runtime、KSTAR、P3394、通用插件、连接器、技能与知识库、例程、审批、产物和存量账户数据。每项设计必须能定位到用户入口、业务判定、写入所有者、失败后动作和验收记录。

**复核基准**　2026-12-08，升级分支 `codex/bot-architecture-upgrade` 的 `90e5ca59`。文中的目标接口、表名、账户迁移协调器和新 P3394 入站部署均为待实施设计。现版、本地整改和升级分支的实测范围分别列在下文。

## 1. 基线、实施状态与约束

| 版本 | 用途 | 可核实的状态 |
| --- | --- | --- |
| 原版 `ea25dce9` | 功能、业务权限、交互和数据基准 | 原版 Renderer、群聊调度、Runtime、KSTAR、P3394 和用户数据读写入口均以该提交的源码为准。每个 P3394 通道的真实启用情况和外部可用性单独核对。 |
| GitHub 现版 `b4e68427` | React 19、TypeScript、Vite、共享 Zod 契约、esbuild、Utility Process、SQLite 的技术参考 | 参考 `src/renderer-next/`、`src/main/ipc/router.ts`、`src/main/runtime/kernel-host.ts` 和 `src/main/infra/legacy-*.ts`。数据导入、任务、复盘和协议行为需要与原版逐项对照。 |
| 本地整改 `04cac15` | 导航和通用插件参考 | 复用旧导航分组、包生命周期、原生审批、OAuth 代次和旧确认面板案例。参考该提交的 `src/main/domains/plugin-runtime.ts` 和 EduSeed 插件测试。该提交已有的 macOS 隔离验收需在升级宿主上按同样入口重做。 |
| 升级 `2578a5c9` | 已实施共享契约 | `personal_bot.thread_page` 接入共享请求和结果 schema，沿用原版 JSONL 读取。上轮定向回归 25 项通过。 |
| 升级 `995f0cb0` | 已实施 Runtime 接收侧传输 | 原 worker 入口能接 JSONL 或单个 MessagePort。上轮定向回归 6 项通过，覆盖真实 Electron Utility Process 的合成请求。产品宿主、真实工具回调和跨重启恢复仍走原链路。 |

升级在原版工作树推进。2026-12-08 用户批准本地 React 19/Vite 候选及其依赖，[仓库约束](../../../AGENTS.md) 已记录该范围。生产入口使用经典 Renderer 和 JS preload，Runtime 生产传输使用 JSONL，SQLite 用于 KB 向量存储。Main 遵守不监听 HTTP 的边界。下表列出生产启用的条件。

| 完整终态的变化 | 当前边界内可交付 | 启用所需决策和证据 |
| --- | --- | --- |
| React 19/Vite 生产 Renderer | 本地候选已获授权。沿用经典入口作对照，候选接真实 IPC、共享契约与适用的共享 UI。 | 审核生产入口和构建切换。用打包实际入口核对资源加载、插件隔离、所有原路由和跨平台构建。 |
| esbuild 打包 Main，preload 可由 TS 源构建 | 保持现有 `src/main/preload.js`、启动链和动态 `#core-agent` | 桌面负责人确认构建与 preload 源规则。打包输出必须是 BrowserWindow 可直接加载的 JS，核验依赖外置、原生模块、worker 入口、SDK 补丁顺序及 signed build。 |
| Utility Process + MessagePort 作为宿主默认 | 现有 JSONL 生产链和双传输 worker 入口 | Runtime 负责人确认扩展 JSONL-only 边界。同一真实宿主、工具、取消、等待和崩溃夹具在两种传输上对照。 |
| SQLite 承载业务元数据 | 文件存储适配边界、独立目标演练、逐对象映射和对照报告 | 存储与同步负责人确认替换 SQLite-only-KB 规则、桌面依赖和同步格式。跨设备数据对账、切换后写入、逆向转换和 ABI 均须验证。 |
| P3394 入站从旧 Main 监听迁出 | 保留进程内业务入口、注册表、状态和待回执记录，盘点旧部署 | 网络协议和桌面负责人共同确认独立网关的安装、身份、实际通道及可恢复传输。Main 作为客户端连接实际服务，仍遵守不监听的边界。 |

## 2. 进程、模块和信任边界

```mermaid
flowchart LR
    R["Renderer · 首页／BOT／连接与技能"] --> P["JS preload · invoke / stream"]
    P --> I["Main IPC · 来源／请求／响应校验"]
    I --> A["业务入口 · 会话／BOT／审批／插件等"]
    A --> B["group_chat.send → bus.enqueue"]
    B --> C["任务与 Runtime 控制器"]
    C --> W["隔离 worker · JSONL；目标 MessagePort"]
    W --> H["Main 宿主工具路由"]
    C --> K["KSTAR 终态、审阅和形成"]
    A --> D["P3394 业务桥、绑定与回执"]
    D <-->|"Main 发起连接"| G["目标独立协议网关"]
    G <--> E["远端 Peer"]
    A --> S["各域唯一写入入口 · Cloud / Local"]
    C --> S
    K --> S
    D --> S
```

| 职责 | 当前代码入口 | 目标责任 |
| --- | --- | --- |
| 应用生命周期 | [index.ts](../../../src/main/index.ts)、[boot_init.ts](../../../src/main/util/boot_init.ts)、[users.ts](../../../src/main/features/users.ts) | 单实例锁先于业务副作用。注册窗口、协议、IPC 和启动工作。关键恢复阶段读取现有等待、结果及端点状态后再开放对应动作。当前账户变更递增代次，停止旧账户流、审批恢复和迟到写入。退出先停止接收新工作，再关闭各域会话和 worker。 |
| 跨进程入口 | [preload.js](../../../src/main/preload.js)、[IPC index](../../../src/main/ipc/index.ts)、[IPC security](../../../src/main/ipc/security.ts) | 只暴露 `window.cogseed.invoke/stream` 允许的方法。IPC 确认调用窗口/帧、通道、参数和活动账户，交给领域服务。业务根据持久化归属再次授权写入。插件 iframe 和 `chat-app://` 各走现有受限桥。 |
| 业务编排 | `features/`，详见各领域 | 业务入口接收 Main 提供的 `userId` 和调用上下文。按 owner 授权，确认变更，写事实和可恢复回执。模型工具调用、窗口状态和网络输送均经各自入口。 |
| 文件、索引和同步 | [paths.ts](../../../src/main/paths.ts)、[project-layout.ts](../../../src/main/util/project-layout.ts) 与各域存储模块 | 文件地址和索引字段集中处理。业务服务负责读写，Renderer 只读返回投影。路径检查、文件锁、索引更新和同步由原所有者处理。 |
| 模型和外部进程 | `model/`、`worker-process.ts`、`local_agents/runner.ts`、`connectors/mcp-client.ts` | 模型调用沿用动态 `import('#core-agent')`。Runtime worker、CLI 和 MCP 各只有原有进程创建入口。共享业务层不直接派生进程。 |

### 2.1 IPC 契约与上线兼容

- 现有 Renderer 消费扁平 `{ok,...result}`，参考现版路由的成功 envelope 是 `{ok:true,value}`。第一阶段在 IPC 边界保留扁平线形，按通道校验请求和结果。React 端的类型化客户端可在内存中转换成判别联合。两个入口使用同一次 IPC 调用，复用同一业务 handler。需要替换线形时使用显式版本并在旧消费者清单归零后移除。
- 已有 [`personal-bot-thread-contract.ts`](../../../src/shared/personal-bot-thread-contract.ts) 作为契约样例。请求参数为 `assistantId, filter, cursor?, limit?`，其中 `filter.kind` 为 `all-readable-spaces` 或 `current-space`，后者附 `spaceId`，允许 `null`；读取限额 1–100。结果是 `items` 和可空的 `nextCursor`；每项有 `key, timestamp, origin`，按 `kind` 分为带原消息的 `message` 和无法读取的 `unavailable`。契约模块可供 Main 和 Renderer 引用，其 import 图不得包含 Electron、文件系统、凭据或业务服务。
- `streamStart` 校验来源并绑定窗口、账户代次和流 ID，`streamCancel` 只取消其绑定的流。事件校验与去重必须保留真实游程的顺序。流中断后重读持久化状态及回执。主动取消、窗口关闭断流和业务任务取消是三个入口，由相应领域决定是否中止实际执行。
- 预发布增加每通道映射表，列出旧消费者、请求 schema、业务方法、返回及错误、流事件、权限和存量 fixture。参数无效、越权、对象缺失、账户代次失效、业务冲突、等待确认和执行失败分别映射到 UI 行为。异常细节走宿主脱敏日志，迁移时保存现有可识别错误。真实提交的状态不明时以回执查询收敛。

### 2.2 身份与关联

| 身份 | 来源及使用 |
| --- | --- |
| `userId`／账户代次 | Main 解析当前账户。所有存量路径、推送订阅、回执写入和结果投影核对账户。UID 作为不透明的路径片段。 |
| `spaceId`、`spaceScope`、`projectId`、`assistantId` | 取自已保存的空间、会话和助手关系。项目归属是索引字段。跨空间列表聚合按来源逐条授权。 |
| `cid`／`runId` | 会话域维护 `cid`，群聊域分配单轮 `runId`。草稿、消息来源、群聊 actor、结果和产物各回到原 `cid`。 |
| `taskId`、`parentTaskId`、`runtime_session_id` | 任务执行与 worker 会话的独立身份。父子关系、原任务续办、等待来源及执行授权用持久化记录核验。Session 文件仍遵循各自 kind，账户来自路径根。 |
| `requestId`、`request_id`、`call_id`、事件 ID | UI 提交或续办回执、Runtime 请求和宿主工具调用使用各自标识。写入锁和幂等判定按域、作用域和对象绑定。事件与回执保留既有 ID。 |
| 协议任务、会话、消息、Peer 身份 | P3394 绑定表把协议对象映射到原业务任务和 owner。远端提供的关联键必须由已注册身份及保存的关联共同证实。 |
| `traceId` | 根任务 ID，子任务继承。用于 Runtime、KSTAR、派发与回执日志的关联检索。授权仍依据前述已持久化身份。 |

## 3. Renderer、BOT 和会话工作台

### 3.1 导航与界面接线

以 [app-shell.js](../../../src/renderer/modules/app-shell.js)、[personal-bot-navigation.js](../../../src/renderer/modules/personal-bot-navigation.js)、[connections.js](../../../src/renderer/modules/connections.js) 及 `04cac15` 的实际页面为对照。迁移原版一级入口、右侧工具、助手列表、空间切换以及「连接与技能 → 插件」的路径。生产入口由 Main 的 BrowserWindow 加载，真实桥和真实账户决定页面状态。浏览器预览只装配 fixture 服务。

| 页面与动作 | 真实数据与调用 | 界面决策 |
| --- | --- | --- |
| 首页、助手与空间 | `personal_bot.list_bots/add_to_shelf/set_shelf_visibility/collaboration_availability`；会话和空间接口见 [IPC](../../../src/main/ipc/index.ts) | 列表使用共享 shell/rail、header 和资源组件。切换助手、空间、账户时重置对应选中项和游标，废弃旧请求响应。 |
| BOT 主时间线、搜索与任务 | [personal-bot-thread.js](../../../src/renderer/modules/personal-bot-thread.js) → [BOT IPC](../../../src/main/ipc/personal-bot.ts) → [线程读取服务](../../../src/main/features/personal_bot_thread.ts)；`thread_page/search/tasks/status` | 归并显示保留消息来源。重连先取回执再补读时间线。空列表、新一页加载、读取失败和权限变化使用共享反馈控件。 |
| 编辑器、附件、审批与续办 | `thread_draft_create/pick/import/upload`、`thread_pin`、`conversations.sendStream`、`groupChat.send`、`thread_continue`、`thread_continuation_status` | 草稿和附件归到本次真实来源会话。等待审批/表单显示原卡片。窗体操作可刷新回执。确认冲突时回到原状态并解释处理动作。 |
| 项目会话、文件、产物与应用 | `conversations.get/history/files.list`、已有会话产物入口和目标 Saved Apps 入口 | 显示来源与版本，需要跨空间或项目时按索引权限重新读取。旧会话产物链接沿原 resolver；保存的应用经专属 `appId` 打开。 |
| 例程、后台、委派 | `personal_bot.routines/routine_runs/replay_candidate/replay_routine/reconcile_routine/background/delegate/delegation_peers` | 显示原调度时点、等待证据、重试资格、真实对端和回执。提交不明确时显示原请求的查询动作。 |
| KSTAR、知识、连接与技能 | KSTAR/Recall、KB、连接器、技能、`packages.*` 真实页面 | 以资产版本、包与连接实例为编辑对象。显示生效范围、授权、运行进度和可恢复错误，对涉及副作用的动作使用原审批。 |

参考框架启用后，保留共享组件的语义、键盘和焦点行为、图标、设计 token 及 i18n。classic 和 React 的桥入口及能力清单一致。实机核验导航返回、深链接、菜单、IME 输入、取消、中文/英文切换、账号切换和真实页面引用。以 [Renderer 结构登记](../../renderer-structural-registry.md) 及共享组件技能约束新增或变更的页面结构。

目标构建由 Vite 生成静态 Renderer 文件，开发预览使用预览入口，候选包由 `createWindow` 加载静态入口。Main 构建单独产出主进程、preload JS 与 worker 入口，保留动态模型加载和原生依赖解析。打包清单逐个列出 HTML、语言包、preload、worker、插件协议资源和各平台原生依赖的安装路径。工作台切换先在隔离配置中选择单一入口，发布时根据构建清单固定入口。

### 3.2 从点击发送到恢复原回执

1. 主时间线读取在 [`readPersonalBotThreadPage`](../../../src/main/features/personal_bot_thread.ts) 检查助手与空间归属，按原会话消息 JSONL 汇集。同一条保留 `conversationId, assistantId, spaceId, spaceScope, projectId?, sourceId, messageId?, byteOffset?`。签名游标绑定账户、助手、筛选与原文件读取边界。迁移将重建可校验分页映射，已失效的旧游标让调用端清掉游标重新取首屏。
2. [`pinPersonalBotThreadSubmission/capturePersonalBotThreadDispatch`](../../../src/main/features/personal_bot_thread_submission.ts) 记录本次提交来源与后续派发关系。标准编辑器走 `conversations.sendStream`，BOT 操作也汇聚到 [`groupChat.send`](../../../src/main/features/group_chat/index.ts) → [`bus.enqueue`](../../../src/main/features/group_chat/bus.ts)。派发仅依据当前授权和已保存来源。禁止页面直接创建 Runtime 执行。
3. 群聊先写本轮输入快照和关联，再按工作流、Commander 或 worker 路由派发。附件先按 `cid` 保存原文件，按任务检查可访问的工作区和附件目录。继续保留 actor 视野、结构化 `dispatch_to/plan_set`、群聊统一 abort、轮次和 idle 控制。
4. [`continuePersonalBotThreadTask/readPersonalBotThreadContinuationReceipt`](../../../src/main/features/personal_bot_thread_continuation.ts) 查原 owner、任务、游程、表单和响应 token。确认写原等待记录和续办回执，重复提交读同一回执。源变更、拒绝和过期在原位置显示明确错误。关闭窗口再打开仍能查原等待和结果，点击续办只派发一次。

## 4. Runtime、审批、产物和恢复

### 4.1 传输与执行

事实入口是 [worker-process.ts](../../../src/main/features/cogseed_runtime/worker-process.ts)、[worker-entry.ts](../../../src/main/features/cogseed_runtime/worker-entry.ts)、[protocol.ts](../../../src/main/features/cogseed_runtime/protocol.ts) 和 [runtime-controller.ts](../../../src/main/features/cogseed_backend/runtime-controller.ts)。当前默认由专用宿主创建 JSONL worker，stdout 仅传协议帧，诊断走 stderr。终态仍由该宿主创建 Utility Process，传一个 MessagePort 和 `connect-runtime`，同一个 worker dispatcher 处理版本 2 协议。

| 框架 | 最小身份或载荷 | 执行与异常行为 |
| --- | --- | --- |
| `hello`、`health` | 版本、能力、健康请求 ID | Ready 前握手。版本不符、连接丢失或启动失败时禁止派发。启用双传输期间，仅在能证实请求从未交付 worker 时降级为 JSONL。 |
| `run` | `request_id`、`runtime_session_id`、用户、任务输入、agent、可信工作区、工具策略和能力，按需带技能版本 | Main 从持久化对象推导字段。一个请求固定 worker 与传输，随任务写入执行归属。发送后断联时由原 task/run 状态和结果凭证判定。 |
| `event/result/error` | 请求、Runtime 会话、状态、执行元数据和可选对话投影 | 校验在途绑定后写原任务和历史。终态出现多次时使用已有结果凭证处理。较晚的流片段不可回滚终态。 |
| `host_tool_call/result/cancel` | 请求、Runtime 会话、`call_id`、工具名、输入或结果 | [宿主工具路由](../../../src/main/features/cogseed_backend/host-tool-router.ts) 以保存的会话、权限和 workspace 复核。超时或取消传给同一调用。迟到结果丢弃 UI 投影，若副作用可能已提交则按工具的回执方式对账。 |
| `cancel`、`shutdown` | 请求 ID 或宿主关闭信号 | 以统一的业务取消入口收敛，传播到 worker 和宿主调用。关闭 port 时撤销在途等待，终止前保留未决结果和审批；重启时走任务恢复。 |

保留模型请求缓存前缀，持久化 transcript 先入请求，当前输入置尾。并行池只处理 `PARALLEL_SAFE_TOOLS`，副作用、shell、技能、连接器和委派使用屏障。按模型原顺序持久化结果、历史和事件。每个工具调用仍有外层 deadline，忽略 AbortSignal 的工具也返回 `E_RUNTIME_TOOL_TIMEOUT`。文件工具先验证路径，工具结果走裁剪。Runtime 执行继续通过专门的 `shell-tools.ts` 和 `skill-tools.ts`，技能入口是 `bin/run-skill.cjs`。

Commander 以保存的 `cogseed.coordination` 能力调用 `cogseed_delegate`，子 Agent 收到带 `cogseed-result` 合约的独立任务说明。父任务用 `cogseed_join` 取校验后的 `structured/structuredError`，子任务即使完成，缺少结构块也返回 `structuredError: missing`。保留子任务能力隔离、原父子 ID 和关联观测。

### 4.2 状态、结果与启动顺序

任务状态见 [types.ts](../../../src/main/features/cogseed_backend/types.ts)，事实写入 [task-store.ts](../../../src/main/features/cogseed_backend/task-store.ts) 和 [event-store.ts](../../../src/main/features/cogseed_backend/event-store.ts)。表列常规路径和特殊边界，合法转换仍由各原业务方法判定。

| 状态或现象 | 持久化依据 | 重启、取消或重试 |
| --- | --- | --- |
| `planned/created/queued → running` | 规划、任务记录、入队事件、原来源与执行绑定 | 有领取或启动证据才标运行。计划保留原语义，已创建、排队或运行的活跃孤儿才进入通用 `recoverable`，原表单修复和真实后台保护优先。 |
| `running → waiting_user` | 原审批或原生表单、可恢复 token、范围、输入快照、对应事件 | 重启保留 `waiting_user`。确认、拒绝、撤销及超时由拥有该决定的入口写回。审查结果按保存的用户、会话和活动能力代次重新验证。 |
| `running → background` | CLI 或 P3394 原后台执行及可查询身份 | 后台仍是活动阶段。查原证明与回执后结算；没有足够证据时保持可见的不确定状态。 |
| `running/background → completed/failed/cancelled` | 任务终态、结果记录、产物出处和失败分类 | 用户取消不当作网络瞬断重试。迟到结果只有在原绑定和合法状态成立时结算。已终态的投影缺失从待交付记录补齐。 |
| `recoverable` | 旧任务、游程、输入及已知副作用和迁移状态 | 展示原 ID 和可用恢复动作。显式续办有自己的回执。历史工具调用仅作证据保存。 |
| 结果已留存，UI 未看到 | 结果投递状态 `not-applicable/pending/delivered/pending-recovery` 及原投递记录 | [结果投递存储](../../../src/main/features/cogseed_backend/result-delivery-store.ts) 与对账器识别已投递、待重试和隔离冲突。UI 展示事实，避免重复投影或执行。 |

[启动恢复](../../../src/main/features/cogseed_backend/boot-recovery.ts) 先补任务创建证据，再逐条对账 pending result，修复直接原生表单和生命周期证据，读取原 P3394 后台保护，然后处理孤儿和遗留 actor，最后对账 KSTAR 形成记录。账户迁移的目标写入指向必须先确定，恢复过程不能跨源写入。个别记录损坏须可定位并隔离，继续可安全恢复的其他对象。

审批绑定发起人、会话、实际 action、所需授权和提交代次。插件、连接器和原生表单的各自入口使用这一判定。会议原生 `publish_outputs` 仅对当前 Runtime 已成功写出的路径登记逐文件 `added/skipped/failed/not_written`。确认版纪要写新 `_vNNN` 和已确认标记。使用原知识库沉淀规则处理相同字节和有差异的版本。保存的应用采用新会话和附件分叉，产物协议和 iframe 的路径白名单保持原有信任边界。

## 5. KSTAR 和 Recall 闭环

| 步骤 | 入口与所有者 | 事实与失败处理 |
| --- | --- | --- |
| 1. 固化终态证据 | [`captureRuntimeKstarClosure/captureGroupKstarClosure`](../../../src/main/features/kstar/task-closure.ts)，以及 [P3394 终态钩子](../../../src/main/features/p3394_bridge/kstar-close-hook.ts) | 按原账户、会话、任务或运行、actor 归集 episode，保留任务要求、观察和来源出处。重复结束通知以原 capture/episode 身份收敛。 |
| 2. 审阅任务结果 | `kstar.review.read/confirm`、[`confirmKstarReview`](../../../src/main/features/kstar/task-closure.ts)、[review-service.ts](../../../src/main/features/kstar/review-service.ts) | 区分任务结果审阅、形成草稿和资产授权。核对输入证据、现有审阅判定与适用角色。拒绝、推迟、旧版本和无证据的结果保持各自状态。 |
| 3. 形成草稿并提交 | [`captureFormationForRun/buildFormationReference/submitFormationDraft/commitKnowledgeDraft`](../../../src/main/features/kstar/formation-adapter.ts)、[receiver](../../../src/main/features/kstar/formation-receiver.ts) | 保留 instance/reference/draft 身份及版本。提交前复核来源、证据和快照，记录形成结果、决策和引用。只在实际业务规则允许时写资产版本。 |
| 4. 生效和撤销 | [formation-consumer](../../../src/main/features/kstar/formation-consumer.ts)、[`kstar-formation-provenance`](../../../src/main/features/recall/kstar-formation-provenance.ts)、[BOT rules](../../../src/main/features/personal_bot_rules.ts) | `recall.candidates.list/promote`、`recall.skills.prepare/confirm/decide`、`recall.projections.confirm/revoke` 及 BOT 规则确认与撤销走各拥有者。用原版本、草稿摘要、授权代次及助手/空间范围核对。过期草稿和迟到提取均按当前授权处理。 |
| 5. 真实复用 | [`runtime-asset-context.ts`](../../../src/main/features/cogseed_backend/runtime-asset-context.ts)、`resolvePersonalBotRulesForRun` | 下次真实运行按范围选择资产与规则，保存实际注入的版本和复用回执。撤销、权限变化和更换空间后，核查实际注入及省略记录。 |
| 6. 重启和对账 | [`reconcileProductionFormationCapture`](../../../src/main/features/kstar/formation-recovery.ts)、[formation-consumer](../../../src/main/features/kstar/formation-consumer.ts) | 对照原任务、episode、reference、draft、版本及授权代次修补缺失关联。终态存在且引用未写完时以原身份续修。不可用来源或正文损坏留下有定位信息的失败记录。 |

[KSTAR 路径定义](../../../src/main/features/kstar/paths.ts) 管理 `cloud/kstar/` 的 episode、审阅、提取、任务、要求、状态和观察记录。KSTAR 证据、Recall 候选、`cloud/cognition/` 的资产及版本、BOT 规则、运行注入回执是不同对象。现版回合后提取可参考其执行时机或输入整理。验收仍需证明从原终态到可撤销、可归因、真实复用的完整链路，并覆盖夜间任务、自动关闭、失败诊断和兼容导入涉及的原启用入口。

## 6. P3394 跨运行时协作

### 6.1 通道与部署

原版 [index.ts](../../../src/main/index.ts) 注册启动钩子，[app-wiring.ts](../../../src/main/features/p3394_bridge/app-wiring.ts) 的 `maybeStartP3394Bridge` 默认启动 `P3394HttpChannel`，使用默认回环地址与默认端口 8444。环境变量可覆盖默认值。默认端口占用时尝试空闲回环端口，显式配置失败则报告错误。这里以实际函数为准。另有 IPC、in-process、WebSocket、Unix socket、A2A、飞书等适配代码。通道台账需记录适配代码、注册配置、实际收发进程和指定平台的真实对端结果。旧 Main 监听需要按当前约束迁出。

终态采用独立部署的 P3394 网关做网络监听、协议认证、入站持久化、发送、流事件和对象转送。Main 按配置发起经过认证的客户端连接，通过现有领域入站入口做账户、Peer、服务 grant 和请求归属校验。网关配置、启停、更新、日志和密钥由部署方管理，桌面显示连接和能力状态。现有 [gateway.cjs](../../../p3394-gateway/gateway.cjs) 含对端和 CLI 适配，可参考其协议实现。原桌面 HTTP 入站、对象获取和回调的替代能力需要独立验收。桌面到网关的候选连接为由 Main 发起的认证 WSS，是否复用现有通道实现由协议负责人依据认证和重连兼容结果确定。

目标桥接契约：

1. 网关收到外部帧，按现有 `P3394Envelope` 保存原消息 ID、Peer、协议任务和会话绑定，完成网关侧身份校验和重放检查。目标内部帧在原 envelope 外携带 `channelId, cursor, authenticatedPeer, envelope`，由网关生成前三项。Main 以连接配置和注册表核对 `authenticatedPeer`，再做本机业务授权。远端传入的应用 owner 或路径不得作为授权来源。
2. Main 先写幂等入住/拒绝决定和业务绑定，随后确认消费或返回拒绝。客户端断开后，网关保留未确认帧，Main 从已保存 cursor 重新读取。相同消息只补查原决定。网关先前的输送确认与最终业务结果使用不同的回执。
3. Main 通过本地 [outbound-outbox.ts](../../../src/main/features/p3394_bridge/outbound-outbox.ts) 和 [outbound-hub.ts](../../../src/main/features/p3394_bridge/outbound-hub.ts) 发布绑定的结果与状态事件。网关断开时保留待发状态，业务只依据收到的可信回执更新。对象引用使用原最小权限、对象 ID 和范围。未支持的通道在连接状态界面明确显示原因并阻止对其派发。
4. 验收端点清单按通道留存主机进程、协议版本、能力、注册身份/权限、流式或轮询规则、重连/重放、平台和对象抓取结果。macOS 与 Windows 分别验证；Unix socket 可用性按部署声明记录。现有 Doctor 提供线索，真实对端往返才证明交付。

### 6.2 接收、派发、等待与归属

- 出站由 BOT 委派或 Runtime 经过授权的 P3394 工具触发。[sendDelegation](../../../src/main/features/personal_bot_delegation.ts) 校验父任务、端点与可外发内容，使用 `parentTaskId + peerId + purpose` 派生的原 `idempotencyKey`。写入委派绑定和 `protocolTaskId`，发现同一请求时读原记录。原有服务执行还关联 `conversationId, ownerAgentId, protocolSessionId, protocolMessageId, protocolSenderId`。
- 入站沿 [registry](../../../src/main/features/p3394_bridge/registry.ts)、[delegation-ingress](../../../src/main/features/p3394_bridge/delegation-ingress.ts)、[conversation-runtime](../../../src/main/features/p3394_bridge/conversation-runtime.ts) 处理。明确普通回复、已拥有委派的回执、可唤醒的业务请求、需要审批的 wake request 和无法归属请求。服务执行单独检查 [grants](../../../src/main/features/p3394_bridge/service-execution-grants.ts)，以既有 Runtime、群聊入口或外部适配器完成各自能力。
- [委派服务](../../../src/main/features/personal_bot_delegation.ts) 用 `findDelegationByProtocolTask/applyDelegationReceiptByProtocol/consumePersonalBotDelegationEnvelope` 把事件写回原父任务。核对 Peer、原任务及消息绑定并用 `appliedEventIds` 去重。在 `pending/delivered/failed/cancelled/awaiting_reconciliation` 间按合法回执转换。未知状态查原协议任务和 outbox，避免重新派发业务。
- [service-execution-associations.ts](../../../src/main/features/p3394_bridge/service-execution-associations.ts) 在 `local/p3394/service-execution-associations.json` 保存服务执行关系。[后台任务存储](../../../src/main/features/p3394_bridge/background-job-store.ts)、会话/对象/消息存储、事件 cursor、幂等表及 outbox 各有恢复语义。取消和重启从这些对象还原活动状态，禁止仅从「存在一个远端任务 ID」推断能否继续。
- 原版验证扫描、执行记录、context reuse receipt、唤醒审批、隔离 outbox 重入和协议事件页面继续绑定 [现有 IPC](../../../src/main/ipc/index.ts) 及对应服务。验收用互认 Peer 发起真实任务，核对收到的中间状态和结果能在原工作台找到、取消正确送达、断线后原任务继续协调，错误账号和重复事件不会新建任务。

## 7. 通用插件与配套能力

### 7.1 插件生命周期和授权

面向原版「连接与技能 → 插件」的通用能力。用 EduSeed 旧确认页面验证兼容。交易插件的产品动作、上游 API 和真实账号验收需有可识别的插件与独立输入后再登记。

| 用户入口 | 原链与事务所有者 | 目标行为与失败处理 |
| --- | --- | --- |
| 查看、安装、启停、移除 | [plugins.js](../../../src/renderer/modules/plugins.js) → `packages.list/install/action` → [packages.ts](../../../src/main/features/packages.ts) → [`bin/cogseed-pkg.cjs`](../../../bin/cogseed-pkg.cjs) | 从已安装包注册表生成 UI，持有单写入入口。安装确认绑定来源与包名；依赖授权按原入口执行。安装中断核对包文件、manifest 与注册表，再明确重试。切换后失效技能缓存，技能及 UI 可用性都按新状态读取。 |
| 插件 UI 与运行配置 | `packages.ui.info/invoke/save-config` → [plugin_ui.ts](../../../src/main/features/plugin_ui.ts)；[index.ts](../../../src/main/index.ts) 注册插件协议 | 宿主读取并校验包 UI 资源和声明。iframe 以 `postMessage` 调用，宿主校验 frame、包、方法和配置，Main 注入命令所需的凭据。回给界面的是脱敏结果。跨包消息、非声明方法、停用包和过期上下文统一拒绝。 |
| 授权、断开、重新授权 | `packages.auth.status/start/disconnect/callback` → [plugin_oauth_flow.ts](../../../src/main/features/plugin_oauth_flow.ts) → Main 浏览器/深链回调 | 用该包保存的服务地址和已安装状态发起。回调对应账户、包、OAuth state 和本次授权代次，`callback` 的开发入口同样校验。旧回调、停用/卸载后回调及跨账号回调失效。目标代次策略沿用 `04cac15` 的行为测试。 |
| 副作用审批与旧确认卡 | `groupChat.sendConfirm` → 原确认卡服务、业务总线和宿主授权；`04cac15` 插件运行作对照 | 记录 `cid/artifactId/op/action`、包、命令、授权代次及不可变输入，复核后一次提交。EduSeed `submit-project/publish-challenge` 通过宿主显式发送，确认或取消回到原卡片，重复点击读既有回执。执行状态未知时查询接口或宿主回执。 |

启动时先读取包版本和启用状态，再解析配置、鉴权和 UI manifest。迁移安装路径使用原注册表和路径 helper；机器绑定凭据只经所属服务验证或重新授权。UI 如发现缺包、依赖不可用或已撤销授权，显示具体原因及可恢复步骤。插件与连接器的授权各有命名空间和状态。

### 7.2 其余原版能力

| 能力 | 运行入口与数据所有者 | 验收场景 |
| --- | --- | --- |
| 连接器 | [manager.ts](../../../src/main/features/connectors/manager.ts) 管理实例，[mcp-client.ts](../../../src/main/features/connectors/mcp-client.ts) 创建 stdio；服务端负责 OAuth 客户端凭据 | 加密的 `secrets_enc` 保存 token、DCR、transport。工具可见性由连接、开关与 session kind 联合决定；模型使用 `list_connector_tools/call_connector_tool`。验证授权、断开、恢复、作用域和原 action 审批。 |
| 技能、助手与市场 | 现有助手、技能 loader 和 marketplace 安装/更新入口。复核发现原 [skill-registry.ts](../../../src/main/model/core-agent/skill-registry.ts) 以平台优先，升级按 AGENTS 规则实现自定义 cloud 技能覆盖同 ID 的平台本机安装。 | 验证已有 ID、配置、版本锁、显示名及安装资源；`agent.skill_list` 区分缺失、空数组和白名单。原 `bin/run-skill.cjs` 执行，自定义内容编辑、市场启停和按过去版本重放各有证据。 |
| 例程与后台 | [auto_tasks.ts](../../../src/main/features/auto_tasks.ts) 及 BOT `routine_runs/replay_candidate/replay_routine/reconcile_routine` | 保留时区、计划时点、所有者/执行设备及原 run 回执；本地例程账本与同步配置分别迁移。演练夏令时/错过时点、重启、执行状态未知和两设备领取冲突。 |
| 知识库和上下文 | `contexts` 源文件、原 KB 服务和本机向量索引；读取经 KB 工具 | 保留源字节、外部来源的归属和权限；索引以对应版本重建并对照搜索覆盖，不迁移向量缓存为业务事实。 |
| 审批、产物、保存应用 | [action_approval.ts](../../../src/main/features/action_approval.ts)、[chat_artifacts.ts](../../../src/main/features/chat_artifacts.ts)、目标 Saved Apps resolver。原 `chat-app` 支持 `cid` host，`saved` host 有文档约定和回收记录形状，需实现正式解析和分叉。 | 检查旧链接、原来源、文件内容、已完成和未决审批、保存应用分叉，以及附件/产物引用。存量确认页仍能沿原记录结算。 |
| 配置、本地模型及 CLI Agent | 当前账户、提供商/模型 profile、[CLI runner](../../../src/main/features/local_agents/runner.ts)、设备权限与本地档案 | 保留配置语义和会话关联。新机器逐项验证外部程序、模型与凭据可用性。外部路径变化按原权限 UI 重绑。 |

## 8. 存量数据与持久化设计

### 8.1 权威对象、主键和目标归属

源目录由 [paths.ts](../../../src/main/paths.ts)、[project-layout.ts](../../../src/main/util/project-layout.ts) 和实际读写入口计算。表中路径在本账户 `data/<uid>/` 下。项目会话、消息及资源必须通过其布局函数解析。下表的目标表是业务 SQLite 获准后的逻辑表名。现行实现阶段使用同一映射验证现有文件布局。原二进制、审计正文和只读源快照均留在文件域。

| 数据域与原事实 | 原身份与必要关系 | 目标及核对 |
| --- | --- | --- |
| 助手、空间、项目、配置 | `cloud/{agents,spaces,projects,config}/`、`cloud/personal_bot/assistant-shelf.json` 和 `assistant-shelf-visibility.json` | `agents/spaces/projects/assistant_shelf/user_settings`。保留助手 ID、空间和项目索引、可见性、启用值、内置及自定义覆盖和空值。项目枚举沿目录扫描，索引无需新增 aggregate 文件。设备配置留 local。 |
| 会话与消息 | `cloud/chats/`、项目会话及消息 JSONL | `conversations/conversation_messages/message_sources`。保存 `cid`、原 ID、序号、消息种类、原来源/字节偏移和空间归属。按源和时间线对照数目、顺序、搜索和分页。 |
| 附件、产物、应用 | `cloud/chat_attachments/chat_artifacts`、项目对应布局及可识别的 `cloud/saved_apps` 记录 | 附件和会话产物沿原 resolver，保存应用经目标 resolver 读取。 `file_refs/artifact_refs/saved_app_refs` 保留原 `cid`/artifactId、相对路径、版本和摘要。无可核实来源时保留记录及诊断，禁止生成虚假的所有权。 |
| BOT 规则、提交、委派 | `cloud/personal_bot/{rules,thread-submissions,delegations}/` 及任务反向关系 | `bot_rules/thread_submissions/delegations` 保留所有权、范围、规则修订、撤销、提交回执及 peer/protocol 关系。未知派发保留查询状态。 |
| 会话记录与真实执行 | `cloud/sessions`、按 kind 隔离的 local sessions、`local/cogseed_runtime/{sessions,runs}/`、`cloud/cogseed/{tasks,task-events,sessions}/`、原群聊 run/结果 outbox | `tasks/task_events/runtime_runs/group_runs/result_deliveries` 保存真实 session、任务父子、run、actor、等待、结果和投递绑定。保留 transcript/输入和原事件文件字节，数据库只迁移用于查询、绑定与恢复的行。原运行史缺失则标记未知来源，历史 UI 可以显示，恢复入口据此拒绝重放。 |
| 审批与原生表单 | `local/action_approvals`，任务等待和确认卡记录 | `approvals/native_form_waits` 保留作用域、授权代次、状态、来源输入快照和原幂等确认回执。机器绑定材料仍经拥有者服务打开，不能作为明文同步字段。 |
| KSTAR/Recall/认知 | `cloud/kstar/`、`cloud/cognition/`、形成草稿、规则、复用回执 | `kstar_episodes/kstar_reviews/kstar_observations/kstar_requirements/kstar_task_states/kstar_extraction_runs` 存 KSTAR 证据。 `formation_refs/formation_drafts/cognition_assets/asset_versions/asset_authorizations/recall_projections/reuse_receipts` 存形成与授权关系。保留来源图、撤销与授权代次、范围及形成凭证。源格式按实际版本探测。 |
| P3394 | `local/p3394/` 内的独立关联、后台、会话、事件去重、对象引用、outbox，及原业务域回执 | `protocol_bindings/protocol_background_jobs/protocol_outbox/applied_protocol_events` 与各自原账本可核对。未确认发送和接收 cursor 按原 Peer 查询恢复。保留原协议对象和 scope，密钥仍处机器私有域。 |
| 例程 | `cloud/auto_tasks`、`local/personal_bot/routine-runs.jsonl` 与相关计划执行记录 | `routines/routine_occurrences` 区分配置和设备执行账本。保留时区、计划时点、领取设备和原回执。 |
| 插件、市场、技能、连接器 | `local/packages`、市场本机安装与 cloud manifest、`cloud/skills`、连接器配置及 local 密文 | 原包、技能和市场拥有者仍写正文、版本和安装树，数据库只承接纳入切换的元数据关系。配置、密钥、启用态和撤销逐实例对账。 |
| KB 和设备状态 | `cloud/contexts`、本机 `.kb`、工作区、缓存、工具结果、索引、CLI 档案等 | 迁源数据和明确的历史引用，原文件按 cloud/local 边界保留。可重建缓存和向量索引记录重建方式。只在本机保存诊断或设备凭据。 |

现版 `legacy-import.ts` 覆盖空间、BOT、shelf、会话、规则、委派、提交、设置和消息等核心对象。`legacy-domains.ts` 给历史 HTML 建关联时可生成 `import-...` 的合成 completed run，该 ID 只作展示关联，不能替代原真实 Runtime run。其认知导入只处理部分已启用、无范围限制的对象。原版 `cognition/assets.json` 与参考导入器读取的 `cognition/cognition-store.json` 需按真实版本分别判断。验收按上表全域取证。

### 8.2 文件、SQLite 和同步一致性

1. **唯一事实写入方。** 切换前按原文件服务写入。迁移进程只写隔离目标。获准切换后，已纳入 SQL 管理的元数据从原拥有者服务写数据库，保留原语义 ID。原文件业务读写器通过有明确版本的 repository 接缝路由到 SQL；尚在文件域的内容继续走原写入器。旧文件入口、启动迁移、插件和旧客户端不能与 SQL 并行修改同一逻辑对象。
2. **表约束。** 按账户隔离数据库，作用域内主键保留原业务 ID。依赖关系外键校验，提交、投递、回执去重键增加唯一约束。消息可定位 `cid + 顺序` 及原 ID，任务、审批和协议绑定可沿父子与会话查找。对历史孤立引用保留原值和诊断，不把伪造父记录当事实。空字段、缺字段、墓碑和过期版本独立编码。
3. **跨存储事务。** 文件写入按原锁和安全路径验证，先落暂存文件并校验摘要。业务元数据、去重标识和待处理记录在同一 SQL 事务提交；文件最终落位及同步投递由拥有者重放。读端仅展示已发布的版本。待处理记录保留对象、版本、路径、摘要和状态。崩溃后根据已存在文件与绑定证据补提交，冲突进入对账报告。
4. **同步线形。** 机器本地的 DB/WAL、凭据、索引、设备执行账本保留在 local。Cloud 元数据通过拥有者导入/导出版本化记录，携带对象 ID、原 scope、版本、来源设备和 tombstone；正文继续走已有同步。SQL 状态提交时同事务写同步 outbox。入站去重和已有版本检查通过后再写对应对象；历史旧设备未升级时由现有同步能力确认能否协调版本或进入只读。同步协议若无法保证切换期间的单一有效写入方，保持原文件为账户写入源。
5. **对账输出。** 按账户、域、作用域和版本出对象数、字段和引用差异。以确定性摘要、关系列表、迁移原因和原对象标识定位。记录导入、保持原位、重建、待重新授权、待核实、错误和无损留存的原因，不复制原始敏感内容到报告。源有无法解析记录时保留原字节和定位，明确受影响功能。

### 8.3 迁移、切换与回退

复用 [migration-journal.ts](../../../src/main/features/cogseed_backend/migration-journal.ts) 的 `fileEditLock`、阶段、映射、决策和 checkpoint 语义。[当前 scope](../../../src/main/features/cogseed_backend/migration-types.ts) 由 source/target session 组成。整账户协调器需新增账户级 schema，以账户、源代次、目标 schema 和运行 ID 保存总阶段、逐域状态及 checkpoint；域内有 session 的记录沿用现有 journal。其余对象以域、源路径、源主键、目标主键、版本摘要关联，不伪造 session 来适配。

| 阶段 | 写入／输入 | 中断后与进入下一阶段的条件 |
| --- | --- | --- |
| `preview → validate` | 按原 path helper 读取只读源，记录源快照、域、格式、计数、摘要、尚未结算的副作用与跨域关系 | 拒绝跨账户、越权路径与源代次不一致。每一域给出处理策略和不可识别字段的占用规模。已有 journal 与本次源不匹配时新建演练。 |
| `transform → write` | 稳定映射写隔离目标，已有源 ID 直接保留。确需生成 ID 时用原来源和位置的确定性键，保留原始记录。旧工具调用落审计记录并标记不可执行 | 同一批可断点重跑。每批按对象 ID、目标版本和摘要核对已写条目，校验后推进 checkpoint。损坏项记录原因、目标和重试状态，保留源记录。 |
| `verify` | 目标只读，按照域表和端到端 fixture 对账 | 重复执行无业务变化。所有可恢复引用、未决状态、跨设备关系和读写差异都有结果。丢失对象归属、待处理动作、安全范围或恢复证据时不得切换。 |
| `finalize` | 在账户级写入门控下停止新任务和调度，处理在途并核对同步状态。冻结源，核对最终水位，导入增量，持久化激活指针，再开放业务 | 激活指针及其版本由单一 owning service 提交。重启按已保存指针选择写入源，再运行任务恢复和同步。候选范围包含无法安全冻结的工作时延期。 |
| `rollback/resume` | 切换前可继续服务于原源或从 checkpoint 重跑；切换后冻结新写入，核对激活后对象、回执与同步水位 | 切换后先用逆向导出将可表达的增量转换到隔离原版副本，核对全部新增写入和外部结果，验证后才切指针。旧 schema 无法表示或外部结果不确定时保存当前事实，继续原新版对账和修复；直接恢复旧快照会遗漏激活后写入。 |

正式切换前验证同一账户的重复执行、进程崩溃、损坏记录、已经关闭的授权、遗留不兼容记录、双设备并发与回退窗口。每个存量契约给一个原形状跨代的用例。本地实现使用合成或已授权的隔离副本。正式用户目录迁移使用单独的操作记录、源快照和回退证据。

## 9. 实施工序与证据

下列交接项可作为 DeepSeek harness 的工作包。每包提交源码入口、对象/字段变更、验收用例和未解决项。主线负责审查共享契约、跨域归属、变更边界和集成验收。使用 [实施计划](../plans/2026-12-08-bot-architecture-upgrade.md) 跟踪工作项。

| 顺序 | 交付与依赖 | 退出条件 |
| --- | --- | --- |
| 1. 原版基线与共享契约 | 原版功能路径录制，列出 UI→IPC→业务→存储，建立原版 fixtures、业务范围和共享 schema | 实际发送、读取、取消、审批、恢复和关联键均可从源码及隔离运行重建。 |
| 2. 基础架构接线 | 工作台及通用导航；原 handler 的新客户端；Runtime 宿主和进程适配；确定用户态真实入口 | 旧 IPC、经典入口与候选入口对同一 fixtures 结果等价，Runtime 传输替换有真实宿主证据。 |
| 3. 存量和业务链并行实施 | 域拥有者按第 8 节开发导入、验证和逆导出；KSTAR、P3394、插件与配套能力沿已定身份和业务服务接线 | 验收对象可跨域串回原来源，原等待、回执和资产生效可按原 ID 验证。 |
| 4. 集成、迁移演练与发布候选 | 同一提交、同一受控构建，接入各领域 fixture 和真实对端 | 两平台各自的启动、恢复、迁移和回退通过。遗留差异具有影响评估及处理结果。 |

### 9.1 验收矩阵

| 验收 | 正向及故障注入 | 必存证据 |
| --- | --- | --- |
| A1 导航与 BOT | 安装后的真实 Electron 打开原入口，切助手/空间/项目，读历史、发带附件消息、查看原任务、审批与续办。切账号时让旧读取或事件晚到 | 构建标识、路由、IPC 通道、会话来源、原消息与任务/回执关联、UI 录屏或快照。 |
| A2 Runtime | 从真实 BOT 跑合成模型夹具及获准实机调用。覆盖工具 deadline、取消、读并行顺序、写屏障、等待用户、后台、worker 退出和宿主重启。检查缓存前缀和 Commander 合约 | 请求/会话/任务/调用、序列与终态、原审批和结果回执，迁移前后同一 fixture 差分，`publish_outputs` 逐文件状态。 |
| A3 KSTAR | 原任务闭环后确认、拒绝、撤销和复用；测试任务已终态而形成记录未写完、换空间及迟到草稿 | `taskId → episodeId → review/reference/draft → assetId/version → runId`，以及注入和撤销回执、恢复前后记录。 |
| A4 P3394 | 真实对端完成任务、流式回执、结果与取消；重启对端或断开连接并重放相同事件，尝试错 Peer 或错账户 | 通道启用清单、原业务与协议双向绑定、对端记录、事件去重及 outbox/后台状态。 |
| A5 通用插件 | 用真实页面安装、启停和授权。验证 OAuth 回调、撤销、已安装包升级、停用后调用、旧确认页提交与同次重复确认 | 包 ID/版本、宿主审批与授权代次、已脱敏运行回执、旧 `cid/artifactId/op` 和 UI 可见状态。 |
| A6 其余原版能力 | 技能覆盖、连接器授权、KB 文件可读、例程调度、配置、报告产物和 saved app 分叉 | 每个能力的入口、原始实例或版本关联、文件摘要、授权状态、调度及执行回执。 |
| A7 存量迁移与回退 | 多账户、项目、未决审批、存量未知状态、损坏条目、重复执行及跨设备同步。切换后写新数据，再演练回退及受限回退 | 源/目标水位及摘要、逐域计数和映射、原始引用、重试详情、激活及回退记录，以及新增写入的前后对账。 |
| A8 打包与启动 | macOS、Windows 各自用候选包从真实入口启动、加载 UI/preload/worker、打开已有数据副本、退出重启 | OS/架构、包和提交、入口路径、关键启动日志、原生依赖加载结果及同版本验收记录。 |

验收记录包含提交、平台、实际启用入口、数据夹具、预期不变量、检查结果、定位 ID、失败复盘及复测范围。历史基线的 25 项线程回归与 6 项传输回归只用于 A1/A2 的部分证据。整体验收要求同一候选版本的 A1–A8 和第 1 节的启用决策齐全。源码核对、隔离模拟和真实产品验收分别记录。

### 9.2 发布决策与责任

| 须关闭的事项 | 责任角色 | 可判定的关闭证据 |
| --- | --- | --- |
| 更新生产框架和进程边界规则 | 仓库维护、Renderer、桌面及 Runtime 负责人 | 记录批准的规则范围、依赖清单、打包和生产宿主证据。 |
| P3394 网关部署及协议兼容 | 协议、运维和桌面负责人 | 冻结通道/身份/对象清单，以真实新旧对端证明收发、恢复、取消和数据归属，并记录可维护部署路径。 |
| 数据写入和同步切换 | 存储、同步、桌面负责人 | 冻结目标 schema 与兼容窗口。迁移、停写、跨设备、增量回退和凭据可用性有可复跑报告。 |
| 功能保真、发行与接受验收 | 原业务各域负责人、发布负责人 | 原版功能矩阵、同版 A1–A8 证据及受影响差异形成版本记录。 |
