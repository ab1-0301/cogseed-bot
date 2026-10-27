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

## US2（T023–T032）：模板任务（2026-10-27）

- **主进程**（`auto_tasks.ts`）：`AutoTask` 增加 `template_origin` / `requirements` / `enabled_at`；`createTask` 按 `request_id` 幂等；`setTaskEnabled` 与 `updateTask` 的停用→启用写 `enabled_at` 并对单次模板任务返回 `one_time_expired`；`_scheduleBaseline` 对模板任务取 `max(last_run_at, enabled_at, created_at)`，手建任务保持原行为；创建时单次时间已过同样拒绝。指挥官容器只解析白名单子标签，天然写不进这几项。
- **IPC**：`autoTasks.create` 透传 `template_origin` / `requirements`（形状由 feature 校验）；`autoTasks.update` 的来源一经写入不可改。
- **渲染层**（`auto.js`）：平台模板卡并入内置示例同一组、不打标签；未登录 / 断网 / 缓存各一行提示；点平台卡走 `templates.catalog.detail` → 预填标题、内容、技能与连接器芯片、周期（单次不给日期）；正文里的 `【…】` 留空未补全时拦住并选中第一处；单次日期缺失或已过去都拦住；依赖先 `templates.refs.resolve`，缺的走与空间共用的 `TemplateInstall.installAndCreate`，被停用的走 `confirmDropUnavailable`；连接器不是 `ready` 时提示先连接；通过后带 `template_origin` 与 `requirements` 创建。
- **文案**：新增 14 个 `auto.*` 键，四语齐全。

| 命令 | 结果 |
|---|---|
| `npm run test:js -- test/main/features/auto_tasks.test.ts test/main/features/auto_tasks-sync.test.ts test/renderer/auto-template-create.test.ts` | 76 passed / 1 failed（失败是 T001 基线里那条简报用例） |
| `npm run typecheck` / `npm run lint` | passed |
| `npm run test:js -- test/renderer` | 3844 passed / 62 failed（15 个文件）。**已用 `git stash` 对照确认是既有失败**：同一组文件在暂存掉本次改动后同样失败（`window.uiCard is not a function` 等），不是本期引入 |

- **已知偏差 / 待补**：
  - 芯片显示名暂用引用 id（`tpl.skills` / `connector_types` 只有 id，Hub 列表不带本机显示名），T046 联调时补。
  - `requirements` 由渲染层门函数从模板生成后透传，主进程只校验形状与落盘；契约 §1 就是这么写的，但「由保存时内容里留着的标签生成」这一句在实现里体现为「模板引用」而非「用户改过之后的标签」——用户删掉芯片不会同步删 `requirements`，需要产品确认这是否可接受（记入待澄清）。
  - 8000 字上限改成全局拒绝（原来截断），影响所有任务创建，不只是模板任务；这是 FR-042 的字面要求。
  - 仍未做真机走查（quickstart 场景 6–9），场景 9 需要调度器真实触发。

## US3（T033–T036）：执行前复查（2026-10-27）

- **主进程**：任务新增 `last_skip { at, reason, items }`。`_taskRequirementsState` 用 `resolveTemplateRequirements`（引用 + 连接器）复查；`setTaskEnabled(true)` 与 `runTaskNow` 不就绪时返回 `requirements_not_ready` 和明细，不派发；计时器触发时分两种：不就绪就写 `last_skip`、发 `fire_skipped` 事件、保持启用、不计 `last_run_at`；就绪则照常执行并在 `_markRan` 里清掉 `last_skip`。调度基线把 `last_skip.at` 也算进去，否则同一个到点会被反复跳过。
- **通知**：`task_notifications.startTaskNotifications` 增加第三个参数注入 `auto_tasks.subscribeFires`，`fire_skipped` 走与群聊终态相同的开关 / 聚焦 / 系统通知通道；文案 `notification.auto_skip.*` 四语齐全。
- **渲染层**：任务行描述追加「到点未执行：<第一项> 等 N 项」；「立即运行」和启用被拒时弹缺项明细（类别 + 状态），不改派执行者。

| 命令 | 结果 |
|---|---|
| `npm run test:js -- test/main/features/auto_tasks.test.ts` | 67 passed / 1 failed（T001 基线那条简报用例） |
| `npm run test:js -- test/renderer/auto-template-create.test.ts` | 12 passed |
| `npm run typecheck` / `npm run lint` | passed |

- **测试做法**：`template_refs` 用可变状态桩（同 `spaces.test.ts`），避免用例依赖本机是否真的装了内容；真解析仍由 `template_refs.test.ts` 覆盖。
- **已知缺口**：① 通知的事件里只带标题与缺项数，不带逐项文案——系统通知正文是「N 项依赖没准备好」，逐项明细在应用内的任务行与弹窗；② 连接器状态到引用状态的映射把 `disconnected` / `auth_error` 归为 `unknown`，界面上显示「需要处理」，没有区分「去连接」和「重新授权」；③ 真机走查（场景 10）仍未做。

## US4 + US5（T037–T040）：离线 / 未登录 / 停用 / 版本门槛（2026-10-27）

- **错误归类**：`auto.js` 补了 `_autoHubErrorText`（signed_out / offline / forbidden / not_found / disabled / invalid_template / server_error），`auto.hub_cached_with_reason` 让「断网 + 有缓存」同时说明原因；`not_supported` 仍然直接隐藏平台入口（`st.hidden`），内置示例不受影响。空间侧本来就有这套映射（`_hubErrorText`），这次补的是缓存文案与一致性用例。
- **断网但要下载依赖**：两个流程在开一键安装框之前先看 `navigator.onLine`，断网直接提示「要联网」，不进空转的安装框（`auto.need_online` / `ws.need_online`）。
- **不可创建**：空间卡片原本就有「需要更新客户端」；任务卡片这次按 `blocked_reason` 区分「需要更新客户端」和「暂不可用」。`templates.refs.resolve` 返回 `state: 'unknown'` 的引用一律拦住并提示更新客户端（FR-081），不提供「不带它创建」——去掉会掩盖客户端不认识的内容。
- **已下架**：空间流程原本就在 `not_found` / `disabled` 时强制刷新目录；任务流程在打开详情时同样刷新并提示已下架。任务创建本身没有服务端模板校验（本地数据模型不含模板状态），所以这一步落在打开详情时。

| 命令 | 结果 |
|---|---|
| `npm run test:js -- test/main/features/template_catalog.test.ts` | 27 passed（新增：版本门槛下详情 `creatable:false`；目录读写不改内置清单） |
| `npm run test:js -- test/renderer/workspace-template-create.test.ts test/renderer/auto-template-create.test.ts` | 25 passed（新增 4 个用例：错误归类、不可用卡片、未知引用、已下架刷新） |
| `npm run typecheck` / `npm run lint` | 见提交前记录 |

- **已知缺口**：① `not_supported` 的隐藏只有源码级断言，没有真实旧版 Hub 可测；② 断网判断用 `navigator.onLine`，它只能反映本机网卡状态，真正断网但网卡在线时仍会走到安装失败（S4 的安装失败原因会兜住）；③ 真机走查（场景 12、13）仍未做。

## 上线状态（T051）：三种状态分开写，互不替代

### 1. 自动化检查：已做（2026-10-27）

| 检查 | 结果 |
|---|---|
| Develop Gate：`typecheck`、`lint`、`class-names:check`、`readme:check`、`community:skills:check`、`tokens:check`、`builtin:manifest:check`、`template-refs:manifest:check`、`check:line-endings` | 9 项全过（`class-names:check` 曾在 US4/US5 里报出 `auto-hub-note` 未定义，已补样式） |
| S5 定向测试 | `template_refs` / `template_catalog` / `connector readiness` / `instruction-audit` / `spaces` / `auto_tasks` / `auto_tasks-sync` / 两个渲染层契约 / `template-install-dom` 全过 |
| 渲染层全目录 `npm run test:js -- test/renderer` | 3844 通过 / 62 失败；**已用 `git stash` 对照确认 62 个是既有失败**（暂存掉本次改动后同样红） |
| 基线对照 | `auto_tasks.test.ts` 的简报用例、`tencent-survey-runtime.test.ts` 两条，与 T001 基线同名同错 |

### 2. 人工验收：未做

- quickstart 场景 1–14 都还没在真实客户端跑过；场景 9（调度器真实触发）、场景 10（到点未执行）、场景 14（月末 / 休眠唤醒 / 重启）必须真机。
- macOS 与 Windows 都没走；Electron DOM 类测试在不同沙箱环境下表现不同（本机文件沙箱内 Chromium 起不来），不能替代真机。
- 与真实 Hub 的联调（T046）没做，目前全部走 `test/main/features/fixtures/hub-templates/` 的模拟数据。

### 3. 上线：未就绪

阻塞项：Hub 契约未冻结（T045）、Hub 侧未实现（本机拿不到真实模板接口）、双平台真机验收未做、plan 里两处疑似样式问题未在真机确认（T050）。

### 已知问题（不在机器可验证范围内）

- 通知正文只有「N 项依赖没准备好」，逐项文案只在应用内。
- 连接器 `disconnected` 与 `auth_error` 都显示「需要处理」，没区分「去连接」和「重新授权」。
- 技能 / 连接器芯片显示名暂用引用 id。
- 用户删掉芯片不会同步删 `requirements`，执行前仍按模板引用复查。
- 8000 字上限从「截断」改成「拒绝」，影响所有任务创建（FR-042 的字面要求）。
- 断网判断用 `navigator.onLine`，网卡在线但实际断网时仍会走到安装失败。

## Hub 答复（2026-10-27）后的对齐改动

Hub 的逐项答复指出 5 处「客户端假设与实现相反」，已全部落地（不等契约冻结）：

| 改动 | 位置 | 验证 |
|---|---|---|
| 请求体字段 `template_id` → `content_id`；响应转内部名 | `template-catalog.ts::templateIdOf` | 请求体用例只允许 `page`/`size`/`content_id` |
| 列表保留停用行，标 `creatable:false` + `blocked_reason:'disabled'`；下架优先于版本 | `summaryOf` | 列表用例 + 离线缓存不退化成版本原因 |
| 详情对停用返回 `ok:true, creatable:false`，草稿等仍 `invalid_template` | `getTemplateDetail` | 详情用例 |
| 分页：`size:100` + 按 `total` 翻页（页数上限 20） | `listTemplates` | 150 行用例断言翻到第 2 页 |
| 去掉 `weekday 7 → 0` 兼容；7 判非法 | `scheduleOf` | 用例改为 7 与 9 都返回 null |
| 错误码分两栏：Hub 线上码 / 客户端本地码 | `classifyCatalogError` | 新增用例分别断言 |
| 渲染层：停用卡片显示「已下架」而不是「需要更新客户端」 | `workspace.js` / `auto.js` | 两个渲染层契约测试 |

验证：`typecheck`、`lint` 通过；S5 定向 118 个用例通过。

**仍未关闭**（Hub 侧）：契约冻结（D1/D2/D4）、读路径集成用例、test 环境、种子数据、错误回放脚本；客户端侧：真机走查、T050 样式确认。

