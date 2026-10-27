# S4 客户端 ↔ Hub 接口对接文档（契约草案）

> **对应需求**：客户端 `specs/009-agent-skill-pages`（S4 智能体 / 技能页改版）；配套任务清单见《S4 交接给 Hub 的任务》（`hub-handoff-2026-10-20.md`）。
> **状态**：**Draft，待两端联合冻结**。标 **`【待冻结】`** 的字段名、取值与格式须 Hub + 客户端共同评审确认后才算数；文中的建议不是冻结结论。
> **写法**：沿用 Hub 仓库既有契约（`specs/009-skill-import-publish/contracts/a01-catalog.md`、`specs/013-agent-distribution/contracts/b01-agent-catalog.md`）的口径——**只写增量与差异**，A-01 / B-01 已冻结或已定的部分一律沿用、不重复。
> **在线版**：https://claude.ai/code/artifact/59b22341-acad-45b2-8d7b-6e3b8e4beee7（Claude Docs；本文件是同内容的 Markdown 副本）
> **依据**：客户端源码（分支 `feat/s4-agent-skill-pages`，基于 develop `45fc0166`，**未推送**）+ Hub 仓库 `cogseed-hub-20261014`（`b7924ed`）的契约与实现。日期 2026-10-20。

## 0. 总览

| 编号 | 接口 | 性质 | Hub 现状 | 客户端现状 |
|---|---|---|---|---|
| **S4-01** | `POST /marketplace/skills/list`、`POST /marketplace/agents/list`（及 `agents/detail`） | **增补字段**：`examples`、`does`、`tags` | 已有接口，无这三个字段 | 已按本文字段名读取；缺字段时降级 |
| **S4-02** | `POST /marketplace/categories` | **新接口**：分类表 | 未实现，返回结构化 `404 NOT_SUPPORTED`（`src/features/skills/unsupportedEndpoint.ts` 明确写了「须两端先确认目标契约」） | 已在调用；失败时用内置 7 个分类 |
| **S4-03** | `POST /marketplace/defaults` | **新接口**：默认安装清单 | 同上，`404 NOT_SUPPORTED` | 已在调用（旧格式）；收到 `NOT_SUPPORTED` 视为「不提供推荐」，不报错、不重试 |

三处都是**加性变更**：不改 A-01 / B-01 的信封、分页、通道隔离与停用双表达；老客户端忽略新字段，新客户端在老 Hub 上降级（见 §5）。

## 1. 通用约定（全部沿用 A-01，此处只列 S4 用到的要点）

- **请求头**：`X-CogSeed-Client-Version`、`X-CogSeed-Platform`、`X-CogSeed-Request-ID`、`CogSeed-Channel`（缺失或未知取值按开源线），外加 `Accept-Language`（客户端界面语言 `zh` / `en` / `ja` / `pt`，S4 新用途见 S4-01）。
- **方法**：新路径导出 `POST`（真实语义）与 `GET`（调用 `unsupportedResponse()` 返回结构化拒绝），同 B-01 的实现约束；实现后把路径加入 `SUPPORTED_MARKETPLACE_ENDPOINTS`，并从旧路径族的拒绝里移除。
- **信封**：成功顶层 `code: 0`、`msg: ""`、`request_id`，载荷直接在顶层（无 `data` 包装）；失败顶层 `code ≠ 0` + `msg` + `error: { code, message, retryable }`。客户端以 `error.code` / `error.retryable` 为准，仅有 `code` / `msg` 时按不可重试处理。
- **通道**：S4-01 / S4-02 / S4-03 的结果都只包含对请求通道可见的内容（与 A-01「分发通道」同一实现 `isContentVisibleOnChannel`）。
- **文本字段**：一律**纯文本**，不含 HTML / Markdown / 链接 / 凭据；客户端按纯文本转义显示。

---

## S4-01｜目录行展示字段增补（A-01 / B-01 / B-05）

### 新增字段

在 A-01 技能目录行、B-01 智能体目录行、B-05 智能体详情中增加：

| 字段 `【待冻结：字段名】` | 类型 | 必需 | 客户端用途 | 建议约束 `【待冻结】` |
|---|---|---|---|---|
| `examples` | `string[]` | 否 | 详情「智能体帮你做 / 技能帮你做」：每条一整行按钮，点击后**以这句话新建任务并直接发送**（未安装的先安装再发送） | 1–5 条，每条 ≤ 120 字；是用户会原样发出去的一句话 |
| `does` | `string[]` | 否 | 详情「能做什么」：打勾列表 | 3–5 条，每条 ≤ 40 字；写结果，不写实现细节 |
| `tags` | `string[]` | 否 | 详情简介下的标签 | 0–5 个，每个 ≤ 12 字 |

示例（技能目录行，只列新增字段；其余字段同 A-01）：

```json
{
  "content_id": "8a4f01c29d7e",
  "name": "数据质量核验",
  "description_zh": "检查缺失值、重复记录和汇总口径。",
  "examples": [
    "使用数据质量核验，检查我提供的表格，列出异常和来源。",
    "使用数据质量核验，核对这份报表的汇总数和明细是否一致。"
  ],
  "does": ["找出缺失与重复数据", "核对汇总与明细是否对得上", "输出异常清单及来源"],
  "tags": ["数据", "表格"]
}
```

### 规则

1. **缺席 = 没有内容**：没有内容时**不下发该键**（与 `min_app_version`「留空则不返回」同口径）；下发空数组也可以，客户端两者同等处理。**不得**下发 `null` 或非数组。
2. 数组元素必须是非空字符串；客户端会丢弃空串、截掉第 6 条及以后的示例。
3. **取值随版本**：三个字段属于该内容的**当前最高已发布版本**，与 `name` / `description` 一样，换版本可以变。
4. **停用内容照常下发**这三个字段（停用由 `status` 表达，客户端不会展示停用内容的示例按钮）。
5. 智能体详情（B-05）与目录行（B-01）下发的值**必须一致**。

### 多语言 `【待冻结】`

客户端当前读取**不带语言后缀**的字段。两种做法二选一：

| 方案 | Hub 做法 | 客户端改动 | 说明 |
|---|---|---|---|
| **① 按请求语言下发**（建议） | 读 `Accept-Language`，在 `examples` / `does` / `tags` 里返回对应语言；该语言缺失时回落到 `zh`，再回落到 `en` | 无 | 与客户端现状直接兼容 |
| ② 分语言字段 | 下发 `examples_zh`、`examples_en`（`does_*`、`tags_*` 同理） | 按界面语言取，缺失回落（小改动） | 与现有 `description_zh` / `description_en` 写法一致 |

### 内容来源 `【待冻结】`（对应任务清单 P3）

| 方案 | 存放 | 先例 |
|---|---|---|
| **① 包内定义文件**（建议） | 写进内容包的 `_meta.json`（技能）/ `agent.json`（智能体）；Hub 发布时解析并**透传**，不另存一份 | A-01：`name` / `description` / `category` 均「取自该版本包内文件，服务端不另存」；`category` 由 C5 透传落地 |
| ② Hub 单独字段 | Hub 内容表加字段，运营台可编辑 | 无 |

方案①的好处：内容和定义文件一起审核、一起版本化，客户端本机安装后也能离线读到；代价是改一次文案要发一个新版本。

### 客户端降级（Hub 尚未下发时）

| 缺的字段 | 客户端表现 |
|---|---|
| `examples` | 显示一条通用示例「请用 {名称} 帮我处理这项工作」 |
| `does` | 不显示「能做什么」卡片 |
| `tags` | 不显示标签 |

客户端另兼容：`examples` 元素为对象时读其 `prompt` 或 `text`；字段名兼容旧名 `example_prompts`。**这两条是客户端容错，不是契约**，Hub 请按上表的字符串数组下发。

---

## S4-02｜分类表 `POST /marketplace/categories`

### 请求

```http
POST /marketplace/categories
Content-Type: application/json
```

```json
{}
```

**匿名可访问**。请求体目前为空对象；Hub 应忽略未知键。

### 成功响应

```json
{
  "code": 0,
  "msg": "",
  "request_id": "req_01",
  "list": [
    { "code": "education", "name_zh": "教育", "name_en": "Education",  "name_ja": "教育",     "name_pt": "Educação",   "sort_order": 10 },
    { "code": "ecommerce", "name_zh": "电商", "name_en": "E-commerce", "name_ja": "EC",       "name_pt": "E-commerce", "sort_order": 20 },
    { "code": "rnd",       "name_zh": "产研", "name_en": "R&D",        "name_ja": "研究開発", "name_pt": "P&D",        "sort_order": 30 },
    { "code": "creation",  "name_zh": "创作", "name_en": "Creation",   "name_ja": "創作",     "name_pt": "Criação",    "sort_order": 40 },
    { "code": "data",      "name_zh": "数据", "name_en": "Data",       "name_ja": "データ",   "name_pt": "Dados",      "sort_order": 50 },
    { "code": "office",    "name_zh": "办公", "name_en": "Office",     "name_ja": "オフィス", "name_pt": "Escritório", "sort_order": 60 },
    { "code": "general",   "name_zh": "通用", "name_en": "General",    "name_ja": "汎用",     "name_pt": "Geral",      "sort_order": 70 }
  ]
}
```

上表就是客户端内置的兜底表（`marketplace_biz.ts` 的 `FALLBACK_CATEGORIES`），与 B-01 规定的智能体 7 个固定分类码**逐个一致**。Hub 首版直接下发这 7 条即可。

### 字段

| 字段 | 类型 | 必需 | 说明 |
|---|---|---|---|
| `code` | string，`^[a-z][a-z0-9_-]{0,31}$` `【待冻结：格式】` | 是 | 目录行 `category` 的取值；客户端丢弃 `code` 为空的行 |
| `name_zh` / `name_en` / `name_ja` / `name_pt` | string | `name_zh`、`name_en` 必需，其余可选 | 筛选条与卡片上显示的分类名；缺某语言时客户端回落到 `name_en` |
| `sort_order` | number | 否（缺省按 0） | 升序排列 |

### 规则

1. **必须包含 `general`**：客户端把「缺分类」与「表里没有的分类」都归到它。
2. 目录行（A-01 / B-01）的 `category` 取值必须在这张表里；不在表里的，客户端显示为「通用」。
3. 技能侧的 `category` 目前是包内自由值（A-01），智能体侧是 7 个固定码（B-01）。**本表是两类内容共用的一张表**；技能侧自由值如何收敛到这张表，跟 B-01 第 3 个 `【待冻结】`项（同一字段两套语义的分支方式）一起定。
4. 客户端会把旧分类码 `writing` 视为 `creation`；Hub 不必下发 `writing`。
5. 客户端缓存 24 小时；表的改动最多 24 小时后在客户端生效。
6. 通道：分类表**两条线相同**，不按通道过滤 `【待冻结】`。

### 错误情形

| 情形 | 期望 |
|---|---|
| 请求体不是合法 JSON | `code ≠ 0`，`error.retryable = false` |
| 服务端内部错误 | `code ≠ 0`，`error.retryable = true`；客户端用兜底表，下次启动再拉 |
| 表为空 | **不允许**：至少下发 `general` 一条 |

---

## S4-03｜默认安装清单 `POST /marketplace/defaults`

### 背景

客户端以后**不再随包预装**平台内容（2026-10-19 定）。新用户首次**登录后**，客户端调用本接口，把清单里的内容自动安装；这是新用户在首页看到「已安装」内容的唯一来源。清单里放哪些内容由产品定（任务清单 P5），本契约只定格式。

### 请求

```json
{}
```

- 客户端**只在已登录时调用**；Hub 是否校验身份 `【待冻结】`（建议匿名可读，与目录一致——清单本身不含个人信息）。
- 客户端调用频率：首次登录一次，之后按本地标记节流（不会每次启动都调）。

### 响应格式 `【待冻结】`：建议采用新格式

客户端现有代码按**旧 Marketplace 服务**的格式解析（每项带 `agent_json_url` / `bundle_url` 下载地址、毫秒时间、`id`）。新 Hub 的下载走目录行的 `artifact.download_url`，没有这些逐项 URL，因此**建议改用只给 ID 的新格式**，安装时客户端用目录（A-01 / B-01）里同 ID 的那一行走现有安装流程：

**新格式（建议）**：

```json
{
  "code": 0,
  "msg": "",
  "request_id": "req_01",
  "generated_at": "2026-10-20T08:00:00Z",
  "agents": [ { "content_id": "0fdb4da8a080" } ],
  "skills": [ { "content_id": "02d958231673" } ]
}
```

| 字段 | 类型 | 必需 | 说明 |
|---|---|---|---|
| `agents[].content_id` | string，12 位小写十六进制 | 是 | 必须是对请求通道可见、`status = published` 的智能体 |
| `skills[].content_id` | 同上 | 是 | 同上，技能 |
| `generated_at` | RFC 3339 | 否 | 诊断用 |

**旧格式（客户端当前能解析，仅作对照）**：

```json
{
  "code": 0,
  "agents": [ { "id": "…", "version": "…", "published_at": 1784564940000, "updated_at": 1784564940000,
               "agent_json_url": "…", "agent_skills_bundle_url": "…", "create_uid": "0",
               "status": "published", "min_app_version": "" } ],
  "skills": [ { "id": "…", "version": "…", "published_at": 1784564940000, "updated_at": 1784564940000,
               "bundle_url": "…", "create_uid": "0", "status": "published", "min_app_version": "" } ]
}
```

采用新格式时，客户端需要改造 `ensureDefaultInstalls`（按 `content_id` 到目录取行再安装）。在客户端改完之前，Hub 继续对本路径返回 `NOT_SUPPORTED`：客户端把它当作「Hub 不提供推荐」，**不报错、不重试**，所以两边可以分开上线。

### 规则

1. **只列已发布、对通道可见的内容**；停用的不列（列了客户端也会跳过）。
2. **依赖由客户端补齐**：清单里的智能体只需列智能体本身；它 `skill_refs` 里的技能，客户端安装时会自动一并装好（S3 已实现）。清单里显式列出依赖技能也可以，客户端会去重。
3. **用户删过的不会被装回**：客户端本地记录了用户卸载过的 ID，清单里再出现也跳过。所以 Hub 改清单只影响**还没装过**的用户。
4. **兼容版本**：内容的 `min_app_version` 高于客户端版本时，客户端跳过该项（读目录行的 `min_app_version`）。
5. 清单为空是合法结果（`agents: []`、`skills: []`），表示「不推荐任何默认内容」。

### 错误情形

| 情形 | 期望 |
|---|---|
| 未实现 / 有意不提供 | `404` + `error.code = "NOT_SUPPORTED"`（现状），客户端不重试 |
| 服务端内部错误 | `code ≠ 0`，`error.retryable = true`；客户端下次启动再试 |
| 清单里某个 ID 在目录查不到 | 客户端跳过该项、不报错；Hub 应在发布清单前保证 ID 可见 |

---

## 5. 兼容规则

| 组合 | 行为 |
|---|---|
| 新 Hub（有 S4 字段 / 接口）+ 老客户端 | 老客户端忽略 `examples` / `does` / `tags`；`categories` 按旧格式本来就能解析；`defaults` 若用新格式，老客户端解析不到 `id` → 0 项安装，不报错 |
| 老 Hub + 新客户端 | 三个字段缺席 → 按 S4-01 降级；`categories` / `defaults` 返回 `NOT_SUPPORTED` → 用兜底分类表、不做默认安装 |
| 新 Hub + 新客户端 | 完整体验 |

任何一方要改**已下发字段的含义或类型**（不是加字段），都必须先在本文提变更，两端确认后再改，**不要单边悄悄改**。

## 6. 契约测试用例（建议 Hub 补到 `tests/int/`）

**S4-01**
1. 某技能包 `_meta.json` 含三个字段 → 目录行原样下发；不含 → 目录行**没有**这三个键。
2. 字段含空串、非字符串元素 → 发布时被拒或被清洗（二选一，`【待冻结】`）。
3. 同一智能体，B-01 目录行与 B-05 详情的三个字段一致。
4. `Accept-Language: en` 时下发英文（若采用方案①）；无英文时回落 `zh`。

**S4-02**
5. `POST` 返回 7 条且含 `general`，按 `sort_order` 升序；`GET` 返回结构化 `404 NOT_SUPPORTED`。
6. 目录里所有 `category` 都能在分类表里找到。

**S4-03**
7. `POST` 返回的每个 `content_id` 都能在对应通道的目录里找到且 `status = published`。
8. 请求通道看不到的内容不出现在清单里。
9. 未实现阶段：返回 `404` + `NOT_SUPPORTED`，且路径不在 `SUPPORTED_MARKETPLACE_ENDPOINTS` 里；实现后两者同时更新。

## 7. 客户端对应改动（冻结后客户端侧做，供 Hub 知悉）

| 项 | 改动 | 触发条件 |
|---|---|---|
| C1 | `examples` / `does` / `tags` 改按界面语言读 `_zh` / `_en` | 多语言选方案② |
| C2 | `ensureDefaultInstalls` 改按 `content_id` 取目录行安装 | S4-03 选新格式 |
| C3 | 未安装智能体详情「会用到的技能」改读 `skill_refs` | 已确认，客户端自查待修（与 Hub 无关） |

## 8. `【待冻结】`清单（本文）

1. S4-01 三个字段名 `examples` / `does` / `tags`，及条数 / 字数约束。
2. S4-01 多语言方案（① 按 `Accept-Language`，② 分语言字段）。
3. S4-01 内容来源（① 包内定义文件透传，② Hub 单独字段）——即任务清单 P3。
4. S4-01 发布时遇到非法元素是拒绝还是清洗。
5. S4-02 `code` 的格式约束；分类表是否按通道区分；技能侧自由值分类如何收敛（随 B-01 第 3 项）。
6. S4-03 响应格式（建议新格式）；是否校验身份。
7. S4-03 清单内容（任务清单 P5，产品定）。
