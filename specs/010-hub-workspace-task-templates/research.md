# Research: S5 Hub 工作空间模板与定时任务模板（客户端侧）

**Date**: 2026-10-26 | **Code baseline**: `origin/develop@baa14e85b`（S4 与 Hub 核对节奏修复 #161 已合入）

本文汇总实施前要定的技术决策。代码现状逐项在 `develop@baa14e85b` 上复核过。最早的核对见私有计划 `docs/plans/2026-10-23-001`（本机，不入库），本文是它在仓库内的共享版本。

## R1 引用结构与来源判定

- **Decision**: 客户端内部统一用 `TemplateRef { source: 'builtin' | 'hub', kind: 'role_template' | 'agent' | 'skill' | 'builtin_capability' | 'connector_type', id, compat? }`。Hub 字段在映射层转换成这个结构，业务代码不直接读 Hub 字段。
- **Rationale**: Brief 要求「不按名称或 ID 形态猜来源」；Hub 字段还没冻结（见 R12），只把映射层当作唯一需要改的地方。
- **Alternatives considered**: 按 12 位十六进制 ID 判断是否内置。否决：S4 已证明内置和 Hub 的 ID 形态相同（`_manifest.json` 里都是裸 ID）。

## R2 模板不进 S4 的安装清单

- **Decision**: 模板只是一次性实例化的输入，不写入 `installs.json`、不进版本库，也不参与 Hub 核对节奏。新建一个只读的模板目录模块，复用 `marketplace.ts` 的 `postJson`（`:313`）、错误分类和 `NOT_SUPPORTED` 降级。
- **Rationale**: 模板与实例脱离（M2）；模板没有「已安装」状态，也没有更新语义。
- **Alternatives considered**: 把模板当成第三种安装物（扩展 `MarketplaceInstallKind`，`marketplace.ts:709`）。否决：会把更新、回收、停用同步的整套逻辑拖进来，而这些都不需要。

## R3 空间来源存放（旁挂文件）

- **Decision**: 空间来源写在空间目录旁的 `<space_id>.origin.json` 里，文件内不含 `space_id` 键。空间列表扫描时显式跳过 `*.origin.json`；删除空间时一并删除。
- **Rationale**: `_normaliseSpace`（`spaces.ts:299`）逐字段拼对象，已发布的旧客户端改动空间时会丢掉未知字段。旁挂文件即使被旧客户端读到，也因为没有 `space_id` 返回 null、被跳过，不会被误当成空间。
- **Alternatives considered**: 在空间对象里加 `origin` 字段。否决：旧客户端一写回来源就丢了，违反 Brief「来源可追溯」。

## R4 定时任务来源与执行要求存放

- **Decision**: 直接在任务 `config.json` 里加 `template_origin` 和 `requirements` 两个字段。
- **Rationale**: `auto_tasks.ts` 读出的是原始对象，更新时用 `...cur` 合并，未知字段会原样保留（10-23 已核对）；同步测试会再补一条用例确认。
- **Alternatives considered**: 也用旁挂文件。否决：没有必要，而且会增加同步路径。

## R5 一步创建（安装依赖 + 创建实例）

- **Decision**: 渲染层先调用 S4 现有的安装入口装齐缺的 Hub 智能体和技能（依赖规划复用 `planAgentDependencies`，`marketplace_agent_deps.ts:86`），全部成功后，再用一次 IPC 调用主进程的严格创建入口。严格创建入口仍会自己校验一次依赖是否就绪，不就绪就拒绝。
- **Rationale**: 满足 M3「一步完成」。安装的安全扫描和质量确认沿用 S4 的流程，不重写。
- **Alternatives considered**: 在主进程里一个入口同时完成安装和创建。否决：安装过程中需要用户确认（风险卡、质量报告），而这些确认流程本来就在渲染层驱动。

## R6 严格的空间创建入口

- **Decision**: 新增 `createSpaceFromTemplate(uid, { request_id, template, user_inputs, project_dir })`，内部沿用 `createSpace`（`spaces.ts:712`）的语义，再加上资源写入和来源旁挂文件，一次调用完成。以 `request_id` 做幂等键。
- **Rationale**: 现在渲染层建空间要分多次 IPC，不是原子操作。`createSpaceFromDraft` 会按名称纠正引用、找不到就静默忽略，违反 FR-010。
- **Alternatives considered**: 复用 `createSpaceFromDraft`。否决，理由同上。

## R7 启用后从下一个时间点开始算（P6）

- **Decision**: 只对带 `template_origin` 的任务生效。任务从停用变为启用时写入 `enabled_at`；`_scheduleBaseline`（`auto_tasks.ts:1419`）对这类任务取 `max(last_run_at, enabled_at, created_at)` 作为起点。单次任务启用时，`at` 必须晚于当前时间。
- **Rationale**: 现在 `_nextDueAt`（`:1434`）把已过去的时间点当成「尽快执行」，先停用后启用的任务会被立即补跑，违反 Brief「获取不触发执行」。用户 2026-10-26 定：只对模板任务生效，不改手建任务的行为。
- **Alternatives considered**: 对所有任务生效。暂不做：会改变现有用户行为，而且需要定时任务负责人同意。

## R8 执行前复查

- **Decision**: 在调度触发、`setTaskEnabled(true)`（`:630`）、`runTaskNow`（`:1153`）三个时点，对带 `requirements` 的任务做复查：执行智能体、所需技能、连接器类型。三个时点的结果不同：
  - 触发时不就绪：不派发，记录 `last_skip`，通过 `task_notifications.ts` 通知，任务保持启用。
  - 启用时或立即运行时不就绪：拒绝操作，并返回缺了什么。
- **Rationale**: 现在触发时只检查智能体能否派发，技能和连接器只是拼进种子文本的名字。FR-050–FR-053 要求的是不执行、写明原因、不替换执行者。
- **Alternatives considered**: 不就绪时自动停用任务。否决：问题修好后用户还得手动重新启用，而且会把一次临时的授权失效变成永久停摆。

## R9 连接器按类型匹配

- **Decision**: 模板只声明 `connector_type`，也就是目录连接器的 ID。本机按 `origin === 'catalog' && id === connector_type` 找到唯一实例（目录连接器每类最多一个实例，实例 ID 就是目录 ID），状态分为 `missing | disabled | disconnected | auth_error | ready`。自定义连接器（`origin === 'custom'`）不参与匹配。
- **Rationale**: `connectors/types.ts:105` 有 `origin` 字段，`:116` 有 `auth_error` 字段，不需要新增字段，也不需要让用户选账号。
- **Alternatives considered**: 在任务里存连接器实例 ID。否决：这属于设备和实例绑定，Brief 禁止模板携带。

## R10 文本风险预检

- **Decision**: 把 `prefilterInstructionRisk`（`security/instruction-audit.ts:236`，现在以技能目录为输入）的文本扫描部分抽成一个接受字符串的函数，原来的目录入口改成调用它，行为不变。空间指令和任务内容在显示为预填之前先预检，命中的内容在表单里标出。
- **Rationale**: FR-071；只复用现有规则，不新增模型调用。

## R11 内置清单（D6）

- **Decision**: 新增 `template_ref_manifest.ts`，汇总以下来源：
  - 角色模板：`listRoleTemplates()`（`role_templates.ts`，9 个；对接回复里写的「6 个」有误，以代码为准）
  - 随包智能体和技能：`builtin_bundled.ts`
  - 内置能力：`builtinCapabilityManifest()`（`agent_builtin_capabilities.ts:101`）
  - 连接器目录：`connectors/catalog*.ts`

  再新增 `scripts/export-template-ref-manifest.ts`（用 `tsx` 运行，因为数据来自 TS 注册表；`--check` 写法仿照 `update-builtin-manifest.cjs`）。随包智能体 / 技能取自已过门禁的 `resources/builtin/_manifest.json` 的 `inventory`，与 Hub 现有同步脚本同源。内置能力按发布默认导出：开放清单由 `COGSEED_ENABLE_BUILTIN_CAPABILITIES` 开关、默认关闭，所以目前为空；脚本运行时清掉这个变量，保证结果不随本机环境变化。产物输出到不随安装包发布的 `build/hub-export/`（对接回复第 4 节的建议），同时在 `specs/010-.../contracts/builtin-template-refs.json` 留一份入库副本，供 Hub 研发查阅和审阅差异。
- **Rationale**: Brief 要求清单「从客户端事实维护」；放进 `resources/builtin/` 会改动内置清单的摘要，还会把这个文件打进安装包。
- **Alternatives considered**: 按 Hub 原提议放在 `resources/builtin/role_templates.json`。如果 Hub 坚持就改成这个位置，同时重新生成内置清单。

## R12 Hub 契约中未冻结的项（等 Hub 答复）

| 项 | 客户端假设（按对接回复） | 影响范围 |
|---|---|---|
| 连接器声明 | `prerequisites` 结构化，带 `connector_type`（方案 A） | 映射层、R9 |
| 执行智能体 | 允许缺省，缺省就是主智能体 | 映射层、FR-039 |
| 正文上限 | 8000 字 | 映射层校验 |
| 周日取值 | 0 | 映射层排期转换 |
| 空间模板 `config` | 有指令 / 目标字段，项目目录用独立字段 `project_dir: required \| optional \| none` | 映射层、FR-032 |
| `availability` 枚举 | 不认识的值按「不可用」处理 | FR-081 |
| `min_app_version` | 由 Hub 根据内置引用的 `introduced_in` 推出 | FR-004 |
| D6 文件位置 | `build/hub-export/`，Hub 脚本加参数读取 | R11 |
| 接口路径 | 两组路径 `workspace-templates` / `scheduled-tasks`，各有 `list` / `detail` / `content`；读接口匿名可用 | 模板目录模块 |

Hub 答复之前，只有映射层和模板目录模块依赖这些项，其他模块只认 R1 的内部结构。Hub 侧代码还没推送到远端（2026-10-26 查看过 `cogseed-hub` 的 main 和各功能分支），所以联调只能放在最后一个阶段。

## R13 未登录与离线

- **Decision**: 未登录时不请求 Hub 模板接口，列表只显示内置部分，加一条登录提示，与 S4 的 `catalog.login_banner` 做法一致。断网或 Hub 出错时，显示本机缓存的最近一次成功结果；没有缓存时只显示提示。Hub 返回 `NOT_SUPPORTED` 时隐藏平台模板入口。
- **Rationale**: FR-034（用户 2026-10-26 定）、FR-005、FR-080。

## R14 不做的项（及其原因）

- 定时任务归属空间（P2，2026-10-26 定本期不做）：不新增 `space_id`；P3、P4 随之不做。
- 空间限制主智能体能用的技能（P5）：会改变所有已有空间的行为，作为前置改动另行评审。
- S4 市场页（`catalog.js`）本期不改；模板入口放在使用处（M1）。

## R15 定时任务连接器跟随执行 Agent（2026-10-28，覆盖 R8/R9 的任务部分）

- **Decision**: 定时任务模板不再建立连接器类型依赖。Hub 冻结响应中的 `config.prerequisites` 兼容接收但不映射；表单不生成连接器标签，创建 / 启用 / 立即运行 / 到点调度均不做模板级连接器就绪检查。任务使用 CogSeed 主智能体时沿用主智能体正常的连接器工具和连接提示；选择自定义或平台 Agent 时，只使用该 Agent 自身能力。
- **Rationale**: 连接器能否被调用是执行 Agent 的运行时能力，不是调度器或模板的第二套授权系统。单独展示和复查会重复表达能力、让“定时任务是否能用连接器”误解为任务自身绑定了连接器。
- **Compatibility**: 已保存任务中的 `requirements.connector_types` 不删除、不迁移，继续同步，但运行时忽略；旧 `last_skip.items` 中仅有的连接器问题不再显示。工作空间模板的连接器前置条件保持原行为。
- **Cost boundary**: 不删除通用 `TemplateRef.connector_type`、连接器 readiness 模块或手工任务本来就有的连接器选择，因为它们仍服务工作空间和既有非模板流程。
