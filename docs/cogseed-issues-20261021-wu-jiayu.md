# CogSeed 问题补充：吴嘉宇负责的 4 项（材料补齐 + 根因定位）

> 整理日期：2026-10-21
> 补充对象：`CogSeed问题总结与负责人分配-待补时间-20261021.md`
> 本文补齐原文档标注为「本地只有标题」的材料缺口，并给出代码级根因与实现边界。
> 代码引用基于本地 worktree（`5a63942c1`），行号可能随后续合并漂移。

## 0. 远程实况（先说结论）

从 MeshSeed 拉取 COGSEED-486 / 496 / 497 / 551 详情后确认：**这 4 个任务的 assignee 全部是「未指派」**，阶段 `Backlog`、状态「未开始」、进度 0%，`can_write: true`。

也就是说「吴嘉宇负责」目前只存在于这份整理文档里，MeshSeed 侧还没有落。建议先做指派，再谈计划完成时间。

| 编号 | MeshSeed 标题 | 远程 assignee | 阶段 | 状态 | 进度 | 附件 |
|---|---|---|---|---|---|---|
| COGSEED-486 | 工具调用长命令与审批卡片横向溢出，影响阅读 | 未指派 | Backlog | 未开始 | 0% | 1（原图，文档 1076 v1） |
| COGSEED-496 | 【体验优化】执行数量支持定位正在执行的任务 | 未指派 | Backlog | 未开始 | 0% | 0 |
| COGSEED-497 | 【体验优化】思考与工具调用默认收起，减少对话空间占用 | 未指派 | Backlog | 未开始 | 0% | 0 |
| COGSEED-551 | 【体验优化】最近任务默认显示 10 条，超出部分通过加载更多查看 | 未指派 | Backlog | 未开始 | 0% | 0 |

四项均为「中」优先级。四项都还没有独立复现记录，只有用户截图/反馈。

### 0.1 完成度总表（2026-10-22 复核）

按「代码 / 定向测试 / 实机验收」三栏分开看，不要把三栏合成一个「做完了」：

| 编号 | 代码 | 定向测试 | 实机验收 | 结论 |
|---|---|---|---|---|
| 486 | 已完成（摘要截断 + 风险码本地化 + 宽度约束，见 §1.5） | `chat-stream` 44 passed | **未做**；headless 量宽已通过（§1.5） | 代码完成，待实机 |
| 496 | 已完成（§2.4） | `conversation-sidebar` 106 passed | **未做**（窄侧栏文案待看） | 代码完成，待实机 |
| 551 | 已完成（最近任务 + 空间组，§4.3-4.7） | 同上 106 passed | **通过**（4.7 修完已重启客户端） | 完成，仅「每页 5 条 vs 验收 10 条」待确认 |
| 497 | 已完成（运行中紧凑 + DSH 形态思考行，§3.4） | `chat-stream` 47 passed | **未做** | 代码完成，待实机 |

两个共同风险：

1. **已提交到 `feat/renderer-486-496-551`（2026-10-22）**：代码提交 `86860d250`、文档提交 `377270439`，已推送到 `internal`（`bonc-ai/cogseed-internal`），PR 已开：[#146](https://github.com/bonc-ai/cogseed-internal/pull/146)（base `develop`）。此前「只在本机工作区」的状态已经解除。
2. **MeshSeed 侧四项仍是 未指派 / Backlog / 0%**，且当前浏览器桥接超时（`opencli meshseed task` 60s TIMEOUT），状态推送要等桥接恢复或在网页侧手工改。

## 1. COGSEED-486：横向溢出

### 1.1 截图对应的组件已确认

截图里的审批卡**不是**全屏审批弹窗，而是消息流里的内联镜像卡，渲染在 `src/renderer/modules/chat-stream.js` 的 `chatStreamBridgeBashPermission`。

判定依据（三条文案特征全部命中内联卡、全部不命中弹窗）：

| 截图特征 | 内联卡实现 | 全屏弹窗实现 |
|---|---|---|
| 「Commander 请求」 | `chat-stream.js:1335` → `` `${agent} 请求：${what}` `` | `bash_permission.js:312-321` → 「Commander 想运行一条会…的命令」 |
| 风险显示 `network_egress`（原始码） | `chat-stream.js:1349` → `风险：${info.reasons.join('、')}`，直出原始码 | `bash_permission.js:44-48` → 走 `bash.permission.reason.*` 本地化 |
| 「允许一次 / 本任务内允许 / 拒绝」 | `chat-stream.js:1358` bash 分支按钮组 | 同组标签，但卡片还带权限等级下拉与提示行 |

截图里没有权限等级下拉，也没有「想运行一条会…」的句式 → 内联卡。

### 1.2 根因（四处叠加，前两处是主因）

1. **摘要行塞了完整命令，且未截断** — `chat-stream.js:1334-1335`：
   `what = info.command || info.operation`，直接把整条 shell/Python 脚本拼进单行摘要。
2. **摘要行没有收缩能力** — `src/renderer/chat-stream.css:240`：
   `.cs-interaction-prompt` 只有 `font-weight: 600`，没有 `min-width: 0` / `overflow`。作为 flex 项，它的自动最小尺寸等于 min-content；长 URL、多行脚本压平成一行后是不可断词的连续串，min-content 就等于整串宽度。
3. **容器允许行贴合内容宽，且卡片没有 max-width** — `chat-stream.css:19-29`
   `.cs-flow-body { align-items: flex-start }`（本意是让每行贴合内容，避免 hover 背景拉通栏），配合 `:230` `.cs-card.cs-interaction` 未设 `max-width: 100%`：卡片的 min-content 超过可用宽后不再被压缩，直接外溢。
4. **外层没有横向兜底** — `src/renderer/style.css:7504-7529`
   `.chat-history` 只写了 `overflow-y: auto`；按 CSS 规范，另一轴 `visible` 会被计算成 `auto`，于是溢出变成对话区底部的横向滚动条——与截图现象一致。

### 1.3 附带缺陷

风险原因码未本地化：`chat-stream.js:1349` 直出 `network_egress`，而 `bash.permission.reason.network_egress`（「向网络发送数据」）已有现成映射，`bash_permission.js:44-48` 的 `_bashReasonText` 就是同一套。用户看到英文码，等于要自己翻译风险。

### 1.4 实现边界（建议）

- 摘要行改为「首行 + 长度截断 + 省略号」，完整命令只留在下面的 `<pre>` 详情里。
- `.cs-interaction-prompt` 补 `min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;`，`.cs-interaction-reasons` 补 `overflow-wrap: anywhere`。
- `.cs-card.cs-interaction` 补 `max-width: 100%`。
- 失败行与审批按钮区加 `flex-wrap: wrap`，避免窄窗口下按钮被挤出。
- 风险码走 `_bashReasonText` 同一映射（渲染层复用，不复制映射表）。

**不动**审批链路：`bash.permission_response` 的幂等语义、`_csReplyBashPermission` 的回执路径都不需要改，这次是纯渲染层宽度约束问题。

> 命令正文 `<pre>` 已经是 `white-space: pre-wrap; word-break: break-all; max-height: 140px; overflow: auto`（`chat-stream.css:241-245`），所以正文本身不溢出；但 `break-all` 会把 URL 从中间劈开，建议换 `overflow-wrap: anywhere`（可选，非验收项）。

### 1.5 已实施（2026-10-21，2026-10-22 补齐并复核）

| 文件 | 改动 |
|---|---|
| `src/renderer/modules/chat-stream.js` | 新增 `_csApprovalSummary`（单行化 + 80 字截断）与 `_csApprovalReasonText`（原因码走 `bash.permission.reason.*`，未命中退回原始码）；摘要取截断版，风险行走映射 |
| `test/renderer/chat-stream.test.ts` | 新增 2 条回归：摘要截断且全文仍在 detail；风险码映射与未命中兜底 |
| `src/renderer/chat-stream.css` | **2026-10-22 补齐**：`.cs-card.cs-interaction.approval` 补 `max-width:100%; min-width:0`；摘要行 `min-width:0 + overflow:hidden + ellipsis + nowrap`；风险行 `overflow-wrap:anywhere`；按钮行 `flex-wrap:wrap` |

> **复核发现（2026-10-22）**：本轮复核时 `chat-stream.css` 与 `HEAD` 完全一致——§1.5 原先声称的 CSS 改动当时**并未落盘**，486 实际只有「摘要截断 + 风险码本地化」两半。补齐 CSS 后重新量宽（见下）。
>
> 为什么截断不足以收口：摘要行是 flex 项，`min-width:auto` 让它不能收缩到 min-content 以下。截断把整条命令压到 80 字后，正常场景已经够窄；但**单个不可断词的长 URL**（没有空格可换行）仍会让卡片 min-content 超过窄窗口，横向溢出照旧。这正是验收里「窄窗口验证」那一条会挂的地方。

三个决定值得记一笔：

- 截断只加在 `.approval` 作用域。`.cs-interaction-prompt` 同时被提问卡复用，提问卡的一句话 prompt 需要换行，全局加 `nowrap` 会误伤。
- 提问卡不受影响，`.chat.interaction.requested` 路径未改。
- `<pre>` 的 `word-break: break-all` 保持不变（已经满足验收），只把 `overflow-wrap: anywhere` 用在新加的风险行上，避免顺手改掉正文换行。

验证结果（按证据分栏）：

- **Production implementation**：完成。
- **单元/集成测试**：`npm run test:js -- test/renderer/chat-stream.test.ts` → 44 passed（原 42 + 新增 2）。
- **类型检查**：`npm run typecheck` 通过；`git diff --check` 干净。
- **视觉验证**：headless Chromium 加载真实 `tokens.css` + `style.css` + `chat-stream.css`，用 `chat-stream.js` 同样的 DOM 结构（`.cs-flow > .cs-flow-body > .cs-card.cs-interaction.approval`）量宽，2026-10-22 三组用例（可用宽 = 面板 `clientWidth`）：

  | 用例 | 修复前 | 修复后（补 CSS） |
  |---|---|---|
  | 真实复现命令 @642 | 卡片 642、溢出 false | 卡片 642、溢出 false |
  | 真实复现命令 @420 | 卡片 420、溢出 false | 卡片 420、溢出 false |
  | **单个 90 字长 URL @420** | **卡片 528、溢出 true** | **卡片 420、溢出 false**（摘要省略号截断） |

  结论：真实复现命令在 420 窄窗口下靠截断已经够；**长 URL 这条只有补了 CSS 才收口**，与上面「截断不足以收口」的判断一致。对比图见 [cogseed-486-approval-card-before-after.png](cogseed-486-approval-card-before-after.png)（该图是 642 宽下的整卡对比）。
- **Gallery acceptance**：不适用（`.cs-*` 是页面内业务模块，不是共享组件）。
- **Real-page acceptance**：**未做**。审批卡只在真实敏感命令审批时出现，本轮无法在 Electron 里稳定复现该卡；改用真实 CSS 的 headless 渲染做宽度验证。客户端重启后生效。

### 1.6 仍未完成的部分

**没有实机复现**。验收里「窄窗口」这条仍需在桌面客户端实机跑一次（建议 900px 左右宽度 + 长 URL + 多行 Python 脚本），确认视觉与量宽结论一致。注意审批卡只在真实敏感命令审批时出现，不能靠打开某个页面稳定触发。

## 2. COGSEED-496：执行数量定位

### 2.1 根因

徽标是 `#new-chat-btn` **内部**的一个 span，不是独立可交互元素：

- `src/renderer/index.html:44`：`<button ... id="new-chat-btn">…<span class="sidebar-btn-running-chip" id="commander-running-chip" hidden></span></button>`
- `conversation.js:18828-18843` 的 `_refreshCommanderRunningChip` 只写 `hidden` 与 `textContent`，**没有任何点击处理与跳转**。

所以点击徽标的实际行为是冒泡到父按钮 → **新建任务**。这解释了「点击后无法定位到正在执行的任务」，而且比「无反应」更糟：用户想找执行中的任务，结果是又开了一个新会话。

### 2.2 现状已满足的部分

- 计数口径：`pendingConvs` Map（剔除 `aborted`），与侧栏流式点同源，不是另算一套。
- 0 执行时隐藏：`conversation.js:18833-18836` —— 验收建议第 4 条的前半已经成立。

### 2.3 实现边界

- HTML 不允许 button 内嵌 button，**不能**在 `#new-chat-btn` 里加可点击元素。需要把徽标移出按钮成为兄弟节点，或改成独立的 `uiButton` / `uiChip`。
- 单任务：点击直接 `setView('conversation', cid)`（现成入口）。
- 多任务：优先复用 `showContextMenu`（`conversation.js:18868` 已有同类用法）或 `uiChoice`，不新造浮层。
- 因为要替换现有控件形态，**这一项会触及共享组件选择，需按 `cogseed-component-change` 走**。

### 2.4 已实施（2026-10-22）

| 文件 | 改动 |
|---|---|
| `src/renderer/index.html` | 「新建任务」与计数拆成 `.sidebar-action-row` 一行；计数只剩一个挂载点 `<span id="commander-running-chip" hidden>`，没有新增 raw button |
| `src/renderer/modules/conversation.js` | 新增 `_runningConversationIds` / `_runningConversationTitle` / `_openRunningConversationMenu`；`_refreshCommanderRunningChip` 改为在挂载点内用 `uiButton` 渲染，首次建节点、后续只改文案 |
| `src/renderer/style.css` | 新增 `.sidebar-action-row` 行布局；计数胶囊样式移到 `.sidebar-action-row .sidebar-btn-running-chip`（提高特异性以压过 ghost 按钮默认内边距/边框） |
| `test/renderer/conversation-sidebar.test.ts` | 新增 4 条：单任务直达、多任务列表选跳、隐藏与「只更新文案不重建节点」、aborted 不计入 |

三个实现约束值得记一笔：

- **不能把可点元素塞进 `#new-chat-btn`**（HTML 不允许 button 嵌 button），所以徽标必须移到同行兄弟位置；点击也不再冒泡成「新建任务」。
- **没有新增 raw control**：挂载点是 span，按钮由 `uiButton` 渲染。`index.html` 的 raw-control 基线保持不变（`shared-ui-adoption-guard` 通过）。
- **多任务列表复用 `showContextMenu`**，没有新造浮层；单任务才会直接跳转，与验收「仅一个任务执行时点击直接进入会话」一致。
- 计数仍只读 `pendingConvs` 并剔除 `aborted`，没有第二套计数逻辑。

验证结果：

- **单元/集成测试**：`conversation-sidebar` 93 passed（原 89 + 新增 4）。
- **共享控件基线**：`shared-ui-adoption-guard` 7 passed；`sidebar-navigation-contract` 6 passed（「新建任务」按钮结构断言未破）。
- **Real-page acceptance**：**未做**。需要客户端重启后看真实侧栏：单任务点击直达、多任务点击出列表、0 任务隐藏。

### 2.5 遗留

- 视觉上计数胶囊仍保留原样（同色同尺寸），只是从「按钮内部装饰」变成「同行可点按钮」。实机需要确认窄侧栏下「新建任务」文案不被挤掉。

## 3. COGSEED-497：默认收起

### 3.1 重要修正：**已完成的回合本来就是折叠的**

原文档写「思考与工具调用完整展示占用过多空间」，容易读成「默认全展开，需要改成收起」。代码不是这样：

- 回合走到 `completed` 时**强制收起** —— `chat-stream.js:577-579`（注释原文「完成即收尾：过程区块默认收起」）。历史重放收尾走同一函数（`:1558` 传 `{ replay: true }`），所以回看历史回合也是收起的。
- 移交（话权易主）时同样收起 —— `chat-stream.js:631-632`。
- 群聊里的非 commander 工人，`collapseByDefault` 从开工就是收起的（`conversation.js:16734` → `chat-stream.js:1154`）。

所以**当前唯一逐条展开的场景是「回合正在运行中」**。而且徽章上已经有状态、耗时、调用次数摘要（`_csPaintBadgeTools`），基本就是任务建议里写的「展示简洁状态、耗时与调用次数摘要」。

**这条要先和提报人确认**：截图里的回合是「运行中」还是「已完成」？

> 2026-10-22 收口：MeshSeed 侧 497 附件为 0，没有可确认的截图。按需求文本 + 上面的代码事实落地为「运行中默认紧凑」，见 §3.4。若后续拿到截图证明确是「已完成却仍展开」，那是另一条回归（该走 `_csSetFlowState` 的路径排查），与本次实现不冲突。

- 如果是运行中 → 真实需求是「运行中也保持紧凑」，这是一项新行为，要设计展开策略（是否只显最近 N 条、是否保留滚动）。
- 如果是已完成却仍然展开 → 那是回归（或某条路径没走到 `_csSetFlowState`），性质完全不同，工作量小得多，且优先度更高。

不做这一步确认就开工会打偏。

### 3.2 折叠的实现方式（决定了验收怎么测）

`_csSetCollapsed`（`chat-stream.js:287-303`）是**整体 `display:none` 掉 `.cs-flow-body`**，不是逐行折叠。后果：

- 收起状态下，「思考」「运行」行连同错误行、diff、输出块一起不可见 —— 见 `.cs-row-error`（`chat-stream.css:169-173`，本身没有独立的显隐规则）。
- 「审批与异常提示可发现」这项验收，实际靠两条兜底：审批/提问卡到达时 `_csExpandIfCollapsed` 自动展开（`:1252`、`:1372`）；执行失败时徽章文案变 `失败：<error>` 并带 `title` 悬停全文（`:547-555`）。这两条现状已成立，但**失败的过程细节需要用户点一次徽章**，是否接受要写进验收口径。

### 3.3 状态保持的坑

折叠态存在 `flow.dataset.csCollapsed` 上，不持久化。用户手动展开一个已完成回合后切换会话再回来 → 重新渲染按 `completed` 走 `:579` → 又收起。验收「展开或收起不造成明显滚动跳位」之外，需要先确认口径：接受「每次回看都收起」，还是要求记住。建议前者，后者要动流持久化，成本不成比例。

### 3.4 已实施（2026-10-22）：运行中紧凑，过程行收在徽章后

**为什么不能整块折叠。** 运行中的回答是边生成边写进 `.cs-flow-body` 的（`chat-stream.js:1166-1192` 把 text delta 追加成 `.cs-text`，回合收尾才把开放段交回气泡）。`display:none` 掉整个 body 会把正在生成的回答一起藏掉——那不是「减少占用」，是把主输出弄丢。

**三态**（展开 / 紧凑 / 收起）

| 状态 | 表现 | 进入方式 |
|---|---|---|
| 紧凑（运行中默认） | 过程行（`.cs-row`：思考 / 工具 / 输出）隐藏；正文段、审批提问卡、loading 指示保留 | 徽章出现即此态 |
| 展开 | 全部可见 | 点徽章一次 |
| 收起 | 整块 hidden（终态默认） | 再点一次；完成或移交时自动进入 |

**思考行改用 DSH 的 reasoning disclosure 形态**（对照 `@deepseek-ai/dsh-client-ui-chat` 的 `ReasoningRow`）：

- 收起态一行 24px：思考图标（14px）+「思考」+ 用时 + 2px 圆点 + 单行摘要（13px 次要色、末尾省略号）。
- 运行中：摘要右端 48px 渐隐，并叠一条 1.5s 循环的扫光带（同文重绘 + mask，`prefers-reduced-motion` 下关闭）。
- 摘要口径：运行中取最后一个非空行（当前想到哪），收行取首行（「这段在想什么」）；`**` 标记剥掉，截断交给 CSS。
- 展开：表头吸顶，正文缩进 22px、次要色、无卡片；悬停把图标换成开合箭头。
- 行即 disclosure（点击 / Enter / Space），展开后在正文里拖选不收起。
- **紧凑态保留正在流式的那一条思考行**（`data-cs-live`），其余过程行照旧收起：运行中仍看得到「在想什么」，但只占一行。

> 结构一次建好、增量只改文本节点：每个 delta 重写 `innerHTML` 会把扫光动画重置在左端，看上去一直闪。对比图见 [cogseed-497-think.png](cogseed-497-think.png)。

配套规则：

- 完成仍整块收起；**失败 / 取消放开紧凑态**（要能看出是哪一步挂的），保持展开。
- 历史重放被 live 事件复活时补一次紧凑（只补一次，之后不覆盖用户手动展开）。
- 收行只作用于直接子级 `.cs-row`：正文段 `.cs-text` 与交互卡 `.cs-card` 不在隐藏范围内，改选择器时别扩大范围。

| 文件 | 改动 |
|---|---|
| `src/renderer/modules/chat-stream.js` | 新增 `_csSetCompact`；`_csSetCollapsed(false)` 同时退出紧凑；徽章点击三态；`_csCreateFlow` 运行态默认紧凑；`_csSetFlowState` 失败/取消放开；`_csUpgradeFlowForLive` 复活时补默认；思考行改为 `_csBuildThinkRow`（一次建结构）+ `_csThinkSummary`（运行取末行、收行取首行）+ `_csToggleThinkRow`（点击/键盘 + 正文点击排除） |
| `src/renderer/chat-stream.css` | `.cs-flow.cs-compact .cs-flow-body > .cs-row:not([data-cs-live="1"]) { display: none }`；思考行 disclosure 样式（24px 行 / 圆点 / 渐隐 + 扫光 / 展开缩进 22px + 吸顶） |
| `test/renderer/chat-stream.test.ts` | 改 4 条旧默认断言，新增 3 条（紧凑只收过程行、失败放开紧凑、思考行 DSH 形态含键盘开合与正文点击排除）+ 三态点击断言 |

验证结果：

- 单元/集成：`chat-stream` **47 passed**（原 44 + 新增 3）。
- 计算样式验证（真实 `tokens.css` / `style.css` / `chat-stream.css`）：3 条过程行 + 2 段正文 + 1 张审批卡 → 紧凑态下 `rows hidden=true`、`texts visible=true`、`card visible=true`、`loading visible=true`。对比图见 [cogseed-497-compact-process.png](cogseed-497-compact-process.png)；思考行三态（运行 / 展开 / 紧凑）见 [cogseed-497-think.png](cogseed-497-think.png)。
- 类型检查通过；改动文件 eslint 干净；`check:line-endings` 无新增违规。
- **实机验收未做**：需要在客户端真实跑一个回合（思考 + 工具调用 + 正文），确认过程行收起、正文持续可见、徽章点击三态正常。

## 4. COGSEED-551：最近任务 10 条

### 4.1 现状：有「加载更多」，但是时间桶口径，不是条数口径

- 渲染处：`conversation.js:8130-8142`，「加载更多」按钮由 `_sidebarHasMoreOld()` 决定。
- `_sidebarHasMoreOld`（`:8068-8076`）看的是 `_oldConversationPages` 的 `last30` / `older` 两个**时间桶**。
- `recent` 是当前缓存里全部非置顶、非空间的会话（`:8086`），**全量渲染，没有条数上限**。

所以现象对应的不是「缺少加载更多」，而是「首屏把已加载的全部铺开」。

### 4.2 实现边界

- 在 `plainRecent` 上加一层条数分页（10 条/页），把现有按钮的取数顺序改为「先翻条数页 → 再翻时间桶」。
- 现有 `loadMoreBucket` 传参机制（`:8137-8142` 下发、`:6258-6282` 消费、`:8164-8174` 回调）可以直接扩展，不需要新造按钮或新造交互。
- **口径要先写死**：`recent` 已排除置顶（`pinned`）与空间（`space_id`），渠道会话聚合（`channelConvs`）在最近任务之后单独渲染（`:8142`）——这两类不占 10 条配额。不写死的话，实现和验收会扯皮。

### 4.3 已实施（2026-10-22）

按上面的口径实现，未改动按钮形态与交互：

| 文件 | 改动 |
|---|---|
| `src/renderer/modules/conversation.js` | 新增 `_SIDEBAR_RECENT_PAGE = 10` 与 `_sidebarRecentLimit`；渲染时 `plainRecent.slice(0, limit)`；`loadMore` 改为「还有没揭示的条数 **或** 还有更早时间桶」；`onBucketLoadMore` 先翻条数页、翻完才走原来的 last30/older 取数 |
| `test/renderer/conversation-sidebar.test.ts` | 新增 3 条：12 条只铺 10 条 + 有入口；0/9/10 条全量且无入口；点击追加下一页、保持排序、翻完收起入口 |

两个实现上的取舍：

- 复用同一个「加载更多」按钮承担条数分页与时间桶分页，没有新增控件。理由：两个按钮会在同一位置出现并互相打断，且验收只要求「超出部分通过加载更多查看」。
- 计数口径在渲染处切片，不在数据源截断——`conversations` 缓存保持完整，排序、搜索、置顶都不受影响。

验证结果：

- **单元/集成测试**：`npm run test:js -- test/renderer/conversation-sidebar.test.ts test/renderer/conversation-copy-merge.test.ts` → 95 passed（原 92 + 新增 3）。
- **类型检查**：`npm run typecheck` 通过；`git diff --check` 干净。
- **Real-page acceptance**：**未做**，需要重启客户端后看真实侧栏（≥11 条任务时首屏 10 条）。

### 4.4 实机验收发现：口径没覆盖到真实数据形态（2026-10-22）

按 4.3 实现后实机验证，用户侧看不到任何变化。用一次性渲染探针（已删除）取到的真实数据：

```
total: 18, pinned: 0, recent: 0, limit: 10, collapsed: false
rows: 14, parts: 3, loadMore: false, spaceGroups: 4, sectionHeaders: 3
```

**该用户的 18 个会话全部带 `space_id`，`recent` 实际是 0。** 他看到的那 14 条，是「空间 → 临时空间 14」这个空间组内的任务，走的是 `_renderSpaceSidebarGroup`，完全不经过 4.3 的切片。所以 551 按原验收条款是对的，却没有解决「侧栏太长」这个真实痛点。

> 教训：验收条款写的是「最近任务」，实现也只改了最近任务——但用户判断「有没有生效」看的是整个侧栏。口径和数据形态必须一起确认，否则改对了却看不见。

### 4.5 延伸：空间组内也按 10 条分页（A 方案）

按用户确认的方案 A 补齐，与最近任务同构：

| 文件 | 改动 |
|---|---|
| `src/renderer/modules/conversation.js` | 新增 `_SPACE_TASKS_PAGE = 10` 与 `_spaceTaskLimit`（按 space_id 记已揭示页数）；`_renderSpaceSidebarGroup` 组内切片，"加载更多" 只在 `allTasks.length > visibleTasks.length` 时出现；`_bindConversationSidebarItems` 增加 `[data-conv-space-more-tasks]` 点击 → 加一页并重渲染 |
| `test/renderer/conversation-sidebar.test.ts` | 新增 3 条：14 条只铺 10 条且组头计数仍为 14；3/10 条全量且无入口；点击追加下一页、计数不变、翻完收起入口 |

关键口径：

- **组头计数仍是该空间的总数**（显示 15 而不是可见行数）。组头是"这个空间有多少任务"的权威读数，若跟着可见行数变，用户会以为任务丢了。
- 每个空间各记各的页数，互不影响；折叠/展开不重置（与最近任务一致）。
- 没有新增 raw control：链接仍由 `uiButton` 渲染，只是用 `.conv-list-pager-link` 把 ghost 按钮压成纯文本。

验证结果：

- **单元/集成测试**：`conversation-sidebar` **104 passed**（4.3 的 101 + 新增 3）。
- **实机验收**：通过。重启后空间组内只显示 10 条，点开后补齐且组头不变。
- **共享控件基线**：未新增 raw control，`index.html` 本轮未改动。

### 4.6 交互改版：链接式「展开其余 N 个会话」+ 收起，每页 5 条（2026-10-22）

4.5 的「加载更多」仍是整行按钮，视觉重量和会话行同级；而且只能一路往下翻，没有回到折叠态的入口。按着 CLI 侧栏（DeepSeek Harness）的形态改成：

```
▾ 软考  14
    新对话                9分
    …（5 条）
    展开其余 9 个会话          ← 纯文本链接
▾ 临时空间  15
    新对话                9分
    …（5 条）
    展开其余 10 个会话
```

- **每页 10 → 5**：`_SIDEBAR_RECENT_PAGE` / `_SPACE_TASKS_PAGE` 都改成 5。
- **链接式**：新增 `.conv-list-pager` + `.conv-list-pager-link`，把 `uiButton` 的边框/内边距/背景清掉，只留 muted 文本 + hover 下划线。
- **成对出现**：`展开其余 N 个会话`（还有剩余时）与 `收起`（已展开超过一页时）并排在同一个 `.conv-list-pager` 行里；刚打开时只有展开，翻完后只剩收起。
- **收起 = 回到第一页**，不记忆展开状态（与折叠组头不同，后者仍持久化）。

实现：新增 `_renderConvListPager({ visibleCount, totalCount, page, expandAttrs, collapseAttrs })` 供最近任务与空间组共用；绑定新增 `[data-sidebar-recent-more]`、`[data-sidebar-recent-collapse]`、`[data-conv-space-collapse-tasks]` 三组处理器。原来挂在 `onBucketLoadMore` 里的条数分支已删除——那个按钮现在只负责 last30/older 时间桶。

i18n 新增 `sidebar.expand_remaining`（`{n}` 复数文案）与 `sidebar.collapse_tasks`，zh/en/ja/pt 四份 locale 同步补齐。

验证结果：

- **单元/集成测试**：`conversation-sidebar` **105 passed**，其中 7 条覆盖分页：首屏 5 条 + 正确剩余数、≤5 条时无入口、展开后出现收起、收起回 5 条、翻完只剩收起。
- **实机验收**：通过（截图见 `/tmp/cogseed7.png`）。「软考 14」「临时空间 15」两组各显示 5 条 + 链接，组头计数不变。
- **回归**：`sidebar-navigation-contract` 6 passed；`shared-ui-adoption-guard` 仍有 4 条失败，但都是上游自带的 `workspace.js` / `kb-workbench.js` 基线问题，与本改动无关。

### 4.7 实机反馈修复：「展开两次后收不起来」（2026-10-22）

改版后用户反馈：连续展开两次再点「收起」，有时没反应。

**先排除状态机**：在渲染进程里临时挂了一段自测，在真实 DOM 上按 `.click()` 走完整序列，日志（`pager-selftest`）显示 `10 → 15 → 19 → 10 → 15 → 10`，两次收起都成功。所以限流逻辑和分页状态是对的。

**根因在绑定方式**：四个分页链接原本是渲染时用 `querySelectorAll` **逐元素绑** click。但 `renderConversationList` 每次都会 `innerHTML` 重建整个列表，侧栏还会被异步刷新回填（空间列表、会话列表）。真实鼠标按下与抬起之间只要插进一次重渲染，浏览器就会把 `click` 派发到新旧节点的**共同祖先**，绑在旧节点上的处理器永远收不到——表现就是"点了没反应"，且只在重渲染刚好插进来时复现，所以是**偶发、且多发生在第二次点**。

**修复**：改成容器级事件委托。新增 `_bindConvListPagerDelegation(container)`，在 `container` 上用捕获阶段挂唯一一个 click 监听，`e.target.closest(_CONV_PAGER_SELECTOR)` 命中后按 dataset 分发；容器节点本身是稳定的（innerHTML 重建不影响它），并用 `container.dataset.convPagerDelegated` 防重复绑定。四个逐元素绑定块已删除。

**验证**：

- 真机自测（委托版，`pager-selftest3`）：`10 → 15 → 19 → 10 → 15 → 10`，两次收起均 `ok=true`。
- 单测：测试容器改为模拟委托（`addEventListener` + `closest` 命中），并新增两条**连续两轮「展开两次→收起」**的回归用例；`conversation-sidebar` **106 passed**。
- 临时自测代码已删除，客户端已用干净代码重启。

> 备注：这类"元素重建 + 逐元素绑定"的坑对侧栏所有异步刷新的区块都成立，后续新增分页/折叠入口应直接走 `_bindConvListPagerDelegation` 这套委托，不要再逐个绑。

## 5. 建议优先级与工作量

按「根因够不够清楚 + 改动面 + 能不能实机验」排：

| 顺序 | 任务 | 根因状态 | 状态（2026-10-22） | 风险 |
|---|---|---|---|---|
| 1 | 551 | 已定位到函数 | **代码完成 + 实机验收通过**；MeshSeed 未更新；每页 5 条口径待确认 | 低 |
| 2 | 486 | 已定位到行号 | **代码完成**（截断 + 风险码 + 宽度约束，headless 量宽通过）；实机未验 | 低（纯渲染层） |
| 3 | 496 | 已定位 | **代码完成**；实机未验 | 中（动了侧栏首行结构） |
| 4 | 497 | 运行中默认紧凑（过程行收起、正文保留） | **代码完成**；实机未验 | 中（新增三态，需真机确认手感） |

三项已完成的改动已在 `feat/renderer-486-496-551` 分支提交并推送，见 §0.1 风险 1。

486 与 497 有交叠但不相干，原文档已注明 497 关注纵向空间、486 关注横向溢出，不要合并成一个任务。

## 6. 仍需补充 / 待确认

1. **PR 评审**：486 / 496 / 551 的改动已提交到 `feat/renderer-486-496-551` 并推送，PR [#146](https://github.com/bonc-ai/cogseed-internal/pull/146) 已开（base `develop`）。下一步是等 CI 与评审，不进则退回补正。
2. **MeshSeed 指派**：**适配器改不了 assignee** —— `task-update` 只支持 status / progress / 周期 / 工时，assignee 只能在 `task-create` 时设置。需要到 MeshSeed 网页上手动指派，或换一个有写权限的通道。
3. **MeshSeed 桥接超时**（2026-10-22 复核）：`opencli doctor` 显示 daemon/extension 均已连接，但 `meshseed task` 报 `Failed to fetch` → `TIMEOUT`。状态回写前需先确认 Chrome 侧 MeshSeed 已登录、刷新页面后重试。
4. **计划完成时间**：仍需本人提供，本文不代填（给日期后可写进任务的周期字段）。
5. **486 / 496 实机验收**：代码已改并通过定向测试，仍需在客户端验一次，再把任务状态推到「进行中/待验收」。
6. **496 窄侧栏确认**：计数胶囊出现时「新建任务」文案是否被挤掉；侧栏首行已改结构（button 内部 span → 同行兄弟节点），需要在真机确认视觉与点击热区。
7. **497 截图回合状态**（已按无截图处理）：497 在 MeshSeed 上附件为 0，没有可确认的截图，已按需求文本实现「运行中默认紧凑」（§3.4）。若之后拿到截图证明确是「已完成却仍展开」，那是独立的回归排查，不推翻本次实现。补充：老的过程折叠卡（`.stream-process`）已退役，过程只走 `.cs-flow`；失败 / 取消终态现在会明确放开紧凑态以便定位。
8. **497 状态保持口径**：接受「每次回看都收起」（现状），还是要求记住展开态。
9. **551 每页条数口径**：验收条款写「默认 10 条」，实机版按 CLI 侧栏形态改成 **5 条/页 + 链接式「展开其余 N 个会话」/「收起」**（§4.6）。功能等价但数字对不上，需要产品确认是接受 5 条，还是回到 10 条。
10. **551 配额口径**：本文已按「置顶、空间、渠道会话不计入条数」实现，若产品口径不同需改切片位置。
