# Tasks: 插件接入授权改造

**Feature**: `001-plugin-oauth-auth` | **Date**: 2026-09-20 | **Plan**: [plan.md](./plan.md) | **Spec**: [spec.md](./spec.md)

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (US1–US5)

## Path Conventions

**本特性跨两个仓库**，每个任务都标注归属：

| 标记 | 仓库 | 根路径 |
|---|---|---|
| 🅿️ | EduSeed 平台 | `nseap-platform/` |
| 🅲 | CogSeed 客户端 | `cogseed-dev/` |

> **测试任务说明**：本项目宪法 V 要求 *"验证必须覆盖受影响的业务不变量、恢复路径、并发和跨层契约"*，
> 且 `AGENTS.md` 规定"不得绕过项目测试入口"（`npm test` / `node --import tsx --test`）。
> 因此本清单**包含测试任务**，依据为项目宪法，而非 TDD 偏好。

---

## 仓库边界：本特性涉及三个仓库

| 仓库 | 归属 | 本特性任务数 |
|---|---|---|
| **EduSeed 平台**（`nseap-platform`） | ✅ 张浩 | 48 |
| **CogSeed 客户端**（`cogseed-dev`） | ✅ 张浩 | 35 |
| **Hub 账号服务**（`cogseed-hub`） | ❌ **不由张浩负责** | **0（无代码改动）** |

---

## Hub 端：无代码改动，但有 4 项依赖 + 1 项知情

> **结论：本特性不需要 Hub 团队写任何代码。**
> 以下依赖已于 **2026-09-20（VPN 恢复后）逐条核对 Hub 源码**，结论可采信。

### 不需要 Hub 做的事（明确记录，避免误以为要跨团队协调）

- ❌ 不需要 Hub 新增任何端点
- ❌ 不需要 Hub 修改令牌模型或 TTL
- ❌ 不需要 Hub 提供 client secret
- ❌ 不需要 Hub 参与授权流程的任何环节

### 依赖 1：`GET /api/v1/account/me` 的契约稳定性

| 项 | 说明 |
|---|---|
| 依赖内容 | 依赖该接口的**路径**与**字段**。✅ **已核对源码**：返回 `account_id`、`auth_provider`、`status`、`created_at`、`bound_local_identity`、`community_profile.display_name`、`login_id`、`phone.masked` |
| 我方取用 | **只取 `account_id`**（`display_name` 用于界面展示），其余字段不落库 |
| 风险 | 若 Hub 变更路径或这两个字段名，本特性授权流程会中断 |
| 缓解 | 该接口为已发布契约（客户端 `getAccountMe` 已在用）；建议登记为对外契约 |
| 相关任务 | T013 |

### 依赖 2：Hub 总开关 `HUB_ENABLED`

| 项 | 说明 |
|---|---|
| 依赖内容 | ✅ **已核对**：Hub 关闭时 `/api/v1/*` 全部返回 `503 HUB_DISABLED`（`middleware/hub-enabled.ts`） |
| 影响 | 授权流程的**身份验证环节**失败，新用户无法完成接入 |
| 缓解 | 已纳入错误分类：`contracts/error-taxonomy.md` §2.6 定义 `HUB_DISABLED` 的呈现与出路 |
| 相关任务 | T013、T058-T064 |

> ⚠️ 这是**外部开关，不受本团队控制**。建议监控中对该错误码单独告警。

### 依赖 3：Hub 对 `/api/v1/account` 的限流策略

| 项 | 说明 |
|---|---|
| ✅ **已确认（2026-09-20 核对源码）** | `app.ts:29` `app.use('/api/v1/account', requireAuth, accountRoutes);` —— **无任何限流中间件**；`account.routes.ts` 的 `router.get("/me", ...)` 同样无限流。限流仅见于 `/api/v1/auth`（`authLoginLimiter` / `authCallbackLimiter`） |
| 风险 | 若 Hub 后续对该接口加限流，可能影响授权成功率（尤其放量时） |
| 缓解 | 本特性对 `/me` 的调用频率为**每用户每次授权 1 次**（非每请求），量级极低 |
| 相关任务 | T013、T074（我方限流） |

### 依赖 4：Hub 令牌的设备绑定语义

| 项 | 说明 |
|---|---|
| ✅ **已核对** | `middleware/auth.ts:60` `if (record.device_status !== "active") throw new Error("AUTH_DEVICE_REVOKED");` —— 令牌与会话、设备、账号三态联动 |
| 影响 | 用户在 Hub 侧踢掉某设备后，**该设备的 EduSeed 授权也会随之失效** |
| 判定 | ✅ **这是正确行为**——设备被撤销时授权链应一并失效 |
| 缓解 | 已纳入错误分类：`contracts/error-taxonomy.md` §2.4 定义 `DEVICE_REVOKED` 的呈现 |
| 相关任务 | T070 |

### 知情项：EduSeed 将使用用户的 Hub 令牌调用 Hub 接口

| 项 | 说明 |
|---|---|
| 事实 | 授权流程中，EduSeed 持用户提供的 Hub 访问令牌调用 `GET /api/v1/account/me` **一次**，用完即弃 |
| 性质 | 属「**代表用户访问另一服务**」，虽在自有系统内，仍在 Hub 侧留下调用痕迹 |
| 副作用 | ✅ **已核对**：Hub 的 `requireAuth` 会 touch `devices.last_seen_at`（有 5 分钟节流写入），影响很小 |
| **建议动作** | **主动告知 Hub 负责人**，说明这是设计内调用，非异常流量 |
| 安全约束 | 令牌不落库、不入日志（见 T015） |
| 相关任务 | T013、T015、T030 |

### 若未来需要 Hub 变更（当前均**不建议**）

| 候选项 | 为什么不选 |
|---|---|
| 专用 introspection 端点 | 需跨团队排期；现有 `/me` 已满足需求 |
| 扩展 Hub 的 `CONSENT_SCOPES` | 本特性不走 Hub 的 consent 机制，用 EduSeed 自己的授权页 |
| Hub 侧记录「被 EduSeed 使用过」 | 无实际需求，增加 Hub 改造面 |

---

## ⚠️ 上线前置：PG 现状与本方案的三处冲突（2026-09-20 核对发现）

> 这三项**在 spec / plan / data-model 中均未覆盖**，是核对服务器代码时发现的。
> **T002 开工前必须先解决。**

### P1 🔴 现有 PG 是「可选 + 静默降级」，与授权表的 fail-closed 需求冲突

**证据**：

| 位置 | 原文 |
|---|---|
| `lib/server/pg-db.ts:2` | *"PG_DSN 未配置时**整体禁用（no-op），业务零影响**"* |
| `lib/server/pg-db.ts:19` | `console.log("[pg] PG_DSN 未配置，影子模式关闭（业务不受影响）")` |
| `lib/server/pg-shadow.ts:4` | *"全部 no-op 降级：无 PG_DSN / PG 不可达时**静默跳过，绝不影响主流程**"* |
| `DEPLOYMENT.md:40` | *"PostgreSQL 影子库（P1，**可选**）…**未配置时平台整体降级，业务零影响**"* |

**冲突**：授权表要求 PG **必须可用，且不可用时 fail-closed**（拒绝授权）。
现有语义是 fail-silent（静默跳过）。

**结论**：
1. 授权模块**不得复用** `pg-shadow.ts` / `pg-db.ts` 的降级语义
2. 需**新建一条 required 的 PG 路径**（或在 `pg-db.ts` 上区分 required / optional 两种连接语义）
3. **PG 不可用时授权必须拒绝**，不得静默放行

**对应任务**：新增 **T101**、**T102**（见 Phase 2）

### P2 🔴 PG 端口在文档内自相矛盾，本方案采用的 5433 需确认

| 位置 | 端口 |
|---|---|
| `DEPLOYMENT.md:40` | **5432** |
| `deploy/prep-postgres.sh:14`（`PG_PORT=5432`） | **5432** |
| `deploy/prep-postgres.sh:51`（`-p 127.0.0.1:${PG_PORT}:5432`） | **5432** |
| `DEPLOYMENT.md:202` | **5433** ← 本方案采信了这个 |

`data-model.md` 与 T005 均写 **5433**。**须实际确认后统一**，并同步修正 `DEPLOYMENT.md` 自身的矛盾。

**对应任务**：**T005**（已存在，扩充为"确认端口并修正文档矛盾"）

### P3 🔴 生产上 PG 是否已部署，无法从代码确认

| 证据 | 说明 |
|---|---|
| `deploy/prep-postgres.sh` | 一次性准备脚本，需 `sudo` **手动执行** |
| `DEPLOYMENT.md:40` | 标注为「P1，**可选**」 |
| `DEPLOYMENT.md:199` | 又写「生产开启 `PG_READ_MODE=pg`」——暗示已部署 |
| `lib/server/read-mode.ts:9` | `PG_READ_MODE` 默认**关闭**，仅显式设为 `pg` 才启用 |

**若未部署** → 需**新增"部署 PG"任务，且这是上线前置**（授权服务依赖它）。
**若已部署** → 需确认 `PG_READ_MODE` 实际取值与 PG 版本。

**对应任务**：新增 **T103**（见 Phase 1）

### P4 🟡 health 端点不覆盖 PG —— 监控盲区

`app/api/health/route.ts` 当前只上报 `redis`（生产实测返回 `{"ok":true,"redis":{...}}`）。
PG 若挂掉**不会被发现**，而授权服务强依赖 PG。

**对应任务**：新增 **T104**（见 Phase 8）

---

## Phase 1: Setup (Shared Infrastructure)

**目的**：两仓的目录结构与数据层就位。完成后才可开始任何用户故事。

- [ ] T001 🅿️ 创建授权模块目录结构 `app/api/oauth/`、`app/(oauth)/authorize/`、`lib/server/oauth/`，并在 `lib/server/oauth/db/schema.ts` 建立迁移入口
- [ ] T002 🅿️ 在 PostgreSQL **独立 schema**（`plugin_auth`）下创建 6 张表，建表语句严格依 `data-model.md` §2：`plugin_auth_bindings`、`plugin_auth_sessions`、`plugin_auth_states`、`plugin_auth_codes`、`plugin_auth_rotations`、`plugin_auth_audit`
- [ ] T003 🅿️ 为 `plugin_auth_bindings` 建**部分唯一索引** `idx_plugin_auth_person_active ON plugin_auth_bindings(person_id) WHERE status = 'active'`（承载 FR-014 的严格 1:1）
- [ ] T004 🅿️ 验证 PG **写路径与镜像读路径互不干扰**：`feishu_mirror` 读逻辑不变，新 schema 可写；记录验证方式
- [ ] T005 🅿️ 确认并记录 PG 连接参数（生产 `127.0.0.1:5433`）在 `.env.local` 中的键名与现有 `PG_DSN` 的关系
- [ ] T006 🅲 创建客户端授权模块目录 `src/main/features/plugin_auth/`
- [ ] T007 🅲 将 `contracts/` 三份契约同步到平台侧仓库可见位置，并确认双方对接口冻结版本（1.0.0）无异议
- [ ] T008 🅲 在 `.agents/skills/` 之外确认工作分支已从最新 `origin/develop` 拉出（`AGENTS.md › Version Control`）
- [ ] T103 🅿️ **（核对时新增）** 确认生产 PostgreSQL 的实际状态：是否已部署、端口是 5432 还是 5433、`PG_READ_MODE` 实际取值。**若未部署，本任务包含部署动作，且为全部后续任务的前置**。结果记入 `DEPLOYMENT.md` 并修正其内部矛盾（见本文件「PG 现状冲突」P2 / P3）

---

## Phase 2: Foundational (Blocking Prerequisites)

**⚠️ 关键**：本阶段完成前，**任何用户故事都无法开始**。

- [ ] T009 🅿️ 实现 PKCE 校验工具 `lib/server/oauth/pkce.ts`：`S256` 比对 + **只接受 `S256`**（拒绝 `plain`），依 `research.md` 决策 1
- [ ] T010 🅿️ 实现**常量 challenge 检测**：同一 `client_id` 短时间内提交相同 `code_challenge` 时告警，依 RFC 9700 §2.1.1 *"PKCE challenge MUST be transaction-specific"*
- [ ] T011 🅿️ 实现令牌签发与哈希 `lib/server/oauth/token-service.ts`：`pat_` / `prt_` 前缀 + `randomBytes(32).toString("base64url")`；落库**仅 SHA-256**，依 `data-model.md` §2.2
- [ ] T012 🅿️ 实现 access 有效期**抖动**：基准 3600 秒 ±10%，返回的 `expires_in` 为实际值，依 `research.md` 决策 10
- [ ] T013 🅿️ 实现 Hub 身份验证客户端 `lib/server/hub-identity.ts`：调 `GET https://cogseed-open.bonc.com.cn/api/v1/account/me`，Bearer 令牌，返回 `account_id` / `display_name`
- [ ] T014 🅿️ 实现审计写入 `lib/server/oauth/audit.ts` + `plugin_auth_audit` 写入，事件名严格依 `data-model.md` §2.6 清单（11 个 action）
- [ ] T015 🅿️ 实现**日志脱敏**：确保 `hub_token`、`access_token`、`refresh_token`、`code_verifier`、学号、密码**不进入任何日志**，依 `contracts/error-taxonomy.md` §4
- [ ] T016 🅿️ 实现**授权总开关**（Feature Flag），关闭时 `oauth/*` 全部 fail-closed，依 `research.md` 决策 10
- [ ] T017 🅲 在 `src/main/features/connectors/protocol.ts` 注册新深链 host `plugin`，路径 `/authorize/callback`；**复用**既有的冷启动 `argv` 提取与 `_focusMainWindow` 模式
- [ ] T018 🅲 实现深链解析与校验 `parsePluginAuthCallback`：完全对齐 `hub_account/index.ts::parseAccountCallback` 的 8 条校验规则，依 `contracts/callback-protocol.md` §2
- [ ] T019 🅲 扩展令牌本地存储：在 `PluginRuntimeConfig` 中新增 `access_token` / `refresh_token` / `access_expires_at` / `refresh_expires_at` / `binding` 字段，复用 `userPackageSecretsDir` 与 `local-secret-store`（**不新建存储**）
- [ ] T020 🅲 确认 `plugin_ui.ts` 的 `save-config` 与新增授权字段的**共存语义**（旧字段保持可用，支持迁移期并行）
- [ ] T101 🅿️ **（核对时新增）** 建立**独立的 required PG 连接路径** `lib/server/oauth/db/connection.ts`：**不复用** `pg-shadow.ts` / `pg-db.ts` 的 fail-silent 语义（见本文件 P1）。要求：连接失败即抛错，不静默跳过
- [ ] T102 🅿️ **（核对时新增）** 实现**授权链路的 fail-closed**：PG 不可用时授权请求**一律拒绝**并返回服务不可用（**不得**降级为放行或跳过校验）｜落 `lib/server/oauth/` + 测试 `test/oauth/fail-closed.test.ts`

---

## Phase 3: User Story 1 - 学员首次使用插件完成接入 (Priority: P1) 🎯 MVP

**Goal**: 用户从零走完「登录 + 确认身份」两步，插件立即可用，全程无需手动填写任何凭证。

**Independent Test**: 用一个从未配置过插件的账号，从零走完引导流程，最终成功查看挑战列表。

### Tests for User Story 1

- [ ] T021 [P] [US1] 🅿️ 契约测试 `test/oauth/pkce.test.ts`：正确 verifier 通过；错误 verifier 返回 `INVALID_GRANT`
- [ ] T022 [P] [US1] 🅿️ 契约测试 `test/oauth/pkce-downgrade.test.ts`：授权请求**不带** `code_challenge` 时，换令牌**带** `code_verifier` 必须失败（RFC 9700 §2.1.1 MUST）
- [ ] T023 [P] [US1] 🅿️ 契约测试 `test/oauth/redirect-uri.test.ts`：`callback/`、`callback?extra=1`、`callbackX`、大写 host 四种变形**全部**拒绝（精确匹配，RFC 9700 §2.1 MUST）
- [ ] T024 [P] [US1] 🅿️ 契约测试 `test/oauth/auth-code-single-use.test.ts`：同一授权码换两次令牌，第二次失败
- [ ] T025 [P] [US1] 🅲 单元测试 `test/main/features/plugin_auth/callback.test.ts`：8 条深链校验规则逐条覆盖（含 `duplicate_code` / `state_mismatch` / `flow_timeout`）

### Implementation for User Story 1

- [ ] T026 [US1] 🅿️ 实现 `GET /oauth/authorize` 参数校验与 state 落库 `app/api/oauth/authorize/route.ts`，依 `contracts/authorization-endpoints.md` §1 的 9 步流程
- [ ] T027 [US1] 🅿️ 实现授权页「态 A 需确认身份」界面 `app/(oauth)/authorize/page.tsx`：学号/密码表单 + 「确认并授权」按钮
- [ ] T028 [US1] 🅿️ 实现授权页「态 B 需同意授权」界面：`{插件名} 请求访问你的课程数据` + 同意/拒绝
- [ ] T029 [US1] 🅿️ 实现授权页**安全头**：`Referrer-Policy: no-referrer`、`X-Frame-Options: DENY`、不加载任何第三方资源（RFC 9700 §4.2 / §4.16）
- [ ] T030 [US1] 🅿️ 实现授权页渲染后**立即清除 URL 中的 `hub_token`**（`history.replaceState`），依 `contracts/authorization-endpoints.md` §1 安全约束
- [ ] T031 [US1] 🅿️ 实现身份确认逻辑：学号密码校验 → 调 `determineRole` → 查席位（复用现有 `checkCourseLicense`），**不新建资格判定逻辑**
- [ ] T032 [US1] 🅿️ 实现**多身份选择**：命中多个身份时返回 `MULTIPLE_IDENTITIES` 并渲染身份选择界面，依 `research.md` 决策 9
- [ ] T033 [US1] 🅿️ 实现接入关系写入 `lib/server/oauth/binding.ts`：单事务内完成「旧记录置 revoked（若换绑）+ 新记录插入」；冲突返回 `PERSON_ALREADY_BOUND`
- [ ] T034 [US1] 🅿️ 实现一次性授权码签发（写 `plugin_auth_codes`，绑定 `state_hash`，TTL 600s）
- [ ] T035 [US1] 🅿️ 实现 `POST /oauth/token` `app/api/oauth/token/route.ts`：6 条校验（依 `contracts/authorization-endpoints.md` §2）+ 会话签发 + 授权码消费（**同事务**）
- [ ] T036 [US1] 🅲 实现 `src/main/features/plugin_auth/authorize-flow.ts`：生成 `code_verifier`（43–128 字符高熵）+ `code_challenge`（S256）+ `state`；保存待处理状态；打开系统浏览器
- [ ] T037 [US1] 🅲 实现 `src/main/features/plugin_auth/index.ts` 的 `startAuthorize` / `handleCallback` 对外接口
- [ ] T038 [US1] 🅲 在 `plugin_ui.ts` 的 backend surface 新增 `authorize` 方法（现有 v1 仅 `get-info` / `runtime` / `save-config`）
- [ ] T039 [US1] 🅲 实现 `src/main/features/plugin_auth/callback.ts`：校验通过后用 `code` + `code_verifier` 调 `/oauth/token`，令牌落本地加密存储
- [ ] T040 [US1] 🅲 实现客户端**态 A / 态 B** 界面：改造 `src/renderer/modules/plugins.js`，使用共享原语 `uiButton` / `uiEmptyState`，遵循 `.agents/skills/cogseed-component-change/SKILL.md`
- [ ] T041 [US1] 🅲 实现对话内**引导卡片**：用户直接提需求被拦截时返回可点击卡片而非纯文本错误（FR-002）｜落地 `src/main/features/plugin_ui.ts` + `src/renderer/modules/plugins.js`
- [ ] T042 [US1] 🅲 新增全部 i18n 文案至 `src/renderer/locales/{zh,en}.json`，通过 `t(...)` 渲染（宪法 IV）
- [ ] T043 [US1] 🅲 补充真实页面集成覆盖 `test/renderer/plugin-config.test.ts`（宪法 IV + `shared-ui-adoption-guard` 要求）

**Checkpoint**: US1 完成后，插件端到端可用，且**无需任何手动凭证输入**。

---

## Phase 4: User Story 2 - 已接入学员的日常使用零打扰 (Priority: P1)

**Goal**: 已接入用户再次使用时，不出现任何授权提示。

**Independent Test**: 对已接入账号连续多次调用插件功能，验证全程无授权提示。

### Tests for User Story 2

- [ ] T044 [P] [US2] 🅿️ 契约测试 `test/oauth/token-rotation.test.ts`：刷新成功换发新 access + 新 refresh
- [ ] T045 [P] [US2] 🅿️ 契约测试 `test/oauth/replay-detection.test.ts`：重复使用同一 refresh 触发 `TOKEN_REPLAY_DETECTED`，且**该账号全部会话被撤销**，审计出现 `session.revoked_all`
- [ ] T046 [P] [US2] 🅲 单元测试 `test/main/features/plugin_auth/token-refresh.test.ts`：临近过期时刷新；并发刷新只发一次（互斥锁）

### Implementation for User Story 2

- [ ] T047 [US2] 🅿️ 实现 `POST /oauth/refresh` `app/api/oauth/refresh/route.ts`：**单事务**内完成 8 步（依 `contracts/authorization-endpoints.md` §3），含 `FOR UPDATE` 行锁
- [ ] T048 [US2] 🅿️ 实现**重放检测**：查 `plugin_auth_rotations` 命中即撤销该账号全部 active 会话 + 审计 `session.revoked_all`，依 `data-model.md` §2.5
- [ ] T049 [US2] 🅲 实现 `src/main/features/plugin_auth/token-refresh.ts`：**注入前**刷新（在 `buildPackageCommandEnv` 之前），依 `contracts/callback-protocol.md` §4
- [ ] T050 [US2] 🅲 实现刷新**互斥锁**：同一时刻只允许一个刷新请求在途｜落 `src/main/features/plugin_auth/token-refresh.ts`
- [ ] T051 [US2] 🅲 实现刷新**失败时不执行命令**并回落态 F（不静默失败）｜落 `src/main/features/plugin_auth/token-refresh.ts`
- [ ] T052 [US2] 🅲 确保 `EDUSEED_API_KEY` **环境变量名与格式不变**（插件零改动的唯一要求）

**Checkpoint**: US1 + US2 完成后，日常链路完全无感。

---

## Phase 4.5: User Story 6 - 接入授权随 Hub 账号失效而联动撤销 (Priority: P1) 🆕

> **DECISION-2（2026-09-20）**：Hub 撤销设备/会话时，EduSeed 授权 MUST 联动失效。
> **Hub 侧无需改代码** —— 复用其现有 `GET /api/v1/account/me` 的三态校验（已核对 Hub 源码）。

### Tests for User Story 6

- [ ] T105 [P] [US6] 🅿️ 契约测试 `test/oauth/hub-linkage.test.ts`：Hub 返回 `AUTH_SESSION_REVOKED` / `AUTH_DEVICE_REVOKED` 时，`/oauth/refresh` MUST 拒绝续期并返回对应错误码
- [ ] T106 [P] [US6] 🅿️ 契约测试 `test/oauth/hub-identity-mismatch.test.ts`：Hub 返回的 `account_id` 与会话不一致时 MUST 拒绝，且**响应不泄露具体差异**
- [ ] T107 [P] [US6] 🅿️ 契约测试 `test/oauth/hub-unreachable.test.ts`：Hub 不可达时 MUST **fail-closed 拒绝续期**（`HUB_UNREACHABLE` 503），**不得降级放行**
- [ ] T108 [P] [US6] 🅲 单元测试 `test/main/features/plugin_auth/hub-token-forwarding.test.ts`：刷新请求 MUST 携带当前 Hub 访问令牌；无令牌时 MUST 中止并提示更新客户端

### Implementation for User Story 6

- [ ] T109 [US6] 🅿️ 在 `/oauth/refresh` 处理流程中**插入 Hub 身份复验步骤**（位于重放检测之后、行锁之前）｜落 `app/api/oauth/refresh/route.ts`
- [ ] T110 [US6] 🅿️ 复用 `lib/server/hub-identity.ts` 调 Hub `/me` 并校验 `account_id` 一致性；错误映射见 `contracts/authorization-endpoints.md` §3 失败表新增 5 行
- [ ] T111 [US6] 🅿️ 确保 `hub_token` **不进入任何日志**（扩充 T015 的脱敏清单）
- [ ] T112 [US6] 🅲 客户端刷新时**携带 Hub 令牌**（从 `hub_account` 加密存储读取）｜落 `src/main/features/plugin_auth/token-refresh.ts`
- [ ] T113 [US6] 🅲 实现**无 Hub 令牌时中止刷新**并提示更新客户端（`HUB_TOKEN_REQUIRED`）
- [ ] T114 [US6] 🅲 实现态 F 回落：收到 `HUB_SESSION_REVOKED` / `HUB_DEVICE_REVOKED` 时回到「需重新接入」并**说明原因**｜落 `src/renderer/modules/plugins.js`
- [ ] T115 [US6] 端到端验证：设备 A 接入 → Hub 撤销设备 A → 验证设备 A 续期被拒、设备 B 不受影响（记入 `quickstart.md`）
- [ ] T116 [US6] 🅿️ 评估 **Hub 不可达 fail-closed 的可用性代价**，必要时补充退避重试（与 T075 联动）｜评估结论记入 `quickstart.md` §3 安全验证

---

## Phase 5: User Story 3 - 学员更换设备后无需重新接入 (Priority: P2)

**Goal**: 换设备登录同一 CogSeed 账号即可用，不必重新确认课程身份。

**Independent Test**: 第二台设备登录同一账号，验证无需重新输入学号密码。

### Implementation for User Story 3

- [x] T053 [P] [US3] 🅲 实现设备稳定 ID 读取（复用既有 `<uid>/local/config/device.json`，**不新建**）
      —— **2026-09-21 完成（安全审计）**：真实文件名是 `record-sync-device.json`（不是本文写的 `device.json`）；
      逻辑收敛到 `src/main/util/device_identity.ts::getOrCreateDeviceId`，record-sync 与插件授权**共用同一个 ID**。
      此前客户端**从不发送** `device_id` ⇒ T056 那道校验永远不会失败。
- [x] T054 [US3] 🅲 授权请求携带设备稳定 ID，供服务端区分会话｜落 `src/main/features/plugin_auth/authorize-flow.ts`
      —— **2026-09-21 完成**：实际落在 `src/main/features/plugin_oauth_flow.ts` 的
      `/oauth/token` 与 `/oauth/refresh` 两个请求体（授权页 URL 里不带它）。
- [ ] T055 [US3] 🅿️ 实现「账号已有 active 绑定」的短路路径：`/oauth/authorize` 直接进入态 B（跳过学号密码）
- [x] T056 [US3] 🅿️ 实现会话与设备的关联写入（`plugin_auth_sessions.device_id`）
      —— **2026-09-21 完成（安全审计）**：平台两端点改为**必填**（缺字段 400），并去掉"用会话自身值兜底"的写法。
      回归：`nseap-platform/test/plugin-auth-endpoints.test.ts`（缺 `device_id` → 400）。
      ⚠️ 平台与客户端**必须同版本发布**：只升平台会让旧客户端续期失败。
- [ ] T057 [US3] 🅲 验证设备 A / 设备 B 会话互不影响（写入手工验证记录）

**Checkpoint**: 换设备免重复确认。

---

## Phase 6: User Story 4 - 不具备课程资格的用户看到明确出路 (Priority: P2)

**Goal**: 无资格用户看到说明与出路，而非技术错误码。

**Independent Test**: 用无席位账号触发插件，验证呈现说明与出路入口。

### Tests for User Story 4

- [ ] T058 [P] [US4] 🅿️ 测试 `test/oauth/paywall-states.test.ts`：`PERSON_NOT_FOUND` / `CREDENTIAL_INVALID` / `SEAT_NOT_LICENSED` / `SEAT_EXPIRED` / `COURSE_UNBOUND` 五种拒绝态**均返回用户可读说明**，**均不含错误码**
- [ ] T059 [P] [US4] 🅲 测试：客户端收到资格类错误时呈现**态 D**，不呈现原始错误码｜落 `test/main/features/plugin_auth/error-states.test.ts`

### Implementation for User Story 4

- [ ] T060 [US4] 🅿️ 实现授权页**态 C 无课程资格**界面：复用官网既有措辞「合作账号」（依方案文档 §7.4 D-3），呈现说明 + 出路按钮｜落 `app/(oauth)/authorize/page.tsx`
- [ ] T061 [US4] 🅿️ 实现出路入口：**复用现有公开咨询渠道**（与官网「申请体验」一致），**不新建自助申请流**（FR-012 决议）｜落 `app/(oauth)/authorize/page.tsx`
- [ ] T062 [US4] 🅲 实现**态 D** 界面 + 出路按钮｜落 `src/renderer/modules/plugins.js`
- [ ] T063 [US4] 🅲 实现**埋点**：`plugin_auth.paywall_blocked` 与 `plugin_auth.paywall_cta_clicked`，依 `contracts/error-taxonomy.md` §3.3（承载 FR-012 的决策依据采集）
- [ ] T064 [US4] 🅲 确保埋点**不含任何令牌、密码、学号明文**｜落 `src/main/features/plugin_auth/telemetry.ts`

**Checkpoint**: SC-004 硬门可验证（100% 有出路，0% 错误码）。

---

## Phase 7: User Story 5 - 学员资格失效或被撤销后的处理 (Priority: P3)

**Goal**: 资格撤销后立即停止数据访问并说明原因。

**Independent Test**: 后台撤销席位后，该学员再次使用插件被正确拦截。

### Tests for User Story 5

- [ ] T065 [P] [US5] 🅿️ 测试 `test/oauth/revocation.test.ts`：撤销后访问被拒；**撤销幂等**（重复撤销返回成功，RFC 7009）
- [ ] T066 [P] [US5] 🅿️ 测试 `test/oauth/revocation-latency.test.ts`：撤销到拒绝的延迟 ≤ 60 秒（SC-007 硬门）

### Implementation for User Story 5

- [ ] T067 [US5] 🅿️ 实现 `POST /oauth/revoke` `app/api/oauth/revoke/route.ts`：`session` / `all` 两种 scope，幂等语义依 RFC 7009
- [ ] T068 [US5] 🅿️ 实现**主动清缓存**：撤销时删除对应解析缓存键，**不只依赖 TTL 过期**，依 `research.md` 决策 11
- [ ] T069 [US5] 🅿️ 实现 `GET/DELETE /oauth/binding` `app/api/oauth/binding/route.ts`：查询与解除接入关系；解除时**同时撤销该绑定下全部会话**
- [ ] T070 [US5] 🅲 实现**态 F** 界面：令牌被撤销 / 绑定被解除 / 席位失效时回落并说明原因
- [ ] T071 [US5] 🅲 实现客户端**解绑入口**（独立入口，操作留审计）｜落 `src/renderer/modules/plugins.js` + `src/main/features/plugin_ui.ts`

**Checkpoint**: 全部 5 个用户故事独立可用。

---

## Phase 8: Polish & Cross-Cutting Concerns

- [ ] T072 [P] 🅿️ 实现**令牌与授权码清理任务**：`plugin_auth_states` / `plugin_auth_codes` 写入前清除过期行（沿用 Hub 写法）
- [ ] T073 [P] 🅿️ 实现 `plugin_auth_rotations` 保留 **35 天**、`plugin_auth_audit` 保留 **180 天** 的定时清理
- [ ] T074 [P] 🅿️ 实现限流：授权端点与令牌端点分别限流，返回 `RATE_LIMITED`
- [ ] T075 🅲 实现客户端**退避重试**：1s / 3s / 9s + ±20% 抖动，最多 3 次，依 `contracts/error-taxonomy.md` §3.2
- [ ] T076 [P] 🅲 确保令牌**不进入日志与遥测**（脱敏抽查）｜检查 `src/main/logger.ts` 全部输出通道
- [ ] T077 🅿️ 执行安全验证 SEC1–SEC5（`quickstart.md` §3）：令牌不泄露 / 不可嵌套 / Referrer 策略 / 防开放重定向 / 直连 API 绕过
- [ ] T078 🅲 执行 macOS (arm64) 全流程验证：深链唤起、冷启动回调、浏览器跳转｜结果记入 `specs/001-plugin-oauth-auth/quickstart.md` §5
- [ ] T079 🅲 执行 Windows 全流程验证：协议注册、深链唤起、冷启动回调｜结果记入 `quickstart.md` §5
- [ ] T080 🅲 执行 macOS (x64) 全流程验证｜结果记入 `quickstart.md` §5
- [ ] T081 执行冒烟验证 S1–S6 与契约验证 C1–C6（`quickstart.md` §1 / §2）
- [ ] T082 编写运维文档 `docs/plugin-oauth-runbook.md`：部署、监控指标、常见故障处置
- [ ] T104 🅿️ **（核对时新增）** 在 `/api/health` 中补充 **PostgreSQL 状态**（当前只上报 redis，PG 挂掉不会被发现——见本文件 P4）。须区分"PG 不可用"与"PG 未配置"两种状态

---

## Phase 9: 迁移与放量（对应 FR-018 决议）

- [ ] T083 🅿️ 实现**按用户维度的灰度分流**：单一校验入口按开关值分派到新/旧授权链路，依 `research.md` 决策 10
- [ ] T084 🅿️ 实现**安全 fallback**：新链路异常时自动回落旧链路，并记录告警｜落 `lib/server/oauth/feature-flag.ts`
- [ ] T085 🅿️ 实现**旧方式关闭开关**：切换完成后关闭既有手动配置入口｜落 `lib/server/oauth/feature-flag.ts`
- [ ] T086 内部验证阶段：在 5 名首批学员中的 1–2 名上先行验证｜记录至 `specs/001-plugin-oauth-auth/migration-log.md`
- [ ] T087 小比例放量：扩大到首批 5 人｜记录至 `migration-log.md`
- [ ] T088 全量放量：第二批 23 人**直接使用新流程发放账号**（FR-018 的核心时点要求）｜记录至 `migration-log.md`
- [ ] T089 验证 M1–M3（`quickstart.md` §4）：开关可回滚 / 分阶段可停 / 存量 24 小时内 100% 完成（SC-008）
- [ ] T090 关闭旧方式，记录切换完成时间与参与人数至 `migration-log.md`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: 无依赖，可立即开始
- **Foundational (Phase 2)**: 依赖 Setup 完成 —— **阻塞全部用户故事**
- **User Stories (Phase 3–7)**: 全部依赖 Foundational 完成
- **Polish (Phase 8)**: 依赖所需用户故事完成
- **迁移 (Phase 9)**: 依赖 Polish 完成 + 全部硬门通过

### User Story Dependencies

| 故事 | 优先级 | 依赖 | 说明 |
|---|---|---|---|
| **US1** 首次接入 | P1 | 仅 Foundational | **MVP**。完成后即有完整价值 |
| **US2** 日常零打扰 | P1 | 仅 Foundational | 与 US1 可并行开发；但端到端验证需 US1 先通 |
| **US3** 换设备 | P2 | US1 | 依赖 US1 的绑定与会话机制 |
| **US4** 付费墙出路 | P2 | US1 | 依赖 US1 的授权页框架 |
| **US5** 资格失效 | P3 | US1、US2 | 依赖会话与刷新机制 |

### Within Each User Story

测试 → 服务端实现 → 客户端实现 → 界面 → 集成验证

### 跨仓并行

**平台侧（🅿️）与客户端侧（🅲）在契约冻结后可完全并行**——
这正是 `contracts/` 三份文件存在的原因。每个用户故事内，两侧任务除接口联调点外无相互阻塞。

---

## Parallel Opportunities

### Parallel Example: Phase 2（Foundational）

```text
平台侧并行：
  T009 PKCE 工具    T011 令牌签发    T013 Hub 身份    T014 审计
客户端侧并行：
  T017 深链注册     T018 回调校验    T019 存储扩展
```

### Parallel Example: User Story 1

```text
测试并行（5 个任务，不同文件）：
  T021 pkce.test  T022 降级攻击  T023 redirect-uri  T024 一次性  T025 客户端回调

实现并行（平台侧）：
  T026 authorize 端点   T033 绑定写入   T034 授权码签发
实现并行（客户端侧）：
  T036 authorize-flow   T039 callback   T042 i18n
```

---

## Implementation Strategy

### MVP First（仅 User Story 1）

1. Phase 1 Setup → 2. Phase 2 Foundational → 3. Phase 3 US1
4. **停下来验证**：`quickstart.md` 的 S1 / S2 / S3
5. 此时已可交付：**用户无需手动输入任何凭证即可使用插件**

### Incremental Delivery

| 增量 | 内容 | 交付价值 |
|---|---|---|
| 1 | US1 | 引导式接入可用（MVP） |
| 2 | + US2 | 日常使用零打扰 |
| 3 | + US3 | 换设备免重复 |
| 4 | + US4 | 付费墙有出路（SC-004 硬门达成） |
| 5 | + US5 | 资格失效可控（SC-007 硬门达成） |
| 6 | + Phase 9 | 迁移完成，旧方式下线 |

### 关键路径

```text
T001–T008 (Setup)
      ↓
T009–T020 (Foundational)  ← 阻塞全部
      ↓
T021–T043 (US1)  ← MVP，必须最先完成
      ↓
T044–T052 (US2)  ← 与 US1 同优先级
      ↓
T053–T057 (US3) ┐
T058–T064 (US4) ├─ 可并行
T065–T071 (US5) ┘
      ↓
T072–T082 (Polish)
      ↓
T083–T090 (迁移放量)  ← 必须在第二批账号发放前完成
```

---

## Notes

- 全部任务遵循严格清单格式：`- [ ] T### [P?] [US?] 描述 + 文件路径`
- **插件（`aix-course-elite20`）在本清单中无任何任务**——这是设计目标，不是遗漏
- 跨仓交接依 2026-09-17 会议定调：通过 **MeshSeed 任务评论**完成
- 任务总数：**116**（原 100 + 核对服务器代码后新增 T101–T104 + DECISION-2 新增 T105–T116）
- 新增的 4 项源于 **2026-09-20 对服务器代码的核对**，覆盖 spec / plan 未涉及的 PG 现状问题（见本文件「PG 现状冲突」P1–P4）
- **任务 ID 采用追加式而非重排**：T101–T104、T105–T116 保留在各自所属阶段内，编号不连续以维持既有交叉引用的有效性
- 🆕 **Phase 4.5（US6，T105–T116）** 源自 DECISION-2（2026-09-20）：Hub 撤销设备需联动撤销 EduSeed 授权

---

## AI Product Task Addendum

### 本特性的 AI 边界任务

- [ ] T091 确认授权判定链路上**无任何模型调用**（代码审查项，非实现任务）｜结论记入 `plan.md` 的 AI Product 附录
- [ ] T092 确认智能体在授权流程中**仅承担呈现职责**：返回引导卡片 / 状态说明，**不参与任何放行判定**
- [ ] T093 确认失败归因分类已埋入审计（`data-model.md` §2.6 的 `oauth.authorize_failed` 需记录原因分类）

### 权限与审计

- [ ] T094 确认**最大权限级别为 A0**：授权服务不向任何 AI 组件开放决策权｜结论记入 `plan.md`
- [ ] T095 确认授权服务属**权限基础设施**：任何后续变更须走独立审批，不得作为普通改动合入｜结论记入 `plan.md`

### 回滚与变更路由

- [ ] T096 记录三层回滚点：运行时开关（T016）/ 按用户分流（T083）/ 镜像 tag 回退
- [ ] T097 明确**回到规格的条件**：三项范围决议被推翻、FR-018 时点依赖不成立、绑定基数变化｜结论记入 `plan.md` 的 Rollback and change routing
- [ ] T098 明确**回到 Discovery 的条件**：「两重门」对转化率有显著负面影响，或「推广 CogSeed 账号」的业务前提被推翻｜结论记入 `plan.md`

### 验收与证据

- [ ] T099 记录人工评审样本：授权页文案、三种拒绝态呈现、切换期用户通知｜样本存 `specs/001-plugin-oauth-auth/review-samples/`
- [ ] T100 确认验收权归属：**产品侧（流程与文案）+ 技术侧（安全与实现）缺一不得上线**｜记录于 `quickstart.md` §7 上线门禁

---

## 实施记录：客户端侧（2026-09-20 第五轮）

> 依用户指令"**ABC 的 speckit 流程产出的文件分别放在三个文件夹，不要混在一起**"，
> 本记录留在本特性目录内，不并入平台侧仓库文档。

### 已完成（含落点）

| 任务 | 状态 | 落点 |
|---|---|---|
| T017 注册深链 host `plugin` | ✅ | `src/main/features/connectors/protocol.ts`（含冷启动 argv 提取、`_focusMainWindow`、非 owner 不消费） |
| T018 深链解析与 8 条校验 | ✅ | `plugin_oauth_flow.ts::parsePluginCallback`（与 `parseAccountCallback` 同构） |
| T019 令牌本地存储 | ✅ **但有偏离**（见下） | `plugin_oauth_store.ts` |
| T020 `save-config` 与授权字段共存语义 | ✅ | 由"独立文件"根治（原设计的共存问题不存在了） |
| T036 `startAuthorize`：PKCE + state + 落盘 | ✅ | `plugin_oauth_flow.ts::startPluginAuthorization` |
| T037 `startAuthorize` / `handleCallback` 对外接口 | ✅ | 同名模块 + `packages.auth.start` / `.status` / `.disconnect` / `.callback` 四个 IPC |
| （补）令牌注入时序 | ✅ | `plugin_oauth_tokens.ts` + `plugin_ui.ts` 的 runtime 注入点 |
| （补）界面「连接课程平台」 | ✅ | `src/renderer/modules/plugins.js` + `plugins.css` + 三语词条（zh/en 齐全） |
| （补）浏览器内完成授权后的界面刷新 | ✅ | 主进程 `packages:auth-changed` 推送 + renderer 订阅 |

**测试**：`plugin-oauth-tokens`(31) + `plugin-oauth-store`(26) + `plugin-oauth-flow`(53)
+ 扩展后的 `connectors/protocol`(8) + `plugin-platform-connection`(8) = **126 项全绿**；
`npm run typecheck` 无错。

### 🔴 对 T019 的**有意偏离**（并给出证据）

T019 原文要求"在 `PluginRuntimeConfig` 中新增字段……**不新建存储**"。**实测证明那样会丢令牌**：

- `plugin_ui.ts::readPluginRuntimeConfig()` 只返回白名单字段
  （`server_url` / `api_key` / `student_id` / `role` / `cohort` / `course_id`）；
- `savePluginRuntimeConfig()` 是"读旧 → 合并 → **整文件覆写**"（`JSON.stringify(out)`）。

于是用户**只要改一次 API Key**，不在白名单里的 `oauth` 字段就被写没 ——
表现是"莫名其妙要重新连接"，且没有任何报错。

**采用**：独立文件 `<uid>/local/packages/.secrets/<包名>.oauth.json`
（同目录、同 0600、同样用 `local-secret-store` 整体加密）。
`test/main/features/plugin-oauth-store.test.ts` 里有一条断言专门钉住这个边界。

> 同时确认了**不能**改放到 `cloud/`：那是会同步的目录，两个设备共用同一个
> refresh 令牌必然触发平台重放检测，后果是该账号**全部会话被撤销**。

### 🔴 契约冻结件的三处修正（v1.0.0 → v1.0.1）

见 `contracts/authorization-endpoints.md` §7。三处都是"两边各自本地都对、联调才炸"的类型：

1. 端点路径 `/oauth/*` → `/api/oauth/*`（与平台已实现路由一致）；
2. 失败封套：实现是**扁平** `{error:"文本",code:"CODE"}`，客户端必须两种形状都容忍；
3. 换令牌响应**不含** `binding`，课程身份须另调 `GET /api/oauth/binding`。

### 🔴 一处错误码对齐

平台"无课程资格"用的是 **`no_eligibility`**（`lib/server/plugin-auth/authorize-flow.ts`），
不是客户端原先设想的 `INELIGIBLE`。不认这个码的后果是：D 态（无资格）被降级成
A 态（从没连过），用户会反复重试一件**永远不会成功**的事。
客户端现在两种写法都认，并把"上次失败原因"落盘供界面区分。

### 未做（诚实标注）

| 项 | 状态 |
|---|---|
| 真机联调（真点一次「连接课程平台」走完浏览器授权 → 插件命令成功） | ❌ 未做：需平台部署在可达地址且 Hub 可登录 |
| 第三方安全评审 | ❌ 未做 |
| Hub 侧"每次刷新调 `/me`"的影响面确认（决策 2 的实施后果） | ❌ 未与 Hub 负责人确认 |

---

## 实施记录（续）：真实服务端 ↔ 客户端契约联调（2026-09-20 第七轮）

### 门禁命令

```bash
# 1) 起平台（另一仓库）
cd nseap-platform && bash scripts/start-standalone.sh 3000
# 2) 核对（26 项）
cd cogseed-dev && COGSEED_WORKSPACE_ROOT="$HOME/.cogseed/runtime-variants/cogseed/data" \
  npm run verify:plugin-auth
```

`npm run verify:plugin-auth` 做两件事：
1. **真实数据根**核对（只读 + 临时 uid 写入后清理）：真实已安装插件的状态查询、
   掩码不含明文、未授权时明确失败、未登录 Hub 时干净失败且不留 pending、断开幂等；
2. **真实服务端契约**核对：`/api/oauth/*` 路径存在（旧路径 404）、失败封套是扁平形状、
   `hub_token` 必填、平台 302 的 `error=` 深链喂回客户端解析、参数不合法 400 不跳转。

### 🔴 联调抓出的真实缺陷（已修 + 已加回归断言）

**现象**：平台真实产出的 `error=invalid_request` 深链，客户端文案对，但
**待处理流程没被清掉、失败原因没落盘** → 界面会停在"去浏览器完成确认"。

**根因**：`findPendingByState` 按「已安装包注册表」枚举包名找 pending，
而 pending 实际写在 `<包名>.oauth.json` 里。包一旦在授权途中被卸载/禁用，
回调就匹配不到任何 pending。

**修复**：
- `findPendingByState` 改为扫**密钥目录**（`<uid>/local/packages/.secrets/*.oauth.json`），
  目录不存在时才回退注册表（新增 `listOAuthRecordNames`）；
- `packages.auth.start` 增加"包必须已安装"前置校验（否则会写下一个永远不会被匹配到的 pending）；
- `test/main/features/plugin-oauth-flow.test.ts` 增一条回归用例：
  包名不在注册表里、但密钥目录里有 pending 时，回调仍必须命中（否则会落到 `state_mismatch`）。

> 这条缺陷只有"把两侧真的接起来"才会暴露 —— 与契约漂移同一类，
> 也正是本轮把联调做成可复现门禁的原因。

---

## 实施记录（续）：完整链路本地端到端 + 一个**致命缺陷**（2026-09-20 第八轮）

### 为什么做这一步

第七轮只核对了**失败分支**。可是"每一侧的单测都绿"与"链路真的能走通"是两件不同的事 ——
本轮把**成功分支**也跑通了，结果立刻抓到一个致命缺陷。

### 门禁命令（全部本地：假 Hub + 本地 PG，不碰生产）

```bash
# 平台侧（nseap-platform）
npm run hub:stub 4599 &
COGSEED_HUB_API_BASE=http://127.0.0.1:4599 bash scripts/start-standalone.sh 3000
npm run e2e:oauth-local        # 19 项
```

| 新增文件 | 用途 |
|---|---|
| `nseap-platform/scripts/local-hub-stub.mjs` | 本地假 Hub（只实现平台唯一依赖的 `GET /api/v1/account/me`） |
| `nseap-platform/scripts/e2e-plugin-oauth-local.mjs` | 服务端完整链路 19 项端到端 |
| `nseap-platform/test/plugin-auth-hub.test.ts` | `verifyHubIdentity` 的 15 项契约测试（**此前一个都没有**） |

### 🔴 抓到的致命缺陷（已修）

**`/oauth/authorize` 的整条成功路径 100% 走不通**：

| 环节 | 修复前 |
|---|---|
| 有效 Hub 令牌访问授权页 | 页面**永远**停在「态 A 需确认身份」（已绑定的用户被反复要求输学号密码） |
| 点「同意」 | 302 `error=invalid_request`，**永远换不到令牌** |

**根因**：路由按注释意图传 `expectedAccountId: ""`（表示"只验证令牌有效性"），
而 `lib/server/plugin-auth/hub.ts::verifyHubIdentity` **无条件比对**
`accountId !== input.expectedAccountId` → 必然 `HUB_IDENTITY_MISMATCH` →
路由容错继续但 `accountId` 为空串 → ① 绑定查询恒为 null（态 A）
② state 行的 `account_id` 为空 → POST 阶段 `peekState` 判定失败 → `invalid_request`。

**修复**：
- `expectedAccountId` 改为**可选**，只在真的给了值时比对（省略/空串 = 只验证令牌有效性）；
- `/oauth/authorize` 改为**不传**该参数（意图显式，不再依赖"空串的特殊含义"）；
- 补 `test/plugin-auth-hub.test.ts`：15 项，含"省略时不得因账号不同而拒绝"这条回归断言、
  "不透露两边具体值（防枚举）"、"令牌不进 URL/错误信息"。

### 端到端 19 项覆盖（全绿）

授权页 200 + `no-referrer` + 不回显 hub_token → 同意 302 带码 → 换令牌 200
（`pat_`/`prt_` 前缀、`expires_in=3704` 实测抖动值）→ 授权码一次性（二次 401）
→ `GET /api/oauth/binding` 返回身份 → Hub 撤销拒绝续期（fail-closed）
→ Hub 身份不一致拒绝 → 续期并**轮换** refresh → **旧 refresh 重放被检测并撤销全部会话**
→ 级联后原 access 也失效 → 库内明文令牌 0 条 → 测试数据清理干净。

> ⚠️ 脚本用**直连本地 PG 种一条 active 绑定**跳过「学号+密码」表单（密码哈希在飞书侧），
> 因此**态 A 表单本身**仍只有单测覆盖（已登记为 `验收记录 §二 U11`）。

---

## 实施记录（续）：真实 Hub 联调 —— 假 Hub 掩盖的**第二个致命缺陷**（2026-09-20 第九轮）

第八轮结尾我自己写下过一个风险：*"假 Hub 返回的是我以为的形状，真 Hub 到底返回什么，
只有真 Hub 能确认。"* 本轮用**用户真实 Hub 登录**一验，当场命中。

### 🔴 真 Hub 实测形状（与平台假设不符）

```json
{ "ok": true,
  "data": { "account": { "account_id": "…", "login_id": "…", "phone": {…}, … },
            "stats":   { "active_device_count": 2, "consent_count": 1 } } }
```

401 时：`{ "ok": false, "error": { "code": "AUTH_INVALID_TOKEN", "message": "…" } }`

| 缺陷 | 后果 |
|---|---|
| 平台 `extractAccountId` 只看 `data.account_id`（浅一层） | 恒取不到 → `HUB_IDENTITY_MISMATCH` → 授权页恒为态 A、state 行 `account_id` 为空 → **链路依然走不通** |
| 平台 `classifyHubError` 取 `b.error` 得到**对象** → `"[object Object]"` | 行为仍 fail-closed，但文案误导（"令牌无效"被说成"你在其他设备退出登录"） |

> 🔴 **同一接口，同一个仓库两种理解**：`cogseed-dev` 的类型定义
> `hub_account/types.ts::HubAccountMe` 写的**本来就是嵌套**（客户端是对的），
> 平台侧解析却按扁平猜。

### 修复与门禁

- `nseap-platform/lib/server/plugin-auth/hub.ts`：`extractAccountId` 支持 `data.account`；
  `classifyHubError` 支持嵌套 `error.code`，并区分"令牌无效 / 缺令牌 / 被撤销"；
- `nseap-platform/test/plugin-auth-hub.test.ts`：21 项，**用真 Hub 的真实形状做夹具**（脱敏）；
- 🆕 真 Hub 门禁 `npm run verify:real-hub`（15 项，全绿）：
  授权页 200 → state 行有真实 account_id → 态 B 只要求同意 → 换令牌 → 接入关系
  → **真 Hub 复验后续期成功且轮换** → 客户端真实模块注入成功（临时 uid，不碰真实数据）。
- 契约升 **v1.0.2**，把真 Hub 的实测形状写进冻结件（`contracts/authorization-endpoints.md` §8）。

### 两道门禁的分工（都别省）

| 门禁 | Hub | 覆盖 | 能否用真账号 |
|---|---|---|---|
| `e2e:oauth-local` | 假 | 含**破坏性**用例：撤销联动、重放检测（会撤销全部会话） | ❌ 不能 |
| `verify:real-hub` | 真 | 真实形状 + 成功链路 | ✅ 只读、不触发撤销/重放 |

> 结论：**生产上现在就是不通的**（两个缺陷各自都足以致命）。修完并双向验证通过。

---

## 实施记录（续）：真机走通全链路 —— 补上第五处缺口（2026-09-21）

用户在 CogSeed 里真点按钮、浏览器里真填学号密码、真点同意。过程中依次暴露并修掉：

| # | 现象 | 根因 | 处置 |
|---|---|---|---|
| 1 | 点按钮后 403 `CROSS_ORIGIN` | 同源检查只看 Host；用户浏览器经代理后发 `Origin: null` | 回环地址放行 `Origin: null`；生产域名仍拒绝（`lib/server/csrf.ts`） |
| 2 | 提交后收到 `error=invalid_request`，但平台已签发 10 个授权码 | 浏览器没把"带码深链"交给 CogSeed（自定义协议跳转被中间层吞掉） | 用系统 `open` 代交带码深链（**发版前建议用干净浏览器复核这一下**） |
| 3 | **插件第一条命令 `AUTH_FAILED`** | **平台业务接口不认 `pat_` 令牌** | 见下 |

### 🔴 第五处缺口：令牌不被业务接口承认（模块 A 最容易被漏掉的一环）

**现象**：授权成功、令牌注入成功，插件返回
`{"ok":false,"licensed":false,"reason":"AUTH_FAILED","message":"请提供有效的 API Key (x-api-key)"}`

**根因**：平台业务接口的身份来源是 `lib/server/principal.ts::getAgentPrincipal()`，
它只认 `AGENT_API_KEYS` 直配与飞书 Students/Teachers 表里的 key ——
**`pat_` 令牌不在其中**。授权做得再对，插件也一条命令跑不通。

**修复**（平台侧，须与客户端一起发版）：

- 新增 `lib/server/plugin-auth/principal.ts`：`pat_` 令牌 → 服务主体；
- `getAgentPrincipal()` 加**前缀路由**：命中 `pat_` 直接走本模块并返回，
  **不**回退飞书查询（无效即拒绝，fail-closed）；
- 返回形状与飞书 key 通道**完全同形**（`student-companion-<学号>` / `teacher-companion-<工号>`，role=agent）
  → 下游能力矩阵、信任图、席位校验**零改动**；
- 老 key 前缀是 `nseap-…` / `eduseed1.…`，**不冲突**（已核对 `agent-auth.ts::generateApiKey`）；
- **不加缓存**：解绑/撤销后令牌立即失效（换取"撤销立即生效"，代价是每请求两次本地 PG 查询）。

**真机最终结果**：

```
客户端：state=C（已连接）· method=oauth · 掩码=pat_8jPd************
插件命令：{"ok":true,"command":"license-check","role":"student","licensed":true,
          "seat_kind":"student-seat","plan":"per-class-paid","activated":true}
```

`licensed: true` —— **从浏览器同意到插件真的干活，全链路第一次走通。**

**新增测试**：平台 `test/plugin-auth-principal.test.ts`（11 项，真实 PG）。
平台全套 833 测试全绿。

---

## 实施记录（续）：界面未刷新的兜底（2026-09-21）

**现象**：用户走完浏览器授权（日志 `plugin authorize completed`、磁盘令牌已写入、
状态查询为 `C`、插件命令返回 `licensed:true`），但**切回 CogSeed 时界面仍显示
「已登录，还差一步」**，用户据此判断"没连上"。

**根因**：界面刷新依赖主进程广播 `packages:auth-changed`，实测该次广播**没有触发
渲染层重新查询**（无订阅记录、无随之而来的 `packages.ui.info`）。

**处置**：`src/renderer/modules/plugins.js` 增加**窗口焦点兜底** ——
从浏览器切回应用时重新查询并重渲染（节流 3 秒）。

> 选焦点而不是继续查推送：用户切回应用是**必然发生**的动作，
> 不依赖推送通道与时序；生产环境同样适用（学生看到旧状态会以为失败并反复重试）。

**遗留**：推送未到达渲染层的具体原因待查（preload 白名单已确认包含 `packages:`）。

---

## 实施记录（续）：第七处缺口 —— 对话路径读不到授权令牌（2026-09-21）

**这是最要命的一处**：前面所有工作都做完了，用户在对话里说「我的挑战有哪些」，
智能体回答"插件没有配置平台凭证（缺少 EDUSEED_* 三件套）"。

### 为什么"插件页显示已连接"却在对话里用不了

两条路径**凭据来源不同**：

| 路径 | 触发方式 | 凭据来源 |
|---|---|---|
| 插件自带 UI | 用户在插件页点按钮 → `packages.ui.invoke` | `plugin_ui.ts` 注入 env（**我改造过：认 OAuth 令牌 + 注入前刷新**）|
| **对话（智能体）** | 用户说一句话 → core-agent 调 skill → `bin/run-skill.cjs` | **`run-skill.cjs::injectPackageRuntimeSecrets` 读 `<pkg>.json` 里的明文 `api_key`** —— **完全不认识加密的 `<pkg>.oauth.json`** |

于是：授权成功、插件页显示"已连接"、`license-check` 也通过，
但**用户真正会用的那条路（对话）拿不到任何凭据**。

### 修法：主进程物化运行时凭据，`run-skill.cjs` 只做读取

不在 `run-skill.cjs` 里解密 oauth 文件，理由：
- 解密依赖 `util/crypto-vault` 的密钥派生约定（主进程内部协议），复制到 `bin/` 必漂移；
- **令牌刷新需要 Hub 会话与网络调用**，那是主进程职责，不该下沉到每次技能运行都跑一遍的脚本。

改为：

| 组件 | 职责 |
|---|---|
| `plugin_oauth_store.ts::writeRuntimeCredential` | 主进程把**当前有效**令牌物化到 `<pkg>.runtime.json`（0600，字段与旧配置同形 + `expires_at`） |
| `resolvePluginCredential` | 每次解析成功即覆盖物化（保证"当前有效"） |
| `handlePluginAuthorizeCallbackUrl` | 授权成功**立刻**物化（用户点完同意切回来就能在对话里直接用） |
| `disconnectPluginAuthorization` | 断开时**删除**物化文件（否则插件仍能用已撤销的令牌跑） |
| `run-skill.cjs` | **优先**读物化文件；过期则记 `oauth_expired` 诊断并回退旧配置 |
| `startBackgroundCredentialRefresh` | 启动时 + 每 **20 分钟**后台续期（访问令牌约 1 小时，留足余量），经 `boot_init.registerDeferred` 注册 |

### 真机验证（就是智能体刚才失败的那条命令）

```
COGSEED_UID=… node bin/run-skill.cjs eduseed-student-submit runtime -- list-challenges
[run-skill:secrets] {"reason":"injected_oauth","package":"eduseed-course-client","source":"oauth"}
[aix-course-plugin] cmd=list-challenges role=student student=2023108600023 from=student-companion-2023108600023
{"ok":true, "challenges":[E1 创建项目, E2 定义作品, E3 完成首版, E4 完善作品, E5 检查发布, E6 包装复用, 端到端试点挑战]}
```

**7 个挑战全部返回。** 另外验证：删除物化文件后**重启应用会自动重建**（后台续期生效）。

新增测试 9 项：物化字段与权限、授权后立刻物化、断开时删除、后台只对持令牌的包续期、
需要重新授权时不重试、续期不抛错。
