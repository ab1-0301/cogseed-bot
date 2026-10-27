# PR 描述模板（私仓 → develop）

```markdown
## 修改内容

- <一件事一行：改了什么、为什么>
- 涉及模块：<src/main/features/... / renderer/modules/... / IPC / 资源 / 打包配置>

## 是否影响安装包

<否 | 是：说明影响面（体积、资源、依赖、签名、更新通道、平台）>

## 本地门禁命令与结果

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | <0 错误 / 失败原因> |
| `npm run lint` | |
| `npm run tokens:check` | |
| `npm run builtin:manifest:check` | |
| `npm run readme:check` | |
| `npm run community:skills:check` | |
| `node scripts/check-skipped-tests.mjs --strict` | |
| `npm run test:resources` | |
| `node scripts/run-tests.mjs run --changed "$BASE" --maxWorkers=2 --passWithNoTests` | <X 文件 / Y 用例通过，0 失败> |
| `npm test`（高风险改动时） | |

原始输出：<日志路径或粘贴关键片段>

## 测试结果

- 新增/修改的测试：<文件与用例数>
- 与干净 `develop` 的对照：<如遇既有红，给出复现命令与结论>

## 尚未验证的平台或风险

- <平台：macOS / Windows；未验证项；已知风险；需要的协同或决策>

## 提交卫生

- [ ] DCO 签名（`Signed-off-by`）
- [ ] 作者邮箱为 GitHub noreply
- [ ] 无密钥/令牌/证书/个人隐私/内部扫描报告/本地日志
- [ ] 无 `node_modules`、`dist`、缓存、本机配置
- [ ] `git diff --check` 干净

## 分支与远端

- 分支：`<own-branch>`（`git push -u origin <own-branch>`）
- 目标：`develop`（禁止直推 `develop` / `cicd`，禁止 force push，禁止推公仓）
```
