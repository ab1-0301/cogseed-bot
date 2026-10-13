/** Static checks for the review bundle; writes only its report, never registers assets. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { validateAgentSpec, validateSkillDir, VALIDATOR_VERSION } from '../../../src/main/quality/index.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const json = (rel) => JSON.parse(read(rel));
const errors = [];
const checks = [];
function check(label, condition) {
  checks.push({ label, passed: Boolean(condition) });
  if (!condition) errors.push(label);
}
function files(dir, prefix = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? files(path.join(dir, entry.name), rel) : [rel];
  });
}

const agent = json('agent/agent-definition.draft.json');
const allowed = new Set(['agent_id', 'name', 'description_zh', 'category', 'interactive', 'inputs', 'workflow', 'knowhow', 'standards', 'skill_list']);
check('候选定义只使用此次必要的 CogSeed Agent 字段', Object.keys(agent).every((key) => allowed.has(key)));
check('没有写批准状态、运行配置或运行计数', !('status' in agent) && !('runtime' in agent) && !('runtime_stats' in agent));
check('办公分类、交互确认和稀疏输入正确', agent.category === 'office' && agent.interactive === true && agent.inputs.length === 0);
check('定义与可读工作流程一致', agent.workflow.trim() === read('agent/工作流程.md').trim());
check('专业能力与交付标准独立提供', agent.knowhow.length > 0 && agent.standards.length > 0);
const internalSkills = ['meeting-minutes', 'meeting-task-breakdown'];
check('Skill 依赖包含两个配套技能与外部 MeshSeed 能力', JSON.stringify(agent.skill_list) === JSON.stringify([...internalSkills, 'meshseed-account']));
check('声明中的三个技能均被工作流程实际引用', agent.skill_list.every((name) => agent.workflow.includes(`\`${name}\``)));
check('没有编造知识库写工具', !/`kb_(?:write|create|save|mkdir|create_folder)\b/.test(agent.workflow));
check('先保存转写并审阅纪要，确认后独立选择才拆分', agent.workflow.indexOf('### 4. 保存转写并登记产物') < agent.workflow.indexOf('### 5. 生成纪要并单独审阅') && agent.workflow.indexOf('### 5. 生成纪要并单独审阅') < agent.workflow.indexOf('### 6. 保存确认版后单独问阶段选择') && agent.workflow.indexOf('### 6. 保存确认版后单独问阶段选择') < agent.workflow.indexOf('### 7. 按需进入候选任务拆分'));
check('纪要确认、独立阶段选择与外部预览确认分开', agent.workflow.includes('### 6. 保存确认版后单独问阶段选择') && agent.workflow.includes('### 10. 单独确认外部预览并执行'));
check('明确登记当前轮完整产物列表并等待 completed 自动归档', agent.workflow.includes('publish_outputs({paths:') && agent.workflow.includes('后一次调用会替换前一次声明') && agent.workflow.includes('completed 终态自动'));
const reports = { agent: validateAgentSpec({ agentJson: agent }), skills: {} };
const required = ['SKILL.md', '_meta.json', 'schemas.json', 'references/input-contract.md', 'references/output-contract.md', 'references/skill-spec.yaml', 'references/ontology-mapping.md', 'references/governance-boundaries.md', 'references/validation-contract.md', 'references/eval-cases.yaml', 'references/kstar-evolution.md', 'evals/evals.json'];
const inventory = [];

for (const name of internalSkills) {
  const prefix = `skills/${name}`;
  const tree = files(path.join(root, prefix));
  check(`${name}: 完整包契约文件存在`, required.every((file) => tree.includes(file)));
  check(`${name}: 不含安装/运行产物或其他平台元数据`, tree.every((file) => !/^(?:agents|scripts|node_modules|\.git|dist|build)\//.test(file)));
  const body = read(`${prefix}/SKILL.md`);
  const match = /^---\n([\s\S]*?)\n---/.exec(body);
  const fm = match ? YAML.parse(match[1]) : {};
  check(`${name}: 可移植字段只有 name 与 description`, Object.keys(fm).sort().join(',') === 'description,name' && fm.name === name);
  check(`${name}: 分类是 office`, json(`${prefix}/_meta.json`).category === 'office');
  const spec = YAML.parse(read(`${prefix}/references/skill-spec.yaml`));
  check(`${name}: 候选上限和发布锁正确`, spec.promotion_ceiling === 'staged' && spec.production_release_allowed === false && spec.identity.artifact_state === 'draft');
  const yamlCases = YAML.parse(read(`${prefix}/references/eval-cases.yaml`));
  const evals = json(`${prefix}/evals/evals.json`);
  check(`${name}: 两种用例集一致且未冒充模型实测`, evals.status === 'not_run' && yamlCases.status === 'not_run' && evals.cases.length >= 5 && JSON.stringify(evals.cases.map(({ case_id, input, expected }) => ({ case_id, input, expected }))) === JSON.stringify(yamlCases.cases));
  check(`${name}: 不调用其他技能`, [...internalSkills, 'meshseed-account'].filter((other) => other !== name).every((other) => !tree.filter((file) => /\.(?:md|json|yaml)$/.test(file)).some((file) => read(`${prefix}/${file}`).includes(other))));
  for (const file of tree.filter((file) => file.endsWith('.md'))) {
    const text = read(`${prefix}/${file}`);
    for (const [, target] of text.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      if (/^[a-z]+:/i.test(target) || target.startsWith('#')) continue;
      const dest = path.resolve(root, prefix, path.dirname(file), target.split('#')[0]);
      check(`${name}: 引用 ${target} 可读取`, dest.startsWith(`${path.join(root, prefix)}${path.sep}`) && fs.existsSync(dest));
    }
  }
  const rc = json(`${prefix}/schemas.json`);
  check(`${name}: 运行边界声明未冒充实现`, rc.implemented === false);
  reports.skills[name] = validateSkillDir(path.join(root, prefix));
  for (const file of tree) {
    inventory.push({ path: `${prefix}/${file}`, disposition: file === '_meta.json' ? 'keep-runtime' : 'keep-reference', reason: file === '_meta.json' ? 'CogSeed 技能分类' : file === 'SKILL.md' ? '调用与业务契约' : 'SKILL.md 直接引用的契约或评估材料' });
  }
}

for (const file of files(root).filter((file) => /\.(?:md|json|yaml|mjs)$/.test(file))) {
  const text = read(file);
  check(`${file}: LF 与行尾空白检查`, !text.includes('\r') && !/[\t ]+$/m.test(text));
  if (file.endsWith('.md') && !file.startsWith('skills/')) {
    for (const [, target] of text.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      if (/^[a-z]+:/i.test(target) || target.startsWith('#')) continue;
      check(`${file}: 引用 ${target} 可读取`, fs.existsSync(path.resolve(root, path.dirname(file), target.split('#')[0])));
    }
  }
}

const validators = [reports.agent, ...Object.values(reports.skills)];
check('仓库 Agent / Skill 静态校验通过，仅允许 Level B 信息标注', validators.every((report) => report.ok && report.violations.every((item) => item.rule === 'shape_tier' && item.snippet === 'Level B')));
const output = { artifact_state: 'draft', validator_version: VALIDATOR_VERSION, passed: errors.length === 0, checks, reports, resource_audit: inventory, evidence_limits: ['此报告只验证源定义，安装结果另见 installation/verification 记录', '未运行模型评估', '本次没有生成或归档新的真实会议产物', '未创建外部任务', '复用 completed 后自动归档，不能证明当前任务产物已入库'], errors };
fs.writeFileSync(path.join(root, 'review/validation-report.json'), `${JSON.stringify(output, null, 2)}\n`, 'utf8');
console.log(JSON.stringify({ passed: output.passed, check_count: checks.length, errors, reports }, null, 2));
if (!output.passed) process.exitCode = 1;
