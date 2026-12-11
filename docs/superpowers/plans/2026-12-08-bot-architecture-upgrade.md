# CogSeed BOT 整体架构升级实施计划

> 2026-12-09 当前交付范围为 Electron 的唯一 React BOT 入口和一次性旧数据迁移命令。下方工作包记录此前的完整升级规划。

## 旧数据迁移命令

先复制旧版的 `data` 目录，保留其中的账户目录名。创建一个与源目录互不包含的空目录作为输出。预检生成批次日志，确认后用相同参数加 `--apply` 执行导入。

```sh
mkdir -p "/path/to/bot-import"
npm run migrate:legacy-bot -- --source "/path/to/old-data-copy" --target "/path/to/bot-import" --uid "<账户目录名>"
npm run migrate:legacy-bot -- --source "/path/to/old-data-copy" --target "/path/to/bot-import" --uid "<账户目录名>" --apply
```

命令在标准输出返回 JSON。退出码 `0` 表示预检成功或本批已验证且盘点到的域没有待处理项，`2` 表示按批次报告处理失败、冲突或尚未覆盖的数据域，`1` 表示命令失败。查看 `pendingDomains` 和 `journalPath` 核对附件、例程、凭据等未覆盖范围。盘点采用固定目录表，`batchComplete` 仅指本批文件及索引的校验结果。

目标目录只供本命令使用，导入结果位于其下的 `<uid>` 目录。当前运行中的账户、登录状态和同步不会接管此输出。重复执行沿用同一批次。若进程异常退出且目标仍有 `.cogseed-legacy-bot.lock`，先确认该进程已退出，再移除空锁目录。若首个文件已写入但尚未留下写入检查点，使用新的空目录重跑。

## 原完整升级计划

> 给 DeepSeek harness 的执行稿。按工作包逐项交付，先读取 [总体详细架构设计](../specs/2026-12-08-bot-architecture-upgrade-design.md) 和 [仓库约束](../../../AGENTS.md)。每个复选项描述可独立核对的增量。依赖或既有规则暂时限制的步骤记录证据，并继续不依赖它们的工作。

**目标**　以原版产品、界面和数据为基准，在同一候选版本实现完整升级。交付包括逐页 UI 设计和视觉验收、新工作台、Runtime、KSTAR、P3394、通用插件及配套能力、全域存量迁移、跨设备同步和切换回退。

**代码起点**　原版 `ea25dce9` 是功能与数据基线。基于 `codex/bot-architecture-upgrade` 的当前 HEAD 继续。复核时 HEAD 为 `90e5ca59`，已包含 `2578a5c9` 的线程读取契约和 `995f0cb0` 的 worker 接收侧双传输。技术参考为 `b4e68427`，导航和通用插件参考为 `04cac15`。这两个参考提交目前可在同机参考检出 `/Users/sudai/cogseed-navigation-plugin` 用 `git -C <参考检出> show <提交>:<路径>` 读取。

**完整终态技术栈**　Electron、React 19、TypeScript、Vite、Zod、esbuild、Utility Process + MessagePort、SQLite 业务元数据。SQLite 驱动由仓库维护者依据依赖和打包验证决定。网关独立部署，Main 主动建立客户端连接。

## 0. 领取方式和实施边界

1. 从升级分支的交付工作树进入，执行以下只读命令。核实本计划与总设计都能读到，因为设计及计划可能作为工作树修改随交接交付。跨工作树时先带齐这两份文档，再领取任务。保留当前用户已有修改。
2. 先执行 W00，再按下表领取最小工作包。包内只改列出的拥有者和必要接缝。多个执行者共用 IPC 大表、`index.ts`、`paths.ts`、测试或构建配置时，由该文件的集成人一次串行合入。每个可独立回退的增量记录变更范围及本地提交。合入后复查该增量依赖的通道、状态契约和已保存数据。
3. 每一次验证先写清要排除的风险、当前证据缺口、结果用途、最小范围和预计成本。优先选已有目标用例，缺少特定回归时补用例。失败先保留输出并定位，已有相同提交的有效证据可复用。定向测试使用 `npm run test:js -- <路径>`。全量只在存在必须跨域验证、且定向用例无法覆盖的明确风险时评估。
4. 真实界面验证走隔离开发入口 `./run.sh`；需要重启本工作树时按仓库规则用 `scripts/restart-cogseed.sh`。先核实实际运行容器、账户、同步和服务端点。验证输出只收脱敏 ID、版本、状态、摘要和耗时。测试数据优先使用合成或已获准的隔离副本。
5. 每包完成后交付独立可审阅的本地变更和回执。推送 GitHub 需要本次单独授权。生产用户目录切换、外部服务部署及真实第三方业务动作使用相应独立授权。

```bash
git status --short --branch
git log -5 --oneline
git merge-base --is-ancestor ea25dce9 HEAD
git merge-base --is-ancestor 2578a5c9 HEAD
git merge-base --is-ancestor 995f0cb0 HEAD
git diff --check
```

| 决策 | 启用范围 | 决策前可做的工作 |
| --- | --- | --- |
| D1 Renderer 与构建 | 2026-12-08 用户授权修改经典 Renderer 与新增依赖规则，在本地建立隔离 React 19/Vite 候选版。按 W02 先交付实际页面与隔离 Electron 读回。生产入口与 esbuild Main/preload 构建切换按 W09 另行验收。 | classic 页面盘点、共享组件接线、Zod 契约、旧线形对照。 |
| D2 主宿主传输 | 更新 Runtime JSONL-only 规则并验证双传输真实宿主后，执行 W03 的默认 MessagePort 切换。 | 保留 JSONL，提取同一宿主通信接缝、验证 tool 回调和崩溃恢复，复用已存在的 worker 双接收。 |
| D3 业务存储与同步 | 获准引入业务 SQLite、选定驱动、确认元数据同步线形和单一写入方后，执行 W08 中 SQL 读写与激活。 | 文件域 inventory、确定性导入、隔离目标、全域回滚演练。 |
| D4 独立网关 | 桌面与协议负责人确定独立网关部署、认证、端点和实际支持通道后，执行 W05 的端到端接管及 W09 实机对端验证。Main 始终按客户端设计。 | 盘点旧 Main 实际监听及端点，解除新版 Main listener 依赖，建立入站授权、出站账本和本地回环证据。 |

D1–D4 的具体要求来自总设计第 1 节。将决策结果和验证提交记录在工作包回执中。终态启用条件未满足时，保留现状并记录剩余工作；继续可实施任务，无需等待整批决策。

## 1. 工作包总表

| 工作包 | 依赖 | 主要文件所有者与输出 | 验收 |
| --- | --- | --- | --- |
| W00 原版基线 | 无 | 只读源码和参考提交，产出入口、写入点、fixture 清单及现有证据 | A1–A8 的基准 |
| W01 共享 IPC | W00 | `src/shared/`、`src/main/ipc/personal-bot.ts`、`src/main/ipc/security.ts`；通用 IPC 变更经集成人 | A1、A2 |
| W02 导航与工作台 | W01；生产切换依赖 D1 | `src/renderer/` 和获准后的 `src/renderer-next/`，以及 Main 的入口选择 | A1、A5、A6 |
| W03 Runtime、任务和恢复 | W00；生产传输依赖 D2 | `cogseed_runtime/`、`cogseed_backend/` 与群聊运行持久化 | A2 |
| W04 KSTAR、Recall | W00 可盘点，集成等 W03 终态契约 | `kstar/`、`recall/`、BOT 规则、记录实际注入的边界 | A3 |
| W05 P3394 | W00 可盘点，集成等 W03 任务生命周期；实际接管依赖 D4 | `p3394_bridge/`、`p3394/`、`personal_bot_delegation.ts`、`p3394-gateway/` | A4 |
| W06 通用插件 | W01；页面与宿主集成等 W02/W03 对应接缝 | `plugins.js`、包/插件/OAuth、确认卡和审批 | A5 |
| W07 配套能力 | W00 可盘点，页面接口等 W01/W02 | 连接器、助手/技能/市场、KB、例程、产物和配置既有拥有者 | A6 |
| W08 存量迁移与回退 | W00 后可做 inventory 和隔离导入，封版依赖 W01–W07 业务契约，激活依赖 D3 | `paths.ts`、迁移协调器、文件/SQL repository 接缝、同步与回退工具 | A7 |
| W09 构建和整体验收 | W01–W08、D1–D4 | 打包、平台核对、端到端验收记录、缺陷和复测状态 | A1–A8 |
| W10 UI 设计与视觉验收 | W00 基线；逐页和 W02、W04–W07 一起交付；正式包随 W09 | [UI 设计](../specs/2026-12-08-bot-ui-design.md)、设计预览、组件结构记录与 Electron 截图 | 对应 A1、A3–A6、A8 |

### 统一执行顺序

W01–W09 的原复选项继续记录各自进度。新增 W10 三个 UI 交付项，落实到下表同一批次的实际页面。2026-12-08 启动时，原计划有 45 条未勾选，加上 W10 后有 48 条。各行使用下文的原编号，避免重复计数。

| 执行批次 | 同批设计和业务交付 | 验收后继续 |
| --- | --- | --- |
| 一　工作台和 Runtime | W01/W02/W03 先接原 Runtime 操作审批弹窗，再接群聊子任务表单、文件目录选择、会话与空间深链。对应设计稿和状态图纳入 W10。 | 按原账户、任务和输入核对批准、拒绝、过期、重放、取消及恢复。缺其中一项时记录受影响路径。 |
| 二　常用页面 | W07 按通讯录、知识库、例程、助手/市场、连接器与技能管理、设置和文件产物分小包。已接的 MCP、技能、空间和插件页面直接进入 UI 对照与控件补齐。 | 各页从导航点到原服务，保留真实读写和原对象渲染。 |
| 三　认知、协议和插件 | W04/W05/W06 接 KSTAR 审阅/形成/复用、P3394 真实对端互操作、通用插件 iframe 和 OAuth/旧确认。每条状态和操作按 UI 设计稿标出原所有者。 | 本地先验证支撑对象、原回执和失败态。实际服务、独立部署和生产切换依照 D1–D4。 |
| 四　存量和回退 | W08 继续剩余文件域，工作台覆盖迁移前后对同一对象的定位和状态。逐批核对当前账户、项目和空间。 | 文件对账、增量试迁与回退先走隔离副本；SQL、同步和激活依照 D3。 |
| 五　同版本验收 | W09 与 W10 在同一候选包完成 macOS/Windows 的业务、截图和键盘验证。 | 对照 A1–A8、W10 和 D1–D4 的已确认范围逐条签收。 |

## W00 原版基线和验证夹具

**现有入口**　`src/main/index.ts`、`src/main/ipc/index.ts`、`src/main/ipc/personal-bot.ts`、`src/main/paths.ts`、`src/main/util/project-layout.ts` 和 `src/renderer/modules/`。参考提交采用只读查看。

- [x] 核对并登记旧能力的入口、IPC 通道、服务、写入路径和关键身份，覆盖 A1–A8。P3394 台账区分适配器、实际启用和启动进程。
- [x] 从现有用例提取合成 fixture 形状，定义双账户及跨域关系、41 条用例和对账规则。
- [x] 登记已有证据及适用范围。历史测试记录与当前可复核源码用例分别登记。实际宿主工具、用户等待、迁移回退和平台验证由后续工作包取证。

**交付**　[W00 基线矩阵](../../acceptance-evidence/w00-baseline-20261208/README.md) 和 [fixture 形状与对账规则](../../acceptance-evidence/w00-baseline-20261208/fixtures.json)。实际跨代数据准备及运行仍归相应验收工作包。

## W01 共享 IPC 和账户边界

**修改**　`src/shared/personal-bot-thread-contract.ts` 与新增的相邻域契约、`src/main/ipc/personal-bot.ts`、`src/main/ipc/index.ts`、`src/main/ipc/security.ts`。以现有 preload 和真实客户端为线形权威。

- [x] `personal_bot.thread_page` 共享请求及结果 schema 已接到真实 handler，字段与原 JSONL 读取保留。提交 `2578a5c9`。
- [x] W01-A 把 `thread_status` 接入共享契约，保留空成功、真实回执、业务错误和账户守卫。DeepSeek 桌面端通过 6 项新 IPC 用例、54 项相邻回归和 TypeScript 检查。
- [x] W01-B 扩 `thread_search/tasks` 和 `list_bots/collaboration_availability`。新增线程域/目录域共享契约，保留省略与显式 null、旧任务缺字段、filter 错误和可用/不可用候选；DeepSeek 桌面端通过 11 项新 IPC/契约用例、157 项现有服务回归和 TypeScript 检查；含 availability 三字段白名单、tasks limit:null 和账户代次拒绝。校验位置在 IPC 和实际业务返回之间。
- [x] W01-C 先接 `thread_continue/thread_continuation_status` 共享契约，保留 `accepted/replayed`、`action:unavailable`、task/run/token 错误回执和可选 ID；2 项 continuation 契约/IPC 用例、57 项既有提交/续办回归和 TypeScript 检查通过。

- [x] W01-D 已接 `thread_pin/draft_*`、`groupChat.abort` 和 `actionApproval.respond`。定向契约与 IPC 用例 14 项、TypeScript 检查通过。
- [x] W01-E 完成 `groupChat.send`/`conversations.sendStream` 请求契约、`groupChat.abort`/`actionApproval.respond` 结果契约和流取消账户代次绑定。旧代次事件丢弃并显式 error/done。窗口销毁、渲染进程退出和应用退出走同一取消入口，释放订阅。`conversations-send-stream.test.ts` 20 项通过，含 3 种退出场景。
- [ ] 保持旧成功线形 `{ok,...result}`，保留业务错误字段及 typed 状态。新客户端只在本地转换表示。校验禁止来自 iframe 或不可信窗口的直接 IPC 调用。错空间、错 owner、过期 token 和无权会话的路径不得产生任务或更新任何回执。
- [ ] 定向验证已有线程、安全和提交用例。遇到新线形冲突，先在 IPC 复现并定位被影响的旧消费者。共享 schema 新增的 optional 和 nullable 逐一核对。

```text
输入  thread_page({ assistantId, filter: { kind: 'all-readable-spaces' } })
期望  原消息 ID、origin、可空 nextCursor 和不可读行种类
反例  all-readable-spaces 携带 spaceId → 拒绝，存储读取和派发为 0
反例  读取分页时账户代次变化 → 旧结果不可回到新页面
```

```bash
npm run test:js -- test/main/features/personal_bot_thread.test.ts test/main/ipc/security-trust-ipc.test.ts
```

**交付**　通道表与契约用例。每条记录既有消费者、请求/结果、状态事件、当前账户及 owner 判定、调用服务、失败动作。

## W02 导航和真实工作台

- [x] W02 隔离 Electron 工作台验证。DSH 沙箱无法初始化 Electron，Codex 宿主复测通过。同一用例保留导航、搜索、任务卡、草稿和发送的合成回执，并新增一次通过真实 preload 进入生产 `personal_bot.thread_page` 处理器的页面操作。界面回显原 JSONL 行，来源 `cid` 与消息 ID 均与隔离文件匹配。
- [x] W02-A 本地 React 19/Vite 候选版。隔离 macOS Electron 复用原 JS preload 和 BOT handler，验证原八项导览、助手目录、时间线原文与来源，以及助手切换后的迟到响应。
- [x] W02-B 空间范围和语言。隔离窗口通过真实空间服务核对空间选项，验证全部可读空间、指定空间和默认空间，以及切换空间后丢弃迟到页。preload 提供语言表，触发 `i18n-change` 后导航切换到英文。定向 Electron 用例 1 项通过，候选 JS 384.91 kB。生产窗口信任、分页错误重试和最终打包另有待验。[复测记录](../../acceptance-evidence/w02-a-react-candidate.md)
- [x] W02-C 会话搜索与任务卡读取。隔离 Electron 使用原会话索引和原 Runtime 任务写入器生成用例数据，经 preload 和 BOT handler 验证搜索命中来源、任务详情、全部/指定/默认空间，以及切换后丢弃旧搜索。候选构建和定向 Electron 用例均通过。[复测记录](../../acceptance-evidence/w02-a-react-candidate.md)
- [x] W02-D 工作台文本发送。隔离 Electron 使用原 JS preload、BOT 提交绑定、真实群聊写入器及回执读取。实测 IME 不发、双击一次提交、明确空间读回原消息、缺失流接受事件时从持久回执还原。夹具在模型执行前截停。[复测记录](../../acceptance-evidence/w02-a-react-candidate.md)
- [x] W02-E 工作台附件。隔离 Electron 使用原草稿 handler 与导入服务，核对切换发送空间清理旧选区、附件 revision 和所绑定空间一致、原会话读取文件字节一致、后续默认空间提交不带旧附件。系统选择器提供隔离路径，目录选择尚无实机证据。
- [x] W02-F 原生等待任务的文本续办和回执恢复。隔离 Electron 用原 handler 和控制器接入合成 Runtime，核对原空间、原任务及会话，双击只执行一次。模拟丢失接受回执，离开再返回仍从原 `thread_continuation_status` 查得接受，未新增任务。原表单、审批与群聊等待另验。
- [x] W02-G 原生等待表单。真实 Runtime 控制器、投影、原会话读取、续办 handler 和写入路径在隔离 Electron 通过。核对大小写敏感字段、必填、原 messageId/formId、双击幂等和回执查询。候选接入群聊子任务表单投影，群聊表单提交以及文件类表单仍待实测。
- [x] W02-H 运行中心真实任务列表、详情与 Runtime 状态。隔离 Electron 经原服务读回任务与 Runtime，验证切换任务时丢弃迟到详情，候选构建和定向验收通过。
- [x] W02-I 空间入口按原路径读取空间、模板来源、项目关联和会话列表。隔离 Electron 读回两个空间的原会话，核对绑定/未绑定项目的状态和模板版本，确认页面不呈现本机绝对路径。切换空间后迟到详情未覆盖新选择。[复测记录](../../acceptance-evidence/w02-a-react-candidate.md)
- [x] W02-J 运行中心原生任务中止。候选按任务详情的宿主动作标志显示中止，确认后调用原 `cogseed.task.action`。隔离 Electron 验证拒绝确认不发动作、双击一次派发、任务原 ID 变为 cancelled，相邻任务保持 completed。群聊中止尚需将 Dashboard 动作精确绑定原 run。[复测记录](../../acceptance-evidence/w02-a-react-candidate.md)
- [x] W02-K 运行中心群聊中止。宿主按原任务的 `groupChatRunId` 停止，已完成任务的迟到中止只读回执，运行存储在锁内保留已发布结果。同时保留原正在收尾的 run 中止和等待输入时的中止。隔离 Electron 中群聊根任务确认双击只请求一次，原 run 落盘为 stopped，同会话更新的 run 保留原记录。后端初测 37 项，修订后定向复测 13 项，候选 Electron 复测 1 项通过。[复测记录](../../acceptance-evidence/w02-a-react-candidate.md)

**修改**　`src/renderer/index.html`、`src/renderer/modules/{app-shell,personal-bot-navigation,personal-bot-thread,personal-bot-directory,connections,plugins}.js`。D1 明确后修改 `src/renderer-next/`、`src/main/index.ts` 的 Renderer 入口与生产构建。参考现版 `App.tsx`、`src/api/{bridge,client,turn-stream}.ts` 和 `components/layout/`。

- [ ] 将原页面操作清单映射到实际一级 rail、助手/空间列表、主时间线、工具栏和「连接与技能 → 插件」。共享页面控件按仓库组件技能接入并覆盖真实页面。开启编辑器、侧栏、插件 iframe 与 saved app 的来源检查沿当前页实现。
- [ ] 从读取接真实通道。进入工作台按助手和空间请求 `thread_page`，保留每行 `origin`。切换助手、空间或账户要清理请求、游标和选区。重新进入先查提交及续办 receipt，再从原游标补历史。使用同一 fixture 对照读取、分页和搜索。
- [ ] 接真实写路径。草稿和附件走 `thread_draft_*`，来源先绑定再走原发送总线；任务详情、审批、续办、取消分别回对应服务。验证双击、IME、离开页面再进入和拦截迟到事件。确认本轮只写一次消息、一次派发和原回执。
- [ ] D1 通过后移植 React 工作台。新客户端只导入环境无关契约以及真实桥。Electron 缺桥视为启动或配置错误；预览入口单独装配 fixture。沿原版导航逐页接上真实 IPC、键盘焦点和多语行为。经典入口用于隔离对照，通过构建清单选择生产入口。
- [ ] 用工作台的真实 Renderer 用例覆盖新增路径，关注双重发送、错误窗口授权和被移除的共享功能。React 前后分别对同一已有存量形状核对路径和接口。

```bash
npm run test:js -- test/renderer/personal-bot-thread.test.ts test/renderer/personal-bot-layout-electron.test.ts test/renderer/shared-ui-adoption-guard.test.ts
```

**交付**　带实际 IPC 的导航和页面，按旧入口逐项提供轨迹。仍受 D1 限制的切换单独记录。

## W03 Runtime 宿主、审批和重启恢复

**修改**　`src/main/features/cogseed_runtime/{worker-process,worker-entry,worker,protocol}.ts`、`cogseed_backend/{runtime-controller,host-tool-router,boot-recovery,task-store,event-store,result-delivery-store,result-delivery-reconciler,direct-native-form}.ts`，群聊 `run_store.ts` 和 `bus.ts` 仅在真实状态接缝需要时修改。

- [x] worker 接收侧同时支持 JSONL 和单个 MessagePort，提交 `995f0cb0`。
- [x] W03-A 提取 JSONL host transport 接缝（`host-transport.ts`），worker-process 保留进程生命周期/握手/恢复；新增 2 项接缝用例，worker-process/entry/port 17 项回归通过；握手失败路径显式 close transport。
- [x] W03-B 修复续办与取消竞态，核对迟到终态与冷启动恢复。目标 3 项和冷启动恢复 6 项通过。
- [x] W03-C planned worker 关联键改用任务创建 `requestId`，IPC action requestId 留在外层动作幂等；普通启动先等 deferred consumer 的真实首启，结果投递 fixture 改用命中 `updateCogSeedTask` 的 spy 并断言注入。planned/正常启动/投递/三条恢复目标定向用例通过，未再跑未变更整套。
- [x] 隔离 `90e5ca59` 对照复现剩余 3 项后，修复计划任务启动身份，并校准延迟运行断言和结果投递失败注入。当前 Runtime 控制器与冷启动恢复两份套件合跑 101 项通过。真实 Utility Process 宿主与平台验收仍属 D2 阶段。
- [x] 真实 Electron Utility Process 的隔离宿主工具夹具验证绑定的 `request_id/runtime_session_id/call_id`、取消传播和断开。修复 Runtime 端口关闭后 Utility Process 父通道仍留住子进程。MessagePort、JSONL worker 入口和 JSONL 宿主协议合跑 8 项通过。生产宿主切换和真实业务工具验收仍归 D2。
- [x] 定向复核 Kernel 只读并发、模型顺序、写屏障、外层工具超时、持久历史重读和结果读取等待。执行循环、transcript 和结果生命周期三份套件共 38 项通过，模型及工具使用受控夹具。
- [x] 修复宿主路由回归夹具。升级前的独立副本复现同一组 19 个失败。单例追踪表明测试模块能读到 `task-store` 替身，但宿主预检的动态导入拿到实际读取器，隔离目录无持久任务而返回 `current task scope unavailable`。改用原 writer 建立 task/session/request 绑定、接待会话和权限模式，验证真实活动绑定失效时派发被拒。原有自动批准、接待审批及作用域用例在隔离副本和当前工作树分别 24 项通过。生产校验沿用原实现。
- [ ] 从 `worker-process.ts` 提取同一宿主的传输接缝，分开发送帧、进程生命周期和协议解码。在 JSONL 路径保持版本 2 和 stdout 纯协议帧。准备握手失败、写入前断开、写入后断开、port 关闭时有在途宿主工具、重复终态的 fixture。
- [ ] 共用握手和绑定。一次 `run` 固定 `request_id/runtime_session_id` 对与单一传输，`call_id` 挂到该运行。回调只允许属于这一绑定的工具和权限。由宿主工具路由重查实际会话、路径、工具能力和审批；超时/用户取消向原调用传播，失联记录结果未知并进入对账。
- [ ] 把协议事件投影到原 task/run 和 result outbox。让 worker 退出时保留已经写入的真实票据。启动恢复先对账 outbox、修复直接表单、读取原后台证明，再处理活跃孤儿和 KSTAR 捕获；`waiting_user` 保留源和 token。给每个状态撞一次失败点，核对一次且仅一次的持久化转换。
- [ ] 用原 Kernel 用例核对能力保真。只读有界并行，写/外部操作形成屏障，结果按模型顺序提交。已保存 transcript 作为缓存前缀，当前任务输入置于整个请求的末尾。外层工具超时强制返回。Commander 独有 delegate/join，验证 `cogseed-result` 结构块缺失、缓存顺序和产物 `publish_outputs` 原路径/逐文件回执。
- [ ] D2 通过后，由专用宿主增加 Utility Process 启动。通过真实 Electron 连接候选 MessagePort，先握手再派发；切换前用真实宿主工具、等待确认、取消和宿主崩溃对同一 fixture 跑两种传输。仅在可证明未向 worker 交付的失败上降级，已交付或状态未知时从原业务对象恢复。
- [ ] 保存现有 JSONL 与候选默认传输的运行序列、`request_id/call_id`、真实 task/session/终态、结果去重和重启后的原等待。单独记录 Node、Electron-as-Node、真实 Electron 及候选包结果。

```bash
npm run test:js -- test/main/features/cogseed_runtime/worker-process.test.ts test/main/features/cogseed_runtime/worker-entry.test.ts test/main/features/cogseed_backend/runtime-controller.test.ts
npm run test:js -- test/main/features/cogseed_backend/boot-recovery.test.ts test/main/features/cogseed_backend/direct-native-form.test.ts test/main/features/cogseed_backend/result-delivery-store.test.ts
```

**交付**　原 Runtime 行为的同一执行路径、宿主 transport 及恢复回执。运行 pending 或后台时禁止切 transport 继续同一请求。

## W04 KSTAR、Recall 和规则复用

- [x] W04 基线对照和夹具修复。隔离 `90e5ca59` 与升级工作树均复现原 4 文件 16 failed / 88 passed 和一个未处理 rejection。修复隔离账户、BOT 派发依赖和正式交付来源的测试夹具。4 文件共 104 项通过。原生任务来源 5 项通过。群聊实际提交与正式交付入口 4 项在定向复测通过，较广合跑有一次首例 Run 失败，已保留 actor 诊断。来源、授予代次和独立凭证的生产校验沿用原实现。
- [x] W04-D 候选认知资产页读回已持久化 KSTAR episode。隔离 Electron 区分加载中、待确认、缺审阅和旧记录缺状态，切换后丢弃迟到审阅。审阅写入与形成分别见 W04-E 和 W04-F。[复测记录](../../acceptance-evidence/w02-a-react-candidate.md)
- [x] W04-E 候选 KSTAR 复盘提交四种原处置。DeepSeek Desktop 第 50 轮实施。Codex 增加原审阅版本和存储 CAS，隔离不同账户，修复运行会话到原任务轨迹定位，补窄窗返回与焦点。原闭环和沙盒 Electron 共 47 项通过。形成、版本撤销和下一任务复用仍按 W04 验收。[复测记录](../../acceptance-evidence/w02-a-react-candidate.md#w04-e--w10-kstar-review-and-trace)
- [x] W04-F 形成消费、原生恢复与 Recall 来源证明。DeepSeek Desktop 第 55 轮接实证回归。Codex 校准原群聊及原生 owner 夹具，统一草稿准备、写入和回执读取的源 revision。清除内容后的候选凭原独立回执返回 suppressed，不恢复清除的数据。三份套件 83 项通过，含重复终态、跨日重开、持久化中断及同一候选复用。正式版本撤销 UI 和下一次真实任务注入仍归 W04。

**修改**　`src/main/features/kstar/{task-closure,review-service,formation-adapter,formation-receiver,formation-consumer,formation-recovery}.ts`、`src/main/features/recall/kstar-formation-provenance.ts`、`personal_bot_rules.ts`、`cogseed_backend/runtime-asset-context.ts`。KSTAR/Recall IPC 页面边界由 W01/W02 集成。

- [ ] 从 Runtime、群聊及 P3394 终态入口追到 capture 和 episode，核对作用域、原任务、actor、要求和时间。P3394 bridge 的 close hook 只保存内存对象，适配器还可能有单独的 runtime-close 路径。逐通道核对实际持久化入口。缺失时将原协议/本地任务绑定接入持久化终态采集，再测双重投递与重启去重。
- [ ] 真实审阅与形成。保留 `kstar.review.*`、形成引用和提案草稿。按原证据、角色、草稿哈希、版本和现有判定升级形成；不同处置保留其决策状态。用失败注入让任务已经终态、形成关联尚未提交，重启后从同一来源补写。
- [ ] 迁移 Recall 候选、投影审批、技能候选和 BOT 规则确认。保留来源、资产版本、空间/助手范围、授权代次和撤销。晚返回的草稿按当前授权检查，重复事件复用原版本。
- [ ] 用下一次真实任务检查 `runtime-asset-context.ts` 的实际注入和原规则解析。记录已用版本、来源和省略项。撤销资产或切换不匹配空间后，同样输入的候选不出现在真实上下文。另核对夜间提取、自动关闭与失败诊断的原启用入口。

```bash
npm run test:js -- test/main/features/kstar/task-closure.test.ts test/main/features/kstar/formation-recovery.test.ts test/main/features/recall/kstar-formation-provenance.test.ts test/main/features/cogseed_backend/personal-bot-rule-injection.test.ts
```

**交付**　一条可跨重启追踪的 `taskId → episodeId → review/reference/draft → assetId/version → runId` 证据链，加上拒绝、撤销及错误空间的真实结果。

## W05 P3394 通道、任务与回执

**修改**　`src/main/features/p3394_bridge/{app-wiring,registry,delegation-ingress,conversation-runtime,service-execution-associations,background-job-store,outbound-outbox,outbound-hub}.ts`、`src/main/features/personal_bot_delegation.ts`、`p3394-gateway/gateway.cjs`。Main 启停由 `src/main/index.ts` 的集成人接入。

- [x] 核对旧 Main 实际监听行为。默认绑定 `127.0.0.1:8444`，默认端口冲突时选空闲端口，显式配置冲突时报失败。修复监听失败仍发布出站 hub，以及失败实例遗留接收器和恢复定时器的问题。真实本地端口冲突、托管网关恢复、委派入站及发件箱共 13 项通过。独立网关对端与外部通道仍待 D4。
- [x] `startP3394AppBridge` 复用内核注册、入站鉴权、委派与出站账本，使用宿主传入的连接和收帧接口。旧 HTTP 监听、端口回退与托管 CLI 网关恢复留在旧版启动路径。进程内夹具验证整个桥不绑定端口，未认证帧不进入注册表，关闭释放订阅。双本地网关进程经旧启动路径转发回执通过。P3394 共 15 项定向验证通过。
- [x] W05-D 运行中心经 `p3394.execution.list/read` 读取本机执行记录。隔离 Electron 用原 writer/reader 核对本地 CLI 类型、会话定位和终态，确认页面没有把共用执行记录显示成对端回执或连通状态。[复测记录](../../acceptance-evidence/w02-a-react-candidate.md)

- [x] W05-E 进程内旧协议往返。DeepSeek Desktop 第 51 轮实施。Codex 将错 Peer 拒绝约束到本账户的协议任务与会话，在本地 Bearer 回执进入自动注册前拒绝。回环实际输送落 outbox，原委派待处理保持到业务回执。持久化原任务在桥重启后读回，同一回执重复应用一次。5 文件 47 项通过。独立网关、外部对端和真实服务授权留待后续验证。

- [ ] 逐通道记录 adapter、进程、配置来源、认证、回执和恢复能力。用旧代码核实默认 8444 和失败时的回环降级。将原 `app-wiring.ts` 的业务注册、授权、入站分发和 recovery 与 listener 初始化分离。新版 Main 使用领域入口和客户端；无网关连接时本机功能仍可用，网络动作明确报告不可用。
- [ ] 先用进程内协议 fixture 搭完整往返。校验 registry/真实 Peer 和 service grant，区分回复、委派回执、唤醒、审批和无法归属。委派先固化父任务、原 Peer、协议 task/session/message/sender 与幂等键，回执查询和更新用已保存绑定。拒绝错账户及错 Peer，不泄漏原任务内容。
- [ ] 拆清网关输送确认与业务结果。对 `pending/delivered/failed/cancelled/awaiting_reconciliation` 逐项验证允许的转换，测试发送后断线、重复事件、终态晚到、运行中取消和对象过期。遇不明确派发时查询原协议任务，重连按已确认 cursor 续读；保留消息去重及 outbox，避免重发业务动作。
- [ ] D4 通过后实现独立网关。网关负责外部监听、认证、持久化待交付帧和对象转送，Main 客户端使用批准的传输建立连接。入站帧附 `channelId/cursor/authenticatedPeer/envelope`，Main 写完业务决定后确认网关消费；结果和状态走既有 outbox。区分连接证据、业务接受和终态；轮询或流式方案均需保留断连恢复语义。
- [ ] 按通道用真实对端核验会话、执行、取消、重连、唤醒审批和对象取回。在候选包测 Main 无本地 listener，网关离线时 UI 有明确状态，未确认消息可在重连后恢复。既有执行记录、校验、复用回执与协议事件页面保留真实数据。

```bash
npm run test:js -- test/main/features/p3394_bridge/delegation-ingress.test.ts test/main/features/p3394_bridge/outbound-outbox.test.ts test/main/features/personal_bot_delegation.test.ts
```

**交付**　通道/进程台账、网关部署清单、各通道真实对端凭证、父任务和出站/入站去重链路。只断言已独立验证的通道、能力和平台。

## W06 通用插件与旧确认面板

- [x] W06-A 验证停用插件立即拒绝运行及配置保存。在异步凭据查找后复核账户代次和插件安装记录，运行结果的文本及结构化数据均脱敏。`plugin_ui.test.ts` 20 项通过。
- [x] W06-B OAuth 旧回调。相同账户、代次和 state 的回调共享换码结果。换码和绑定查询返回后重新检查 pending，避免断开后恢复旧凭据或覆盖新的授权流程。`plugin-oauth-flow.test.ts` 74 项通过。
- [x] W06-C 旧确认条件。卡片记录 `confirm_op`、`confirm_payload_hash` 和原时间。不同的并发决定返回冲突。卡片落盘失败后用同一 `submit_request_id` 恢复群聊的已接受回执。确认卡用例 13 项和真实群聊持久化提交用例 6 项通过。EduSeed 第三方执行终态与授权关联仍需实测。
- [x] W06-D 隔离 React 候选接通「连接与技能 → 插件」。macOS Electron 以真实包写入器安装临时无依赖包作为前置数据，随后在界面核验版本、启停、取消后保留包和确认移除。移除后核对注册行和包目录，测试 1 项通过。[复测记录](../../acceptance-evidence/w02-a-react-candidate.md)
- [x] W06-E 候选页面内安装确认与真实 `packages.install`。隔离 Electron 验证取消后零提交、来源和包名预览、重复点击只有一次安装、注册表和文件确认后显示成功。系统目录选择使用隔离路径回执。
- [x] W06-F 候选插件详情接回配置状态、原配置保存和显式健康诊断。隔离 Electron 模拟身份平台，验证写入后身份读回、密钥输入不回显、真实 `run-skill.cjs` 返回健康结果、停用后隐藏诊断。候选构建和定向 Electron 用例通过。
- [x] W06-G 候选插件授权入口、状态推送、撤销和手工配置回退。隔离 Electron 验证手工密钥状态可切换授权、重复点击一次发起、匹配包推送触发原状态回读、未提交表单保留、单会话撤销后回退。浏览器与平台回执合成，实机深链待验。
- [x] W06-H 候选通用插件 iframe。DeepSeek Desktop 第 53 轮实施。Codex 复核包、原生窗口、精确来源、当前账户与版本，切换页或停用后撤销宿主。原 UI 解析器拒绝链接根目录越界，保留原声明并独立报告界面可用性。真实临时包的已声明命令经原 runner 执行，回包内页面的结果已经脱敏。插件、沙盒 iframe 与旧工作台定向 23 项通过。[复测记录](../../acceptance-evidence/w02-a-react-candidate.md#w06-h--w10-installed-plugin-ui)
**修改**　`src/renderer/modules/{connections,plugins}.js`、`src/main/features/{packages,plugin_ui,plugin_oauth_flow,action_approval}.ts`、`src/main/features/group_chat/confirm-cards.ts`、`bin/cogseed-pkg.cjs`、现有 `packages.*` 和 `groupChat.sendConfirm`。参考 `04cac15` 的 `src/main/domains/plugin-runtime.ts` 与 `test/backend/plugin-{runtime,legacy-confirm,authorization,lifecycle}.test.ts`。

- [ ] 在原页面按包名、状态和已装版本读 `packages.list`，分别接安装、启停、移除和已声明方法。包命令及注册表仍由原写入器负责。安装只有实际注册与文件一致才显示成功，依赖授权沿用原路径。异常后重新核对文件树、注册表和技能缓存。
- [ ] 接 `packages.ui.info/invoke/save-config`。验证 iframe 来源、包声明方法、参数、启用状态、实际运行权限与配置。凭据只沿对应服务读取和注入，UI 收到脱敏状态。停用后既有页面不能继续调用，刷新后显示实际状态。
- [ ] 接 `packages.auth.status/start/disconnect/callback`。以已安装包和已保存平台地址发起，回调绑定账户、包、state 与当前 OAuth 代次。记录旧回调、断开后回调、换账号回调和重复回调的结果。验证真实深链及本地合成 callback 两条入口。
- [ ] 用 EduSeed 历史确认卡核对 `submit-project/publish-challenge`。宿主取原 `cid/artifactId/op` 与不变参数，关联授权代次。先持久化原确认或取消决定再按业务条件执行，执行回执回原卡片。重复确认只读已有 receipt，网络未知可查询，不重复提交。
- [ ] 在隔离包注册和合成服务执行 UI 到宿主的验证。工单只记录通用插件能力。具体交易插件需要已识别的包、上游及测试权限后从独立场景进入。

```bash
npm run test:js -- test/main/features/packages.test.ts test/main/features/plugin_ui.test.ts test/main/features/plugin-oauth-flow.test.ts test/main/features/group_chat/confirm-cards.test.ts
```

**交付**　旧入口兼容映射、通用插件安装/运行/授权回执、旧确认卡身份和重复操作证据。

## W07 连接器、技能、知识库、例程和配套能力

- [x] W07-A 同 ID 自定义技能优先：`skill-registry` trusted loader、metadata loader、group-chat 可读根和 `skills.ts` 目录统一改为 custom-first；空/删除自定义目录回退 marketplace。`skills` 定向 3 项与 `agent.skill_list` 三态 15 项通过。禁用同 ID 的 source-aware 回退仍未单独建模。
- [x] W07-B 候选「连接与技能」接回 MCP 与工具、技能目录。DeepSeek 桌面第 41 轮实现，隔离 Electron 经原 preload 和列表读取器核对已停用状态、自定义来源、记录中的连接状态、键盘切换及插件旧流程。页面触发的连接器和技能通道只有 `connectors.list`、`skills.list`。接入、授权、工具调用和技能写操作仍待实施。[复测记录](../../acceptance-evidence/w02-a-react-candidate.md)
- [x] W07-C1 候选通讯录目录、申请和详情。DeepSeek Desktop 第 45 轮实现；Codex 接回共享页签与键盘行为，调整模块布局，补双账户迟到响应、窄窗焦点和截图。隔离 macOS 下通讯录与工作台回归 2 项通过，最终布局复测 1 项通过。[验收记录](../../acceptance-evidence/w02-a-react-candidate.md#w07-c1--w10-contacts-and-history)
- [x] W07-C2 联系人申请、通过和拒绝、移除和默认接待。DeepSeek Desktop 第 46 轮实现；Codex 修复号码查找的旧响应与重复查询，加入原生模态和焦点恢复。原联系人 writer 读回，通讯录和工作台回归 2 项通过，定向视觉复测 1 项通过。[验收记录](../../acceptance-evidence/w02-a-react-candidate.md#w07-c2--w10-contact-requests-and-reception-settings)

- [x] W07-C3 联系人对话从通讯录详情进入。在隔离候选选择原会话或新草稿，通过原 outbound owner 发送。DeepSeek Desktop 第 47 轮实现；Codex 补同一会话多次发送、未知结果保留原请求、重试零重复投递及账户切换。沙盒 Electron 定向通过。真实 Hub 与客户端完整接待仍归 A6。[验收记录](../../acceptance-evidence/w02-a-react-candidate.md#w07-c3--w10-contact-conversations)

- [x] W07-D1 候选知识库入口接个人库目录、原索引快照与文本原文。DeepSeek Desktop 第 48 轮实现，Codex 补迟到预览、索引增删通知重读和两种尺寸证据。候选构建与知识库、通讯录、工作台三项隔离 Electron 定向通过。[验收记录](../../acceptance-evidence/w02-a-react-candidate.md#w07-d1--w10-personal-library)

- [x] W07-D2 个人库新建、导入文件和目录、重命名与删除确认。DeepSeek Desktop 第 49 轮实现。Codex 发现并复现原 Main 选择器返回后才取得活动账户的竞态，在对话框返回和文件发布前复查原账户代次，并将删除绑定到原 IPC 账户。合跑原 IPC 与候选 KB 沙盒 Electron 共 5 项通过。空间目录及发布仍按 W07 验收。[验收记录](../../acceptance-evidence/w02-a-react-candidate.md#w07-d2--w10-personal-library-writes)

- [x] W07-D3 恢复个人库重复文件确认与同目录副本。单次凭据绑定账户代次和原文件内容，确认后独占发布，防止并发覆盖。原知识库测试 61 项通过。沙盒候选验证取消零提交、双击只写一次及原件和副本读回。[验收记录](../../acceptance-evidence/w02-a-react-candidate.md#w07-d3--w10-personal-library-duplicate-imports)

- [x] W07-D4 空间知识库读路径。候选在个人库和原空间库之间切换，通过原树、索引快照、事件流和文件读取定位相对路径。两个真实隔离空间的同名文件、迟到预览和切换隔离经沙盒 Electron 验收。空间写入和共享发布仍待。[验收记录](../../acceptance-evidence/w02-a-react-candidate.md#w07-d4--w10-space-libraries)
- [x] W07-E1 自动化页读取原计划、归属设备和回执。DeepSeek Desktop 第 54 轮实施。Codex 将事件订阅绑定账户，界面从原账本区分已读取、缺回执与待核对，窄窗恢复焦点。沙盒 Electron 使用原创建、回执和事件入口验证读路径。[验收记录](../../acceptance-evidence/w02-a-react-candidate.md#w07-e1-e2--w10-automation)
- [x] W07-E2 在候选页通过原服务启用和暂停。DeepSeek Desktop 第 56 轮实施。Codex 将确认绑定原状态、设备、更新标记和活动账户，保留依赖拒绝明细。隔离 Electron 验证写后读回、重复点击、旧确认、归属设备和切账户取消。新建/编辑、立即运行与补跑入口仍待。[验收记录](../../acceptance-evidence/w02-a-react-candidate.md#w07-e1-e2--w10-automation)

- [x] W07-F1 连接器与技能启停。DeepSeek Desktop 第 57 轮实施。候选经原 writer 写入后重读原列表，分别显示启用和连接状态。沙盒 Electron 验证旧停用记录、技能来源、重复确认、读回不匹配和切页迟到。安装/编辑、连接 OAuth 与运行授权仍待。[验收记录](../../acceptance-evidence/w02-a-react-candidate.md#w07-f1--w10-connector-and-skill-controls)

**修改范围**　按下表从原所有者接入。没有变更需求的基础行为用原入口核对。

| 项目 | 入口与实施任务 | 必验证的行为 |
| --- | --- | --- |
| 通讯录 | 沿原 `contacts-page.js`、`contacts.js` 接原 `contacts.*` 和 A2A 会话 owner。先交付联系人、申请、往来和默认接待配置，再接原会话定位和明确收件人的发送草稿。设计和状态稿见 [通讯录设计](../specs/2026-12-08-bot-ui-design.md#通讯录)。 | 联系关系、收到与发出申请、过期与业务拒绝按原服务判定。旧账户和旧联系人响应隔离，移除后保留原允许查看的历史。现有会话续接和新建草稿继续保留原收件人及归属。 |
| 连接器 | `src/main/features/connectors/{manager,mcp-client,tools-adapter}.ts` 与 `src/renderer/modules/connectors.js`。接实例、授权、启停、配置和工具枚举。保留所属 OAuth/deep link 以及 `secrets_enc`。 | 真实实例可用、撤销变更立即生效。显示仅脱敏信息；作用域/连接状态不满足时工具不暴露，副作用按原授权。 |
| 助手、技能与市场 | `src/main/features/{agents,marketplace,marketplace_installs}.ts`、`src/main/model/core-agent/skill-registry.ts`、`bin/run-skill.cjs`。原 loader 以平台优先，按当前 AGENTS 规则调整同 ID 选择。 | 同 ID 当自定义可用时采用其身份与内容，删除或禁用后按规则恢复平台选择。核对 `skill_list` 三态、已装版本和原运行入口。 |
| 知识库 | `src/main/features/{contexts,kb_indexer,kb_vector}.ts` 与现有 `kb.*`。保持源文件及原 KB 访问工具，按设备重建向量索引。 | 跨项目/空间访问受限；旧源可读并核对字节；真实索引可重建，查询返回同一 scope 的来源。 |
| 例程、后台与调度 | `src/main/features/auto_tasks.ts`、`personal_bot_routine_runs.ts` 与 `autoTasks.*`、`personal_bot.routine_*`。保留设备、时区、原计划发生时间、领取和对账规则。 | 两设备竞争只执行一次；错过发生时间、夏令时、重启和未知结果按原状态处理；回执可重放查询。 |
| 审批、文件、产物与应用 | `src/main/features/{action_approval,chat_attachments,chat_artifacts}.ts`、`src/main/util/project-layout.ts`、`src/main/index.ts`。原代码可解析会话产物。用现有产物拷贝和回收条目形状新增 Saved Apps 入口、归属解析和分叉路径。 | 原卡片、文件、产物按原归属打开；会议 `publish_outputs` 和新 `_vNNN` 保留。保存应用经专属 `appId` 打开，编辑进入新的会话/附件分叉，受原 iframe 信任边界约束。 |
| 配置和 CLI | `src/main/features/{users,config}.ts`、`src/main/features/local_agents/runner.ts` 和现有设置入口。 | 账户/模型/权限配置按原 cloud/local 读写，机器绑定材料和外部可执行路径按原入口验证。CLI 调用和后台回执能查回原任务。 |

- [ ] 用 W00 矩阵逐行核对真实用户入口和实际业务动作。每行附成功、受限或过期的证据。
- [ ] 选择改动影响的最小用例。例如连接器和例程链路分别使用下列路径，其他行复用 W00 基准用例。有新增跨层风险再补针对性测试。

```bash
npm run test:js -- test/main/features/connectors/manager.test.ts test/main/features/personal_bot_routine_dispatch.test.ts test/main/features/auto_tasks-sync.test.ts
```

## W08 数据迁移、同步、激活和回退

**现有所有者**　`src/main/paths.ts`、`src/main/util/project-layout.ts`、`src/main/features/users.ts`、`src/main/features/cogseed_backend/{migration-journal,migration-types}.ts` 及各域服务。建议新增账户协调器与契约到 `src/main/features/cogseed_backend/account-migration.ts`、`account-migration-types.ts`，与现有 session journal 相邻。新增的可执行入口默认只处理显式的隔离目标，先做到可复跑再接账户启动。

### W08.1 盘点、预检与版本

- [x] W08.1-A 新增只读 `account-migration-inventory.ts`：显式/授权根 realpath 与别名拒绝、`sourceIdHint`（未确认为主键）、重复 basename 不合并、`maxEntries` 截断与 `complete/partialReason`；5 项隔离 fixture 用例和 TypeScript 检查通过。
- [ ] 读取原版 path helper 和真实 resolver，输出按账户/域分组的源清单、版本、摘要和引用。每条有相对路径、对象 kind、源 ID、作用域、原 hash 和处理动作。检查 `realpath`、UID 根、版本和允许的文件类型。项目归属从原索引读取。
- [ ] 用参考版 `legacy-import.ts` 与 `legacy-domains.ts` 对照漏项。直接保留原真实 Runtime 身份；无证据的历史 HTML 可关联展示，标为非执行历史。检测 `cognition/assets.json` 和 `cognition/cognition-store.json` 的实际形状及域归属。兼容记录按源版本转换。
- [ ] 完成隔离 fixture 的跨域引用图。原消息、task/run、待确认表单、附件、KSTAR 资产/撤销、P3394 回执、例程、插件和连接器各能查回原 owner。用第二个账户证明拒绝越权。凭据仅做拥有者提供的可用性或重新授权检查。

### W08.2 账户级 journal 和批次提交

- [x] W08.2-B 索引读取兼容 `_index.json` 的 `array` 或 `{items}`。只发布读回校验通过的会话行，按已发布子集核验索引摘要。其他数据域的同 ID 条目不能作为会话证明。
- [x] W08.2-C 新增 `retryAccountMigrationFiles` 显式 checkpoint：仅对 target-conflict/unreadable/hash-mismatch 重试；damaged 源需重新 preview；`complete=false` 不被当完成。
- [x] W08.2-D journal、账户/域目录和最终文件写入前逐层 `lstat`；目标内 `.cogseed-migration`/子目录 symlink 别名拒绝。10 项隔离用例通过。
- [x] W08.2-A 第一切片：账户级完整 scope 校验、journal 内容/路径校验、账户+目标串行锁、真实授权根与目标别名检查、确定性 `cloud/chats` 会话文件映射、最小 `_index.json`、隔离导入与 verify。不伪造 session，不接 SQL/同步/激活；其他域标 `pendingDomains`。14 项隔离 fixture 用例（scope 冲突、并行写、目标别名、断点、同 ID 跨空间、damaged、`{items}` 索引、显式 retry、目标路径别名、verify-before-index、目标 JSONL/journal 软链拒绝、原 chat reader 读回、账户配置原 reader 读回）和 TypeScript 检查通过。
- [ ] 账户 journal 键包含 UID、源代次、目标 schema 版本和本次迁移 ID。域级条目记录阶段、源和目标摘要、已到水位、条目映射、失败和重试。已有 journal 与本轮输入不一致时拒绝复用旧 checkpoint。会话域复用现有 source/target session journal。
- [ ] 用现有 `fileEditLock` 保护同账户激活状态和 journal。按 `preview → validate → transform → write → verify` 执行。对象有原 ID 直接保留，缺失时用源 kind、稳定源身份和位置派生；模块读取时区分 `undefined`、`null`、空值和墓碑。未经授权的可执行历史仅以证据落档。
- [ ] 写隔离目标时，条目映射和 checkpoint 必须可对账。检验后推进进度。损坏记录保留源字节、相对路径、原 ID 和原因。一次未通过的条目下次可重试。根据目标对象身份和摘要判定写入是否已完成。重复执行保持业务对象、顺序和副作用计数一致。

### W08.3 各域分批导入

- [x] W08.3-A 隔离账户配置：只迁移 `cloud/config/preferences.json`，目标同路径；其他 config 文件保留 pending；用原 `readPreferencesForUser` 在目标根真实读回。源文件字节保持不变。
- [x] W08.3-B 合成助手/空间最小拆分：迁移 `cloud/agents/<id>/agent.json`、空间 meta 与 `.space-id`，保留 id、`extra_agents` 和源字节；`getAgentForUser`/`getSpace` 读回。覆盖目标命名空间别名、中断改写后显式 retry。`project_dir`、空间内容目录、会话成员和其余 agents/spaces 文件保持 pending，未做完整空间迁移。
- [x] W08.3-C 最小 Runtime 任务回执：原 `createCogSeedTask` 创建 task/session/event 流，迁移 `cloud/cogseed/tasks`、`sessions`、`task-events`；原 `readCogSeedTask`/`readCogSeedTaskEvents` 读回，重复 import 不改事件字节，事件 sequence/type 保持。其他 `cogseed` 域保留 pending。

- [x] W08.3-D 身份/引用核验：agent/space/task/session 文件名对记录 id，ownerId 对账户；`.space-id` 必须命中唯一当前账户 space meta，冲突/缺失落 failed；Runtime event 校验 schema、taskId、sessionId、递增 sequence；坏引用不复制、源不变。原 `readCogSeedSession` 读回；最小 request claim 迁移并用 `readCogSeedTaskByRequestIdStrict` 读回，不触发执行。

- [x] W08.3-E 跨文件归属：预览先建立已核验 identity 的 session/space-meta/task 映射；event.sessionId 必须是其 task 原 session，claim.requestId 必须是其 task 原 requestId，marker 只关联已核验 meta。导入按 session→task→event/claim、meta→marker 排序，父项冲突时子项 `parent-not-migrated` 且 phase 回 `write`，显式 retry 可续。两条 writer task 的合法但错引用回归拒绝，源字节不变。

- [x] W08.3-F 真实空间会话：只迁移已核验 space meta/.space-id 空间的 `chats/_index.json` 与 `<cid>.jsonl`；每空间独立索引，兼容 array/`{items}`，只发布目标字节验证通过的记录。两个同 CID 不同空间隔离读回；目标冲突时空间索引不发布，retry 后完成。原 `listSpaceConversationsLight` 读回；原 `getMessages` 只解析 `cloud/chats`，显式登记不支持空间路径的冲突，不合并、不伪造全局索引。

- [x] W08.3-G 空间会话原文读回：`chats.getSpaceMessagesPage(userId, spaceId, cid)` 先验 space、空间索引行、resolved 文件位于空间内容目录且非 symlink，再读 JSONL；旧 `getMessages(cid)` 语义不变。迁移夹具用该真实域入口读回两个同 CID 空间原文，错空间/错账户返回空，目标源/索引字节无变化。现有生产调用未提供显式 spaceId，故未强接 IPC；空间消息入口的 UI/Renderer 绑定仍缺，登记 pending。

- [x] W08.3-H 空间原文入口加固：`getSpaceMessagesPage` 逐层验证 spaces root/contentDir/chats/index/JSONL 真实目录与文件，marker 必须等于 spaceId，拒绝 symlink alias、tombstone 和同空间重复 cid 索引行；使用 `createReadInputProof` + `fileEditLock`，读取前后不产生字节副作用。alias/重复行/tombstone 定向用例通过。

- [x] W08.3-I 助手常用列表与隐藏状态：仅迁移 `cloud/personal_bot/assistant-shelf.json` / `assistant-shelf-visibility.json`。保留 agentIds 顺序、显式隐藏、缺失 visibility 的读者空语义；损坏/非法隐藏引用使 shelf 与 visibility 均失败，绝不降级为空。visibility 作为 shelf 的父项（同域），目标冲突时 shelf `parent-not-migrated` 可重试；真实 shelf writer/reader 隔离夹具 4 项通过，其他 personal_bot/敏感 config 保持 pending。

- [x] W08.3-I2 常用助手目录对账：真实 `createPersonalAssistantForUser` + `addPersonalBotShelfId` + `setPersonalBotShelfVisibility` 生成可见、隐藏和源内合法旧 id；`shelfReferences` 关联已迁移用户 Agent 为 `verified-user`，旧/marketplace/builtin 无 Agent 条目为 `unverified-missing` 并保留 warning。隐藏旧 id 的 tombstone 原样保留，不重建 Agent、不提升权限；目标 `listPersonalBotBots` 只交集可见已迁移 Agent，`readHiddenPersonalBotShelfIds` 保留隐藏集合。损坏 visibility 仍双失败。定向 5 项通过。
- [x] W08.3-J Runtime 结果回执队列的隔离迁移。DeepSeek 桌面第 39–40 轮实现，Codex 宿主复核。复用原回执校验、精确 task/session/execution/cid/agent 与当前账户归属；目标绑定与 V2 代次在写入前复核。原回执经临时文件原子发布，已有不同内容保留冲突。用原 reader 读回待恢复任务、活跃 session、原回执内容及对话代次。故障覆盖源引用错误、目标父项冲突、旧 V1、目标代次变动可重试、路径别名和已有同名回执。V1 保留历史形状，项目/空间路径缺原绑定读者证明的记录待处理。合跑迁移与盘点 46 项通过，最终原子发布切片 9 项通过。仍待业务 SQL、正式激活和真实投递恢复验证。
- Codex 对共用迁移日志与写入顺序复测。账户文件迁移 33 项、盘点 5 项通过。
- [x] W08.3-K KSTAR episode 与审阅原字节迁移。DeepSeek Desktop 第 52 轮实施。Codex 接入原读者校验，拒绝未知版本、错 owner、错文件名、残缺记录和父项冲突，断点重试前复核目标 episode。原 reader 在隔离目标读回原 ID 和历史缺失的可选字段。迁移及盘点共 53 项通过，类型检查通过。其余 KSTAR 集合、Recall 与正式激活仍属后续批次。

- [x] W08.3-H 项目元数据：迁移 `cloud/projects/<pid>/project.json`，校验 project_id/owner；`space_id` 只有命中已核验 space meta 才建立关联，否则 `project-space-association-unverified` 且不写目标。原 `listProjectIds`/`projectMetaFile` 和 `getSpace` 两份读取证据通过；源字节不变。其他项目内容 pending。
- DeepSeek 桌面第 21 轮记录 `account-migration-files.test.ts` 共 28 项通过。该轮回执为执行方证据。

| 批次 | 源对象和目标 | 完成条件 |
| --- | --- | --- |
| 1 基础与消息 | 助手、空间、项目、配置、shelf、会话及消息，目标对应身份、时间线和归属关系 | 用原入口重读，ID、范围、消息排序和分页一致；检查空/缺、历史无空间和重复记录。 |
| 2 执行与结果 | Runtime 原 session/run、群聊 run、任务事件、BOT 提交、结果 outbox、审批和表单、附件/产物引用 | 原等待能续办；未知结果可对账；存量附件和产物按摘要、来源及旧链接核对。旧调用无可执行副作用。 |
| 3 认知与互操作 | KSTAR/Recall、认知资产版本和授权、规则、P3394 委派/服务关联/后台/cursor/outbox | 所有版本、撤销、跨域关系完整；重启还能按原 Peer 对账；无法核实记录保留源和处理原因。 |
| 4 配套与本机 | 例程配置和本地 run、包及市场、技能、连接器实例/密文、KB、保存应用、设置和设备状态 | 保留原 cloud/local、负责人和运行关系；凭据和本机路径可用性单独检查；缓存与 KB 向量索引按原入口重建。 |

### W08.4 D3 通过后接 SQL 与同步

- [ ] 将第 8 节逻辑表落实为迁移 schema。按账户打开本机 DB，业务 ID、scope、关系、唯一键和墓碑按领域映射。先接只读投影对照，后通过领域 repository 接缝切写入。每个域只保留一个有效业务写入方。原附件、产物、审计正文和受路径管理的资料继续走原 resolver。
- [ ] 业务元数据、幂等键、同步及文件处理 outbox 在同一事务提交。涉及正文时，先按现有安全路径和锁写临时文件并校验摘要；提交后由所属服务完成文件落位和持久化发布。读端只展示已发布对象。进程在各阶段退出时，从 pending 的对象/版本/摘要补齐或进入冲突报告。
- [ ] 接现有同步传输的版本化对象。同步内容限对象类型及 ID、获准同步的载荷、scope、版本、来源设备、删除状态和授权范围。各域接收时做版本/去重后提交，已过期变更不可恢复已撤销对象。验证旧设备写入、重复投递、离线两设备冲突及重启；DB/WAL、设备账本和凭据保持本地。无法协调旧设备写入时，保持账户的原文件写入源并报告受影响设备。

### W08.5 激活、恢复及逆向回退

- [ ] 在隔离账户先停新任务、例程及旧/新版同步写入，按业务状态排空或保留等待。固定源水位，补迁最终增量，核对计数、摘要、关键引用与授权。发布带代次的单一激活指针，再开放新 repository 和恢复流程。指针决定重启后的写入源。
- [ ] 注入三处崩溃。发生在激活前时，用原源继续并可重跑；发生在指针写后时，重启从已激活目标完成恢复；发生在已有新写入后时，验证能识别该窗口内的对象、真实外部回执和同步增量。
- [ ] 回退时先停止新增写入，逆向导出切换后增量到另一份原版隔离副本。按对象、版本、未决动作、附件摘要和外部回执对账，无损时才回切。旧 schema 无法表示的变更记录并保全当前事实，待修复后再演练。禁止用旧快照覆盖切换后的写入。

### W08.6 对账用例与验收报告

```text
同一源、同一迁移输入执行两次      ID、排序、文件摘要与业务副作用计数一致
最终校验与激活之间出现源新写入    拒绝激活，补迁并重新对账
原生表单待确认                    同 owner/task/cid/run/token，确认只提交一次
P3394 已送达但未确认               保留原协议 task 和源 cursor，从原绑定查询
资产撤销及机器凭据                 撤销不会重新启用，凭据走所属服务校验或重新授权
切换后新增记录，再执行回退          隔离旧版可读并核对全部新写入，失败时保留当前事实
```

```bash
npm run test:js -- test/main/features/cogseed_backend/migration-journal.test.ts test/main/util/project-layout.test.ts
```

新增账户迁移的合约用例放在 `test/main/features/cogseed_backend/account-migration.test.ts`，覆盖源版本、断点和失败记录、确定性 ID、跨账户拒绝、真实形状跨代及增量回退。SQL 或同步有不同风险时增加对应定向用例。交付账户迁移报告，包含源目标水位和摘要、映射/缺失、不可表达对象、重试原因、激活前后及逆向回退记录。

### 优先收口任务

| 工作包 | 实施入口 | 验收与阻断条件 |
| --- | --- | --- |
| W04-G 资产停用与复用 | 以 `cognition.assets.{list,read,versions.list,usage.list}` 和 `recall.cognitionChain.read` 核对资产归属。对本体记录沿原 `intent: archive`、`recordId`、`expectedVersion` 及文档修订预览和提交。技能使用其原启停服务。单次投影用对应的 `recall.projections.revoke` 或 `revokePinned`，清除内容归原清除流程。 | 原任务完成形成并确认版本。下一任务记录精确版本和范围，依次核对选中、注入与应用。停用并重启后，以同范围对照任务确认原版本从未来上下文退出，保留历史。 |
| W07-D5 空间库写入 | 从原空间选择器进入，复用 `spaces.files.mkdir/pickAndUpload/pickAndUploadDir/rename/delete`。写入和索引各自读回。 | 两个空间同路径隔离，已存在文件原字节保持，按实际相对路径读回导入结果。核对取消、权限、账户变化、回收与索引。 |
| W07-E3 例程立即运行与补跑 | `autoTasks.runNow` 绑定一次手动 requestId。补跑以 `personal_bot.replay_candidate` 返回的计划时刻、代次和 runKey 调原 `replay_routine`。原账本与 `reconcile_routine` 对账。 | 两次点击只提交一次。过期候选停在宿主失败。请求结果未知时查询同一原账本，已受理和终态分别回显。 |
| W06-I 真实 OAuth | 已安装的通用测试包通过现有 `packages.auth.status/start/disconnect` 与系统协议回跳。 | 指定测试租户和账号，核对实际浏览器、深链、平台绑定、权限内请求、拒绝及撤销。不记录令牌或回跳授权码。 |
| W05-F 外部 P3394 | 在指定测试 Peer 和现有授权通道内执行。任务、事件和唤醒使用 `p3394.execution.*`、`p3394.listProtocolEvents` 和 `p3394.listWakeRequests`。 | 核对双方身份、连接、输送、业务接纳、终态，重连用原游标。需要已授权的测试 Peer、连接入口和允许的测试动作。 |

本地候选已接入 W07-D5 和 W07-E3。空间库已核对隔离读写、账户代次与回收恢复。例程候选已核对手动请求和补跑身份，主进程例程账本另有定向证据。W04-G 已接入原本体资产停用，比较停用前后同一规则的 Runtime 上下文和历史版本。真实模型应用、迁移资产变种、正式打包及 W05-F/W06-I 仍需单独验收。[本轮证据](../../acceptance-evidence/w02-a-react-candidate.md#2026-12-08-candidate-closeout)

W05-F 本机外部进程已通过真实 Hermes CLI 版本返回、认证回传和终态去重。真实模型请求产生网关错误，促成原委派失败判定修复。同一终态重复投递保留一条回执。新增运行中心协议与委派面板及实屏证据。跨机器对端、原游标恢复、取消和成功模型任务仍待验。W04-G 追加真实 Runtime Controller 两任务对照及原注入账本证据。[联调与复用记录](../../acceptance-evidence/w02-a-react-candidate.md#2026-12-08-p3394-external-process-and-kstar-runtime-follow-up)

## W10 UI 设计与视觉验收

**设计文件**　[CogSeed BOT UI 设计](../specs/2026-12-08-bot-ui-design.md) 从原导航、页面组件和实际服务定义交互。各业务包的 React 代码仍在原包领取，W10 跟踪设计、组件语义和视觉证据。

- [x] W10-A 原版页面对照与新版设计稿。按八个一级导航及设置、审批、表单、附件和产物浮层登记原路线、主要操作、数据归属和新页面位置。每批交付可浏览的关键页面及状态设计稿，标明只读和可写的真实动作。设计稿使用隔离预览数据。
- [ ] W10-B 组件与状态规范落地。复用正式 Renderer 的 tokens、图标、词条与共享控件语义。候选层记录实际共享实现、业务特有组合与键盘边界。按页面落实加载、空、错误、权限、待确认、超时、恢复及窄窗状态。页面设计评审与组件登记见 [Renderer 结构登记](../../renderer-structural-registry.md)。
- [ ] W10-C 逐页视觉与交互验收。使用实际 Electron 候选录制页面证据，覆盖桌面宽度与窄窗、明暗主题、中英、键盘和焦点。正式包阶段用相同逻辑样本核验 macOS/Windows，记录平台、构建、设计稿版本、截图或录像、具体差异与修正后的复测。

**首批 W02-L / W10-A**　原 Runtime 操作审批。按 [审批设计](../specs/2026-12-08-bot-ui-design.md#首批原-runtime-操作审批) 把原 Main 推送和不透明决定接入 React 候选。DeepSeek Desktop 实施候选组件和订阅，Codex 核对原宿主账户归属与时限、补隔离 Electron 回执用例。通过后再领取群聊表单。

**首批验收**　DeepSeek Desktop 第 42 轮交回组件。Codex 增加宿主账户与代次校验，修复候选同批推送和双击竞态，并用 Electron 验证重复推送、两条顺序决定、拒绝、过期、切换语言、切换账户与焦点返回。桌面与窄窗截图收录于 [候选验收记录](../../acceptance-evidence/w02-a-react-candidate.md)。逐页 UI 设计、文件目录表单和正式包仍按原进度跟踪。

**次批 W02-M / W10-A**　按 [群聊等待表单设计](../specs/2026-12-08-bot-ui-design.md#群聊等待表单) 验证基础字段到原群聊子任务的响应链，再补文件和目录。

**群聊文本表单验收**　DeepSeek Desktop 第 43 轮接入原群聊总线的 Electron 用例。Codex 在本机开启 Chromium 沙盒独立验证，1 项通过。错误消息归属不续办，双击提交一次，回执丢失后查询原回执，原运行与原子任务续办。W02-N 文件和目录已交给同一桌面会话。详见 [候选验收记录](../../acceptance-evidence/w02-a-react-candidate.md#w02-m--w10-group-child-text-form)。

**W02-N 文件与目录验收**　DeepSeek Desktop 第 44 轮实现，Codex 修复选择和提交的竞争、切换语言重置、迟到选择以及按钮样式。隔离 macOS Electron 定向 1 项通过，核对原会话附件字节、取消保留、同一子任务的重复点击和原回执。附两种窗口尺寸截图。系统选择器返回在测试边界提供，生产窗口和实际跨平台选择器留到 W09。[候选验收记录](../../acceptance-evidence/w02-a-react-candidate.md#w02-n--w10-file-and-directory-fields)

## W09 同一候选版本的打包和验收

2026-12-09 已按 A1–A8 和 W10 记录现行工作树验收。macOS 开发包启动、真实模型例程、空间库索引及本机网关取消已补证据。正式候选、跨平台与迁移切换仍按下列条件签收。 [整体验收报告](../../acceptance-evidence/bot-upgrade-acceptance-2026-12-09.md)

- [ ] 从集成提交创建候选，记录 commit、依赖锁定和构建标识。核对实际 BrowserWindow 入口、JS preload、worker、动态 `#core-agent`、内置资源、独立网关配置客户端和原生依赖。版本启用范围与 D1–D4 记录一致。
- [ ] macOS 与 Windows 分别在自己的隔离环境打包、安装和启动。按仓库脚本选择 `npm run build:mac -- --publish never`、`npm run build:win` 及 `npm run verify:package:launch`。首次使用前读取对应脚本参数、打包签名和环境要求；签名与发布在有权限的交付环境进行。
- [ ] 按下表与 W10-C 执行。每项保留最小必要命令和步骤、fixture 摘要、预期、实测、风险和定位标识。实机与模拟证据分别写，跨平台适用范围逐条标注。发现问题先定位到界面、IPC、业务、存储、协议或打包入口，再修正和复测受影响的最小范围。
- [ ] 恢复运维演练。使用旧账户副本切换，写入新增记录、运行任务和授权撤销，再演练回退。网关离线时检查本地动作可用；网关恢复后查原任务和回执。候选需要同时通过 A1–A8 和对应启用决策才能提交整体验收。

| 验收编号 | 执行任务 | 必须交付的候选证据 |
| --- | --- | --- |
| A1 | W01、W02 | 真实导航、读取、发送、审批和续办，保存 IPC、原 CID/消息和原回执关联。 |
| A2 | W03 | 实际宿主与两种传输对照，工具、取消、等待、崩溃前后及产物的原绑定。 |
| A3 | W04 | 真实任务的 KSTAR 形成、确认、拒绝、撤销、重启和复用回执。 |
| A4 | W05 | 真实 Peer、实际通道、重连、取消和对象获取，提供原双向绑定与去重证据。 |
| A5 | W06 | 通用包生命周期、授权与撤销，旧确认面板和原回执。 |
| A6 | W07 | 连接器、助手、技能、市场、KB、例程、文件、产物、应用与设置各原入口。 |
| A7 | W08 | 全域对账、隔离迁移、同步、激活、增量回退及待处理对象。 |
| A8 | W09 | 两平台实际候选包加载 Renderer、preload、worker、原生依赖和旧数据的记录。 |

## 2. 执行者回执

每包结束提交以下内容。验收证据随实现更新，历史通过结果注明提交、日期和覆盖范围。

```text
工作包及状态
基线提交和本地改动提交或变更路径
具体改动及每个真实入口
保留的身份、文件路径和写入所有者
验证问题、证据缺口、结果用途、范围和成本
实际运行命令、退出码、结果、平台和脱敏定位 ID
未验证项或启用依赖，影响的 A1–A8 编号
下一步及可恢复/回退动作
```

## 3. 可直接交给 DeepSeek harness 的首轮指令

> 在 CogSeed BOT 升级工作树的 `codex/bot-architecture-upgrade` 上，读取本实施计划、链接的总体设计和当前 AGENTS.md。以 `ea25dce9` 为功能和数据基线，基于当前 HEAD 继续。先完成 W00，然后执行 W01 和可在现行约束内实施的 W03、W08 步骤。每次领取按计划明确读写范围，给出真实源码入口及最小验证证据。其他工作包按依赖推进。D1–D4 尚未满足的切换保留为独立待办，继续不受影响的工作。完成一包就按「执行者回执」报告，再进入下一包。
