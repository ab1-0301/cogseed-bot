# 助手头像规则

用户确认：2026-11-27；BOT10–11 原创机械伙伴替换依据本轮用户明确要求。本地实施，未发布。

## 身份与适用范围

- 原生业务助手使用具有完整角色形象的松鼠头像，以配饰、表情、轮廓区分。不得用通用线条图标、首字或不同背景色代替角色头像。
- Codex、Claude Code、Hermes、OpenClaw、OpenCode、WorkBuddy 等本地 CLI／P3394 网关 Agent，统一使用六款原创机械伙伴头像，不参与普通助手的松鼠替换。依据 `runtime.kind` 和 `runtime.cli` 判断，不能根据显示名猜测；未知外接类型保留原头像。
- Commander 的品牌头像保持原样。
- “选择 Codex 为执行方式”不等于把所有助手头像换成 Codex；展示身份与执行配置各有职责。原生报销 BOT 即使使用外接执行器，也保留自己的业务松鼠头像。

## 现有助手与新增助手

- 现有原生助手的通用图标在读取时稳定映射到松鼠头像；不批量重写用户文件。
- 已明确选择的图片头像保留。用户在新建或详情页选定头像后，沿现有 icon/color 字段保存，重载后仍使用同一款。
- 当前上架 12 款。后续扩充新造型追加到同一目录，不复制页面私有头像表。
- `avatars.json.assistant_defaults` 是冻结的旧助手默认分配池。新增可选头像不应自动改变这个池，避免已有助手随着素材增加而换脸。显式选择的头像按稳定 ID 解析。
- 旧图标 ID 仍合法，以兼容历史文件和外部工具身份；普通助手选择器优先只展示角色头像。

## 实现接缝

- `src/main/data/avatars.json` 是目录单一来源；`assistant_portrait` 标记角色头像，`imageUrl` 指向随应用打包的图片。
- `src/main/features/avatars.ts::assistantAvatarIcon` 在 Agent 规范化与持久目录缓存读取时应用原生／外部边界。已知 CLI／网关按目录 `external_cli` 映射原创机械伙伴，不批量重写用户文件；未知运行类型保留原头像。`external-<cli>` 稳定 ID、`runtime.kind/cli` 匹配语义与目录顺序保持原样，重命名、停用或安装状态变化不换脸。
- 原创资源随应用打包在 `src/resources/avatars/external-original/`；目录以 `source_type: original-ai-generated` 和 `source_file` 指向本地 provenance，不再把第三方下载 URL 声称为本次原创来源。原图、六份独立生成 prompt 及 WorkBuddy 局部编辑 prompt 留在 `output/imagegen/bot10-11/`。旧 `external/` 素材保留为历史资源，当前六个条目不再引用。显示不依赖远程加载，不重新染色；外接选择卡片、列表、详情和消息复用同一目录，`renderAvatarHtml` 优先显示图片，首字母仅作为无图片时的回退。
- `src/resources/avatars/` 保存 256px WebP 产品素材。首批 12 张约 110 KB；生成原图、提示词和选样页留在独立交付包中。
- `renderAvatarHtml` / `applyAvatarToElement` 渲染同一图像；`renderAvatarButtonHtml` 将头像内容接入共享 `uiButton`，不维护另一套原始按钮。
- `openAvatarPicker` 在创建、编辑、组件预览中复用。角色头像不提供换底色，保留既有 Commander 颜色入口。弹窗内选择器归属该弹窗的焦点范围，Escape 先关闭选择器并返回触发按钮。
- 侧栏快捷切换、助手目录、卡片与会话沿同一 Agent icon 展示；编辑头像后的刷新不能只更改详情页。

## 验收边界

定向验证需要覆盖原生助手替换、外部身份保留、选定头像的保存与重载、资源存在及可读取、创建入口、窄屏和键盘操作。页面夹具使用合成 IPC，不等同于真实用户数据写入或发布验收。

2026-11-27 外接身份接缝：历史通用图标与缓存仅在展示时投影；重命名不改变外接身份。同名原生助手仍使用角色头像。外接头像保持只读，安装状态、运行方式、权限、会话绑定和调度不变。BOT10–11 仅在此既有接缝替换资源，不新增可见入口或页面结构。

历史验证（2026-11-27，资源替换前）：31 项定向检查及类型检查通过；当时的分发素材可解码、外接头像只读、未知类型有回退，并做过客户端重启实看。该记录不作为本轮原创资源已在真实客户端验收的证据。

BOT10–11 当前结果与边界见 `docs/bot10-11-original-companions-evidence.md`。本轮不启动客户端、不运行 Electron GUI 页面、不执行 BOT 模型；parent 负责后续客户端重启与真实页面实看。

本规则以本次用户要求为产品依据；没有另行提供独立产品 checklist。本轮不扩展工具执行、群聊调度、权限或数据迁移。
