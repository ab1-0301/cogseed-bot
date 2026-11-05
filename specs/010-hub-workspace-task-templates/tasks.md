# Tasks: S5 Hub 工作空间模板与定时任务模板（客户端侧）

**Input**: Design documents from `specs/010-hub-workspace-task-templates/`

**Prerequisites**: [plan.md](plan.md)、[spec.md](spec.md)、[research.md](research.md)、[data-model.md](data-model.md)、[contracts/](contracts/)、[quickstart.md](quickstart.md)

**Tests**：要写。宪章原则 V 要求用实际证据验证业务不变量，所以每个故事都先写测试再实现。

**Organization**：按用户故事分组。所有路径都相对仓库根目录（worktree `~/Desktop/mate-agent-s5`）。

## Format: `[ID] [P?] [Story] Description`

- **[P]**：可以并行（文件不同，且不依赖未完成的任务）
- **[Story]**：对应 spec.md 里的用户故事

---

## Phase 1: Setup

**Purpose**：确认基线，搭好映射层要用的类型和测试夹具。

- [x] T001 确认 worktree 已同步到最新 `origin/develop`、分支没有设上游；按 quickstart 的「自动化检查」先跑一遍（测试只用 `npm run test:js -- <paths>`，不用 `npx vitest`），把 develop 基线上已有的失败记进 `specs/010-hub-workspace-task-templates/implementation-notes.md`（新建），供之后对比
- [x] T002 [P] 在 `src/main/features/template_types.ts`（新建）里定义 data-model 中的 `TemplateRef`、`RefResolution`、`WorkspaceTemplate`、`TaskTemplate`、`ConnectorReadiness` 类型。字段与取值逐字照 data-model.md，例如 `state: 'ready' | 'needs_fetch' | 'missing' | 'incompatible' | 'disabled' | 'user_disabled' | 'unknown'`、`project_dir: 'required' | 'optional' | 'none'`
- [x] T003 [P] 在 `test/main/features/fixtures/hub-templates/`（新建）放模拟的 Hub 响应：空间模板 A、任务模板 B（每日、主智能体执行、带 `tencent-meeting` 要求）、任务模板 C（单次）、一个停用的模板、一个 `min_app_version` 偏高的模板、一个含未知 `kind` 和未知 `availability` 的模板。字段按 contracts/client-hub-templates.md §2 的客户端假设写

---

## Phase 2: Foundational（所有故事都要用到）

**Purpose**：引用解析、连接器就绪判断、文本预检、模板目录。

**⚠️ CRITICAL**：这一阶段完成之前，不开始 US1–US5。

### Tests

- [x] T004 [P] 编写 `test/main/features/template_refs.test.ts`，覆盖以下情况：
  - 7 种 `state` 各至少一例
  - 只看 `source` 判定来源：12 位十六进制 ID 标成 `hub` 时不能被当成内置
  - 角色模板展开附带能力；智能体展开依赖技能；按 `(kind, local_id)` 去重
  - 用户关闭的内容返回 `user_disabled`，不自动恢复
  - 项目目录里的技能不算满足条件（FR-015）
  - 未知 `kind` 返回 `unknown`
- [x] T005 [P] 编写 `test/main/features/connectors/readiness.test.ts`，覆盖：
  - 目录实例按 `origin === 'catalog' && id === connector_type` 匹配
  - `origin === 'custom'` 的实例不参与匹配
  - 没有实例返回 `missing`，停用返回 `disabled`，未连接返回 `disconnected`，有 `auth_error` 返回 `auth_error`
- [x] T006 [P] 在 `test/main/features/security/` 下给 instruction-audit 增加用例：字符串输入的预检，结果与原来以目录为输入时一致；现有用例保持全绿
- [x] T007 [P] 编写 `test/main/features/template_catalog.test.ts`（模拟 `postJson`），覆盖：
  - 映射：`execution_agent` 缺省时映射为主智能体；`weekday` 0 = 周日；正文超过 8000 字时判为不可创建
  - 只展示 `status` 为已发布的模板
  - 6 类错误的归类（contracts/client-hub-templates.md §3）
  - `NOT_SUPPORTED` 时返回隐藏入口的标志
  - 未登录时不发请求
  - 断网时返回缓存，并带 `from_cache: true`
  - 请求体里没有路径、账号和任何实例 ID（FR-070）

### Implementation

- [x] T008 [P] 实现 `src/main/features/template_refs.ts` 的 `resolveTemplateRefs(uid, refs)`：
  - 内置：`isBundledAgentId` / `isBundledSkillId`（`builtin_bundled.ts`）、`getBuiltinCapability` / `isKnownBuiltinRef`（`agent_builtin_capabilities.ts`）、`getRoleTemplate`（`role_templates.ts`）
  - Hub：已安装且兼容 → `ready`，未安装 → `needs_fetch`，停用沿用 S4 的规则
  - 智能体展开复用 `planAgentDependencies`（`marketplace_agent_deps.ts`）

  完成后 T004 通过。
- [x] T009 [P] 实现 `src/main/features/connectors/readiness.ts` 的 `connectorReadyForType(uid, connectorType)`，不改 `ConnectorInstance` 的结构；完成后 T005 通过
- [x] T010 [P] 在 `src/main/features/security/instruction-audit.ts` 里把 `prefilterInstructionRisk` 的文本扫描部分抽成 `prefilterInstructionText(text)`，原来的目录入口改为调用它，行为不变；完成后 T006 通过
- [x] T011 实现 `src/main/features/marketplace/template-catalog.ts`：
  - `listTemplates(uid, type)`、`getTemplateDetail(uid, type, id)`，复用 `marketplace.ts` 的 `postJson` 和错误分类
  - 映射层：把 Hub 字段转成 `template_types.ts` 里的结构；只有这一层读 Hub 字段名
  - 缓存：存在 `<uid>/local/`，未登录时不读不写
  - 版本门槛：`min_app_version` 高于当前版本时，`creatable: false`，`blocked_reason: 'client_too_old'`

  完成后 T007 通过。
- [x] T012 在 `src/main/ipc/index.ts` 注册 `templates.catalog.list`、`templates.catalog.detail`（返回结果附带 T010 的 `risk`）、`templates.refs.resolve`；IPC 层只做参数校验。同步在 `test/main/features/recall/ontology-step2-guard.test.ts` 的通道基线里登记这 3 个通道

**Checkpoint**：`npm run typecheck`、`npm run lint`，以及 T004–T007 全部通过。

---

## Phase 3: User Story 1 - 用平台空间模板创建空间 (Priority: P1) 🎯 MVP

**Goal**：从平台空间模板一步建好空间，并记录来源。

**Independent Test**：quickstart 场景 1–5。

### Tests for User Story 1

- [x] T013 [P] [US1] 在 `test/main/features/spaces.test.ts` 增加以下用例：
  - `createSpaceFromTemplate` 在引用都就绪时建好空间、写好资源和旁挂来源文件
  - 有引用未就绪时拒绝，返回 `refs_not_ready` 和明细
  - `project_dir: 'required'` 且没给目录时仍用内部工作目录创建；用户主动选择的危险根目录仍被拒
  - 同一个 `request_id` 重复调用，只建一个空间
  - 空间列表扫描跳过 `*.origin.json`
  - 旁挂文件里没有 `space_id` 键时，`_normaliseSpace` 返回 null（锁住旧客户端兼容的前提）
  - 删除空间时一并删除旁挂文件
  - 空间里的额外技能不会出现在智能体可用的技能里（FR-014）
- [x] T014 [P] [US1] 在 `test/renderer/` 下新增 `workspace-template-create.test.ts`，覆盖：
  - 平台模板与内置场景同组，不打标签，没有「角色模板」分组
  - 指令下方提示还有 N 处待补充，点名字能定位
  - 有未补充的留空也不拦创建
  - 项目目录始终可选；不选也可创建，并说明会使用空间内部工作目录
  - 一键安装确认框：列出缺项、「安装并创建」、失败后「重试」只补装没装上的
  - 安装途中关闭确认框：已装好的保留，不创建空间；再次打开时只列出仍缺的项
  - 空间设置抽屉里有来源一行

### Implementation for User Story 1

- [x] T015 [US1] 在 `src/main/features/spaces.ts` 实现 `createSpaceFromTemplate(uid, { request_id, template, user_inputs, project_dir })`：
  - 内部沿用 `createSpace` 的语义，一次调用完成建空间、写资源、写来源
  - 先调 `resolveTemplateRefs` 再校验一次，有不就绪的就拒绝
  - 项目目录用 `normaliseSpaceProjectDir` 校验
  - 以 `request_id` 做幂等键

  不复用 `createSpaceFromDraft`。
- [x] T016 [US1] 在 `src/main/features/spaces.ts` 加 `readSpaceOrigin` / `writeSpaceOrigin`，写入复用 `_writeSpace` 所用的原子写和空间锁，不另写一套文件 IO：文件为 `<space_id>.origin.json`，内容是 `{ template_id, template_name, version, created_at, request_id }`，不含 `space_id`；列表扫描跳过这类文件，删除空间时一并删除；空间详情返回 `origin` 字段。完成后 T013 通过（写入与并发偏差已由 T052 收敛）
- [x] T017 [US1] 在 `src/main/ipc/index.ts` 注册 `spaces.createFromTemplate`，入参和返回按 contracts/ui-and-ipc.md §1；同步登记到通道基线
- [x] T018 [US1] 在 `src/renderer/modules/workspace.js` 的「从模板创建」里接入 `templates.catalog.list({ type: 'workspace' })`：平台模板并入场景组，不打标签；去掉「角色模板」分组；未登录时组内显示一行登录提示；`from_cache` 时显示缓存提示；入口隐藏标志为真时不显示平台模板
- [x] T019 [US1] 在 `src/renderer/modules/workspace.js` 的新建空间弹窗里实现预填，界面以 `prototype-v3` 为准：
  - 预填名称、目标、指令和能力配置
  - 指令下方提示还有 N 处留空，点名字定位到正文
  - 能力条目加「未安装」的弱化标记
  - 文本风险预检命中的内容要标出
- [x] T020 [US1] 在 `src/renderer/modules/workspace.js` 实现一步创建（FR-020/021）：
  - 提交时调 `templates.refs.resolve`；有 `needs_fetch` 就弹一键安装确认框
  - 安装逐项调用 S4 现有的安装入口，沿用风险卡和质量确认
  - 全部成功后调 `spaces.createFromTemplate`；任一失败就不创建，显示原因，提供「重试」，只补装没装上的
  - 引用了已停用的 Hub 内容时，让用户选「不带这几项创建」或取消（FR-062）
  - 安装途中关闭确认框：已装好的保留，不创建；下次只补缺的
  - 一键安装确认框和 FR-062 的选择逻辑抽成共享函数，供 T031 复用
- [x] T021 [US1] 在 `src/renderer/modules/workspace.js` 的空间设置抽屉最下面显示「由 X 模板创建 · 日期」（FR-033）；「任务」标签页里不显示任何模板相关信息
- [x] T022 [P] [US1] 把 US1 的新文案写进 `src/renderer/locales/{zh,en,ja,pt}.json`，四种语言的键要齐全

**Checkpoint**：T013、T014 通过；在本地客户端用模拟数据走通 quickstart 场景 1–3。

---

## Phase 4: User Story 2 - 用平台任务模板创建定时任务并按时执行 (Priority: P1)

**Goal**：从任务模板预填表单、创建；只在启用后、从下一个时间点开始由调度器自动执行。

**Independent Test**：quickstart 场景 6–9、11。

### Tests for User Story 2

- [x] T023 [P] [US2] 在 `test/main/features/auto_tasks.test.ts` 增加以下用例：
  - 带 `template_origin` 的任务：同一个 `request_id` 重复创建，返回已有的任务
  - 单次任务的时间早于当前时间时，创建和启用都被拒
  - 周一创建、未启用的每周模板任务，周五过了时间点才启用：不立即执行，下周按时执行
  - 手建任务先停用后启用的行为不变（R7 只对模板任务生效）
  - 指挥官容器路径不能写入或修改 `template_origin` / `requirements`
  - 内容超过 8000 字时被拒，不截断
- [x] T024 [P] [US2] 在 `test/main/features/auto_tasks-sync.test.ts` 增加用例：`template_origin`、`requirements`、`enabled_at` 跨设备同步后保留
- [x] T025 [P] [US2] 在 `test/renderer/` 下新增 `auto-template-create.test.ts`，覆盖（另含：风险预检标记；Hub 已停用的依赖让用户选择不带它创建）：（由源码级契约测试 `auto-template-create.test.ts` 覆盖，真实交互仍待真机走查）
  - 平台任务模板并入「从模板快速添加」，内置的 `_AUTO_TEMPLATES` 不变
  - 表单通过 `message_parts` 预填内容、技能和连接器标签
  - 有留空时创建被拦，并选中第一处
  - 单次任务日期为空；没选日期、选了过去的时间都被拦
  - 连接器未连接时提示先连接
  - 删掉连接器标签后，界面上不能再加回
  - 不新增「下次执行 / 需要」展示行

### Implementation for User Story 2

- [x] T026 [US2] 在 `src/main/features/auto_tasks.ts` 的 `TaskDraft` 和存储里增加字段（data-model「AutoTask 新增字段」）：
  - `template_origin { template_id, version, request_id }`
  - `requirements { agent?: TemplateRef, skills: TemplateRef[], connector_types: string[] }`
  - `enabled_at`

  `createTask` 按 `request_id` 去重；`applyAutoTaskContainerFromCommander` 忽略这几个字段。
- [x] T027 [US2] 在 `src/main/features/auto_tasks.ts` 实现 R7，只对带 `template_origin` 的任务生效：
  - `setTaskEnabled(true)`，以及 `updateTask` 里由停用转为启用时，写入 `enabled_at`
  - `_scheduleBaseline` 对这类任务取 `max(last_run_at, enabled_at, created_at)`
  - 单次任务启用时 `at` 必须晚于当前时间，否则返回 `one_time_expired`

  完成后 T023 通过。
- [x] T028 [US2] 在 `src/main/ipc/index.ts` 扩展 `autoTasks.create`、`autoTasks.update`：透传并校验 `template_origin`、`requirements`；`requirements` 由保存时内容里留着的技能和连接器标签生成（FR-038）
- [x] T029 [US2] 在 `src/renderer/modules/auto.js` 的「从模板快速添加」接入 `templates.catalog.list({ type: 'task' })`，平台模板与内置示例同组，不打标签；未登录、缓存、入口隐藏的处理同 T018（卡片并入同一 grid；未登录 / 缓存 / 错误提示见 `_autoHubNoteHtml`）
- [x] T030 [US2] 在 `src/renderer/modules/auto.js` 实现表单预填与校验，以 `prototype-v3` 为准：（技能 / 连接器芯片的显示名暂用引用 id（Hub 列表不带本机显示名），待 T046 联调补）
  - 通过 `message_parts` 预填内容、技能 / 连接器标签和执行智能体（缺省为主智能体）
  - 留空处标出，创建时提示并选中第一处
  - 单次任务日期为空，时间给默认值
  - 不新增展示行
  - 文本风险预检命中的内容在任务内容里标出（FR-071，取自 `templates.catalog.detail` 返回的 `risk`）
- [x] T031 [US2] 在 `src/renderer/modules/auto.js` 实现一步创建：
  - 缺技能或智能体时走与 T020 相同的一键安装确认框（抽成共享函数，不复制代码），包括安装途中关闭的处理
  - 执行智能体或技能已被 Hub 停用时，让用户选「不带这几项创建」或取消（FR-062）；去掉的技能标签同时从内容里移除
  - 连接器状态不是 `ready` 时，提示去连接或重新授权，不创建
  - 都通过后调 `autoTasks.create` 并带上 `template_origin`
- [x] T032 [P] [US2] 把 US2 的新文案写进 `src/renderer/locales/{zh,en,ja,pt}.json`

**Checkpoint**：T023–T025 通过；quickstart 场景 6–9 在本地用模拟数据走通，其中场景 9 等调度器真实触发。

---

## Phase 5: User Story 3 - 执行前复查 (Priority: P1)

**Goal**：模板任务依赖不满足时，不执行、写明原因、发通知、保持启用、不替换执行者。

**Independent Test**：quickstart 场景 10。

### Tests for User Story 3

- [x] T033 [P] [US3] 在 `test/main/features/auto_tasks.test.ts` 增加以下用例：
  - 到点前技能被卸载 / 停用、执行智能体被 Hub 停用、连接器断开或 `auth_error`：到点不派发，不计为成功执行，写入 `last_skip { at, reason, items }`，发一次通知，`enabled` 仍为 true
  - 恢复后下一个时间点正常执行，`last_skip` 被清除
  - `runTaskNow` 和 `setTaskEnabled(true)` 在不就绪时返回 `requirements_not_ready` 和明细
  - 不会改由主智能体或别的智能体执行
  - 没有 `requirements` 的旧任务行为不变（现有用例全绿）

### Implementation for User Story 3

- [x] T034 [US3] 在 `src/main/features/auto_tasks.ts` 的调度触发、`setTaskEnabled(true)`、`runTaskNow` 三处，对带 `requirements` 的任务调用 `resolveTemplateRefs` 和 `connectorReadyForType` 做复查。触发时不就绪就跳过并写 `last_skip`；另外两处不就绪就拒绝。完成后 T033 通过
- [x] T035 [US3] 在 `src/main/features/task_notifications.ts` 增加「到点未执行」通知，文案写进 `src/main/locales/*`，写明缺的是哪一项、要怎么处理（重新授权哪个连接器、启用哪个技能等）
- [x] T036 [US3] 在 `src/renderer/modules/auto.js` 的任务行描述里显示「到点未执行：原因」（沿用两行任务行，不加行下提示）；「立即运行」和启用被拒时弹出缺项明细；新文案写进四种语言（缺项文案标明类别与状态；通知走系统通知，与群聊终态共用开关与聚焦判断）

**Checkpoint**：T033 通过；quickstart 场景 10 走通。

---

## Phase 6: User Story 4 - 离线、未登录、Hub 不可用 (Priority: P2)

**Goal**：内置链路不受影响，平台部分有明确反馈。

**Independent Test**：quickstart 场景 12，加上断网和 Hub 出错两种情况。

- [x] T037 [P] [US4] 在 `test/renderer/workspace-template-create.test.ts` 和 `auto-template-create.test.ts` 增加用例：未登录只显示内置部分和登录提示；断网时显示缓存和提示；`forbidden`、服务错误、`not_supported` 各有对应的提示或隐藏行为；内置场景和内置示例在这些状态下都能正常创建
- [x] T038 [US4] 补齐 `src/renderer/modules/workspace.js` 和 `auto.js` 中错误归类到提示文案的映射（contracts/client-hub-templates.md §3）；创建时需要下载依赖但已断网，就明确提示需要联网；新文案写进四种语言

**Checkpoint**：T037 通过。

---

## Phase 7: User Story 5 - 停用、恢复与版本要求 (Priority: P2)

**Goal**：模板停用后不能新建，已有实例不变；版本过低时可见但不可创建。

**Independent Test**：quickstart 场景 13，加上 `min_app_version` 偏高的模板。

- [x] T039 [P] [US5] 在 `test/main/features/template_catalog.test.ts` 和 `spaces.test.ts` 增加用例：
  - 停用的模板不在列表里
  - 用停用的模板创建时返回 `not_found` / `disabled`
  - 已建空间和任务的配置不变
  - 版本门槛下 `creatable: false`
  - 含未知 `kind` 或未知 `availability` 的模板，渲染层显示为不可创建并提示更新客户端（FR-081，`test/renderer` 对应用例）
  - 模板更新或停用不碰内置能力，也不恢复用户已删除的内容
- [x] T040 [US5] 在 `src/renderer/modules/workspace.js` 和 `auto.js` 里：`creatable: false` 的模板显示为不可创建，并提示更新客户端；`templates.refs.resolve` 返回 `state: 'unknown'` 的引用（客户端不认识的类型或可用性取值）同样按不可创建处理，并提示更新客户端（FR-081）；创建时收到 `not_found` / `disabled` 就刷新列表，并提示「该模板已下架」（任务侧没有服务端模板校验，下架提示落在打开详情那一步：会刷新目录并提示已下架）

**Checkpoint**：T039 通过。

---

## Phase 8: User Story 6 - 内置清单交给 Hub (Priority: P3，可以最先做)

**Goal**：导出可被模板引用的内置内容清单，并能检查清单是否过期。

**Independent Test**：导出结果与客户端实际内容逐项一致；改动内置角色模板却不重新导出时，检查失败。

- [x] T041 [P] [US6] 编写 `test/main/features/template_ref_manifest.test.ts`：
  - 角色模板与 `validateRoleTemplateCatalog()` 校验过的目录一致（当前 9 个，其中 8 个为 `0.2.0-review.1`、`ecommerce_ops` 为 `1.0.0`）
  - 连接器类型与 `connectorCatalog()` 一致（当前 31 个）
  - 输出符合 `contracts/builtin-template-refs.schema.json`
- [x] T042 [US6] 实现 `src/main/features/template_ref_manifest.ts` 的 `buildTemplateRefManifest()`，汇总：
  - `listRoleTemplates()`（取 `template_id`、`version`、`name`）
  - 随包的智能体 / 技能（`builtin_bundled.ts`，取 12 位裸 ID 和版本）
  - `builtinCapabilityManifest()`
  - 连接器目录（取 `id`、`name`）
- [x] T043 [US6] 新增 `scripts/export-template-ref-manifest.ts`（`tsx` 运行），`--check` 写法仿照 `scripts/update-builtin-manifest.cjs`：
  - 默认输出到 `build/hub-export/builtin-template-refs.json`，并同步写入入库副本 `specs/010-hub-workspace-task-templates/contracts/builtin-template-refs.json`
  - `--check` 模式下，入库副本过期时以非零码退出，并列出差异项
- [x] T044 [US6] 在 `package.json` 增加 `template-refs:manifest` 和 `template-refs:manifest:check` 两个脚本；确认 `build/hub-export/` 不进入安装包（检查 electron-builder 的 files 配置）；运行一次脚本生成入库副本

**Checkpoint**：T041 通过；`npm run template-refs:manifest:check` 通过；把入库副本交给 Hub（佳宇）。

---

## Phase 9: Polish & 联调验收

- [x] T045 Hub 答复并冻结 T-00～T-06 后：按冻结字段更新 `contracts/client-hub-templates.md` 和 `template-catalog.ts` 的映射层；按版本调用 `content` 固定取用快照，渲染层补齐停用详情门禁，spec / plan / tasks 同步冻结状态（2026-10-27）
  - 待确认项已整理成 `Hub对接待确认-2026-10-27.md`：A 组 8 项（已发未答）、B 组 10 项（实施中新发现）、C 组 5 项（联调要的东西）；其中连接器数量 31 不是 28，需先更正
- [ ] T046 本地 Hub × 客户端联调（按本机私有联调 SOP），用真实的 Hub 模板接口跑一遍 quickstart 场景 1–13
  - 需要 Hub 提供的东西整理成 `Hub需提供清单-2026-10-27.md`：最小可开工 3 项（test 环境接口 / 冻结版响应样例 / 停用演练能力）、P0 5 项、P1 8 项、P2 3 项，每项带验收口径
  - 2026-10-27 实测 test 环境：`/marketplace/workspace-templates/list` 与 `/marketplace/scheduled-tasks/list` 均返回 HTTP 404、错误码 `NOT_SUPPORTED`，响应里的支持路由仍只到 S4；网络及 Hub 登录页可达。S5 接口部署前不勾选本项
- [ ] T047 在 macOS 真机上跑完 quickstart 全部 14 个场景，场景 14 包括月末、休眠后唤醒、应用重启；结果写进 `implementation-notes.md`，逐项标明通过、失败或没测
- [ ] T048 在 Windows 真机上做与 T047 相同的验收
- [x] T049 按 quickstart「自动化检查」（只用 `npm run test:js`；是否跑全量 `npm test` 按 AGENTS.md 的必要性评估决定并记录理由）和 Develop Gate 全部步骤跑一遍，与 T001 记录的基线对比，确认没有新增失败
- [ ] T050 在真实客户端确认 plan「风险」里那两处疑似样式问题是否存在：存在就记为变更候选，交给用户决定修不修，不默认顺手修
  - 2026-10-27 已启动本 worktree 客户端并确认空间页正常渲染，S5 接口 404 时展示「暂时无法获取平台模板」而不是白屏；本机未授予 UI 自动化权限，无法代操作进入空间设置抽屉和「选择空间能力」弹窗，两处样式仍未确认，本项保持未完成
- [x] T051 更新 `specs/010-hub-workspace-task-templates/implementation-notes.md`：写明自动化检查、人工验收、上线分别处于什么状态，三者不互相替代；列出已知问题（例如手建任务仍会在启用时补跑，R7 不覆盖）
- [x] T052 [P] 收敛 `spaces.createSpaceFromTemplate` 的写入与并发（已完成 2026-10-27）：来源写入抽成 `writeSpaceOrigin`（`writeJson` 原子写 + `_notifyDirty`，不再假装有空间锁）；同 `uid + request_id` 在进程内串行；空间与 `extra_agents/extra_skills` 合成一次 meta 写；来源先落盘、空间建失败则清掉来源，避免留下指不到空间的记录。新增 2 个用例（并发同 id 只建一个、创建失败不留孤儿来源）

---

## Phase 10: 2026-10-28 产品澄清

- [x] T053 [US2] 任务模板忽略 Hub `config.prerequisites`，不再预填或保存连接器标签 / `connector_types`
- [x] T054 [US3] 创建、启用、立即运行与调度只复查执行 Agent / Skill；兼容保留但忽略历史 `requirements.connector_types`，过滤旧连接器跳过提示
- [x] T055 [US2] 更新真实任务表单集成用例，证明模板内容涉及连接器时仍可创建，且不会产生连接器门禁
- [x] T056 增加即将使用的 Hub Agent / Skill 单项状态刷新，覆盖停用和恢复，避免等待六小时批量核对
- [x] T057 按最小验证范围执行定向测试与类型检查，并把结果写入 `implementation-notes.md`（2026-10-28：相关 3 条最小复核通过，`typecheck` 通过；首轮另有 1 条既有时区敏感失败，未无诊断重跑）
- [x] T058 在本地 Hub 与真实客户端完成最小验证：模板表单无连接器标签 / 门禁且可创建；主智能体沿用既有「已连接可调用、未连接在调用时提示」流程；Hub 停用 Agent 立即阻断、恢复后立即放行。Skill 走相同探测入口并有 Renderer 集成覆盖，按本轮资源评估不再重复做一比一实机治理

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup（T001–T003）**：没有前置。
- **Foundational（T004–T012）**：依赖 Setup，阻塞 US1–US5。
- **US6（T041–T044）**：只依赖 T001，可以和 Foundational 并行，建议最先完成并交给 Hub。
- **US1、US2**：都依赖 Foundational，两者之间互相独立。T031 复用 T020 抽出的共享函数，所以 US2 的 T031 要排在 T020 之后。
- **US3**：依赖 US2 的 T026（`requirements` 字段）。
- **US4、US5**：依赖 Foundational 的 T011，以及 US1 / US2 的渲染层入口（T018、T029）。
- **Polish**：T045 已在 Hub 契约冻结后完成；T046–T048 依赖全部故事完成，并且 Hub test 环境模板接口可访问。

### Within Each User Story

先写测试并确认它失败，再写主进程，然后是 IPC，最后是渲染层和文案。

### Parallel Opportunities

- T002、T003 并行；T004–T007 并行；T008–T010 并行。
- 整个 US6 可以和 Foundational 并行。
- Foundational 完成后，US1（T013–T022）和 US2（T023–T030）可以由两个人分别推进，直到 T031 才需要汇合。
- 各故事里标了 [P] 的测试和文案任务可以并行。

## Parallel Example: Foundational

```text
同时开始：T004 template_refs 测试、T005 连接器就绪测试、T006 预检测试、T007 模板目录测试
接着同时做：T008 template_refs.ts、T009 readiness.ts、T010 instruction-audit 抽函数
```

## Implementation Strategy

1. **先交 US6**：Phase 1 加 Phase 8，产出内置清单交给 Hub，不依赖 Hub 答复。
2. **MVP = Foundational + US1 + US2 + US3**：完整覆盖 Brief 完成标准 1、2、4；在 Hub 答复之前先用模拟数据开发。
3. **再做 US4、US5**：补上离线反馈和停用治理（完成标准 3、4）。
4. **Hub 答复后**：执行 T045（已完成映射层、取用链路和受影响的门禁行为）；然后做 T046–T048，在双平台验收。
5. 每个 Checkpoint 都单独验证；不要以「文件写出来了」作为任务完成的依据，要有通过的测试或验收记录。

## AI Product Task Addendum（对应关系）

- **证据来源**：T001、T047–T049、T051 区分自动化检查、人工验收和上线三种状态。
- **确认点**：一键安装确认（T020、T031）、连接器授权（T031）、启用（T027）。
- **成功 / 失败 / 拒绝 / 空状态 / 无权限状态**：T033、T037、T039。
- **必须保护的表面（反例）**：T023（不补跑）、T033（不执行、不替换执行者）、T039（不碰内置能力和已建实例）、T007（请求不带本机标识）。
- **变更候选**：T050、T051 记录问题和建议，不自动修改。
