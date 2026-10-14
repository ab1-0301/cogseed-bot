---
name: meeting-minutes
description: "将已提供的会议原始转写整理为保留来源、区分结论与未决问题的纪要草稿；适合“整理这段会议转写”“生成可确认的会议纪要”；触发词：会议纪要、转写整理、会议结论。不用于在线获取会议、拆分执行任务或实际归档。"
---

# 会议纪要

## 触发与边界

- use_when：已提供完整转写，需要整理会议纪要或修改已有纪要草稿。
- do_not_use_when：没有转写却要求获取会议、要求拆分执行任务、写知识库、创建外部任务、仅做文章摘要。
- 正例：p1：周岚说，决定先完成验证，验证通过后再发布。
- 反例：没有转写却要求获取会议、要求拆分执行任务、写知识库、创建外部任务、仅做文章摘要。

## 前提

接收调用方已提供且授权处理的材料；task_id 与 owner_context 由 Agent/Runtime 提供，不能自行生成身份或权限。若必要材料或绑定缺失，返回 needs_input，不读取其他私有目录补齐。

本技能只生成/修订完整纪要草稿，不联网取材，不调用其他 Skill，不拆分独立候选任务，不查询任务系统，不提前索要任务字段。调用方先让用户审阅确认纪要，再单独询问是否拆分；确认纪要不表示授权后续任务。

## 执行步骤

1. 核对输入契约、完整性及实际来源。转写不完整时返回 needs_input；不得静默生成“完整纪要”。
2. 按议题提取要点，分开记录明确结论、建议和未决问题。保留原文中的否定、条件、范围、数字与单位。
3. 提取会议明确提出的行动项线索及负责人/日期原话，不进一步拆成执行任务，不补造承诺。决议、未决问题、行动项线索分别按 D/Q/A 编号；修订时沿用原编号。
4. 给每条结论、未决问题和行动项线索关联 source_id、段落标识；存在真实时间码才记录。录制时间码为相对时间，不转成会议绝对时间。
5. 有 prior_open_items 时逐项判断本次是否提及：给出已解决建议、进展或未提及，并附本次来源；只建议，不判定已解决。有 ontology_context 时，参会人、负责人、项目、系列仅在名称或别名唯一命中时带实体 id，否则保持 null 并列入待确认。
6. 单独标记用户后续补充和解释；修订时关联前版，产出新的 draft，简述最多 3 条修改点并交回调用方重新审阅。不覆盖原始转写，不自行确认纪要；新版本不能沿用旧版本确认。
7. 按输出契约产出完整纪要、同版本 meeting_record（confirmed=false）和最多 3 条核心结论，自检引文、数字、建议/决议边界和版本。会议原有后续安排可忠实记录，但不得产出独立候选任务、查询任务系统或询问任务项目/阶段。返回纪要 Markdown 与文件产物意图；调用方生成文件并登记产物，应用在任务完成后自动归档。本 Skill 不执行保存，不要求先有入库回执，也不宣称已归档。

## 预期输出

固定返回 status（draft / needs_input / rejected）、task_id、result、pending_questions、source_refs、audit_refs、error。成功 result 为本技能的草稿对象，含同版本 meeting_record 与可选 follow_ups，summary 最多 3 条，完整 markdown 不缩减为摘要；缺少输入或拒绝时 result=null。audit_refs 只引用 Runtime 实际给出的记录，未提供则 []，不能伪造已审计事实。

## 外部依赖

无专属 MCP、浏览器账号、CLI 或脚本依赖。输入材料、owner_context 与审计记录由调用方提供。本技能返回纪要内容，Agent 负责保存工作区文件和登记产物，应用负责任务完成后的自动归档；归档尚未完成不影响本技能整理内容，不要求手动导入知识库。

## 候选状态

promotion_ceiling: staged
production_release_allowed: false

这是供验收的内容候选，安装状态由当前环境决定；没有发布或模型效果通过的声明。


## 契约与参考

- [输入契约](references/input-contract.md)：核对调用方传入的归属、任务和业务材料。
- [输出契约](references/output-contract.md)：按固定状态和来源返回结果。
- [技能定义](references/skill-spec.yaml)：身份、风险级别、候选上限。
- [概念与规则](references/ontology-mapping.md)：来源与业务对象关系。
- [治理边界](references/governance-boundaries.md)：归档、确认、执行的责任边界。
- [验证契约](references/validation-contract.md)：交付前检查和人工确认规则。
- [评估用例](references/eval-cases.yaml)及 [机器评估集](evals/evals.json)：示例与预期；尚未运行模型评估。
- [演进边界](references/kstar-evolution.md)：修订仅为候选，禁止运行时改写自身。
- [运行边界声明](schemas.json)：资源访问、归属和审计归 Runtime；该文件不是可执行校验器。
