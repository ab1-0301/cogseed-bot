# Phase 0 Research: 插件接入授权改造

**Feature**: `001-plugin-oauth-auth` | **Date**: 2026-09-20

> 本文件记录每项技术决策的**决定、依据与备选方案**。所有 MUST/SHOULD 引用均来自
> IETF 标准原文或已在生产运行的同类实现。

---

## 标准依据清单

| 标准 | 全称 | 本特性的适用性 |
|---|---|---|
| **RFC 9700** | OAuth 2.0 Security Best Current Practice | **主依据**。对 public client、PKCE、令牌轮换、权限限制给出 MUST 级要求 |
| **RFC 8252** | OAuth 2.0 for Native Apps | 桌面应用的授权模式与回调机制 |
| **RFC 7636** | PKCE | 授权码注入防护 |
| **RFC 6749** | OAuth 2.0 核心 | 授权码模式基础 |
| **RFC 7009** | OAuth 2.0 Token Revocation | 撤销语义 |

---

## 决策 1：授权协议 —— OAuth 2.0 授权码模式 + PKCE

**Decision**: 采用 **Authorization Code Grant + PKCE（S256）**。

**Rationale**:

- RFC 9700 §2.1.1 原文：**"Public clients MUST use PKCE \[RFC7636\] to this end"**
  —— 客户端是 public client，PKCE 是 **MUST** 级要求，不是可选项。
- 同节：**"clients SHOULD use PKCE code challenge methods that do not expose the PKCE verifier
  in the authorization request. Currently, `S256` is the only such method."**
  —— 因此**排除 `plain`**，只接受 `S256`。
- RFC 8252 明确 native app **不使用 client secret**；阿里云官方文档同口径
  （*"Native applications do not use a client secret"*）。
- RFC 9700 §2.1.2 明确不推荐 implicit grant（`response_type=token`），
  因为访问令牌会暴露在 URL 中且无法 sender-constrain。

**Alternatives considered**:

| 备选 | 拒绝理由 |
|---|---|
| **复用客户端现有连接器服务端桥接** | ① 桥接基址在客户端被硬编码为 CogSeed 全局生产服务器；② **线上实测 `/connectors/oauth/*` 三个端点全部 404**，服务端未实现；③ 桥接产物落在连接器凭据存储，与插件读取的存储不是同一处，需额外搬运 |
| **自定义令牌交换协议** | 无标准依据、无安全审查基线；后续无法演进到 OIDC |
| **Resource Owner Password Credentials** | RFC 9700 §2.4 原文：**"MUST NOT be used"**。（注：本特性中用户在**授权页**输入学号密码属于**授权页自身的用户认证**，**不是** ROPC grant，不违反此条） |

---

## 决策 2：客户端类型 —— Public Client

**Decision**: CogSeed 客户端登记为 **public client**，**不持有 client secret**。

**Rationale**:

- 桌面应用分发的二进制**无法保守秘密**，任何嵌入的 secret 都可被提取。
- RFC 8252 与阿里云文档均明确 native app 不使用 client secret。
- RFC 9700 §2.5 虽建议「feasible 时执行客户端认证」，但同节承认
  **"if it is feasible, in the particular deployment, to establish a process for issuance/registration
  of credentials for clients and ensuring the confidentiality of those credentials"**
  —— 对分发到终端的桌面应用，该前提不成立。

**与项目现有约定的关系**（重要）：

`cogseed-dev/AGENTS.md` 规定 *"Provider client credentials live on the server side"*。
该规则**面向对接第三方 provider 的场景**（需隐藏第三方签发的 client secret）。
本特性为**第一方**接入，不存在第三方 secret 可隐藏，故该规则的适用前提不成立。
本决策已在 `plan.md` 的 Complexity Tracking 中显式记录。

---

## 决策 3：令牌形态 —— 不透明令牌 + 哈希落库

**Decision**: `access_token` 与 `refresh_token` 均为**不透明随机串**，服务端**只存 SHA-256 哈希**。

**Rationale**:

- **与 Hub 账号服务现有实现完全一致**（`cogseed-hub` 项目 680）：
  `at_` / `rt_` 前缀 + `randomBytes(32).toString("base64url")`；`tokenHash()` 落库。
  该实现**已在生产运行**，是可直接复用的参考实现。
- **撤销可立即生效**：服务端每次校验都查权威数据库状态，不依赖令牌自描述。
  这正是 Hub 的 `requireAuth` 中间件做法（同时查 `sessions` + `devices` + `accounts` 三表）。
- **可承载失效语义**：JWT 在有效期内无法撤销，除非维护黑名单——反而更复杂。

**Alternatives considered**:

| 备选 | 拒绝理由 |
|---|---|
| **JWT（自包含令牌）** | 撤销需要额外黑名单机制；令牌体积大；无法在不查库的前提下感知账号冻结/设备吊销 |
| **签名令牌 + 中心化校验** | 既承担了 JWT 的复杂度，又没获得无状态的好处，收益为负 |

---

## 决策 4：刷新机制 —— 旋转 + 重放检测

**Decision**: **Refresh Token Rotation（RTR）** + **重放检测**（命中即撤销该账号全部活跃会话）。

**Rationale**:

- RFC 9700 §2.2.2 原文：**"Refresh tokens for public clients MUST be sender-constrained or use
  refresh token rotation"** —— 我们不做 sender-constrained（需 DPoP/mTLS），
  因此**旋转是 MUST 级要求**。
- RFC 9700 §4.14 专门讨论刷新令牌保护，推荐旋转并在检测到重放时撤销整个令牌族。
- **Hub 已实现同款机制**（`oauth_refresh_rotations` 表）：旧刷新令牌再次出现时，
  撤销该账号**全部** active session 并写审计事件 `session.revoked_all`。
  该取舍是「宁可让用户重新登录，也不放过可能的窃取」。

**Alternatives considered**:

| 备选 | 拒绝理由 |
|---|---|
| **静态刷新令牌（不旋转）** | 违反 RFC 9700 §2.2.2 的 MUST；泄露后攻击者可长期使用且无法被发现 |
| **仅旋转、不做重放检测** | 旋转后旧令牌失效，但**无法区分**「用户重试」与「令牌被窃并抢先使用」，丢失了唯一的窃取信号 |
| **Sender-constrained（DPoP / mTLS）** | RFC 9700 §2.2.1 为 SHOULD 级；在桌面端引入 DPoP 需自建密钥管理与签名链路，与当前规模不匹配，记为后续演进方向 |

---

## 决策 5：授权服务器归属 —— EduSeed 自建第一方授权服务

**Decision**: 在 EduSeed 平台 `/edu/oauth/*` 下建立授权服务；Hub 仅作为**身份来源**。

**Rationale**:

- **工作落点可控**：全部授权逻辑在 `nseap-platform`（本团队仓库）；
  若走桥接，核心端点须落在闭源的 hub/官网仓库。
- **符合令牌受众原则**：微软文档明确 *"请勿将发行至中介层的存取令牌传送到令牌的目标物件以外的任何位置"*
  —— 令牌应针对具体资源签发。Hub 的令牌受众是 Hub，EduSeed 的资源应由 EduSeed 签发令牌。
- **符合项目约定**：`AGENTS.md` 规定「不得复用账号登录模块做连接器授权」，
  独立的第一方授权服务天然满足。

**Alternatives considered**:

| 备选 | 拒绝理由 |
|---|---|
| **Hub 当统一 IdP，EduSeed 当资源服务器** | ① 需 Hub 侧配合签发受众为 EduSeed 的令牌（跨团队排期）；② 闭源仓库不可控；③ 本项目已确认 Hub 与 EduSeed 为**同机同域**的两个独立服务，各自签发更清晰 |
| **复用 Hub 的 consent 机制** | Hub 的 `CONSENT_SCOPES` 为封闭清单（`community.publish` / `community.contribute` / `cloud.sync` / `token.trial` / `email.communication`），**无课程相关 scope**；且授权语义不同（Hub consent 面向社区/云同步，不面向课程资源） |

---

## 决策 6：Hub 身份传递 —— 令牌传递 + Hub 现有身份接口

**Decision**: 客户端把 Hub 的 `access_token` 作为参数传给 EduSeed 授权端点；
EduSeed 调用 Hub 的 **`GET /api/v1/account/me`** 验证并取得 `account_id`。

**Rationale**:

- **接口已存在且已线上验证**：实测返回 `401 AUTH_MISSING_TOKEN`（无令牌时正确拒绝），
  携带 Bearer 令牌可返回 `account_id` / `display_name` / `login_id`。
- **Hub 零改动**：不需要 Hub 团队配合，不构成跨团队阻塞。
- **不传课程数据**：EduSeed 只把 Hub 令牌用于一次身份查询，不向 Hub 传递任何课程信息，边界清晰。

**Alternatives considered**:

| 备选 | 拒绝理由 |
|---|---|
| **授权页内再走一次 Hub 登录** | 用户体验退化为「两次登录」，与 SC-001（2 分钟内完成）和 SC-006（90% 无协助完成）冲突 |
| **让 Hub 提供专用 introspection 端点** | 需要 Hub 侧改代码（跨团队排期）；现有 `/me` 接口已满足需求 |

---

## 决策 7：回调机制 —— 自定义 URI Scheme 深链

**Decision**: 使用自定义 scheme 深链回调（`cogseed://plugin/authorize/callback`）。

**Rationale**:

- RFC 8252 §7.1 认可自定义 URI scheme 作为 native app 的回调机制。
- **项目内已有三处先例**（`cogseed://account/callback`、`connectors/oauth/callback`、
  `connectors/oauth/dcr-callback`），实现模式（冷启动 argv、窗口聚焦、state 校验）可直接复用。
- **客户端不得监听端口**（`AGENTS.md` 硬约束），因此 loopback HTTP 回调**不可用**。

**⚠️ 已知风险与缓解**:

自定义 scheme 在桌面端是「**谁最后注册谁生效**」——另一本地程序可抢注同一 scheme 截获回调。
此时攻击者会拿到完整的 `?code=...&state=...`，**`state` 无法防御此场景**。

**缓解措施即决策 1 的 PKCE**：没有 `code_verifier`，截获的授权码**无法换取令牌**。
这是本项目采用 PKCE 的核心动机（Hub 当前未使用 PKCE，本特性为**加固**而非偏离）。

**Alternative considered**: loopback HTTP 回调（RFC 8252 §7.3 推荐方案之一）——
因 `AGENTS.md` 禁止主进程监听端口而**不可用**。

---

## 决策 8：存储 —— PostgreSQL 独立表

**Decision**: 6 张授权相关表落 **PostgreSQL**（独立 schema），**不落飞书多维表**。

**Rationale**:

| 能力 | 需求 | 飞书多维表 | PostgreSQL |
|---|---|---|---|
| 事务 | 令牌轮换必须原子完成 | ❌ | ✅ |
| 行锁 | 并发刷新需 `FOR UPDATE` | ❌ | ✅ |
| 唯一约束 | 「一个学号只能被一个账号绑定」 | ❌ | ✅ |
| 一次性消费 | `DELETE ... RETURNING` | ❌ | ✅ |

- Hub 的实现同样使用 PostgreSQL，可**直接复用其建表语句**。
- 现有生产环境已有 PG 实例（`127.0.0.1:5433`），**无需新建数据库**。

**⚠️ 需处理的现状差异**: 现有 PG 实例生产上处于**只读镜像**模式（`PG_READ_MODE=pg`，
`feishu_mirror` 表）。本特性需要它在**独立 schema 下开放写路径**，且不得影响镜像读路径。

**Alternatives considered**:

| 备选 | 拒绝理由 |
|---|---|
| **飞书多维表** | 无事务/行锁/唯一约束，无法满足原子性与绑定约束（详见上表） |
| **Redis** | 当前 Redis 仅作总线与缓存，**无持久化保证**（`redis-harden.sh` 明确关闭了 RDB）；承载授权关系会导致重启即丢失 |
| **新建独立数据库** | 2C4G 单机上无收益，增加运维面 |

---

## 决策 9：绑定基数 —— 严格一对一

**Decision**: **一个课程身份（学号）同时只能被一个 CogSeed 账号接入**；
一个 CogSeed 账号可关联多个课程身份，但同一时刻仅一个生效。

**Rationale**（工业界一致做法）:

| 来源 | 做法 |
|---|---|
| 腾讯教育号 `third_account/bind` | `force` 参数默认 **`false`**——「若 userid 已存在绑定关系则返回失败」；覆盖必须显式声明 |
| Firebase Auth | 同一外部身份已绑定时抛 `FirebaseAuthUserCollisionException`，**不静默合并** |
| Google Identity Platform | 一个本地账号**可关联多个**提供商（1:N），反向冲突需显式处理 |
| 腾讯教育号 `get_all_roles` + `switch_role` | 一人多身份 = **一个账号多身份 + 切换时换凭证**，而非建多个账号 |

**业务影响**：若允许 N:1，一个学号可被多人共用，**付费边界直接失效**。

**Alternatives considered**:

| 备选 | 拒绝理由 |
|---|---|
| **允许一个学号被多个账号绑定** | 付费墙失效 |
| **多身份用户建多个账号** | 与工业界做法相悖；用户在身份间切换时需重新走完整授权 |

---

## 决策 10：迁移策略 —— Feature Flag 委托 + 阶段灰度 + 可回滚

**Decision**: 采用**运行时开关委托模式**：单一校验入口按开关值把请求分派到新/旧授权链路；
按**内部验证 → 小比例 → 全量**三阶段放量；**任一层可独立回滚**（无需发布代码）。

**Rationale**（来自大规模认证系统迁移的公开实战）:

OliveYoung 在 10 倍流量大促前完成认证体系替换，其方法论要点：

1. **核心原则：「随时可回滚」** —— *"무중단 마이그레이션의 핵심은 언제든 되돌릴 수 있어야 한다는 원칙"*
2. **Feature Flag 委托模式** —— 单一入口 `FeatureFlagDelegatingInterceptor`，
   按开关值选择 `JWT AuthenticationInterceptor` 或 `Legacy AuthenticationInterceptor`
3. **四条设计原则**：单入口 / 运行时分支（改配置即切） / 安全 fallback（异常自动回落旧链路） / 完全隔离
4. **先内部人员后真实用户** —— 真实设备与浏览器环境才能暴露问题
5. **渐进放量** —— 10% → 100%
6. **Jitter** —— 令牌过期时间加随机抖动，削峰（实测峰值 TPS 降 40%）

**与本特性 FR-018 的关系**（需明确，避免误读）:

FR-018 决议为「**抢在批量发账号之前切换**」——这是**时点**决策。
本决策是**方式**决策（用开关灰度，而非硬切换）。两者不冲突：

> 时点上抢在前面（存量仅 5 人）＋ 方式上用开关可控（可回滚）＝ 风险最小的组合。

FR-018 中的「不保留双轨」指的是**最终状态**（旧方式关闭），
而**开关正是实现「可控关闭」的机制**——需要保留开关以支持回滚。

**Jitter 的应用**：结合本特性，令牌过期时间加 ±10% 抖动，
避免 28 人（未来 1000+）在同一时刻集中刷新造成尖峰。

---

## 决策 11：撤销生效 —— 主动清缓存

**Decision**: 撤销时**主动失效解析缓存**，而非仅依赖缓存自然过期。

**Rationale**:

- **现状缺口**：EduSeed 现有密钥解析有 **60 秒缓存**
  （`lib/server/agent-auth.ts`：`KEY_CACHE_TTL_BASE_MS = 60_000`，带 0.8–1.0 抖动，
  另有 Redis 缓存格 `authkey:*`，TTL 48–60s）。
- **Hub 对照**：Hub 的 `requireAuth` **每次都查权威数据库**，撤销**立即生效**，无缓存窗口。
- **本特性要求**：SC-007 规定「凭据泄露到访问被切断 ≤ **1 分钟**」。
  60 秒缓存窗口**恰好卡在阈值边缘**，不满足生产级要求。
- **做法**：撤销路径主动删除对应缓存键（复用现有 `invalidateApiKeyCache` 的模式）。

**Alternatives considered**:

| 备选 | 拒绝理由 |
|---|---|
| **等 TTL 自然过期（现状）** | 最长 60s 窗口，SC-007 无余量 |
| **取消缓存（每次都查库）** | 授权表在 PG，每次请求查库会给 2C4G 单机带来不必要压力；且现有缓存正是为此引入 |
| **缩短 TTL 到 10s** | 只把窗口缩小，未消除；且增加读压力 |

---

## 决策 12：插件零改动 —— 令牌以既有环境变量注入

**Decision**: 授权完成后，访问令牌**仍以 `EDUSEED_API_KEY` 环境变量**注入插件运行环境。
**插件代码零改动。**

**Rationale**:

- 插件的凭据契约（`aix-course-elite20/connectors/platform.json`）是
  `auth.header: x-api-key` + `api_key_ref: env:EDUSEED_API_KEY`
- 客户端 `plugin_ui.ts::buildPackageCommandEnv` 是**注入的中间人**，
  可在注入前完成令牌刷新，插件只看到一个有效令牌
- **已验证**：插件命令为短命进程（`plugin_ui.ts:588` `RUNTIME_COMMAND_TIMEOUT_MS = 2 * 60 * 1000`），
  唯一后台子进程只跑一个命令即退出，**无长驻守护进程**。
  因此 1 小时有效期的访问令牌**完全覆盖任何单次命令的生命周期**

**代价（如实记录）**：插件侧无法感知令牌类型，因此**无法获得 scope 精细化的收益**。
首版接受此代价，换取插件零改动与最小回归面。

---

## Phase 0 结论

**所有 Technical Context 中的未知项已消解，无 `NEEDS CLARIFICATION` 残留。**

| 决策 | 状态 | 主要依据 |
|---|---|---|
| 1 授权协议 | 已定 | RFC 9700 §2.1.1（MUST） |
| 2 客户端类型 | 已定 | RFC 8252 / 阿里云文档 |
| 3 令牌形态 | 已定 | Hub 生产实现 |
| 4 刷新机制 | 已定 | RFC 9700 §2.2.2（MUST） |
| 5 授权服务器归属 | 已定 | 受众原则 + 仓库可控性 |
| 6 Hub 身份传递 | 已定 | Hub 现有接口，**已线上验证** |
| 7 回调机制 | 已定 | RFC 8252 / 项目既有先例 |
| 8 存储 | 已定 | 事务/锁/唯一约束需求 |
| 9 绑定基数 | 已定 | 四家工业界实现一致 |
| 10 迁移策略 | 已定 | 大规模迁移实战方法论 |
| 11 撤销生效 | 已定 | SC-007 与现状差距 |
| 12 插件改动 | 已定 | 契约复用 + 进程生命周期已验证 |

---

## 参考来源

**标准**

- [RFC 9700 — OAuth 2.0 Security Best Current Practice](https://datatracker.ietf.org/doc/html/rfc9700)
- [RFC 8252 — OAuth 2.0 for Native Apps](https://datatracker.ietf.org/doc/html/rfc8252)
- [RFC 7636 — PKCE](https://datatracker.ietf.org/doc/html/rfc7636)
- [RFC 7009 — OAuth 2.0 Token Revocation](https://datatracker.ietf.org/doc/html/rfc7009)

**厂商实践**

- [Alibaba Cloud RAM — Access Alibaba Cloud APIs from a native application](https://www.alibabacloud.com/help/en/ram/access-alibaba-cloud-apis-from-a-native-application)
- [Microsoft identity platform — OAuth 2.0 On-Behalf-Of flow](https://learn.microsoft.com/zh-hk/entra/identity-platform/v2-oauth2-on-behalf-of-flow)
- [Google Identity Platform — 将多个提供商与一个账号相关联](https://docs.cloud.google.com/identity-platform/docs/link-accounts)
- [Tencent 教育号 — 账号绑定 / 多身份切换](https://developer.epaas.qq.com/docs/open/)
- [OliveYoung Tech — 大规模流量下遗留系统的无中断 OAuth2 转换](https://oliveyoung.tech/2025-10-28/oliveyoung-zero-downtime-oauth2-migration/)

**项目内参考实现**

- Hub 账号服务（GitLab `cogseed-hub`，project 680）：令牌生成、轮换、重放检测、表结构
  —— 详见《Hub实现对照表_EduSeed授权改造抄写基准_2026-09-18.md》
