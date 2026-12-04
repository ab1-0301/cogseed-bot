# BOT10–11 原创机械伙伴头像计划

范围依据：本轮用户明确批准六款造型、CLI fallback 及只读检查现成本机图像配置。目录 `/Users/sudai/cogseed-bot`，分支 `feat/personal-bot-local-computer`，起点 `aba20c393fa2eabea63bb4ed485128b4ea443ad0`。

## Before

`output/imagegen/bot10-11/before-status.z` 保存初始工作树状态；`before-sha256.json` 保存既有 dirty 文件的 SHA-256；`before/` 保存本轮潜在修改文件的原始字节。已有改动全部保留，不以 HEAD diff 代替本轮增量。

## 小计划

1. 只读定位可用 endpoint / 图像模型，凭据仅在内存中装载并通过子进程环境传递；不保存私有配置、凭据或原始错误响应。
2. 用 imagegen 原始 `scripts/image_gen.py` CLI，`gpt-image-2`、1024×1024、high，六份独立 prompt、每份一张。共同采用精细玩具插画、暖瓷白及深灰材质、相同淡暖灰背景，以轮廓与配件区分。原生松鼠仅在本地目视参考，不上传代码、用户数据或现有资源。
3. 每款实看合格才打包 256×256 WebP；原图和最终提示词保留 `output/imagegen/bot10-11/`。失败时保留六份设计及调用证据，不伪造位图、不宣称完成。
4. 成功后仅替换现有六个 `external-<cli>` 资源引用与原创 metadata / 文档；`external_cli`、目录顺序、Commander、松鼠默认池和执行方式语义保持稳定。原生业务头像不因选择外接执行器而改变。
5. 定向验证资源解码、身份稳定、真实生产页面上的现有接缝。客户端重启与目视验收由 parent 后续完成；本轮不启动应用、不执行 BOT 模型、不提交、不推送。

## 设计来源

六款均来自用户本轮明确给定的头型与配件，不临摹产品商标或吉祥物。共用的柔和光照、圆润材质与构图用于协调既有松鼠插画，不借底色制造身份差异。

| 稳定 ID | 造型识别点 |
| --- | --- |
| external-codex | 方脸、单侧耳机 |
| external-claude | 圆脸、折页配件 |
| external-hermes | 椭圆脸、双接收器、短天线 |
| external-workbuddy | 扁圆脸、宽面罩、胸前夹板 |
| external-openclaw | 六角脸、短机械臂 |
| external-opencode | 长圆脸、竖面罩、折叠工具臂 |

## 验证的必要性与成本

生成前缺口是图像 endpoint 是否支持真实生成；一次实际 CLI 调用用于决定是否继续六款制作。生成后才值得做资源解码和接入测试。最小范围为头像目录、身份投影和头像生产页面 integration；只用仓库 runner，不全量回归、不为资源变更运行全仓类型检查。预计资源检查数秒，定向单元测试约 10–30 秒。隔离 Electron 页面会创建窗口，受本轮“不启动 app”约束，需采用不启动 Electron GUI 的生产函数 integration 或留给 parent 实看。
