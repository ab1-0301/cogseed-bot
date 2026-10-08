# 接口契约：授权端点

**Feature**: `001-plugin-oauth-auth` | **Version**: 1.0.2 | **Date**: 2026-09-20

> **本文件是跨仓接口冻结件。** 平台侧与客户端侧**并行开发时以此为准**。
> 任何变更须先更新本文件并同步对方，再改代码。
>
> **Base URL**: `https://cogseed-open.bonc.com.cn/edu`
> （生产上平台挂在官网域名的 `/edu` 子路径下，nginx 原样透传不剥前缀）

---

## 通用约定

### 响应封套

沿用平台现有约定：

```json
// 成功
{ "ok": true, "data": { ... } }

// 失败（实现真实形状：error 是**字符串**，错误码在**顶层** code）
{ "ok": false, "error": "面向用户的中文说明", "code": "ERROR_CODE" }
```

> 🔴 **2026-09-20 实现期修正（v1.0.0 → v1.0.1）**：初版把失败封套写成
> `{ "ok": false, "error": { "code", "message" } }`（嵌套对象）——那是我按"更规范"的
> 想象写的，**平台实际返回的是扁平形式**。客户端若按嵌套解析，取到的会是
> `undefined`，表现为"刷新失败但不知道原因"。
>
> 客户端解析必须**同时容忍两种形状**（`error` 为字符串或对象），
> 因为这是跨仓边界，服务端历史/新旧版本并存时不能靠约定赌形状。

### 端点路径同样修正（v1.0.0 → v1.0.1）

初版写的是 `/edu/oauth/token` 等**根级**路径；平台实现把路由放在
`app/api/oauth/*`，真实路径是 **`/edu/api/oauth/*`**（与平台既有的
`/edu/api/...` 约定一致）。

> **以本文件 v1.0.1 为准**：`/api/oauth/authorize|token|refresh|revoke|binding`。
> 记录此修正的原因：这正是"两边各自本地都对、联调才炸"的典型——
> 契约里少一段路径，客户端就会静默 404。

### 认证方式

| 端点 | 认证 |
|---|---|
| `/api/oauth/authorize` | 无需认证（用户在浏览器中访问） |
| `/api/oauth/token` | 无需 Bearer（凭授权码 + PKCE verifier） |
| `/api/oauth/refresh` | 无需 Bearer（凭刷新令牌） |
| `/api/oauth/revoke` | 需 Bearer（访问令牌） |
| `/api/oauth/binding` | 需 Bearer |

### 幂等性

| 端点 | 幂等 |
|---|---|
| `/api/oauth/token` | 授权码一次性；重复使用返回 `INVALID_GRANT` |
| `/api/oauth/refresh` | **非幂等**；重复使用同一刷新令牌会触发重放检测 |
| `/api/oauth/revoke` | 幂等；重复撤销返回成功 |

---

## 1. `GET /api/oauth/authorize` —— 授权入口

用户在系统浏览器中被导向此端点。

### 请求参数

| 参数 | 必填 | 说明 |
|---|---|---|
| `client_id` | ✅ | 固定值 `cogseed-desktop`；不在白名单则拒绝 |
| `redirect_uri` | ✅ | **必须精确匹配白名单**，且不匹配任何其他已注册值 |
| `response_type` | ✅ | 固定 `code` |
| `code_challenge` | ✅ | PKCE challenge（`BASE64URL(SHA256(code_verifier))`） |
| `code_challenge_method` | ✅ | 固定 `S256` |
| `state` | ✅ | 客户端生成的不可猜测随机串 |
| `hub_token` | ⚠️ | Hub 访问令牌。**见下方安全说明** |

### 处理流程

```text
① 校验 client_id 在白名单
② 校验 redirect_uri 精确匹配白名单          ← RFC 9700 §2.1 MUST
③ 校验 response_type == "code"
④ 校验 code_challenge_method == "S256"      ← RFC 9700 §2.1.1 MUST
⑤ 校验 code_challenge 非空且本请求唯一       ← 防常量 challenge
⑥ 调 Hub GET /api/v1/account/me 验证 hub_token
     ├─ 失败 → 302 到 redirect_uri，带 error=access_denied（不泄露细节）
     └─ 成功 → 取得 account_id
⑦ 查 binding：account_id 是否已有 active 绑定？
     ├─ 有 → 直接进入「同意授权」界面
     └─ 无 → 进入「确认课程身份」界面（需输入学号+密码）
⑧ 写入 plugin_auth_states（含 code_challenge、TTL 600s）
⑨ 渲染授权页
```

### ⚠️ `hub_token` 的安全约束（重要）

`hub_token` 通过 **URL 查询参数**传递，存在被浏览器历史、Referer、服务端日志记录的风险。

**强制要求**：

1. 服务端**不得**把 `hub_token` 写入任何访问日志（须在日志中间件中显式脱敏）
2. 授权页渲染后，**立即**用 `history.replaceState` 从地址栏清除该参数
3. 服务端**不得**在 302 跳转中回传 `hub_token`
4. `hub_token` 仅用于**一次**身份查询，用完即弃，不落库

> 依 RFC 9700 §4.2「凭据通过 Referer 泄露」与 §4.3「凭据通过浏览器历史泄露」的缓解要求。
> 授权页须设置 `Referrer-Policy: no-referrer` 且不加载任何第三方资源。

### 响应

**成功**：`200 text/html`，渲染授权页。

**失败**（参数不合法）：`400`，渲染错误页，**不跳转**（防止开放重定向）。

**用户拒绝**：`302` 到 `redirect_uri`，带 `error=access_denied`。

---

## 2. `POST /api/oauth/token` —— 授权码换令牌

### 请求

```http
POST /edu/api/oauth/token
Content-Type: application/json

{
  "grant_type": "authorization_code",
  "code": "<授权码>",
  "code_verifier": "<PKCE verifier>",
  "client_id": "cogseed-desktop",
  "redirect_uri": "cogseed://plugin/authorize/callback",
  "device_id": "<客户端设备稳定 ID>"
}
```

> 🔴 **`device_id` 必填**（契约修订 2026-09-21，安全审计）：本字段对应
> `data-model.md` 里 `plugin_auth_sessions.device_id`（"客户端设备稳定 ID"），
> 续期时会与签发时的值比对。此前平台给缺字段的请求写死字面量 `"unknown-device"`、
> 续期时又用会话自身的值兜底 ⇒ **这道校验永远不会失败**，等于没有。
> 现在两端都按"必填"实现：客户端取 `<uid>/local/config/record-sync-device.json`
> （与 record-sync 共用同一个 ID），平台缺字段直接 400。
>
> ⚠️ **平台与客户端必须同版本发布**：只升平台会让旧客户端续期失败（400）。

### 校验（全部必须通过，任一失败即拒绝）

| # | 校验 | 失败码 | 依据 |
|---|---|---|---|
| 1 | `grant_type` == `authorization_code` | `UNSUPPORTED_GRANT_TYPE` | RFC 6749 |
| 2 | `client_id` 在白名单 | `INVALID_CLIENT` | — |
| 3 | `redirect_uri` 与授权请求时**完全一致** | `INVALID_GRANT` | RFC 9700 §2.1 |
| 4 | 授权码存在、未消费、未过期 | `INVALID_GRANT` | — |
| 5 | **`SHA256(code_verifier)` == 存储的 `code_challenge`** | `INVALID_GRANT` | RFC 9700 §2.1.1 **MUST** |
| 6 | 签发该码的 state **当初确有** `code_challenge` | `INVALID_GRANT` | **PKCE 降级攻击防护**，RFC 9700 §2.1.1 MUST |

> **第 6 条特别说明**：RFC 9700 §2.1.1 要求
> *"Authorization servers MUST mitigate PKCE Downgrade Attacks by ensuring that a token request
> containing a `code_verifier` parameter is accepted only if a `code_challenge` parameter was present
> in the authorization request."*
> 即：**不得**允许「授权时没带 challenge，换令牌时却带 verifier」的组合。

### 成功响应

```json
{
  "ok": true,
  "data": {
    "access_token": "pat_<...>",
    "refresh_token": "prt_<...>",
    "token_type": "Bearer",
    "expires_in": 3600,
    "refresh_expires_in": 2592000
  }
}
```

> 🔴 **v1.0.1 修正**：初版在 `data` 里写了 `binding: { person_id, role }`，
> **平台实现不返回该字段**（令牌签发与会话绑定是两件事，签发路径不查绑定表）。
> 客户端要拿到课程身份，**必须**在换令牌成功后另调
> `GET /api/oauth/binding`（Bearer，见 §5）——该端点返回
> `{ bound, binding_id, person_id, role, bound_at }`。
> 这同时是"接入关系是否仍然有效"的权威判定（`bound:false` ⇒ 回落态 F/A）。

> **注意**：`expires_in` 为**实际值**（已含 ±10% 抖动），客户端**必须**以此为准，
> 不得假设固定 3600 秒。

### 副作用

- 授权码 `consumed_at` 落值（**同事务内**）
- 会话写入 `plugin_auth_sessions`
- 审计事件 `session.issued`

---

## 3. `POST /api/oauth/refresh` —— 刷新令牌

### 请求

```json
{
  "grant_type": "refresh_token",
  "refresh_token": "prt_<...>",
  "client_id": "cogseed-desktop",
  "hub_token": "<当前 Hub 访问令牌>",
  "device_id": "<客户端设备稳定 ID>"
}
```

> **`device_id` 必填**（契约修订 2026-09-21，同 `/oauth/token`）：必须与签发会话时一致，
> 否则拒绝续期（`INVALID_GRANT` / 设备不匹配）。此前它可选、且服务端用会话自身值兜底，
> 导致"设备不匹配"永不触发 —— 被盗刷新令牌可在任意机器静默续期。

> **`hub_token` 为必填**（DECISION-2，2026-09-20）：续期时 MUST 重新验证 Hub 身份，
> 以支持「Hub 撤销设备 → EduSeed 授权联动失效」。
>
> **验证方式**：服务端调 Hub `GET /api/v1/account/me`（Bearer），
> 并校验返回的 `account_id` 与当前会话的 `account_id` **一致**。
>
> **失败即拒绝续期**（错误码见下方"失败"表新增行）。
>
> ⚠️ **`hub_token` 不得写入日志**（沿用例行脱敏要求，见 `error-taxonomy.md` §4）。

### 处理（必须在**单个事务**内完成）

```text
① 计算 refresh_token 的 SHA-256
② 查 plugin_auth_rotations
     ├─ 命中 → 【重放检测触发】
     │         撤销该 account_id 名下全部 active 会话
     │         写审计 session.revoked_all (reason=refresh_replay)
     │         返回 401 TOKEN_REPLAY_DETECTED
     └─ 未命中 → 继续
③ 🆕 【DECISION-2】重新验证 Hub 身份：
     调 Hub GET /api/v1/account/me（Bearer: hub_token）
     ├─ Hub 返回 401（AUTH_SESSION_REVOKED / AUTH_DEVICE_REVOKED）→ 拒绝续期
     ├─ Hub 返回的 account_id ≠ 会话的 account_id → 拒绝续期
     ├─ Hub 不可达 → 拒绝续期（fail-closed，不降级放行）
     └─ 通过 → 继续
④ 加行锁读会话：SELECT ... FOR UPDATE
⑤ 校验三态：会话 active + 设备 active + 账号 active
⑥ 校验 refresh_expires_at 未过期
⑦ 本令牌哈希写入 rotations
⑧ 换发新 access + 新 refresh，覆盖哈希与过期时间
⑨ 写审计 session.refreshed
```

> 🆕 **步骤 ③ 的取舍说明**：Hub 不可达时选择 **fail-closed（拒绝续期）**，
> 与本特性「授权链路任何一环不可用即拒绝」的原则一致（见 `data-model.md` §0 红线）。
> 代价是 Hub 短暂故障会中断续期；收益是不会出现「Hub 已撤销但 EduSeed 仍在放行」的窗口。

### 成功响应

```json
{
  "ok": true,
  "data": {
    "access_token": "pat_<新>",
    "refresh_token": "prt_<新>",
    "token_type": "Bearer",
    "expires_in": 3312,
    "refresh_expires_in": 2592000
  }
}
```

> **调用方必须用新 `refresh_token` 覆盖旧值。** 旧值在下一次使用时会触发重放检测，
> 导致该账号**全部会话被撤销**——这是安全特性，不是 bug。

### 失败

| 场景 | HTTP | 错误码 | 客户端应做 |
|---|---|---|---|
| 令牌不存在/已撤销 | 401 | `INVALID_REFRESH_TOKEN` | 回落到「重新授权」态 |
| 检测到重放 | 401 | `TOKEN_REPLAY_DETECTED` | 回落到「重新授权」态，并**提示用户可能存在安全问题** |
| 账号被冻结 | 403 | `ACCOUNT_SUSPENDED` | 提示联系管理员 |
| 接入关系已解除 | 403 | `BINDING_REVOKED` | 回到「需重新接入」态 |
| 🆕 Hub 会话已撤销 | 401 | `HUB_SESSION_REVOKED` | 回到「需重新接入」态，提示「你已在其他设备退出登录」 |
| 🆕 Hub 设备已撤销 | 401 | `HUB_DEVICE_REVOKED` | 回到「需重新接入」态，提示「此设备的授权已被移除」 |
| 🆕 Hub 身份不匹配 | 401 | `HUB_IDENTITY_MISMATCH` | 回到「需重新接入」态，**不泄露具体差异** |
| 🆕 Hub 不可达 | 503 | `HUB_UNREACHABLE` | 提示「服务暂时不可用，请稍后重试」+ **[重试]** |
| 🆕 缺少 hub_token | 400 | `HUB_TOKEN_REQUIRED` | 客户端缺陷，提示更新客户端 |

> 🆕 行为 DECISION-2（2026-09-20）新增。**Hub 不可达 fail-closed**（不降级放行）。

---

## 4. `POST /api/oauth/revoke` —— 撤销

需 `Authorization: Bearer <access_token>`。

### 请求

```json
{
  "scope": "session",     // "session"（本设备）| "all"（全部设备）
  "token": "prt_<可选，指要撤销的刷新令牌>"
}
```

### 响应

```json
{ "ok": true, "data": { "revoked_sessions": 1 } }
```

### 语义（RFC 7009）

| 场景 | 行为 |
|---|---|
| 撤销成功 | `200`，`revoked_sessions` 为该次撤销的会话数 |
| 令牌已失效 | `200`（**幂等**，RFC 7009 要求对无效令牌也返回成功） |
| 撤销 `session` | 仅撤销当前访问令牌所属会话 |
| 撤销 `all` | 撤销该账号全部 active 会话 |

### 副作用

- 会话置 `revoked` + `revoked_at` + `revoked_reason`
- **主动删除该会话对应的解析缓存键**（对应 research 决策 11）
- 审计事件 `session.revoked` / `session.revoked_all`

---

## 5. `GET/DELETE /api/oauth/binding` —— 查询与解除接入关系

需 `Authorization: Bearer <access_token>`。

### `GET /api/oauth/binding`

```json
{
  "ok": true,
  "data": {
    "bindings": [
      {
        "binding_id": "pb_<...>",
        "person_id": "2025xxxxxxxxx",
        "role": "student",
        "status": "active",
        "bound_at": "2026-09-20T10:00:00Z"
      }
    ]
  }
}
```

### `DELETE /api/oauth/binding`

```json
{ "binding_id": "pb_<...>" }
```

**行为**：解绑该接入关系，**同时撤销该绑定下全部会话**。
返回 `{ "ok": true, "data": { "revoked_sessions": N } }`。

**审计**：`binding.revoked`（actor=`user`）。

---

## 6. 授权页的三种结果态（用户可见）

> 对应 spec 的三条验收场景（US1 / US4 / US5）。

| 态 | 触发条件 | 页面呈现 | 按钮 |
|---|---|---|---|
| **A 需确认身份** | 账号无 active 绑定 | 「请确认你的课程身份」+ 学号/密码表单 | 「确认并授权」 |
| **B 需同意授权** | 账号已有 active 绑定 | 「{插件名} 请求访问你的课程数据」 | 「同意授权」/「拒绝」 |
| **C 无课程资格** | 身份校验失败或无席位 | 「这门课需要合作账号才能使用」+ 说明 | 「联系开通」（复用现有咨询渠道）/「了解课程」 |

**态 C 是硬性要求**：必须给出路，**不得**呈现技术错误码（对应 SC-004）。

---

## 7. 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| 1.0.0 | 2026-09-20 | 初版冻结 |
| 1.0.1 | 2026-09-20 | 实现期修正三处跨仓漂移：① 端点路径 `/oauth/*` → `/api/oauth/*`（与平台路由一致）；② 失败封套改为扁平实现形状，并要求客户端容忍两种形状；③ 换令牌响应**不含** `binding`，课程身份改由 `GET /api/oauth/binding` 获取 |
| 1.0.2 | 2026-09-20 | 补录 **Hub `GET /api/v1/account/me` 的真实响应形状**（真机实测，见下）。此前平台侧按扁平形状解析，与真 Hub 的嵌套形状不符 → 授权链路在真实环境必然失败 |

---

## 8. 依赖的外部接口：Hub `GET /api/v1/account/me`（真机实测形状）

> **来源**：2026-09-20 用真实 Hub 登录实测（不是文档推断）。
> **为什么写进本契约**：这个接口**不在本特性的控制范围内**，但它的形状直接决定授权能否走通。
> 平台侧因为按"扁平"解析，导致授权链路在真实环境**必然失败**——
> 一个跨团队接口的形状，值得在这份冻结件里留一份实测记录。

### 8.1 成功（200）

```json
{ "ok": true,
  "data": {
    "account": { "account_id": "…", "auth_provider": "phone", "status": "active",
                 "created_at": "…", "bound_local_identity": "…",
                 "community_profile": {}, "login_id": "…", "phone": {} },
    "stats": { "active_device_count": 2, "consent_count": 1 }
  } }
```

🔴 **`account_id` 在 `data.account` 里（深一层）**，不在 `data` 层。
客户端类型定义 `cogseed-dev/src/main/features/hub_account/types.ts::HubAccountMe`
写的就是这个嵌套形状（**客户端是对的**）；平台侧 `extractAccountId` 原先只看浅一层。

### 8.2 失败（401）

```json
{ "ok": false, "error": { "code": "AUTH_INVALID_TOKEN", "message": "access_token 无效" } }
```

| 场景 | HTTP | `error.code` |
|---|---|---|
| 令牌无效 | 401 | `AUTH_INVALID_TOKEN` |
| 未提供令牌 | 401 | `AUTH_MISSING_TOKEN` |
| 会话/设备被撤销 | 401 | `AUTH_SESSION_REVOKED` / `AUTH_DEVICE_REVOKED` |

🔴 错误码在 **`error.code`（嵌套对象）**，不在顶层 `code`。
解析方必须容忍嵌套；否则会取到 `"[object Object]"` 并把它当成"未识别错误"。

### 8.3 对实现方的要求

| 要求 | 理由 |
|---|---|
| 解析必须**容忍嵌套**（`data.account.*` / `error.code`） | 实测形状如此 |
| 同时**保留浅层兼容** | 契约文档此前描述过扁平形状，历史调用方可能存在 |
| 401/403 无法识别时**一律拒绝**（fail-closed） | 宁可误拒，不可误放 |
| 不得把令牌写进日志/错误信息 | 凭据纪律 |

> **教训**：本特性有四处"两边各自看着都对、接起来才炸"的问题
> （路径、失败封套、`binding` 缺失、Hub 形状）。**单测全绿不等于链路能走通**——
> 因此本特性附了两道真环境门禁：`npm run e2e:oauth-local`（假 Hub，含破坏性用例）
> 与 `npm run verify:real-hub`（真 Hub，只读、非破坏性）。
