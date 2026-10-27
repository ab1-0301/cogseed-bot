# S4 客户端 ↔ Hub API 接口契约

- **日期**：2026-10-20
- **状态**：客户端实现对照稿；`agents/list`、`skills/list` 已存在，`defaults`、`categories` 待 Hub 实现；展示字段与请求头差异待双方冻结
- **面向**：CogSeed 客户端与 Hub 开发、联调、测试人员

## 1. 范围与结论

本文只描述 S4「智能体 / 技能页改版」直接依赖的四个只读接口：

| 接口 | 方法 | Hub 当前状态 | S4 需求 |
|---|---|---|---|
| `/marketplace/agents/list` | `POST` | 已实现 | 在目录行补 `examples`、`does`、`tags` |
| `/marketplace/skills/list` | `POST` | 已实现 | 在目录行补 `examples`、`does`、`tags` |
| `/marketplace/defaults` | `POST` | 当前返回 `404 NOT_SUPPORTED` | 新增默认安装清单 |
| `/marketplace/categories` | `POST` | 当前返回 `404 NOT_SUPPORTED` | 新增分类表 |

以下既有接口不因 S4 改变：`/marketplace/agents/detail`、`/marketplace/agents/bundle`、`/marketplace/skills/bundle`、贡献相关接口及 `/marketplace/builtin-capabilities/manifest`。安装仍沿用下载、质量 / 安全检查、落盘和登记流程。

## 2. 通用协议

### 2.1 Base URL 与方法

- 路径均挂在客户端既有 API base 下，不新增网关或本地 HTTP 服务。
- 本文四个接口均使用 `POST`。
- 请求体和响应体均为 JSON，编码为 UTF-8。
- 客户端 JSON 请求超时为 60 秒。

### 2.2 客户端当前实际请求头

```http
Content-Type: application/json
Accept-Language: zh
CogSeed-App-Version: 1.3.0
CogSeed-Platform: macos
CogSeed-OS-Version: 15.0
CogSeed-Arch: arm64
CogSeed-Channel: open
```

说明：

- `Accept-Language` 当前可能为 `zh`、`en`、`ja`、`pt`。
- `CogSeed-Channel` 当前公开客户端固定为 `open`。
- 版本、系统版本和架构值以运行时为准；上例仅表示格式。
- 目录接口请求体还会携带 `app_version`，见第 3 节。

### 2.3 请求头待冻结差异

Hub 现有 A-01 / B-01 文档使用：

```http
X-CogSeed-Client-Version: 1.3.0
X-CogSeed-Platform: macos
X-CogSeed-Request-ID: req_01
CogSeed-Channel: open
```

而客户端当前实际发送的是 `CogSeed-App-Version`、`CogSeed-Platform`，且没有发送 `X-CogSeed-Request-ID`。因此双方必须选择一种方案并冻结：

1. Hub 接受客户端现有头；或
2. 客户端补发 Hub 约定的 `X-CogSeed-*` 头，同时保留现有头完成兼容迁移。

在冻结前，Hub 不应因为缺少 `X-CogSeed-Request-ID` 或 `X-CogSeed-Client-Version` 拒绝 S4 目录请求。

### 2.4 成功信封

成功载荷直接放在顶层，不加 `data` 包装：

```json
{
  "code": 0,
  "msg": "",
  "request_id": "req_01"
}
```

- `code: 0` 为成功。
- `msg`、`request_id` 可保留；客户端不依赖成功响应中的 `request_id`。
- 各接口的 `list`、`total`、`agents`、`skills` 等业务字段均位于顶层。

### 2.5 失败信封

```json
{
  "code": 404,
  "msg": "本 Hub 不提供该路径",
  "error": {
    "code": "NOT_SUPPORTED",
    "message": "本 Hub 不提供该路径",
    "retryable": false
  }
}
```

- HTTP 4xx / 5xx 也必须返回 JSON，避免客户端收到 HTML 或纯文本后只能报 `bad response`。
- 客户端通用市场请求以顶层 `code` 判断成功，以顶层 `msg` 显示错误。
- `/marketplace/defaults` 的降级逻辑会精确读取 `error.code = "NOT_SUPPORTED"`；不可只在文案中写 `NOT_SUPPORTED`。
- 错误内容不得包含堆栈、凭据、服务端真实文件路径或用户数据。

## 3. 智能体 / 技能目录

### 3.1 请求

```http
POST /marketplace/agents/list
POST /marketplace/skills/list
Content-Type: application/json
```

```json
{
  "app_version": "1.3.0",
  "category": null,
  "status": null,
  "q": null,
  "page": 1,
  "size": 50
}
```

| 字段 | 类型 | 必需 | 规则 |
|---|---|---:|---|
| `app_version` | string | 是 | 当前客户端版本；Hub 可据此做兼容内容过滤 |
| `category` | string \| null | 是 | 当前 S4 首页传 `null`；服务端可忽略未启用的筛选 |
| `status` | string \| null | 是 | 当前 S4 首页传 `null` |
| `q` | string \| null | 是 | 当前 S4 首页传 `null` |
| `page` | integer | 是 | 从 1 开始 |
| `size` | integer | 是 | S4 页面固定 50；Hub 上限建议为 100，超限收敛而非失败 |

S4 页面逐页读取，最多 10 页，即每类最多展示 500 条。若单类目录将超过 500 条，Hub 需提前通知客户端调整上限或启用服务端筛选。

### 3.2 成功响应

```json
{
  "code": 0,
  "msg": "",
  "generated_at": "2026-10-20T08:00:00Z",
  "total": 1,
  "request_id": "req_01",
  "list": []
}
```

| 字段 | 类型 | 必需 | 说明 |
|---|---|---:|---|
| `code` | number | 是 | 成功固定为 0 |
| `list` | array | 是 | 当前页目录行；无数据返回 `[]` |
| `total` | number | 是 | 筛选后的完整目录总数，不是当前页有效行数 |
| `generated_at` | RFC 3339 string | 建议 | 目录生成时间 |
| `request_id` | string | 建议 | 诊断标识；可为空 |

空目录是正常成功：`code: 0, list: [], total: 0`。

### 3.3 公共目录行

| 字段 | 类型 | 必需 | 客户端用途与缺省行为 |
|---|---|---:|---|
| `content_id` | string | 是 | 稳定 ID；缺失或空值时整行丢弃 |
| `content_type` | `agent` \| `skill` | 是 | 内容类型 |
| `create_uid` | string | 是 | 官方内容使用 `"0"` |
| `version` | SemVer string | 是 | 与本机版本比较，决定是否显示更新 |
| `name` | string | 是 | 卡片和详情标题；缺失时客户端显示 ID |
| `description` | string | 建议 | 通用说明回退值 |
| `description_zh` | string | 建议 | 中文说明 |
| `description_en` | string | 建议 | 非中文界面主要回退值 |
| `category` | string | 建议 | 必须能在分类表中找到；缺失或未知时归入 `general` |
| `published_at` | RFC 3339 string | 是 | 客户端在边界转换为 epoch 毫秒 |
| `updated_at` | RFC 3339 string | 建议 | 缺失时客户端回退到 `published_at` |
| `min_app_version` | SemVer string | 否 | 缺失表示无客户端版本下限 |
| `disabled` | boolean | 是 | 与 `status` 保持一致 |
| `status` | `published` \| `disabled` | 是 | 客户端实际读取的停用表达；不得只下发 `disabled` |
| `default_install` | boolean | 建议 | 与默认安装策略保持一致 |
| `artifact` | object | 是 | 发布物摘要，字段见下方示例 |
| `examples` | array | S4 展示必需 | 详情中的可点击示例；缺失时客户端生成一条通用示例 |
| `does` | string[] | S4 展示必需 | 详情中的“能做什么”；缺失时整块不显示 |
| `tags` | string[] | S4 展示建议 | 详情标签；缺失时不显示 |

`artifact` 形状：

```json
{
  "download_url": "/marketplace/skills/bundle",
  "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "size_bytes": 24576,
  "format": "skill-tree-v1"
}
```

智能体使用 `agent-package-v1`，技能使用 `skill-tree-v1`。

### 3.4 S4 展示字段

推荐响应形状：

```json
{
  "examples": [
    "帮我把这份周报里的数字核对一遍",
    { "prompt": "列出这份合同里的风险条款" }
  ],
  "does": [
    "找出缺失与重复数据",
    "核对汇总与明细是否一致",
    "输出异常清单及来源"
  ],
  "tags": ["财务", "表格"]
}
```

规则：

- `examples` 每项可为非空字符串，或 `{ "prompt": "..." }` / `{ "text": "..." }`；客户端兼容旧字段名 `example_prompts`。
- 客户端最多显示 5 条示例，多余部分忽略。
- 示例会作为用户消息直接发送，应写成完整、可独立执行的任务句，不写产品说明。
- `does` 建议 3～5 条，每条描述用户能得到的结果，不写内部实现。
- `tags` 应短且可展示，不承担权限或分类语义。
- 当前客户端读取无语言后缀的 `examples`、`does`、`tags`。建议 Hub 按 `Accept-Language` 返回对应语言；如果改为 `examples_zh` / `examples_en` 等字段，须先联合变更客户端契约。

### 3.5 智能体目录行增量

```json
{
  "content_id": "8a4f01c29d7e",
  "content_type": "agent",
  "avatar": { "icon": "sparkle", "color": "sky" },
  "skill_refs": [{ "content_id": "a3f09c21b7e4" }],
  "builtin_refs": [{ "id": "builtin:coding" }],
  "bundled_skills": [{ "name": "invoice-ocr" }],
  "artifact": { "format": "agent-package-v1" }
}
```

| 字段 | 必需 | 说明 |
|---|---:|---|
| `avatar` | 建议 | `{ icon, color }`；缺失时客户端按 ID 生成默认头像 |
| `skill_refs` | 是 | Hub 已发布的共享技能依赖；安装智能体时用于自动补齐 |
| `builtin_refs` | 是 | 客户端内置能力，不使用 12 位内容 ID |
| `bundled_skills` | 是 | 智能体包内私有技能，不单独进入技能目录 |

智能体目录的四个字段名在 Hub B-01 文档中仍标为待联合冻结，但客户端已经按这些名字读取。Hub 若要改名，必须同时修改客户端，不能单边变更。

### 3.6 技能目录行增量

```json
{
  "content_id": "a3f09c21b7e4",
  "content_type": "skill",
  "artifact": { "format": "skill-tree-v1" }
}
```

技能不要求 `avatar`；客户端默认以名称首字生成展示头像。

### 3.7 状态与分页规则

- 每个稳定 ID 只返回一条：当前最高已发布版本及内容级状态。
- 草稿不得进入目录。
- 已停用内容仍返回，且必须同时为 `disabled: true`、`status: "disabled"`。客户端会让未安装项从平台组消失，让已安装项显示停用并禁止使用。
- `disabled: false` 必须对应 `status: "published"`。
- `total` 必须和实际可分页取得的目录一致；发布物不可读时不得出现“计入 total 但从 list 静默消失”的情况。
- 目录按 `CogSeed-Channel` 过滤；不可见内容不得计入 `total`。

## 4. 默认安装清单

### 4.1 请求

```http
POST /marketplace/defaults
Content-Type: application/json
```

```json
{}
```

客户端仅在已有登录用户时触发，不会上报本机安装清单、设备目录或用户内容。

### 4.2 成功响应

该接口当前沿用旧 Marketplace 形状；不要在未通知客户端的情况下改成 `content_id` + RFC 3339：

```json
{
  "code": 0,
  "msg": "",
  "agents": [
    {
      "id": "0fdb4da8a080",
      "version": "0.2.0",
      "published_at": 1784564940000,
      "updated_at": 1784564940000,
      "agent_json_url": "",
      "agent_skills_bundle_url": "",
      "create_uid": "0",
      "status": "published",
      "min_app_version": ""
    }
  ],
  "skills": [
    {
      "id": "02d958231673",
      "version": "1.1.0",
      "published_at": 1784564940000,
      "updated_at": 1784564940000,
      "bundle_url": "",
      "create_uid": "0",
      "status": "published",
      "min_app_version": ""
    }
  ]
}
```

| 字段 | 类型 | 必需 | 说明 |
|---|---|---:|---|
| `agents` / `skills` | array | 是 | 无默认项时返回空数组 |
| `id` | string | 是 | 注意这里仍是旧字段 `id` |
| `version` | string | 是 | 默认版本 |
| `published_at` | epoch ms number | 是 | 注意这里仍是数值毫秒 |
| `updated_at` | epoch ms number | 建议 | 缺失时可继续安装，但影响新旧判断 |
| `status` | string | 建议 | 兼容旧名 `state`；停用项不应进入默认集合 |
| `min_app_version` | string | 否 | 兼容旧名 `minAppVersion` |
| `create_uid` | string | 建议 | 官方内容为 `"0"` |
| `agent_json_url` | string | 智能体建议 | 旧安装清单字段。新格式（`agent-package-v1`）给**空串**：客户端改按 `{content_id, version}` 经 `agents/bundle` 完整安装。若要给值，必须是可匿名 GET 的**绝对 URL**——客户端会直接下载它，相对路径（如 `/marketplace/agents/detail`）会直接报错 |
| `agent_skills_bundle_url` | string | 智能体可选 | 旧格式有私有技能包时提供；新格式给空串（私有技能在发布物里） |
| `bundle_url` | string | 技能建议 | 旧安装清单字段，给空串即可；新下载仍由既有不可变发布物流程负责 |

客户端行为：

- 已安装内容不重复添加。
- 用户主动卸载过的 ID 有墓碑，不自动装回。
- 默认智能体依赖的共享技能会先补齐；依赖被用户删除时，该智能体跳过，避免留下损坏安装。新格式智能体的依赖读目录行 `skill_refs`，不读 `agents/detail` 的 `agent_json`。
- 新格式智能体（`agent_json_url` 为空）登录后直接完整安装；已有清单行但本机缺内容（如别的设备同步来的）由启动对账补装。
- 高于当前客户端版本的内容跳过。
- `error.code = "NOT_SUPPORTED"` 时静默降级、不记失败、不重试；其他网络或 5xx 错误允许后续重试。

## 5. 分类表

### 5.1 请求

```http
POST /marketplace/categories
Content-Type: application/json
```

```json
{}
```

### 5.2 成功响应

```json
{
  "code": 0,
  "msg": "",
  "list": [
    {
      "code": "data",
      "name_zh": "数据",
      "name_en": "Data",
      "name_ja": "データ",
      "name_pt": "Dados",
      "sort_order": 50
    },
    {
      "code": "general",
      "name_zh": "通用",
      "name_en": "General",
      "name_ja": "汎用",
      "name_pt": "Geral",
      "sort_order": 70
    }
  ]
}
```

| 字段 | 类型 | 必需 | 规则 |
|---|---|---:|---|
| `code` | string | 是 | 建议满足 `^[a-z][a-z0-9_-]{0,79}$` |
| `name_zh` | string | 是 | 中文名称 |
| `name_en` | string | 是 | 英文及其它语言的最终回退 |
| `name_ja` | string | 建议 | 日文名称 |
| `name_pt` | string | 建议 | 葡萄牙文名称 |
| `sort_order` | number | 是 | 升序显示；相同值再按 `code` 排序 |

规则：

- 必须保留 `general`；缺分类和未知分类都归入它。
- 历史分类 `writing` 在客户端归一为 `creation`，Hub 新数据应直接使用 `creation`。
- 目录行的 `category` 必须引用本表 `code`。
- 客户端缓存成功结果 24 小时；失败、非零 `code` 或空列表时依次回退到旧缓存和内置表，不会白屏，但分类可能不准。

## 6. 多语言约定

- 名称与说明沿用当前 `description_zh` / `description_en` 字段；客户端按界面语言选择并回退。
- S4 新字段当前没有语言后缀，Hub 应优先依据 `Accept-Language` 返回对应语言。
- 同一次响应里的 `examples`、`does`、`tags` 应使用同一种语言。
- `name`、ID、版本、分类码、状态和发布物摘要不做本地化。

## 7. 联调验收

### 7.1 协议级

1. 四个接口对合法请求均返回 JSON 信封；成功载荷无 `data` 包装。
2. 非法 JSON 返回结构化不可重试错误，不回退为默认分页。
3. 两个目录的空结果稳定返回 `code: 0, list: [], total: 0`。
4. `size > 100` 时收敛到上限，不整体失败。
5. `content_id` 缺失的目录行不得由 Hub 下发；客户端仍会防御性丢弃。
6. `/marketplace/defaults` 尚未实现时精确返回 `error.code = "NOT_SUPPORTED"`；实现后返回 `agents`、`skills` 两个数组。

### 7.2 产品级

1. 智能体与技能目录能列出双方确认的全部平台内容，ID 与版本一致。
2. 点开任一内容都有经审核的 `does`、至少 3 条 `examples`，可选 `tags` 正常显示。
3. 安装一个带 `skill_refs` 的智能体，依赖技能能自动补齐。
4. 默认安装项在登录后进入已安装页；用户卸载过的内容不会自动装回。
5. 分类筛选名称来自分类表，目录不再全部落到“通用”。
6. Hub 发布更高版本后，客户端显示“有更新”。
7. Hub 停用内容后，未安装项不再展示，已安装项显示停用且不可使用。
8. Hub 不可达时，客户端显示重试提示，已安装内容仍可使用。

## 8. 待双方确认

| 编号 | 事项 | 当前建议 |
|---|---|---|
| C1 | 请求头命名差异 | Hub 先兼容客户端现有头；下一版客户端补发 `X-CogSeed-*` 后再决定是否废弃旧名 |
| C2 | `examples` / `does` / `tags` 的权威存储位置 | 可存定义文件或 Hub 字段，但目录与详情必须给出同一结果 |
| C3 | S4 新字段多语言承载 | 优先按 `Accept-Language` 返回无后缀字段，避免客户端同时下载所有语言 |
| C4 | 默认安装清单内容 | 由产品负责人给出 ID 清单；接口可先实现空数组 |
| C5 | `/marketplace/defaults` 是否要求服务端登录态 | 客户端只在登录后调用；Hub 明确鉴权与错误码 |
| C6 | 发布物下载是否要求登录 | 不属于四个接口的形状，但会直接影响安装联调，需 Hub 明确 |
| C7 | Agent B-01 待冻结字段名和值域 | `avatar`、三类引用、分类码应以当前客户端已读取形状冻结 |

## 9. 代码依据

客户端：

- `src/main/features/api_common.ts`：实际请求头。
- `src/main/features/marketplace.ts`：目录请求、信封解析、默认安装与错误降级。
- `src/main/features/marketplace_biz.ts`：分类表、24 小时缓存和回退。
- `src/main/features/marketplace/metadata-adapter.ts`：`content_id`、时间、状态和发布物归一。
- `src/renderer/modules/catalog.js`：分页上限、`examples` / `does` / `tags` 展示与降级。

本机 Hub 对照版本 `b7924ed`：

- `specs/009-skill-import-publish/contracts/a01-catalog.md`：技能目录 A-01。
- `specs/013-agent-distribution/contracts/b01-agent-catalog.md`：智能体目录 B-01（Draft）。
- `src/app/(frontend)/marketplace/skills/list/route.ts`、`agents/list/route.ts`：当前真实路由。
- `src/app/(frontend)/marketplace/[...unsupported]/route.ts`：`defaults`、`categories` 当前结构化拒绝。
