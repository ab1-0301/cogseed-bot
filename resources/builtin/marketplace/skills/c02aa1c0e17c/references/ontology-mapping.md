# 会议纪要概念与规则

## TBox

概念：MeetingSource、TranscriptSegment、MinutesDraft、Decision、Suggestion、OpenQuestion、ActionClue、SourceRef。
SourceRef = source_id + segment_id + 可选真实时间位置；草稿引用已有来源，不创建新的会议事实。用户补充与模型建议分别标记。

## RBox

结构化 field / op / value / action 约束；这是审阅候选，不是已执行的形式化规则引擎：

- {"field": "transcript_complete", "op": "eq", "value": false, "action": "return_needs_input"}
- {"field": "statement_kind", "op": "eq", "value": "suggestion", "action": "exclude_from_decisions"}
- {"field": "source_refs", "op": "empty", "value": true, "action": "mark_as_user_addition_or_pending"}
- {"field": "archive_intent", "op": "exists", "value": true, "action": "return_to_agent_without_writing"}

- {"field":"minutes_revision","op":"changed","value":true,"action":"require_current_version_review"}
- {"field":"review_summary","op":"count_lte","value":3,"action":"keep_full_minutes_available"}

## ABox

以下是虚构例子：来源 demo-meeting-001/p1；周岚明确说先验证连接，验证通过后才读取转写。相关草稿保留“验证通过后”条件和 p1 引用。真实运行只能使用调用方传入的实例，不复用这些示例身份。

## source_refs

- 当前会话用户确认的纪要、任务拆分和知识库归档范围。
- 本 Skill 的 input-contract.md、output-contract.md 和 eval-cases.yaml。
