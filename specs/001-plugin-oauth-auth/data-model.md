# Phase 1 Data Model: 插件接入授权改造

**Feature**: `001-plugin-oauth-auth` | **Date**: 2026-09-20

> 存储位置：**PostgreSQL 独立 schema** `plugin_auth`
> 表结构参照 Hub 账号服务的生产实现（GitLab `cogseed-hub` project 680），
> 表名前缀 `plugin_auth_` 以与现有 `feishu_mirror` 及后续多租户表隔离。

---

## 0. 存储层前置事实【2026-09-20 实测核实】

| 项 | 结论 | 依据 |
|---|---|---|
| PG 是否已部署 | ✅ **已部署并配置** | 生产 `ENV_FILE` 中 `PG_DSN` 存在 |
| 连接串 | `postgresql://nseap:***@127.0.0.1:**5433**/nseap` | 同上（密码已打码） |
| 读模式 | ✅ `PG_READ_MODE=pg` 已开启 | 同上 |
| ⚠️ 端口不一致 | 实际 **5433**；但 `DEPLOYMENT.md` §2 与 `deploy/prep-postgres.sh` 默认值写 **5432** | 须修正文档与脚本 |
| 🔴 **连接失败语义冲突** | 现有 PG 层是 **fail-silent**；本特性要求 **fail-closed** | 见下方红线 |

### 🔴 红线：授权模块不得复用现有 PG 降级语义

现有实现（两处原文）：

```
lib/server/pg-db.ts:2    PG_DSN 未配置时整体禁用（no-op），业务零影响
lib/server/pg-shadow.ts:4 全部 no-op 降级：无 PG_DSN / PG 不可达时静默跳过，绝不影响主流程
```

**这两处语义适用于镜像/缓存类旁路，但绝不适用于授权。**

授权模块必须：

1. 使用独立的 `lib/server/oauth/db/connection.ts`，**不复用** `pg-db.ts` / `pg-shadow.ts`
2. 连接失败时**抛错**，不返回 `null`、不静默跳过
3. 授权链路整体 **fail-closed**：PG 不可用 → **拒绝授权**（返回服务不可用）
4. 区分「PG 未配置」与「PG 不可用」两种状态（前者不应出现在生产；后者必须告警）

> **理由**：授权是权限判定。判定链路上任何一环不可用时，"放行"与"静默失败"都会直接造成
> 付费内容泄露或学员无法学习。RFC 9700 与项目宪法均要求凭据校验 fail-closed。

---

## 1. 实体总览

```text
  ┌──────────────────────┐
  │  CogSeed 账号         │  （外部：Hub 账号服务，本 schema 只存 account_id 引用）
  └───────────┬──────────┘
              │ 1
              │
              │ N                    ┌──────────────────────┐
  ┌───────────▼──────────┐   N   1   │  课程学员身份（学号）  │
  │ plugin_auth_bindings │───────────│  （外部：飞书 Students │
  │  接入关系             │           │    表 / 班级注册表）    │
  └───────────┬──────────┘           └──────────────────────┘
              │ 1
              │
              │ N
  ┌───────────▼──────────┐
  │ plugin_auth_sessions │  授权会话（一对令牌哈希 + 设备）
  └───────────┬──────────┘
              │ 1
              │
              │ N
  ┌───────────▼──────────┐
  │plugin_auth_rotations │  刷新轮换记录（重放检测）
  └──────────────────────┘

  流程性实体（短生命周期）：
  ┌──────────────────────┐        ┌──────────────────────┐
  │ plugin_auth_states   │───────▶│  plugin_auth_codes   │
  │ 授权请求（防CSRF+PKCE）│  1   1  │  一次性授权码         │
  └──────────────────────┘        └──────────────────────┘

  横切：
  ┌──────────────────────┐
  │ plugin_auth_audit    │  审计事件（append-only）
  └──────────────────────┘
```

---

## 2. 表定义

### 2.1 `plugin_auth_bindings` —— 接入关系（核心新增实体）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `binding_id` | TEXT | PK | |
| `account_id` | TEXT | NOT NULL | CogSeed 账号 ID（来自 Hub `/me`） |
| `person_id` | TEXT | **NOT NULL, UNIQUE** | 课程身份（学号/工号） |
| `role` | TEXT | NOT NULL, CHECK IN (`student`,`teacher`) | 生效身份类型 |
| `status` | TEXT | NOT NULL, DEFAULT `active`, CHECK IN (`active`,`revoked`) | |
| `bound_at` | TEXT | NOT NULL | ISO 8601 |
| `revoked_at` | TEXT | | |
| `revoke_reason` | TEXT | | `user_unbind` / `admin_revoke` / `rebind` |

```sql
CREATE UNIQUE INDEX idx_plugin_auth_person_active
  ON plugin_auth_bindings(person_id) WHERE status = 'active';
CREATE INDEX idx_plugin_auth_bindings_account
  ON plugin_auth_bindings(account_id);
```

**校验规则**（对应 FR-014）：

| 规则 | 实现 |
|---|---|
| 一个学号同时只被一个账号接入 | `person_id` 上的**部分唯一索引**（仅 `status='active'`） |
| 冲突时报错而非静默覆盖 | 插入前显式查询 + 唯一约束兜底；违反返回 `PERSON_ALREADY_BOUND` |
| 换绑必须显式操作 | 换绑 = 旧记录置 `revoked` + 新记录插入，**同一事务内完成** |
| 账号可关联多个身份 | `account_id` 上无唯一约束 |
| 同一时刻仅一个身份生效 | 由 `person_id` 唯一索引 + 会话表记录 `binding_id` 共同保证 |

---

### 2.2 `plugin_auth_sessions` —— 授权会话

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `session_id` | TEXT | PK | |
| `account_id` | TEXT | NOT NULL | |
| `binding_id` | TEXT | NOT NULL, REFERENCES bindings | **会话绑定的生效身份** |
| `device_id` | TEXT | NOT NULL | 客户端设备稳定 ID |
| `access_token_hash` | TEXT | NOT NULL | SHA-256 十六进制 |
| `refresh_token_hash` | TEXT | NOT NULL | SHA-256 十六进制 |
| `access_expires_at` | TEXT | NOT NULL | |
| `refresh_expires_at` | TEXT | NOT NULL | |
| `status` | TEXT | NOT NULL, DEFAULT `active`, CHECK IN (`active`,`revoked`,`expired`) | |
| `created_at` | TEXT | NOT NULL | |
| `revoked_at` | TEXT | | |
| `revoked_reason` | TEXT | | `user_logout` / `refresh_replay` / `user_unbind` / `admin_revoke` / `device_revoked` |
| `user_agent` | TEXT | | 客户端版本信息（**不含令牌**） |

```sql
CREATE UNIQUE INDEX idx_plugin_auth_access_hash  ON plugin_auth_sessions(access_token_hash);
CREATE UNIQUE INDEX idx_plugin_auth_refresh_hash ON plugin_auth_sessions(refresh_token_hash);
CREATE INDEX idx_plugin_auth_sessions_account ON plugin_auth_sessions(account_id);
CREATE INDEX idx_plugin_auth_sessions_device  ON plugin_auth_sessions(device_id);
```

**令牌参数**（对齐 Hub 生产实现与 RFC 9700）：

| 项 | 值 | 依据 |
|---|---|---|
| `access_token` 形态 | `pat_` + `randomBytes(32).toString("base64url")` | 不透明令牌 |
| `refresh_token` 形态 | `prt_` + `randomBytes(32).toString("base64url")` | 同上 |
| 落库 | 仅 SHA-256 十六进制 | **明文绝不落库** |
| access 有效期 | **3600 秒**，**加 ±10% 抖动** | 对齐 Hub；抖动削峰 |
| refresh 有效期 | **30 天** | 对齐 Hub |

---

### 2.3 `plugin_auth_states` —— 授权请求状态

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `state_hash` | TEXT | PK | SHA-256 |
| `code_challenge` | TEXT | NOT NULL | PKCE challenge（S256） |
| `code_challenge_method` | TEXT | NOT NULL, CHECK = `S256` | **只接受 S256** |
| `client_id` | TEXT | NOT NULL | 固定为客户端标识 |
| `redirect_uri` | TEXT | NOT NULL | 必须命中白名单（精确匹配） |
| `hub_token_hash` | TEXT | | Hub 令牌哈希（用于校验同一请求） |
| `expires_at` | TEXT | NOT NULL | 签发 + **600 秒** |
| `created_at` | TEXT | NOT NULL | |

```sql
CREATE UNIQUE INDEX idx_plugin_auth_states_hash ON plugin_auth_states(state_hash);
CREATE INDEX idx_plugin_auth_states_expires ON plugin_auth_states(expires_at);
```

**一次性消费**：校验并删除在同一语句内完成，天然防重放：

```sql
DELETE FROM plugin_auth_states
 WHERE state_hash = $1 AND expires_at > $2
RETURNING code_challenge, code_challenge_method, redirect_uri, hub_token_hash;
```

**校验规则**：

| 规则 | 依据 |
|---|---|
| `redirect_uri` 必须**精确字符串匹配**白名单 | RFC 9700 §2.1：*"authorization servers MUST utilize exact string matching"* |
| `code_challenge_method` 只接受 `S256` | RFC 9700 §2.1.1：`plain` 会暴露 verifier |
| `code_challenge` 必须**逐请求唯一** | RFC 9700 §2.1.1：*"PKCE challenge ... MUST be transaction-specific"*；服务端检测常量 challenge |

---

### 2.4 `plugin_auth_codes` —— 一次性授权码

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `code_hash` | TEXT | PK | SHA-256 |
| `state_hash` | TEXT | NOT NULL | **绑定签发它的 state** |
| `account_id` | TEXT | NOT NULL | |
| `binding_id` | TEXT | NOT NULL | 已确定的生效身份 |
| `expires_at` | TEXT | NOT NULL | 签发 + **600 秒** |
| `consumed_at` | TEXT | | 非空即已使用 |
| `created_at` | TEXT | NOT NULL | |

**三重校验**（任一不满足即拒绝）：

1. `consumed_at IS NULL` —— 未使用过
2. `expires_at > now()` —— 未过期
3. `state_hash` 与换令牌请求携带的 state **匹配**

---

### 2.5 `plugin_auth_rotations` —— 刷新轮换记录（重放检测）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `refresh_token_hash` | TEXT | PK | 已使用过的刷新令牌哈希 |
| `account_id` | TEXT | NOT NULL | |
| `rotated_at` | TEXT | NOT NULL | |

**重放处理逻辑**（对齐 Hub 生产实现）：

```text
刷新请求到达 → 计算 refresh_token 的 SHA-256
    ↓
查 plugin_auth_rotations
    ├─ 命中 → 【判定为重放】撤销该 account_id 名下【全部】active 会话，
    │         写审计 session.revoked_all(reason=refresh_replay)，返回 401
    └─ 未命中 → 正常轮换：
                ① 加行锁读取会话（FOR UPDATE）
                ② 校验会话/设备/账号三态均为 active
                ③ 校验 refresh 未过期
                ④ 本令牌哈希写入 rotations
                ⑤ 换发新 access + 新 refresh（覆盖哈希与过期时间）
                ⑥ 写审计 session.refreshed
```

> **取舍说明**：检测到重放时撤销的是**该账号全部会话**，而非仅被窃的那一个。
> 这是「宁可让用户重新登录，也不放过可能的窃取」的选择（Hub 同款）。

---

### 2.6 `plugin_auth_audit` —— 审计事件

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `event_id` | TEXT | PK | |
| `account_id` | TEXT | | 可为空（如 system 事件） |
| `action` | TEXT | NOT NULL | 见下方事件清单 |
| `actor` | TEXT | NOT NULL, CHECK IN (`user`,`admin`,`system`) | |
| `actor_id` | TEXT | | |
| `details` | TEXT | NOT NULL, DEFAULT `'{}'` | JSON；**不得含令牌** |
| `ip_address` | TEXT | | |
| `user_agent` | TEXT | | |
| `created_at` | TEXT | NOT NULL | |

**事件清单**：

| action | 触发时机 | actor |
|---|---|---|
| `oauth.authorize_started` | 授权请求受理 | user |
| `oauth.authorize_denied` | 用户拒绝授权 | user |
| `oauth.authorize_failed` | 资格校验失败（记录原因分类） | system |
| `binding.created` | 接入关系建立 | user |
| `binding.revoked` | 接入关系解除 | user / admin |
| `binding.conflict` | 学号已被占用 | system |
| `session.issued` | 会话签发 | system |
| `session.refreshed` | 令牌轮换成功 | system |
| `session.revoked` | 单会话撤销 | user / admin |
| `session.revoked_all` | 全部会话撤销（重放检测 / 账号级操作） | system / admin |
| `session.expired` | 会话过期 | system |

**脱敏红线**：`details` 字段**禁止**出现令牌明文、密码、完整手机号。

---

## 3. 状态机

### 3.1 接入关系（binding）

```text
                    ┌──────────────┐
     首次授权成功    │    active    │
   ────────────────▶│              │
                    └──────┬───────┘
                           │
         ┌─────────────────┼─────────────────┐
         │                 │                 │
    用户主动解绑      管理员撤销          换绑（新身份）
         │                 │                 │
         ▼                 ▼                 ▼
   ┌──────────────────────────────────────────┐
   │              revoked                     │
   │  revoke_reason: user_unbind /            │
   │                 admin_revoke / rebind    │
   └──────────────────────────────────────────┘
```

### 3.2 授权会话（session）

```text
   ┌────────┐   刷新成功（轮换）    ┌────────┐
   │ active │◀────────────────────│ active │
   └───┬────┘                     └────────┘
       │
       ├── 用户登出 ──────────────▶ revoked (user_logout)
       ├── 检测到重放 ────────────▶ revoked (refresh_replay)  【账号全部会话】
       ├── 解绑接入关系 ──────────▶ revoked (user_unbind)
       ├── 管理员撤销 ────────────▶ revoked (admin_revoke)
       ├── 设备被撤销 ────────────▶ revoked (device_revoked)
       └── refresh 过期 ──────────▶ expired
```

### 3.3 授权请求（一次性流转）

```text
  [客户端发起]
       │
       ▼
  states 写入（含 PKCE challenge）
       │
       ▼
  [用户在授权页]
       ├── 拒绝 ──────────────▶ authorize_denied，state 保留至过期
       ├── 资格校验失败 ──────▶ authorize_failed，返回对应态（非错误码）
       └── 同意
              │
              ▼
       codes 写入（绑定 state）
              │
              ▼
  [客户端回调] ──▶ token 端点：校验 code + state + code_verifier
              │
              ├── 任一校验失败 ──▶ 拒绝（fail-closed）
              └── 全部通过
                     │
                     ▼
              签发会话 + 令牌，codes.consumed_at 落值
```

---

## 4. 与现有数据的关系

| 现有数据 | 位置 | 本特性的关系 |
|---|---|---|
| **课程席位** | 飞书 Licenses 表 | **只读引用**。资格判定仍走现有 `checkCourseLicense`；本特性不修改席位数据 |
| **学生/教师名单** | 飞书 Students / Teachers 表 | **只读引用**。学号有效性校验走现有链路 |
| **班级注册表** | 平台 `lib/server/classes.ts` | **只读引用**。用于解析身份对应的课程 |
| **`feishu_mirror`** | PostgreSQL（现有） | **互不干扰**。本特性使用独立 schema，不改镜像表，不改读路径 |
| **CogSeed 账号** | Hub 账号服务（PG，独立实例） | **只存 `account_id` 引用**，不复制账号数据 |
| **旧 API Key** | 飞书 `api_key_hash` 字段 | **迁移期并存**，切换完成后由开关关闭 |

> **不存在跨库外键**。跨系统引用（账号、学号、席位）一律以 ID 引用，不做数据库级约束，
> 由服务层校验。理由：这些实体分布在不同存储中，且现有链路已承担校验职责。

---

## 5. 索引与容量

| 表 | 预估行数（28 人） | 预估行数（1000 人） | 主要索引 |
|---|---|---|---|
| `plugin_auth_bindings` | 28 | 1000 | `person_id`（unique partial） |
| `plugin_auth_sessions` | ~35 | ~1300 | `access_token_hash` / `refresh_token_hash`（unique） |
| `plugin_auth_states` | 瞬时（TTL 10min） | 瞬时 | `state_hash`（PK） |
| `plugin_auth_codes` | 瞬时（TTL 10min） | 瞬时 | `code_hash`（PK） |
| `plugin_auth_rotations` | ~100/月 | ~4000/月 | `refresh_token_hash`（PK） |
| `plugin_auth_audit` | ~500/月 | ~20000/月 | `account_id` / `created_at` |

**清理策略**：

- `plugin_auth_states` / `plugin_auth_codes`：每次写入前清理已过期行（沿用 Hub 的写法）
- `plugin_auth_rotations`：保留 **35 天**（略长于 refresh 有效期 30 天），定时清理
- `plugin_auth_audit`：保留 **180 天**，定时归档

> 在 2C4G 单机上，上述体量对 PostgreSQL 压力可忽略。
