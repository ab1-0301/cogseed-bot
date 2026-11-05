# Contract: 客户端 × Hub 模板接口

**状态**：已按 Hub `HUB-OPEN-ITER4/specs/015` T-00～T-06（Frozen 2026-10-27）对齐。冻结签署依据见外部交付的 `s5-freeze-record-2026-10-27.md`；本文只记录客户端消费口径，不替代 Hub 冻结原文。

## 1. 接口

| 用途 | 路径（Hub 对接说明 D1） | 客户端调用时机 |
|---|---|---|
| 工作空间模板列表 | `workspace-templates` · `list` | 打开「从模板创建」 |
| 工作空间模板详情 | `workspace-templates` · `detail` | 选中一个模板 |
| 工作空间模板内容 | `workspace-templates` · `content` | 打开新建空间弹窗 |
| 定时任务模板列表 / 详情 / 内容 | `scheduled-tasks` · `list` / `detail` / `content` | 「从模板快速添加」，时机同上 |

- 列表响应按 `{ list, total }` 读取，详情 / 内容字段平铺在信封顶层。
- 请求体只有 `page`、`size`（列表）、`content_id`（详情），或 `content_id + version`（按版本取回）。列表固定 `size: 100` 并按 `total` 翻页。
- 请求走 `marketplace.ts` 的 `postJson`，带上现有的登录态。读接口匿名可用，但客户端**未登录时不调用**（FR-034）。
- 响应头 `Cache-Control: no-store`（D14）。客户端自己在本机保存最近一次成功的列表结果（data-model：TemplateCatalogCache）。
- 请求体**不得**包含空间 ID、任务 ID、设备 ID、本机路径、账号标识（FR-070）。

## 2. 字段映射（Hub → 客户端）

| Hub | 客户端（data-model） | 备注 |
|---|---|---|
| `references[]`：`{ source, kind, id, usage, min_version }` | `TemplateRef` | 来源只看 `source`；`min_version` 映射到内部 `compat.min_version` |
| `references[].usage = primary_role / secondary_role` | `WorkspaceTemplate.role_templates[]` | 工作空间必须恰好一条 builtin role-template `primary_role` |
| `references[].usage = execution_agent` | `TaskTemplate.execution_agent` | 允许 0 或 1 条；缺省表示主智能体 |
| `references[].usage = extra` | 空间 extra Agent / Skill；任务额外依赖 | 任务表单仍以可删除的能力标签承载，保存时只保留未删除项 |
| `config.prerequisites[]` | 不映射（兼容读取后忽略） | 2026-10-28 产品澄清：定时任务连接器能力跟随执行 Agent，不生成任务级连接器标签、创建门禁或执行要求 |
| `config.schedule` | `Schedule` | `weekday` 0–6，0 = 周日；`one_time` 只有 `type` |
| `config.task_content_zh / task_content_en` | `TaskTemplate.content` | `zh` 必填，`en` 可选；上限 8000 UTF-16 code unit；`{{id}}` 映射时转【label】 |
| `config.suggested_name` | `WorkspaceTemplate.suggested_name` | 新建空间时预填；`{{id}}` 转【label】。模板名走顶层 `name` |
| `config.goal_zh / goal_en / instructions_zh / instructions_en / project_dir` | `WorkspaceTemplate.goal / instructions / project_dir` | `project_dir` 缺省 `none`；兼容接收 `required`，但映射为 `optional`；正文 `{{id}}` 转【label】 |
| `name`（顶层） | `WorkspaceTemplate.name` / `TaskTemplate.title` | 模板名称；空间来源记录（`SpaceOrigin.template_name`）用它 |
| `fill_ins[]`：`{ id, label_zh, hint, kind?, required?, options? }` | `fill_ins[]` | 占位写法 `{{id}}`；客户端显示为【…】（未声明的 id 退回【id】） |
| `availability` | `RefResolution.state` | 冻结 5 值：`available / missing / disabled / incompatible / unknown`；其它值也降级为 `unknown` |
| `status` / `disabled` | 创建门禁 | 停用行保留；详情 / 内容仍 200，但客户端阻断新建并刷新目录 |
| `min_app_version` | 版本门槛 | 客户端按当前版本合成 `creatable` |
| 文案 `zh` / `en` | 按界面语言取，没有 `en` 就退回 `zh` | D7 |

## 3. 错误归类

沿用 S4 的错误分类，归为以下几类：

| 归类 | 客户端行为 |
|---|---|
| `not_logged_in` | 不会出现：未登录时不发请求 |
| `offline` | 有缓存就显示缓存，加一条提示；没有缓存只显示提示 |
| `forbidden` | 提示「没有权限获取平台模板」 |
| `not_supported` | 隐藏平台模板入口（旧版 Hub） |
| `not_found` / `disabled` | 刷新列表，并提示「该模板已下架」 |
| `invalid_template` | 模板字段客户端解析不了（周期非法、多于一个执行智能体、状态不是已发布）：提示更新客户端，不可创建 |
| 其他服务错误（`server_error`） | 提示「暂时无法获取平台模板」 |

内置部分在任何错误下都不受影响（FR-080）。

## 4. 客户端交付给 Hub：内置清单（D6）

- 格式见 [builtin-template-refs.schema.json](builtin-template-refs.schema.json)。
- 生成：`npm run template-refs:manifest`；检查：`npm run template-refs:manifest:check`。
- 位置：`build/hub-export/builtin-template-refs.json`，不随安装包发布；另在 `specs/010-.../contracts/builtin-template-refs.json` 入库一份副本供审阅。Hub 生成脚本通过 `--builtin-template-refs <path>` 读取并归档副本。
- 当前内容（2026-10-26）：角色模板 9 个、随包智能体 33 个、随包技能 54 个、连接器类型 31 个；内置能力 0 个（开放清单默认关闭，客户端开放后清单随之更新）。
- 其中 `role_templates` 一节的格式，与 Hub 提出的 `{ "role_templates": [ { "template_id", "version", "name" } ] }` 一致。

---

## 2026-10-27 Hub 答复后的更正（已落到代码）

Hub 的《S5 Hub 需提供清单：Hub 侧逐项答复》（2026-10-27）指出 5 处「客户端假设与实现相反」。以下已改，且不再等契约冻结：

| 项 | 客户端原来的假设 | Hub 实际 | 客户端现在的处理 |
|---|---|---|---|
| 身份字段 | 请求/响应都叫 `template_id` | 字段名是 **`content_id`**（12 位小写十六进制），严格校验，契约外字段直接 `UNEXPECTED_FIELD` | 请求体只发 `content_id`；响应在映射层转成内部名 `template_id`，其余代码不变 |
| `version` 语义 | 版本变化 = 另一个模板 | 同一 `content_id` 的多个版本是**同一模板**的版本 | 来源记录以 `template_id`（= `content_id`）为主键，`version` 记已应用版本 |
| 停用模板 | 列表里直接消失 | **保留停用行**（`disabled: true` + `status: "disabled"`），参与排序与分页 | 列表保留该行，标 `creatable: false` + `blocked_reason: 'disabled'`，卡片显示「已下架」 |
| 详情与停用 | `status: 'disabled'` 视为错误 `disabled` | 详情仍 **200**，带 `disabled` 与 `status` | 详情返回 `ok: true, creatable: false, blocked_reason: 'disabled'`，内容照常返回 |
| 分页 | 一次性返回 | `page` / `size`，默认 20、上限 100，`total` 不受分页影响 | 固定 `size: 100` 并按 `total` 翻页（页数上限 20 防死循环） |
| `weekday` | 兼容 7 → 周日 | 只有 0–6，`7` 会被发布校验拒绝 | 去掉兼容层，7 判为非法模板 |
| 错误码 | 期望从响应读到 `forbidden` / `server_error` | Hub 只有 `INVALID_BODY` / `UNEXPECTED_FIELD` / `NOT_FOUND` / `NOT_SUPPORTED` / `UNAVAILABLE`（+ `content` 路径的 `CONFIG_DIGEST_MISMATCH`）；匿名只读，不返回 401/403 | 线上码与本地码分两栏：`forbidden` / `offline` / `server_error` 由客户端本地合成，401/403 仅作防御性兜底 |

冻结后客户端补齐：按 `usage` / 顶层 `min_version` 映射引用；读取 `suggested_name`、`goal_zh/en`、`instructions_zh/en`、`task_content_zh/en`；识别 5 个 `availability`；打开创建表单时以详情返回的版本调用 `content` 固定取用快照；停用详情也会在渲染层刷新目录并阻断创建。

仍待：真实 Hub test 环境联调、macOS / Windows 真机验收。见 [Hub需提供清单-2026-10-27.md](../Hub需提供清单-2026-10-27.md)。
