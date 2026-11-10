# 当前 develop 公开清单复核

2026-09-28 在私仓分支 `codex/public-source-export` 复核。`policy.json` 的 `reviewed` 只表示**文件边界和引用提示**已经针对以下固定源码提交审阅；它不表示内容扫描、CI、发布或公仓合并获得批准。

| 证据 | 固定值 |
| --- | --- |
| 清单对应的私仓源提交 | `f579da5479858bc3e2c3b3842d433b30da949021` |
| 公开文件数 | 3,942；缺失 0；未分类 0 |
| 导出文件集合 SHA-256 | `916004cfb78bfd4eadc601fe3eca02f30bd2e890117b81c59144d983b4f84384` |
| 引用提示 | 123 个文件；`SHA-256(JSON.stringify(privateReferenceHints)) = d4c64c5fc29a268b65f24f91520e47c5f00fe1301d97d3490ca7e23cbf32b726` |
| 当前 `policy.json` SHA-256 | `e59a86d28cdc50385936b39540b778cbf6bfdae1f53055b840e071bbf904537d` |

导出器从提交的 Git blob 生成私有候选 `cogseed-public-cutover-20260928/develop-export-f579da5/`。公开文件集合相对首次正式 1.2 候选有 11 个新增、1 个移除、54 个内容变化；它是后续 develop 产品树的清单，**不是首次 1.2.0 切换的清单**。首次定版适配使用另存的私有 `v120-reviewed-policy.json`（3,932 文件），不得把两个清单互换。未来指定 cicd 源提交时仍须重新导出并要求缺失、未分类为 0；本次 `reviewed` 不保证任意旧 SHA 都可用。

对全部 123 个提示逐项按“目标文件是否在公开树中缺失、引用行是否实际读取或链接其正文”复核。正式 1.2 候选已有的 121 个提示见私有 `v120-reference-review.md`；本候选只新增 `src/main/features/connectors/local-cli-auth.ts` 的 `AGENTS.md` 注释、`src/renderer/index.html` 对 `docs/renderer-structural-registry.md` 的 HTML 注释，并在 `src/renderer/modules/connectors.js` 增加同一治理文档的代码注释。该文档本身保持私有；运行代码不读取其正文。额外检查到 `src/renderer/style.css` 的同类注释（CSS 不在导出器的引用提示扫描扩展名内），也未见运行依赖。旧 `PC/CLAUDE.md` 和发行整改文档章节引用依旧是注释/维护文档欠账。用户主目录或用户工作区中的可选 `AGENTS.md` / `CLAUDE.md` 属于产品导入功能，并非被排除的私仓文件。

内容复核将本候选与正式 1.2 公开树逐文件比较，检查变更行中的 URL 域名、邮件域、IP、绝对用户目录、私仓仓库名和内部路径。新增 URL 只指向公开的 GitHub/npm/开源许可或腾讯会议站点；`/Users/` 仅在 `example`/`tester` 合成测试路径出现；没有新增私仓仓库名、内部网段字面量或个人邮箱。已固定的旧版 Gitleaks 8.18.4 在两树上均报同样 32 个已知 fixture 命中，新增/移除命中均为 0；此结果**不代替**工作流规定的 Gitleaks 8.30.1 扫描，后者仍是发布前门禁。

`CHANGELOG.md` 在上述源提交中仅删去了内部清理过程条目和已排除的设计文档链接，保留其余主分支内容。此处记录清单复核和候选范围，不宣称新版安装包或 Release 产生。

## 2026-10-21 手工裁剪（**未复核，需重新生成**）

7 个「AI产品*」技能已移出随包（`36867a076129` / `396f58aeffd0` / `56023303d185` /
`910301a3f5be` / `a79d235e416b` / `d1e0d20f4b28` / `f45f8fe237c9`），`policy.json` 的
`publicFiles` 相应删去这 7 个目录下的 175 条路径（4,853 → 4,678，`status` 仍为 `draft`）。

- 这是一次**按前缀删除的机械裁剪**，没有重新生成清单，也没有重新复核；
- `inventorySourceSha` 仍指向 `c7748f26e83ff82270ac87a3bfc0063711fb927a`，与实际文件集合已不一致；
- 正式导出前仍需按既有流程从新的私仓源提交重新生成 `policy.json`，并对生成结果重新复核。

## 2026-10-23 PR159 新增文件补齐（**局部，未复核**）

PR159（`10.22`）为认知资产/本体恢复线新增了 `src/renderer/modules/cognition-assets/details.css`
及 17 个测试/夹具路径；本次只在 `publicFiles` 补入这 18 条精确路径，避免新增漂移。
当前清单仍有约 452 条未分类与 15 条指向已删除文件，`inventorySourceSha` 也与实物不一致；
正式发布前必须按上文流程从新的私仓源提交重新生成并复核，不能把本次补齐当作清单已审阅。

## 2026-10-28 取消语义修复新增文件补齐（**局部，未整体复核**）

PR #179（1.4.0 红测试修复）新增了 `src/main/features/marketplace/cancellation.ts`
（取消哨兵 + 沿 `cause` 链判定）。该文件不含路径、密钥或私仓引用，只是把
`marketplace_reconcile.ts` 里原有的取消类提到共享模块。本次只在 `publicFiles`
补入这 1 条精确路径，避免新增漂移：

- 源提交：`c10e85f3ebc184e798ba3676129233d3355a61ce`（cicd，tree 与 develop 一致）
- 复核结果：缺失 0、未分类 0、引用提示 131 个且哈希与 `reviewedReferenceHintsSha256`
  完全一致（未新增或改写任何引用提示）
- 导出文件集合 SHA-256：`fa08c4b37bd698d90a5dc9db9304a5dfa8eccba014494a605ca3e61dadd8419d`
- `inventorySourceSha` 同步改为上面的源提交

按 2026-10-23 那条先例，这是一次按新增路径的机械补齐，不是对整份清单的重新复核；
正式发布前的清单复核欠账依然存在。

## 2026-11-09 1.4.1 晋级清单补齐（**机械补齐 + 新增引用提示逐条复核，未整体复核**）

1.4.1 晋级（PR #220）导出被 `Export is incomplete or still needs inventory review` 拦下，原因是清单欠账：
120 个新增文件未分类。按 2026-10-23 / 10-28 先例补齐：

- **源提交**：`84640927686172de23680f7615cf49f9ef2a1ba8`（cicd，PR #220 合并提交；代码树 = `develop@7172abe0` + 1.4.1 定版）
- **未分类 120 → 0**：`publicFiles` 5,228 → 5,348。120 条全部落在已公开目录
  （`src/main/` 33、`test/main/` 42、`test/renderer/` 23、`src/core-agent/` 16、`test/systematic/` 2、
  `resources/guardrail/` 1、`scripts/` 1、`src/renderer/` 1、`test/static/` 1），
  且无一条命中 `neverPublic` / `privatePaths`。
- **缺失 0**。
- **引用提示 131 → 133**，新增 2 条，均为注释/说明引用，均不读正文：
  - `src/main/features/template_types.ts` → `specs/010-hub-workspace-task-templates/data-model.md`（类型定义上方 doc 注释）
  - `test/main/features/fixtures/hub-templates/README.md` → `specs/010-hub-workspace-task-templates/contracts/client-hub-templates.md`（夹具说明）
  两处都没有 `readFile` / `import` 指向该路径，私有文档本身仍在 `privatePaths` 中、不进入公开树。
- `reviewedReferenceHintsSha256`：`c8ace502a9f5dd943ffbf02a3e2f9a442aeaedfcd8a958f6a97b39de2ff636fd`
  → `5cda0b1ab44f3a548d7d224a318a4beb7405d4ccbf933b332f5ef901686a99b0`（= SHA-256(JSON.stringify(133 条提示))）
- `inventorySourceSha`：`c10e85f3ebc184e798ba3676129233d3355a61ce` → `84640927686172de23680f7615cf49f9ef2a1ba8`
- **导出文件集合 SHA-256**：`306e1d2d9e5277d0ff2daba6499215e5d737544586507827d118c6e2e63c0508`（5,348 文件）
- **当前 `policy.json` SHA-256**：`1f08d92d3e9b205f80d8bf4f1e4b87dac67d3ff2fbb05acba57adbb6a6b1b80a`

本条是一次按新增路径的机械补齐，加上对 2 条新增引用提示的逐条复核；**不是**对整份清单的重新复核。
内容安全扫描仍由发布工作流的 Gitleaks 8.30.1 门禁负责，本记录不代替该结果。

### 2026-11-09 公仓测试门禁修复（清单局部调整）

公仓同步 PR #442 的 `test/main/features/template_ref_manifest.test.ts` 加载即失败（0 用例）：该测试在模块
顶层读 `specs/010-hub-workspace-task-templates/contracts/builtin-template-refs.schema.json`，而 `specs/` 在
`privatePaths` 中、不进入公开树。

它校验的是私有契约 schema，不属于公开源码，因此从 `publicFiles` 移入 `neverPublic`（精确路径）：

- `publicFiles` 5,348 → 5,347
- `neverPublic` 12 → 13
- 缺失 0、未分类 0（改后重新导出确认）
