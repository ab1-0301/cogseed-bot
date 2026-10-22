# Quickstart 验证指南：插件接入授权改造

**Feature**: `001-plugin-oauth-auth` | **Date**: 2026-09-20

> 本文件是**验证与运行指南**，不是实现文档。
> 实现细节见 `plan.md` 与后续 `tasks.md`；接口细节见 `contracts/`。

---

## 0. 前置条件

| 项 | 要求 |
|---|---|
| 环境 | 已连公司 VPN（访问 GitLab `10.1.12.6`）；可访问 `cogseed-open.bonc.com.cn` |
| 平台 | EduSeed 运行中；PostgreSQL 可写（独立 schema 已建表） |
| 客户端 | CogSeed 客户端已构建，且已注册 `cogseed://` 协议 |
| 插件 | `eduseed-course-client` 已安装（**不需要任何改动**） |
| 账号 | 一个 CogSeed 账号；一个已授予课程席位的学号；一个**未**授予席位的学号（用于负向验证） |

---

## 1. 冒烟验证（5 分钟）

按顺序执行，每步都有明确的预期结果。

### S1 — 未接入用户被正确引导（对应 US1 / FR-002）

```
操作：打开 CogSeed → 在对话中说「看看我的挑战」
预期：
  ✅ 返回【可点击的接入引导卡片】，而不是纯文本错误
  ✅ 卡片文案包含「需要先完成授权」与步骤说明
  ✅ 点击后浏览器打开授权页
  ❌ 不得出现任何错误码
```

### S2 — 完整授权链路（对应 US1 / FR-001~005）

```
操作：点击「开始授权」→ 浏览器中登录 CogSeed 账号 → 跳回客户端
预期：
  ✅ 客户端界面显示「已登录 {昵称}，还差一步」
  ✅ 提示只有一个动作按钮（不得同时要求两件事）
操作：点击「去确认」→ 授权页输入学号+密码 → 点「同意授权」
预期：
  ✅ 跳回客户端，界面显示已授权
  ✅ 再次说「看看我的挑战」→ 正常返回课程数据
```

### S3 — 日常使用零打扰（对应 US2 / SC-002）

```
操作：连续 5 次使用插件功能
预期：
  ✅ 全程【无任何授权提示】
  ✅ 无重复授权请求
```

### S4 — 换设备免重复（对应 US3 / FR-008）

```
操作：在第二台设备登录同一 CogSeed 账号 → 使用插件
预期：
  ✅ 直接可用，【不需要重新输入学号密码】
  ✅ 回到设备 A，状态不受影响
```

### S5 — 付费墙有出路（对应 US4 / **SC-004 硬门**）

```
操作：用一个【无课程席位】的账号走完整授权
预期：
  ✅ 呈现「这门课需要合作账号才能使用」
  ✅ 同时呈现【出路按钮】（联系开通）
  ❌ 【不得】出现任何技术错误码（SEAT_NOT_LICENSED 等）
  ✅ 点击出路按钮 → 埋点事件 plugin_auth.paywall_cta_clicked 被记录
```

### S6 — 资格撤销后立即失效（对应 US5 / **SC-007 硬门**）

```
操作：在后台撤销某学员席位 → 立即让该学员使用插件
预期：
  ✅ 访问被拒绝，说明原因
  ✅ 从撤销到拒绝的时间 ≤ 60 秒（SC-007）
  ❌ 不得继续返回任何课程数据
```

---

## 2. 契约验证

### C1 — PKCE 强制校验（RFC 9700 §2.1.1 MUST）

```bash
# 用错误的 code_verifier 换令牌 → 必须失败
curl -s -X POST https://cogseed-open.bonc.com.cn/edu/oauth/token \
  -H 'Content-Type: application/json' \
  -d '{"grant_type":"authorization_code","code":"<真实码>","code_verifier":"wrong","client_id":"cogseed-desktop","redirect_uri":"cogseed://plugin/authorize/callback"}'

预期：{"ok":false,"error":{"code":"INVALID_GRANT", ...}}
❌ 绝不允许成功
```

### C2 — PKCE 降级攻击防护（RFC 9700 §2.1.1 MUST）

```bash
# 授权请求【不带】code_challenge，换令牌时【带】code_verifier → 必须失败
预期：{"ok":false,"error":{"code":"INVALID_GRANT", ...}}
```

### C3 — redirect_uri 精确匹配（RFC 9700 §2.1 MUST）

```bash
# 以下变形【全部】必须被拒绝：
#   cogseed://plugin/authorize/callback/
#   cogseed://plugin/authorize/callback?extra=1
#   cogseed://plugin/authorize/callbackX
#   cogseed://PLUGIN/authorize/callback
预期：全部返回 INVALID_REDIRECT_URI 或 400
```

### C4 — 刷新令牌轮换

```bash
# 用同一个 refresh_token 连续调用两次 /oauth/refresh
第一次 → 200，返回新 access + 新 refresh
第二次 → 401 {"code":"TOKEN_REPLAY_DETECTED"}
         且该账号全部会话被撤销
预期：符合，且审计表出现 session.revoked_all (reason=refresh_replay)
```

### C5 — 学号唯一绑定（FR-014）

```sql
-- 用账号 B 尝试绑定已被账号 A 绑定的学号
预期：409 PERSON_ALREADY_BOUND
-- 数据库层面兜底验证：
INSERT INTO plugin_auth_bindings (...) VALUES (..., '已被占用的学号', ..., 'active');
预期：违反唯一索引 idx_plugin_auth_person_active，插入失败
```

### C6 — 撤销幂等（RFC 7009）

```bash
# 对同一个会话连续调用两次 /oauth/revoke
预期：两次都返回 200（第二次 revoked_sessions=0）
```

---

## 3. 安全验证

### SEC1 — 令牌不泄露

```
检查项：
  ✅ 服务端数据库：access/refresh 仅存 SHA-256 哈希，无明文
  ✅ 服务端日志：grep 令牌前缀（pat_ / prt_）无命中
  ✅ 客户端渲染层：DevTools 中无法看到令牌
  ✅ 客户端日志文件：无令牌
  ✅ 审计表 details 字段：无令牌
  ✅ 授权页 URL：hub_token 已从地址栏清除（history.replaceState）
```

### SEC2 — 授权页不可被嵌套（Clickjacking，RFC 9700 §4.16）

```bash
curl -sI https://cogseed-open.bonc.com.cn/edu/oauth/authorize?... | grep -i x-frame-options
预期：X-Frame-Options: DENY 或 CSP frame-ancestors 'none'
```

### SEC3 — Referrer 策略（RFC 9700 §4.2）

```bash
curl -sI https://cogseed-open.bonc.com.cn/edu/oauth/authorize?... | grep -i referrer-policy
预期：Referrer-Policy: no-referrer
```

### SEC4 — 开放重定向（RFC 9700 §4.11）

```
操作：构造 authorize 请求，redirect_uri 指向外部域名
预期：400 拒绝，【不得】发生任何跳转
```

### SEC5 — 直连 API 绕过插件

```bash
# 不带任何凭据直接调课程数据 API
curl -s https://cogseed-open.bonc.com.cn/edu/api/challenges
预期：401 / 403，【不得】返回课程数据
```

---

## 4. 迁移验证（对应 FR-018）

### M1 — 开关可回滚

```
操作：关闭授权总开关
预期：
  ✅ 新流程停止放量
  ✅ 既有方式恢复可用（存量用户不受影响）
  ✅ 【无需发布代码】即可完成
```

### M2 — 分阶段放量

```
操作：按用户维度灰度（内部验证 → 小比例 → 全量）
预期：
  ✅ 每一阶段可独立停止
  ✅ 关闭开关后已授权用户的会话正确处理（依据设计：保留或撤销）
```

### M3 — 存量学员切换（FR-018 决议）

```
操作：对首批 5 名学员执行一次性重新接入
预期：
  ✅ 24 小时内 100% 完成（SC-008）
  ✅ 切换期间无人因接入失败而错过作业提交
  ✅ 切换完成后旧方式关闭
```

---

## 5. 平台兼容性验证（宪法 V 要求）

| 平台 | 必须验证 |
|---|---|
| macOS (arm64) | 深链唤起、冷启动回调、浏览器跳转 |
| macOS (x64) | 同上 |
| Windows | 深链唤起、注册表协议注册、冷启动回调 |

> 依宪法 V：*"macOS/Windows 的平台分支必须分别验证；未执行的检查必须明确记录。"*

---

## 6. 测试命令

```bash
# ── 平台侧 ──
cd nseap-platform
node --import tsx --test test/oauth/*.test.ts

# ── 客户端侧 ──
cd cogseed-dev
npm run typecheck
npm test

# ── 契约形状校验（如需）──
# 按 contracts/authorization-endpoints.md 的请求/响应形状逐项核对
```

---

## 7. 上线门禁（逐项确认）

- [ ] S1 ~ S6 冒烟全通过
- [ ] C1 ~ C6 契约全通过
- [ ] SEC1 ~ SEC5 安全全通过
- [ ] M1 ~ M3 迁移可回滚已验证
- [ ] macOS / Windows 平台分别验证
- [ ] **SC-004 硬门**：付费墙用户 100% 看到出路，0% 看到错误码
- [ ] **SC-007 硬门**：撤销到切断 ≤ 60 秒
- [ ] 服务端日志脱敏抽查通过
- [ ] 回滚演练：关闭开关后系统正常

---

## 8. 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| 1.0.0 | 2026-09-20 | 初版 |
