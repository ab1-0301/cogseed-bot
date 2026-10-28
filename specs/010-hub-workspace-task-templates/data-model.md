# Data Model: S5 Hub 模板（客户端侧）

客户端内部的数据结构。Hub 的字段名在映射层转换成这里的结构（见 [contracts/client-hub-templates.md](contracts/client-hub-templates.md)），业务代码只认本文。

## TemplateRef

模板对一项能力的引用。

| 字段 | 类型 | 规则 |
|---|---|---|
| `source` | `'builtin' \| 'hub'` | 必填；来源只看这个字段（FR-010） |
| `kind` | `'role_template' \| 'agent' \| 'skill' \| 'builtin_capability' \| 'connector_type'` | 必填；不认识的值整条引用按 `unknown` 处理 |
| `id` | string | 必填；稳定标识，不做名称匹配 |
| `compat` | `{ min_version?: string }` | 可选；版本不满足时判为 `incompatible` |
| `hub_availability` | `'available' \| 'missing' \| 'disabled' \| 'incompatible' \| 'unknown'` | 可选；冻结枚举；其它取值降级为 `unknown`。非 `available` 的 Hub 结论优先于本机旧副本状态 |

约束：`kind = 'connector_type'` 时，`source` 固定为 `builtin`，`id` 是连接器目录 ID。

## RefResolution

把一条引用解析到本机的结果，由 `resolveTemplateRefs` 产出。

| 字段 | 类型 | 说明 |
|---|---|---|
| `ref` | TemplateRef | 原引用 |
| `state` | `ready \| needs_fetch \| missing \| incompatible \| disabled \| user_disabled \| unknown` | 见下方状态说明 |
| `local_id` | string? | 解析到的本机标识 |
| `via` | TemplateRef? | 由哪一条引用展开而来，例如某个角色模板附带的技能、某个智能体依赖的技能 |

状态含义：

- `ready`：本机可用。
- `needs_fetch`：Hub 内容未安装，可以一键安装。
- `missing`：内置内容不存在（客户端版本太旧），或者 Hub 上找不到。
- `incompatible`：版本不满足。
- `disabled`：Hub 已停用。
- `user_disabled`：用户自己关闭了。不自动恢复，提示用户自己去启用（FR-061）。
- `unknown`：类型或可用性取值客户端不认识。按不可用处理，提示更新客户端（FR-081）。

连接器的 `state` 另见 ConnectorReadiness。

展开与去重：角色模板展开为它附带的智能体和技能；智能体展开为它依赖的技能（`planAgentDependencies`）；最后按 `(kind, local_id)` 去重。项目目录里的技能不算满足条件（FR-015）。

## WorkspaceTemplate（映射后的客户端结构）

| 字段 | 说明 |
|---|---|
| `template_id`、`version`、`status` | `status` 只接受已发布的；停用的模板不展示（FR-001、FR-060） |
| `min_app_version` | 高于当前客户端版本时可见但不可创建（FR-004） |
| `name` | 模板名称（Hub `name`）；只用于来源记录（FR-033），不用预填名称代替 |
| `suggested_name` | 新建空间时预填的名称（Hub `config.suggested_name`）；`{{id}}` 已转成【label】 |
| `goal`、`instructions` | 已把 `{{id}}` 转成【label】；`instructions` 里可以有【…】留空处 |
| `fill_ins[]` | `{ id, label_zh, label_en?, hint? }`；占位转换与提示文字都用它 |
| `project_dir` | 线上兼容值为 `'required' \| 'optional' \| 'none'`；客户端映射时将 `required` 降级为 `optional`，未选外部目录就使用空间内部工作目录 |
| `role_templates[]`、`extra_agents[]`、`extra_skills[]` | TemplateRef |

## TaskTemplate（映射后的客户端结构）

| 字段 | 说明 |
|---|---|
| `template_id`、`version`、`status`、`min_app_version` | 同上 |
| `title`、`content` | `content` ≤ 8000 字；`{{id}}` 已转成【label】，可以有留空处 |
| `schedule` | 复用现有 `Schedule`：`daily / weekly / monthly` 带时间；`one_time` 只有类型，时间由用户选（FR-037）；`weekday` 0 = 周日 |
| `execution_agent` | TemplateRef 或空；为空时由主智能体执行（FR-039） |
| `skills[]` | 沿用历史字段名，承载 `usage: extra` 的 Agent / Skill TemplateRef，作为内容里的可删除标签预填（FR-038）；任务 `config.prerequisites` 不映射到客户端结构 |

## SpaceOrigin（旁挂文件 `<space_id>.origin.json`）

```json
{ "template_id": "…", "template_name": "…", "version": "…", "created_at": "ISO-8601", "request_id": "…" }
```

- 不含 `space_id` 键（R3）。
- 只用于「空间设置」里显示一行来源（FR-033）；不做来源状态，不提示更新。
- 删除空间时一并删除。

## AutoTask 新增字段（`config.json`）

| 字段 | 类型 | 说明 |
|---|---|---|
| `template_origin` | `{ template_id, version, request_id }?` | 只记录不展示（FR-041）；指挥官容器路径不可写、不可改 |
| `requirements` | `{ agent?: TemplateRef, skills: TemplateRef[], connector_types?: string[] }?` | `agent` 是执行 Agent；`skills` 为兼容历史字段名，可包含额外 Agent / Skill。保存时按内容里留着的标签生成（FR-038）；历史 `connector_types` 允许留存和跨设备同步，但创建、启用、立即运行及调度时均忽略 |
| `enabled_at` | ISO-8601? | 只对带 `template_origin` 的任务写入；作为调度起点（R7） |
| `last_skip` | `{ at, reason, items: RefResolution[] }?` | 最近一次「到点未执行」；下一次成功执行后清除 |

## 状态变化：模板任务

```text
（表单预填，无实体）
   │ 点「创建」（留空处已替换、依赖已就绪）
   ▼
已创建·未启用 ──启用（复查通过、单次时间晚于现在；写 enabled_at）──► 已启用
   ▲                                                              │
   └────────────────────────── 停用 ──────────────────────────────┘
已启用 ──到点、复查通过──► 执行 → 结果会话
已启用 ──到点、复查不通过──► 跳过（写 last_skip、通知；仍是已启用）
```

## TemplateRefManifest（交给 Hub 的内置清单）

见 [contracts/builtin-template-refs.schema.json](contracts/builtin-template-refs.schema.json)。

## TemplateCatalogCache（本机）

存在 `<uid>/local/` 下（机器私有，不同步），按 `{ workspace: { at, items }, task: { at, items } }` 保存最近一次成功的列表结果，用于断网时显示（FR-005）。未登录时不读也不写（R13）。
