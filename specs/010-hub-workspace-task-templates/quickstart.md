# Quickstart: S5 模板验证指南

用来验证功能端到端可用。实现细节见 [plan.md](plan.md) 和 tasks.md，契约见 [contracts/](contracts/)。

## 前置

- 客户端：worktree `~/Desktop/mate-agent-s5`，分支 `feat/s5-hub-templates`，基于最新 `origin/develop`。
- Hub：本地联调环境按本机私有 SOP 启动（`~/Desktop/cogseed-local-joint/本地联调SOP.md`）；Hub 模板接口没就绪之前，用单测里的模拟响应。
- 测试数据（Hub 运营台发布）：
  - 空间模板 A：引用 1 个内置角色模板、1 个**未安装**的 Hub 技能；Hub 传 `project_dir: required` 以验证客户端降级为可选；指令含 2 处留空。
  - 任务模板 B：每日，主智能体执行（不指定执行智能体），正文描述读取腾讯会议转写，Hub 响应可带 `tencent-meeting` 前置条件以验证客户端忽略，内容含 1 处留空。
  - 任务模板 C：单次。

## 自动化检查

```bash
npm run typecheck
npm run lint
npm run template-refs:manifest:check
npm run test:js -- test/main/features/template_refs.test.ts test/main/features/template_catalog.test.ts test/main/features/spaces.test.ts test/main/features/auto_tasks.test.ts test/main/features/auto_tasks-sync.test.ts test/main/features/connectors test/main/features/security test/renderer
```

另外要跑一遍 Develop Gate 的全部步骤（以 `.github/workflows/develop-gate.yml` 为准）。

注意：测试只用 `npm run test:js -- <paths>`（定向）或有理由时的 `npm test`（全量），不要直接用 `npx vitest`：仓库脚本负责切换 better-sqlite3 的 ABI，绕开它会让依赖数据库的测试报 `ERR_DLOPEN_FAILED`（AGENTS.md）。

## 端到端场景（macOS、Windows 各一遍）

| # | 操作 | 预期 | 对应 |
|---|---|---|---|
| 1 | 登录，打开「从模板创建」 | A 与内置场景同组，没有来源标签，也没有「角色模板」分组 | US1-1 |
| 2 | 选 A，不改任何内容、不选目录，直接点创建 | 不因目录阻断；弹确认框列出未安装的技能，安装后使用空间内部工作目录创建 | US1-4/5 |
| 3 | 重新选 A，主动选目录后创建 | 沿用信任确认；创建后绑定该目录；「空间设置」最下面有来源一行 | US1-4/8 |
| 4 | 在空间里完成一次真实任务 | 正常完成 | SC-001 |
| 5 | 断网后重复步骤 3 | 安装失败，不创建空间，可以重试；恢复网络后重试，只补装没装上的 | US1-6 |
| 6 | 「从模板快速添加」选 B，留空处不替换就点创建 | 底部提示，选中第一处留空，不创建 | US2-2 |
| 7 | 替换留空；腾讯会议未连接时点创建 | 表单不显示连接器标签或连接门禁，允许创建；任务依赖快照没有 `connector_types` | US2-5/6 |
| 8 | 连接腾讯会议，不勾选启用，点创建；把时间设成 2 分钟后 | 到点不执行 | SC-003 |
| 9 | 时间点过去之后再启用 | 不立即执行；在下一个时间点由调度器自动执行，结果会话可以查看 | US2-7/8 |
| 10 | 保持腾讯会议未连接，等下一个时间点 | 调度器仍启动主智能体，不生成模板级连接器跳过；主智能体真正尝试读取会议时沿用既有连接提示 | US3-2 |
| 11 | 选 C，不选日期就点创建；再选一个过去的时间 | 两次都被拦住 | US2-3 |
| 12 | 退出登录，打开两个模板列表 | 只显示内置部分，加一条登录提示 | US4-2 |
| 13 | 在 Hub 停用 A | 列表里不再出现 A；步骤 3 建好的空间不变，也没有任何提示 | US5-1 |
| 14 | 31 号的每月任务、休眠后唤醒、应用重启 | 按现有补执行规则：唤醒后补、当天晚开补当天、更早的不补 | SC-008 |

结果写进 `implementation-notes.md`：逐项标明通过、失败或没测，并注明是在哪个平台上测的。只是下载成功或手动试运行，不算定时触发通过。
