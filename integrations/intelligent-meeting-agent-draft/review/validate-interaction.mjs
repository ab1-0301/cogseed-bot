/** Source-contract and real form-protocol checks, never a model behavior eval. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const fixtures = JSON.parse(read('agent/交互表单示例.json')).forms;
const flow = read('agent/工作流程.md');
const taskInput = read('skills/meeting-task-breakdown/references/input-contract.md');
const taskSkill = read('skills/meeting-task-breakdown/SKILL.md');
const cases = [
  { id: 'unconfirmed_minutes', evidence: ['纪要未确认，不调用 `meeting-task-breakdown`', '不生成独立候选任务清单，不查询任务系统'], form: 'minutes_review', values: { minutes_decision: 'request_changes', minutes_changes: '修订结论' } },
  { id: 'revision_requires_new_review', evidence: ['必须重新确认新版本', '先改再审，不自动确认修改后版本'], form: 'minutes_review', values: { minutes_decision: 'request_changes', minutes_changes: '调整日期' } },
  { id: 'confirmed_minutes_then_stage_question', evidence: ['这一轮不调用拆分 Skill、不生成任务、不查询任务系统'], form: 'stage_choice', values: { task_stage_choice: 'split_tasks' } },
  { id: 'decline_split_is_complete', evidence: ['正常完成纪要整理', '不再次催促、不要求任务清单、不标失败/未完成'], form: 'stage_choice', values: { task_stage_choice: 'finish_minutes' } },
  { id: 'explicit_split_only', evidence: ['真实选择拆分才进入第二段', '缺任一依据就回到对应的纪要审阅或独立阶段选择'], form: 'stage_choice', values: { task_stage_choice: 'split_tasks' } },
  { id: 'list_only_no_external_creation', evidence: ['正常结束，不查询外部任务系统、不追问项目/阶段'], form: 'task_review', values: { selected_tasks: [], task_changes: '', task_next_action: 'keep_list' } },
  { id: 'external_preview_requires_authorization', evidence: ['都不是对本次具体预览的创建授权', '停止等待真实提交'], form: 'external_preview', values: { preview_decision: 'confirm_create', preview_changes: '' } },
  { id: 'cancel_external_is_complete', evidence: ['暂不创建 → 保存清单与真实预览状态并正常结束'], form: 'external_preview', values: { preview_decision: 'cancel_create', preview_changes: '' } },
  { id: 'legacy_combined_form_not_stage_choice', evidence: ['旧合并表单中的任务勾选不是确认纪要后独立选择拆分的依据', '新阶段规则优先于历史摘要'], form: 'stage_choice', values: { task_stage_choice: 'finish_minutes' } },
  { id: 'publish_before_form_auto_archive', evidence: ['用 `publish_outputs` 提交本轮实际新增文件完整列表', '不要求手动导入，不等待入库或索引'], form: 'minutes_review', values: { minutes_decision: 'confirm_minutes', minutes_changes: '' } },
];
const checks = [];
function check(label, fn) { fn(); checks.push(label); }

// Isolated module root: these protocol functions never activate a user,
// register an Agent, write a Skill or inspect the actual Library.
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'meeting-form-protocol-'));
process.env.COGSEED_WORKSPACE_ROOT = temp;
process.env.COGSEED_PC_DIR = path.resolve(root, '../..');
try {
  const { default: protocolLog } = await import('electron-log/main');
  protocolLog.transports.file.level = false;
  const { extractFormFromFinal, extractActorResultFromFinal, computeFormId, encodeSubmission, decodeSubmission } = await import('../../../src/main/features/group_chat/router.ts');
  for (const [name, fixture] of Object.entries(fixtures)) {
    check(`${name}: 简短单一表单可被现有真实协议解析`, () => {
      assert.ok(fixture.intro.length <= 200);
      assert.ok(fixture.fields.length >= 1 && fixture.fields.length <= 3);
      const response = `${fixture.intro}\n\n<agent-result status="waiting_input" />\n<agent-input-form>\n${JSON.stringify({ fields: fixture.fields })}\n</agent-input-form>`;
      const status = extractActorResultFromFinal(response);
      assert.equal(status.status, 'waiting_input');
      const parsed = extractFormFromFinal(status.cleanText, 'meeting-test-agent');
      assert.ok(parsed.form);
      assert.equal(parsed.form.fields.length, fixture.fields.length);
      assert.equal(parsed.cleanText, fixture.intro);
      assert.equal(parsed.form.agent_id, 'meeting-test-agent');
    });
  }
  for (const item of cases) {
    check(`${item.id}: 源契约闸口明确且实际表单提交可往返`, () => {
      for (const phrase of item.evidence) assert.ok(flow.includes(phrase), phrase);
      const fixture = fixtures[item.form];
      const parsed = extractFormFromFinal(`<agent-input-form>\n${JSON.stringify({ fields: fixture.fields })}\n</agent-input-form>`, 'meeting-test-agent');
      const formId = computeFormId('demo-conversation', item.id, 'meeting-test-agent', parsed.form.fields);
      const encoded = encodeSubmission({ form_id: formId, agent_id: 'meeting-test-agent', fields: parsed.form.fields }, item.values);
      const decoded = decodeSubmission(encoded);
      assert.deepEqual(decoded, { form_id: formId, agent_id: 'meeting-test-agent', values: item.values });
    });
  }
  check('纪要审阅不夹带任务选择；阶段选择单独一项', () => {
    assert.deepEqual(fixtures.minutes_review.fields.map((f) => f.id), ['minutes_decision', 'minutes_changes']);
    assert.deepEqual(fixtures.stage_choice.fields.map((f) => f.id), ['task_stage_choice']);
    assert.equal(fixtures.stage_choice.fields[0].default, 'finish_minutes');
    assert.ok(!fixtures.minutes_review.fields.some((f) => /task|project|assignee/.test(f.id)));
  });
  check('清单可仅保留，创建预览默认不授权', () => {
    assert.equal(fixtures.task_review.fields.find((f) => f.id === 'task_next_action').default, 'keep_list');
    assert.equal(fixtures.external_preview.fields[0].default, 'cancel_create');
  });
  check('拆分契约包含当前纪要确认和独立拆分授权', () => {
    assert.ok(taskInput.includes('minutes_confirmation') && taskInput.includes('split_authorization'));
    assert.ok(taskSkill.includes('result=null 且不生成任务'));
    assert.ok(!taskInput.includes('草稿时可先拆分'));
  });
  check('阶段完成回复可按现有协议正常成功且无表单', () => {
    const text = '纪要已确认并保存，本次整理完成。\n<agent-result status="success" />';
    const status = extractActorResultFromFinal(text);
    assert.equal(status.status, 'success');
    assert.equal(extractFormFromFinal(status.cleanText, 'meeting-test-agent').form, undefined);
  });
  const output = { evidence_level: 'source_contract_and_existing_form_protocol', passed: true, check_count: checks.length, checks, cases: cases.map(({ id, form }) => ({ id, form, source_rule_present: true, submission_roundtrip: true })), limitations: ['未调用模型执行各个语义场景', '未提交真实用户表单', '未生成真实会议文件或创建外部任务', '学习技能及产品运行摘要没有修改'] };
  fs.writeFileSync(path.join(root, 'review/interaction-report.json'), JSON.stringify(output, null, 2) + '\n');
  process.stdout.write(JSON.stringify(output, null, 2) + '\n');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
