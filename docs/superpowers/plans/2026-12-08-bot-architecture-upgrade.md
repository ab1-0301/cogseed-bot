# CogSeed BOT 整体架构升级实施计划

> 执行时按模块拆分实现和验证。以原版的业务结果和数据关系作为断言，用隔离配置跑真实入口。

**目标**　完成前端、Runtime、KSTAR、P3394、插件和存量数据的整体升级。

**架构**　从原版 `ea25dce9` 创建升级分支。主进程和 Renderer 从共享 IPC 契约接轨，逐域替换实现。切换前以同一批原版夹具对照旧结果与新结果。

**技术栈**　Electron、React 19、TypeScript、Vite、Zod、esbuild、MessagePort、better-sqlite3。

[总体设计](../specs/2026-12-08-bot-architecture-upgrade-design.md)

## 工作包与依赖

| 工作包 | 入口和代码落点 | 交付与验证 |
| --- | --- | --- |
| 1. 共享 IPC 与 React 工作台 | `src/main/ipc/personal-bot.ts`、`src/main/ipc/security.ts`、`src/shared/`、`src/renderer-next/` | 从线程与任务读取建立契约，再扩展发送、续办和审批。导航接入原助手、例程和插件。主进程以宿主当前账户调用原业务。用原版页的合成数据核对消息身份、过滤和分页，并覆盖真正的 Electron 构建。 |
| 2. Runtime 宿主与传输 | `src/main/features/cogseed_runtime/worker-process.ts`、`protocol.ts`、`src/main/features/cogseed_backend/` | 从现版 `KernelHost` 的 MessagePort 实现提取传输层，在同一请求／事件夹具上对照原 JSONL 生命周期。接上真实工具、审批、恢复与计时。确认任一请求只有一个执行 transport。 |
| 3. 业务状态迁移 | `src/main/paths.ts`、`src/main/features/cogseed_backend/migration-journal.ts`、`src/main/features/cogseed_backend/task-store.ts` | 先对线程、任务、未决审批和附件引用实现源到目标的可恢复导入。再纳入例程、KSTAR、P3394、插件和连接器。用原版文件形状覆盖重复执行、受损记录、自定义空间、跨账户拒绝和切换回退。收集差异再启动正式切换。 |
| 4. KSTAR | `src/main/features/kstar/task-closure.ts`、`formation-receiver.ts`、`src/main/features/recall/` | 先接 Runtime 与群组结束事件，再迁移复盘、版本、审阅和候选页面。用同一次任务贯穿正式复盘到新回合复用。审核拒绝、撤销、异步晚归和同一结果重复投递后均保留原规则。 |
| 5. P3394 | `src/main/features/p3394_bridge/app-wiring.ts`、`src/main/features/p3394_bridge/`、`src/main/features/p3394/` | 列出已注册通道与能力。协议适配器进入新主进程生命周期，按原协议关系绑定任务、消息、事件和回执。先做确定性回环，再做真实对端执行、取消和断线恢复。 |
| 6. 插件与配套能力 | `src/main/features/packages.ts`、`src/main/ipc`、新 Renderer 能力区 | 复用 `04cac15` 的插件审批、兼容与 OAuth 案例，在升级版宿主上核实包迁移、执行权限、授权、旧确认页回原会话。并覆盖连接器、技能、知识库、例程、产物和设置。 |
| 7. 整体候选验收 | 源码、签名候选安装包、平台夹具 | 将前述范围集成于同一候选提交，运行旧行为对照、迁移回放、macOS 与 Windows 实机和回退。记录结果及适用范围。 |

工作包 1 定出界面契约。工作包 2 和 3 按同一身份规则接 Runtime 与任务存储。工作包 4、5 使用 2、3 提供的终态和身份关联合约。工作包 6 使用 1、2、3 的接缝。所有模块集成后验收。

## 首个可验证改动

- [x] 在 `test/main/features/personal_bot_thread.test.ts` 添加一条通过现有 `personal_bot.thread_page` IPC handler 读取原版 JSONL 历史的用例，核对合法过滤、原消息和来源 ID，拒绝带冲突空间值的全空间过滤。
- [x] 在 `src/shared/personal-bot-thread-contract.ts` 定义同时供主进程和后续 Renderer 使用的请求与结果 Zod 契约。全空间和指定空间为不同变体。指定空间允许 `null`；读取限额为 1 至 100；保留已有 cursor。主进程沿用权威读取服务及宿主账号检查。
- [x] 首轮只运行线程历史这一测试文件，缺口是新 IPC 契约与原 JSONL 历史、游标、空间保护间的兼容性。先确认新增用例能失败，补实现后回归该文件。类型检查用于验证共享契约和真实返回形状。
- [ ] 建立下一份 React 工作台实施分解，把共享读取契约接入真实 Renderer，再接发送、续办和审批。验收用例明确读取数据和执行数据各自从哪里提供。

## Runtime 传输进度

- [x] 在 `worker.ts` 将执行分发从标准输入输出中提取为可注入传输接口。原 JSONL 作为同一实现的默认传输。
- [x] `worker-entry.ts` 支持 Electron Utility Process 的单次 MessagePort 连接和关闭。合成夹具运行原 worker 入口，核对握手版本、请求与会话 ID、结果和关闭。
- [ ] 在 `src/main/features/cogseed_runtime/worker-process.ts` 将宿主 service 接上真实 Utility Process，沿用并验证原宿主工具回调、AbortSignal、崩溃恢复及关闭。将 Node／Electron-as-Node 测试与真实 Electron 启动分别纳入验证。完成前保留原生产宿主传输。

## 当前验证

- 原版线程 IPC 与 JSONL 历史回归 25 项通过，包含原始消息和会话 ID、分页、空间、账户切换及冲突过滤。
- Runtime 定向回归 6 项通过，覆盖旧 JSONL 进程、Node MessagePort 及真实 Electron Utility Process 合成任务。
- `npm run typecheck`、改动范围 ESLint 和 `git diff --check` 已通过。
- 当前只完成共享读取契约与 worker 接收侧传输。React 生产入口、宿主切换、SQLite 存量迁移、KSTAR、P3394 和整体验收仍待实施。
