# Phase 1 Data Model: 会议产物自动沉淀

**Feature**: `009-meeting-output-archive` | **Date**: 2026-10-14 | **Plan**: [plan.md](./plan.md)

本文件的实体全部是**主进程内部的数据结构**（无数据库 schema 变更、无云同步格式变更）。
字段名遵循仓库既有风格（snake_case 用于跨进程/持久化，camelCase 用于内存对象）。

---

## E1 · `MeetingStageEvent` —— 环节完成事件（内存，不可变）

**来源**：会议域 feature 在写入成功后构造并派发。
**生命周期**：构造即 `Object.freeze`；仅存活于派发调用栈，不持久化。

| 字段 | 类型 | 必填 | 说明 | 校验规则 |
|---|---|---|---|---|
| `stage` | `'transcript_applied' \| 'cleaned_copy_saved' \| 'conclusion_confirmed' \| 'action_confirmed' \| 'action_discarded'` | 是 | 环节标识 | 必须是枚举内值；未知值视为编程错误，**不派发** |
| `uid` | `string` | 是 | 用户标识 | 非空；不透明路径段，仅用于定位数据域，**不得**写入日志正文 |
| `docKey` | `string` | 是 | 会议稳定标识（`docKeyForDocId` 派生） | 非空；已由 `docKeyForDocId` 安全化（`[A-Za-z0-9._-]`、无首字符点/下划线/横线、≤80 字符 + 10 位 sha1） |
| `docId` | `string` | 否 | 原始文档标识（用于可读展示与溯源） | 非空字符串；不直接用作路径 |
| `conversationId` | `string` | 否 | 触发环节的会话（用于终态兜底关联与目标判定） | 非空；不用于命名目录 |
| `artifactKind` | `'transcript' \| 'corrected_transcript' \| 'minutes' \| 'actions'` | 是 | 产物类别 | 必须是枚举内值 |
| `sourceAbsPath` | `string` | 否 | 已落盘成果的绝对路径（若该环节已产出文件） | 必须为绝对路径；沉淀前重新 stat 校验存在与 size>0 |
| `sourceText` | `string` | 否 | 尚未落盘的内容（如清理版由渲染层传来的正文） | 与 `sourceAbsPath` **二者至少一个存在**；两者都存在时以 `sourceAbsPath` 为准 |
| `confirmed` | `boolean` | 是 | 该产物是否已被用户确认 | 决定是否带"未确认"标注（FR-024） |
| `version` | `string` | 否 | 版本标记（如 run id、v002） | 非空时用于文件名后缀；缺省则不加 |
| `at` | `string` | 是 | ISO 时间戳 | 可解析的 ISO 8601 |

**状态迁移**：无（事件是瞬时值对象）。

**不变量**：
- INV-1：`sourceAbsPath` 与 `sourceText` 至少一个非空。
- INV-2：`stage === 'action_discarded'` 时沉淀编排 MUST 直接忽略（FR-029：已丢弃的草稿不是成果）。
- INV-3：`artifactKind === 'actions'` 且 `confirmed === false` 时，沉淀结果 MUST 标记未确认（FR-024）。

---

## E2 · `ArchiveTarget` —— 归档目标判定结果（内存，可解释）

**来源**：`meeting_archive_target.ts` 的解析函数输出。

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `scope` | `'global' \| 'space'` | 是 | 个人知识库 / 空间知识库 |
| `spaceId` | `string` | 条件 | `scope === 'space'` 时必填 |
| `libraryRelPath` | `string` | 是 | 知识库内一级目录名（库名）；`''` 表示库根 |
| `archiveRootRelPath` | `string` | 是 | 归集根，字面量 `meetings` |
| `meetingDirRelPath` | `string` | 是 | `<archiveRootRelPath>/<docKey>` |
| `resolvedBy` | `'explicit' \| 'space' \| 'personal'` | 是 | 判定依据（FR-012 可解释性） |
| `explanation` | `string` | 是 | 面向用户的判定说明键（i18n key，非自由文本） |

**状态迁移**：无（每次解析即时产生）。

**校验规则**：
- VR-1：`scope === 'space'` ⟺ `spaceId` 非空。
- VR-2：`meetingDirRelPath` 必须是安全相对路径（沿用 `contexts.resolvePath` 的校验：段内不得含分隔符、不得为 `.`/`..`、不得点开头）。
- VR-3：`resolvedBy === 'explicit'` 时，目标库必须存在且当前用户可访问（FR-025）；否则**拒绝并报错**，不回退到默认目标。

**关系**：由会话的 `space_id`（默认）与用户的显式指定（覆盖）共同决定。

---

## E3 · `PrecipitationOutcome` —— 单次沉淀结果（内存 → 反馈 → 账本）

**来源**：`meeting_kb_precipitate.ts` 的编排函数输出。

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `docKey` | `string` | 是 | 会议标识 |
| `target` | `ArchiveTarget` | 是 | 本次目标 |
| `added` | `string[]` | 是 | 新增成功的知识库相对路径 |
| `skipped` | `Array<{ rel: string; reason: 'exists' \| 'concurrent' \| 'discarded' \| 'not_indexable' \| 'empty' }>` | 是 | 跳过项及**原因**（FR-017/FR-019 要求可区分） |
| `failed` | `Array<{ rel: string; error: string }>` | 是 | 失败项及原因（FR-020） |
| `durationMs` | `number` | 是 | 耗时（可观测性） |
| `trigger` | `'stage_event' \| 'ipc_action' \| 'terminal_sweep'` | 是 | 本次由哪种触发源发起（用于验证 FR-031/032/033 的收敛） |

**不变量**：
- INV-4：`added ∩ skipped ∩ failed = ∅`，且三者并集等于本次考虑的候选集合。
- INV-5：`skipped[].reason === 'discarded'` 仅出现在 `stage === 'action_discarded'` 的触发中。

---

## E4 · `PrecipitationLedgerEntry` —— 沉淀账本条目（持久化，append-only）

**存储**：`<uid>/local/cogseed/transcript/meeting-precipitation.jsonl`
（机器私有；与既有 `meeting_metrics.jsonl` 同域，见 `paths.ts:167` 的域划分理由）
**写入方式**：追加一行一个 JSON 对象；**不重写、不压缩、不迁移**。

| 字段 | 类型 | 必填 | 说明 | 隐私约束 |
|---|---|---|---|---|
| `ts` | `string` | 是 | ISO 时间戳 | — |
| `doc_key` | `string` | 是 | 会议标识 | — |
| `artifact_kind` | `string` | 是 | 产物类别（E1 的枚举） | — |
| `target_scope` | `'global' \| 'space'` | 是 | 目标域 | — |
| `target_space_id` | `string` | 否 | 空间标识（`space` 时） | 可记（非正文） |
| `target_rel` | `string` | 是 | 知识库内相对路径 | 可记（路径非正文） |
| `result` | `'added' \| 'skipped' \| 'failed'` | 是 | 结果分类 | — |
| `reason` | `string` | 否 | 跳过/失败原因（短码） | **不得**包含正文片段 |
| `version` | `string` | 否 | 版本标记 | — |
| `trigger` | `string` | 是 | 触发源（E3 的枚举） | — |

**不变量**：
- INV-6：**任何字段都不得包含会议正文内容**（只允许路径、短码、标识、时间）。这是宪章 §III 的硬约束。
- INV-7：账本**不是**幂等的权威来源；幂等以"目标是否存在"为准（见 research R3）。

**读取语义**：
- 失败项重试（FR-020）通过扫描账本中 `result === 'failed'` 的**最新**条目构造候选；
  若同一 `target_rel` 后续已有 `added`，则该失败视作已解决，**不再列给用户**。

**容量**：单次会议约 4 条、单机会议量级有限；不设轮转。**[推断：若长期运行导致文件过大，
可在后续加按 docKey 折叠的压缩，本计划不做]**

---

## E5 · 会议归集单元（磁盘视图，无新实体）

沉淀后知识库中的结构：

```text
<库名>/meetings/<docKey>/
├── <日期>_<会议名>_转写_v001.md
├── <日期>_<会议名>_转写-纠错_v001.md
├── <日期>_<会议名>_会议纪要_v001.md
└── <日期>_<会议名>_待办_v001.md
```

- **目录名**：`<docKey>`（稳定性由 E1/`docKeyForDocId` 保证）。
- **文件名**：沿用会议域既有命名约定（`日期_会议名_来源标识_类型_vNNN.ext`，见
  `meeting-minutes` 技能的"文件名"约定），由沉淀编排**原样采用源文件名**，不改名 ——
  避免与 Agent 已登记的产物名不一致。
- **同名冲突**：个人库跳过（`target_exists`）；空间库由 `uploadSpaceFile` 加时间戳后缀。

**为何不复用 `from-tasks/<slug>`**：见 research R2（按会话标题 → 会分裂）。
`from-tasks` 保留给既有的任务产物自动归档，两者并存、互不影响。

---

## 实体关系

```text
会话 (conversation)
  │ space_id? ──────────────► E2 ArchiveTarget 判定（默认：空间库 / 个人库）
  │
  ├─ 触发 ─► E1 MeetingStageEvent（feature 发出，不可变）
  │              │
  │              ▼
  │        meeting_kb_precipitate 编排
  │              │  读取源（E1.sourceAbsPath / sourceText）
  │              │  判定目标（E2）
  │              │  写入（contexts / project_files 既有原语）
  │              │  入队索引（kb_indexer.enqueue）
  │              ▼
  │        E3 PrecipitationOutcome ──► 用户可见反馈（FR-003/017）
  │              │                  └─► E4 账本（append 一行/项）
  │              ▼
  └─────► E5 知识库磁盘结构（<库>/meetings/<docKey>/…）──► 可被 kb_qa 按 dir 检索（FR-022/023）
```

**索引关联**：写入后由既有 `kb_indexer.enqueue` 驱动向量化；知识库问答 `kb_qa` 的 `dir` 参数
（`kb_qa.ts:36,341-344`）以**目录为检索范围的第一层边界** —— 因此 E5 的目录结构直接决定
"按整场会检索"是否成立（FR-023）。这是本设计的**关键耦合点**，实现时不得改变目录层级。
