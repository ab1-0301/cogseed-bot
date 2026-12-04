# BOT10–11 原创机械伙伴交付证据

## 当前状态

六款高质原创位图已制作、逐张目视选定，并接入生产头像目录。真实客户端重启及实看 **尚未完成，交给 parent**。本轮没有启动客户端或 Electron GUI，没有执行 BOT 模型，没有提交、推送、切分支、新建 worktree、改远端或新增依赖。

工作目录始终为 `/Users/sudai/cogseed-bot`。起点与结束核对的 HEAD 都是 `aba20c393fa2eabea63bb4ed485128b4ea443ad0`，分支 `feat/personal-bot-local-computer`。

## 生成事实与选样

使用用户明确授权的 **imagegen CLI fallback**，调用技能原始、未修改的 `/Users/sudai/.codex/skills/.system/imagegen/scripts/image_gen.py`。请求模型为 `gpt-image-2`，high、1024×1024、每份 prompt 的 n=1。实际供应商返回 1254×1254 PNG，保留原始字节并下采样为 256×256 WebP；不宣称已独立核实代理上游实际模型。

凭据从已有 CC Switch 当前 Codex provider 只读装载，仅经子进程 env 传递；没有写入仓库、日志、脚本或命令行参数。未上传代码、私有配置、用户数据或松鼠资源。Python 使用既有 workspace runtime 和本机 uv 包缓存，无安装。

- Codex：`generate` 一次，成功，约 25.73 秒。
- 其余五款：`generate-batch` 五份独立 prompt，concurrency=2，每份 n=1，全部成功，约 68.42 秒。
- WorkBuddy：首稿多出头顶螺旋桨，目视后拒绝首稿；通过一次 `edit` 仅移除该配件，成功，约 23.25 秒。二稿已目视选定，首稿保留。
- 图像生成/编辑共 7 个成功作业，无失败作业。模型列表能力探测另有 403 和 URLError；真实图像端点仍成功，因此不以列表探测失败推断生成不可用。

六款设计来源均为用户给定的头型和配件；统一暖瓷白、深灰面罩、低饱和青绿细节及淡暖灰背景，不依赖底色区分，不复刻第三方商标或吉祥物。逐张确认无字、无官方标记；同时目视检查交付 WebP 的 28px/36px 圆形缩略图。

| 稳定 ID | 选定原图 | 识别点 | WebP 字节 |
| --- | --- | --- | ---: |
| external-codex | originals/codex.png | 方脸、单耳机 | 11858 |
| external-claude | originals/claude.png | 圆脸、折页 | 10410 |
| external-hermes | originals/hermes.png | 椭圆、双接收器、短天线 | 10702 |
| external-workbuddy | originals/workbuddy-v2.png | 扁圆宽面罩、胸前夹板 | 10712 |
| external-openclaw | originals/openclaw.png | 六角、短机械臂 | 12306 |
| external-opencode | originals/opencode.png | 长圆竖面罩、折叠工具臂 | 7176 |

总计 63164 字节。上表原图路径相对 `output/imagegen/bot10-11/`；最终资源在 `src/resources/avatars/external-original/`，文件名为 `<cli>.webp`。

## 接入范围与身份边界

- 六个现有 `external-<cli>` 保持 ID、顺序和 `external_cli`，只改为本地原创 WebP 及原创来源 metadata。移除这些条目的旧 `source_url`，改为 `source_type: original-ai-generated` 和本地 `source_file`；完整 provenance 在资源目录。
- `avatars.ts` 只补 metadata 类型及注释，没有改变投影算法。`avatar.js` 字节不变，无新增入口、布局或行为，因此没有引入需要 component-change 的可见组件变更。
- Commander、所有非外接目录行、颜色、12 款松鼠和冻结默认池顺序与 before 完全一致。已知 CLI / P3394 的 runtime 匹配与未知运行类型回退保持原样；名称、停用和依赖状态不决定头像。
- 原生报销 BOT 配置外接执行模型时仍为业务松鼠。目录替换没有把执行方式混同为外接 Agent 身份。
- 旧 `src/resources/avatars/external/` 保留，不删除、不冒充本次原创。范围外现有注释和共用界面文案没有改动。

## 定向验证

验证前已在计划和会话中说明缺口、用途、最小范围与成本。只运行以下范围，没有全量或类型检查。

1. Pillow 对六张最终 WebP 全量解码：全部 256×256、WebP、六个 SHA-256 互异，匹配 provenance。比较 before，确认非外接目录、Commander、默认池、颜色及所有图标顺序不变。
2. 仓库 runner 定向三个文件，名称过滤限于头像分组：**12 passed，192 skipped**。组成是目录 3 项、Agent 头像身份/缓存 5 项、Renderer 4 项。命令参数完整保存在 `targeted-tests-result.json`，输出在 `targeted-tests.txt`。
3. 随后补充外接列表实际使用的 `renderAgentsGrid` 覆盖，首次暴露夹具漏载 `utils.js` 的 `normalizeDisplayText`。沿调用栈定位后仅补齐生产脚本依赖，再用仓库 runner 重跑 **Renderer 头像文件 4 passed**，约 0.16 秒。不将重复执行加算成新覆盖项。

Renderer integration 使用真实主进程头像投影、目录 IPC 合成回执、完整 `utils.js` / `ui-button.js` / `avatar.js` / `local-agents.js` / `agents.js` 和真实消息头像函数，覆盖六款 × 两种外接 runtime、重命名、停用/依赖阻断、实际外接卡片网格、详情只读、消息、共享头像按钮和原位刷新、选择器可用性变化、原生业务与 Commander、未知类型回退。仅 DOM host 和 IPC 回执为合成，不等同于真实浏览器布局、浏览器解码或真实用户客户端验收。

测试仅提示已有 Vite 配置兼容性 warning，最终测试无失败。首轮夹具失败和修复后输出均保留，未删去失败记录。

## Before 与增量

`output/imagegen/bot10-11/before-status.z`、`before-sha256.json`、`before/` 保存初始状态和原始字节；`scoped-changes.patch` 是相对这些原始字节的本轮增量，不混入此前 dirty diff。

本轮改动的既有文件仅为：

- `src/main/data/avatars.json`
- `src/main/features/avatars.ts`
- `docs/assistant-avatar-policy.md`
- `test/main/avatar-catalogs.test.ts`
- `test/main/features/agents.test.ts`（只改头像分组）
- `test/renderer/external-agent-avatars.test.ts`
- `test/renderer/fixtures/assistant-portrait-avatars.cjs`（两处断言说明改为原创事实；未运行该 GUI 夹具）

初始快照包含 437 个既有 dirty 文件。期间另外观察到 26 个范围外文件发生并发变化，路径记录在 `preservation-check.json`；本轮未写入或回退这些文件，不能把整个工作树变化归因于头像任务。

## Parent 后续验收

1. 按仓库流程评估并重启此目录客户端，确认运行时与 launcher 日志；本轮没有执行重启。
2. 在真实助手列表、外接选择器、外接详情和已有消息中目视核对相同 WebP。无需启用停用 Agent，也无需发送任务。
3. 确认原生报销 BOT 绑定的会话页头仍只有业务助手名称与松鼠；改变执行器不会替换业务身份。不要为本项调用模型。
4. 确认六款实际客户端小尺寸轮廓、无裁断关键配件及既有松鼠/Commander 展示；如通过，再补真实客户端证据。当前阶段不宣称 BOT10–11 已完成真实客户端验收。

## 交付索引

- 最终六张、README、来源与 hashes：`src/resources/avatars/external-original/`
- 七张原图：`output/imagegen/bot10-11/originals/`
- 六份完整独立生成 prompt 及一份编辑 prompt：`output/imagegen/bot10-11/prompts/`
- 最终像素及圆形小尺寸预览：`output/imagegen/bot10-11/selected-contact-sheet.png`
- 生成回执：`attempt-current-provider.json`、`attempt-remaining-five.json`、`attempt-workbuddy-edit.json`
- 资源解码、范围比对、测试输出：同一 output 目录中的 JSON、TXT 与 patch。
