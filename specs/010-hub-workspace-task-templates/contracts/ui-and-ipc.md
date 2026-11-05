# Contract: 渲染层 × 主进程（IPC）与界面落点

## 1. 新增 IPC 通道

都通过 `window.cogseed.invoke` 调用，在 `src/main/ipc/index.ts` 注册。IPC 层只做参数校验，业务逻辑在 features 里。每新增一个通道，都要同步登记到 `test/main/features/recall/ontology-step2-guard.test.ts` 的通道基线里（S4 也是这样做的）。

| 通道 | 入参 | 返回 | 对应 FR |
|---|---|---|---|
| `templates.catalog.list` | `{ type: 'workspace' \| 'task' }` | `{ ok, items: TemplateSummary[], signed_out?: true, hidden?: true, from_cache?: true, error?: CatalogError }`；`signed_out` = 未登录不请求，`hidden` = Hub 不支持、隐藏入口 | FR-001/004/005/034/080 |
| `templates.catalog.detail` | `{ type, template_id }` | `{ ok: true, template, creatable, blocked_reason?: 'client_too_old' \| 'content_too_long', risk: SuspectSegment[] }` 或 `{ ok: false, error: CatalogError \| 'signed_out' }`；`risk` 是文本风险预检的结果 | FR-004/042/071 |
| `templates.refs.resolve` | `{ refs: TemplateRef[], connector_types?: string[] }` | `{ items: RefResolution[], connectors: ConnectorReadiness[] }`；`connector_types` 只供空间模板使用 | FR-010~015、FR-023 |
| `spaces.createFromTemplate` | `{ request_id, template_id, version, name, goal, instructions, project_dir?, role_templates, extra_agents, extra_skills }` | `{ ok, space_id }`，或 `{ ok: false, code: 'refs_not_ready' \| 'project_dir_invalid', items? }`；不传 `project_dir` 时使用空间内部工作目录 | FR-022/030/032/033 |
| `autoTasks.create`（扩展） | 在现有入参上增加 `template_origin?`、`requirements?`（只含执行 Agent / Skill；历史 `connector_types` 被忽略） | 现有返回；`request_id` 重复时返回已有的任务 | FR-022/038/041 |
| `autoTasks.setEnabled`（扩展） | 不变 | 模板任务复查不通过时返回 `{ ok: false, code: 'requirements_not_ready', items }`；单次任务已过期时返回 `code: 'one_time_expired'` | FR-024/050 |
| `autoTasks.runNow`（扩展） | 不变 | 同上 | FR-050 |

- `TemplateSummary`：`{ template_id, name, summary, version, min_app_version, creatable: boolean, blocked_reason?: 'client_too_old' }`。
- `ConnectorReadiness`：`{ connector_type, state: 'ready' | 'missing' | 'disabled' | 'disconnected' | 'auth_error' }`。
- `CatalogError`：取值见 [client-hub-templates.md](client-hub-templates.md) §3。

指挥官容器路径（`applyAutoTaskContainerFromCommander`）**不能**写入或修改 `template_origin` 和 `requirements`。

## 2. 界面落点（以 [prototype-v3/](../prototype-v3/) 为准）

| 位置 | 文件 | 变化 |
|---|---|---|
| 空间中心「从模板创建」 | `src/renderer/modules/workspace.js` | 平台模板与内置场景同组，不打标签；去掉「角色模板」分组（P11-A）；未登录时组内显示一行登录提示（FR-034） |
| 新建空间弹窗 | `workspace.js` | 预填；指令下方显示「还有 N 处待补充」，点名字定位到正文；能力条目上加「未安装」的弱化标记；提交走一键安装确认框（FR-020） |
| 一键安装确认框 | 新的共享组件或复用 `ui-components` 里的弹窗 | 列出缺的项，以及每项的安装进度和失败原因；按钮为「安装并创建」/「重试」 |
| 空间设置抽屉 | `workspace.js` | 最下面加一行「由 X 模板创建 · 日期」（FR-033） |
| 自动化「从模板快速添加」 | `src/renderer/modules/auto.js` | 平台任务模板并入 `_AUTO_TEMPLATES` 所在的那一组；内置的 `_AUTO_TEMPLATES` 不变 |
| 新建自动化任务表单 | `auto.js` | 通过 `message_parts` 预填内容和 Agent / Skill 标签；留空处标出；创建时提示并选中第一处留空；单次任务日期为空；不显示或检查模板级连接器（FR-035~039） |
| 任务行 | `auto.js` | 沿用现有的两行任务行，在描述里写「到点未执行：原因」（FR-051） |

- 所有新文案写进 `src/renderer/locales/{zh,en,ja,pt}.json`；主进程通知文案写进 `src/main/locales/*`。
- 修改可见控件时，遵循 `.agents/skills/cogseed-component-change/SKILL.md`。
- `catalog.js`（S4 市场页）本期不改。
