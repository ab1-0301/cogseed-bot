# Contracts: 会议产物自动沉淀

**Feature**: `009-meeting-output-archive` | **Date**: 2026-10-14

本功能有两类对外契约：**(A) 主进程内部模块契约**（feature 之间的调用边界）与
**(B) IPC 通道契约**（主进程 ↔ 渲染层，宪章 §I 规定 IPC 是唯一应用内通信路径）。
契约变更需同步更新本文件与 `data-model.md`。

---

## A. 模块契约

### A1 · `features/meeting_stage_events`

```ts
export type MeetingStage =
  | 'transcript_applied'        // 纠错已应用（run: draft → applied）
  | 'cleaned_copy_saved'        // 清理版另存（到知识库或到本地）
  | 'conclusion_confirmed'      // 纪要条目已确认
  | 'action_confirmed'          // 待办草稿已确认
  | 'action_discarded';         // 待办草稿已丢弃（沉淀方直接忽略，见 INV-2）

export type MeetingArtifactKind =
  | 'transcript' | 'corrected_transcript' | 'minutes' | 'actions';

export interface MeetingStageEvent { /* 字段见 data-model.md E1 */ }

export type MeetingStageListener = (event: MeetingStageEvent) => void;

/** 订阅环节完成事件。返回退订函数（幂等：重复调用安全）。 */
export function subscribeMeetingStages(listener: MeetingStageListener): () => void;

/** 派发环节事件。内部行为：
 *  - 事件 Object.freeze
 *  - 逐个 listener 包 try/catch，单个抛错只记日志、不影响其他 listener 与调用方
 *  - 无 listener 时不抛错、不阻塞
 * 契约：本函数 MUST NOT 向外抛异常（沉淀失败不得影响会议主流程，FR-004）。 */
export function emitMeetingStage(event: MeetingStageEvent): void;
```

**约束**：
- 调用方（会议域 feature）MUST 在**写入成功之后**调用 `emitMeetingStage`。
- `emitMeetingStage` MUST NOT 是 `async` —— 派发必须同步完成，沉淀的异步工作在监听者内部自行调度。

---

### A2 · `features/meeting_archive_target`

```ts
export interface ArchiveTarget { /* 字段见 data-model.md E2 */ }

/** 解析归档目标。
 *  优先级：显式指定（用户/会话级）> 会话空间归属 > 个人库默认。
 *  返回 Result：显式指定的库不可访问时 MUST 返回 ok:false，MUST NOT 静默回退。 */
export function resolveArchiveTarget(
  uid: string,
  input: { docKey: string; conversationId?: string; explicitLibrary?: string },
): Result<ArchiveTarget>;

/** 列出当前用户可选的知识库（供用户指定目标的 UI 使用）。 */
export function listSelectableLibraries(uid: string): Array<{ relPath: string; label: string; scope: 'global' | 'space'; spaceId?: string }>;
```

---

### A3 · `features/meeting_kb_precipitate`

```ts
export interface PrecipitationOutcome { /* 字段见 data-model.md E3 */ }

/** 沉淀一份会议产物。
 *  契约：
 *  - 幂等：同一 (uid, docKey, artifactKind, target) 重复调用不产生重复条目（FR-018/FR-021）
 *  - 不覆盖：不得改写目标已存在的条目（FR-005）
 *  - 不抛：失败以 outcome.failed 返回，不向调用方抛异常（FR-004）
 *  - 不迁移：目标改判时不移动既有条目（FR-011）
 *  - 事件触发与落点触发并发到达时收敛为一次（FR-032） */
export function precipitateMeetingArtifact(
  uid: string,
  event: MeetingStageEvent,
  trigger: PrecipitationOutcome['trigger'],
): Promise<PrecipitationOutcome>;

/** 终态兜底：扫该会话可归集的会议产物，补齐未沉淀者并报告三类计数。
 *  契约：覆盖 completed 与 cancelled（FR-033）；不写空占位（FR-016）。 */
export function sweepConversationMeetingArtifacts(
  uid: string,
  conversationId: string,
  trigger: 'terminal_sweep',
): Promise<PrecipitationOutcome[]>;

/** 列出可重试的失败项（读账本，按 data-model.md E4 的读取语义折叠已解决项）。 */
export function listRetryablePrecipitations(uid: string, docKey?: string): Promise<Array<{ docKey: string; artifactKind: string; targetRel: string; error: string; at: string }>>;

/** 重试单个失败项。契约：只影响该项，不牵动已成功项（FR-020）。 */
export function retryPrecipitation(uid: string, key: { docKey: string; artifactKind: string; targetRel: string }): Promise<PrecipitationOutcome>;

/** 注册 orchestrator（供 main/index.ts 在启动时调用），返回停止函数。 */
export function startMeetingPrecipitationOrchestrator(): () => void;
```

---

### A4 · 会议域各 feature 的**新增出口**（改动契约）

| 模块 | 新增 | 触发时机 |
|---|---|---|
| `features/transcript_correction_runs` | 在 run 状态变为 `applied` 后发出 `transcript_applied` | 写入成功后 |
| `features/meeting_conclusions` | 在条目 `confirmed` 写入成功后发出 `conclusion_confirmed` | 写入成功后 |
| `features/meeting_action_drafts` | 在 `confirmed` 后发出 `action_confirmed`；在 `discarded` 后发出 `action_discarded` | 写入成功后 |
| `features/meeting_doc` | 提供 `docKey → 可读会议名` 的查询（供文件名与展示；不得用于路径） | 只读 |

**契约约束**：以上新增出口 MUST NOT 改变各 feature 既有函数的返回值与副作用顺序；
事件发送失败（`emitMeetingStage` 内部已吞异常）MUST NOT 让这些函数返回失败。

---

## B. IPC 通道契约

沿用仓库既有形态：`handleInvoke` 分发，handler 形如 `(payload, ctx) => result`，
结果并入 `{ ok: true, ...result }`；抛错表示失败（`ipc/index.ts:7851-7862`）。

### B1 · `meeting.precipitation.status`（新增）

```ts
// 请求
{ docKey?: string }
// 响应
{
  ok: true,
  entries: Array<{
    docKey: string;
    artifactKind: 'transcript' | 'corrected_transcript' | 'minutes' | 'actions';
    targetRel: string;
    targetScope: 'global' | 'space';
    result: 'added' | 'skipped' | 'failed';
    reason?: string;
    at: string;
  }>,
  retryable: Array<{ docKey: string; artifactKind: string; targetRel: string; error: string; at: string }>,
}
```
**校验**：`docKey` 可选，非空时须为安全标识；仅返回**当前用户**的条目（FR-025）。

### B2 · `meeting.precipitation.retry`（新增）

```ts
// 请求
{ docKey: string; artifactKind: string; targetRel: string }
// 响应
{ ok: true, outcome: PrecipitationOutcome }
```
**校验**：三个字段必填；`targetRel` 须为该用户知识库内的安全相对路径；
**只重试指定项**（FR-020）。

### B3 · `meeting.precipitation.target.get` / `.set`（新增）

```ts
// get
{ docKey: string } → { ok: true, target: ArchiveTarget, libraries: Array<{ relPath, label, scope, spaceId? }> }
// set
{ docKey: string; libraryRelPath: string | null } → { ok: true, target: ArchiveTarget, note: string }
```
**契约**：`set` 传 `null` 表示清除显式指定、回到默认判定；
`note` MUST 说明"既有条目仍在原处"（FR-011），文案取自 i18n key，不得静默迁移。

### B4 · `meeting.precipitation.events`（新增，流式）

```ts
// 主 → 渲染 的推送事件（形态沿用既有 stream 通道约定）
{ type: 'precipitation', docKey: string, added: number, skipped: number, failed: number, targetLabel: string }
```
**用途**：驱动会话内非阻塞提示（FR-003）。
**契约**：MUST 为非阻塞推送，MUST NOT 要求渲染层确认；
文案键由渲染层按 `t(...)` 渲染（宪章 §IV）。

**实现前置（开放项 O1）**：若仓库已存在等价的通用提示通道，则**不新增本通道**，
改为复用既有通道；届时本契约相应删除并在 `tasks.md` 记录选择依据。

---

## C. 契约测试要求

| 契约 | 必测点 |
|---|---|
| A1 | 冻结不可变；单 listener 抛错不影响其他 listener 与调用方；无 listener 不抛；`action_discarded` 被沉淀方忽略 |
| A2 | 三级优先级；显式目标不可访问时返回失败**而非回退**；`meetingDirRelPath` 路径安全 |
| A3 | 幂等（重复调用条目数增量为 0）；不覆盖既有；失败不抛；并发双触发收敛为一次；终态兜底覆盖 `cancelled`；空产物不写占位 |
| A4 | 既有函数返回值与副作用顺序不变（回归） |
| B1–B3 | 参数校验；跨用户不可见；显式目标错误返回；`set(null)` 回默认 |
| B4 | 非阻塞；不污染会话记录与模型上下文 |
