/* S5 · 平台空间模板与定时任务模板 —— 客户端可交互高保真原型（里层页面），v3.1（2026-10-26 评审会后）。
   结构对照客户端 develop：左侧图标栏 → 任务 / 空间中心 / 自动化。样式全部来自客户端真实 CSS，控件来自 ui*.js。
   评审会结论的落点：
     · 内置与平台不再区分：平台模板和内置场景、内置任务示例同组，不打来源标签。
     · 模板 → 实例：创建出的空间 / 定时任务是独立实例，可自由编辑；不提示版本、不提示更新；来源只在「空间设置」留一行。
     · 一步完成：点「创建空间 / 创建」时，缺的 Agent / Skill 在一个确认框里一键安装，装完自动创建。
     · 任务模板以可编辑的任务内容为重点；依赖就是内容里的技能 / 连接器标签和执行 Agent，不另加展示行。
     · 模板留空的【…】直接在内容里改：空间不拦创建（指令下方一行提示、点名字定位）；定时任务拦住并选中第一处。
     · Hub 停用依赖由 Hub 校验引用后再停；客户端兜底：创建时说明并让用户明确选择，已建空间走现有「失效引用」。
   未定事项（不在本原型里画）：定时任务是否可以归属空间（评估 P2）、空间是否限制主智能体的 Skill（评估 P5）。
   没有评审导览条：所有按钮都能点，所有情况都在页面里点出来。异常情况挂在具体的模板和预置数据上——
     空间：投标材料准备 → 选目录 + 信任 + 改指令里的留空 + 一键安装并创建；课程论文写作 → 安装第一次失败、重试成功；
           产品发布筹备 → 能力暂时不可用，可选择不带它们创建；季度经营分析（已有空间）→ 空间设置里有失效引用。
     任务：项目周报汇总 → 安装并创建；会后待办跟进 → 先连接腾讯会议（列表里同名任务也因此未执行）；
           月末费用汇总 → 执行 Agent 被停用，启用并创建；季末对账提醒 → 单次模板不带时间，由用户选日期；竞品动态早报 → 直接创建。
     账号菜单（左下角头像）：退出 / 登录；「原型演示」里可以模拟断网。
   全部为内存模拟数据，不接 IPC / 账号 / Hub；刷新会重置。名称与内容均为示意。「现在」固定为 2026-10-26（周一）10:00。 */
(function () {
  'use strict';

  const W = window;
  const NOW = new Date(2026, 9, 26, 10, 0);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = (sel) => document.querySelector(sel);
  const icon = (name, cls) => (W.uiIconHtml ? W.uiIconHtml(name, cls || 'ui-icon') : '');
  const btn = (label, o) => {
    const x = o || {};
    return W.uiButton({ label, role: x.role || 'secondary', size: x.size || 'md', icon: x.icon, iconEnd: x.iconEnd, disabled: x.disabled, loading: x.loading, className: x.cls, attrs: { 'data-act': x.act, 'data-arg': x.arg, id: x.id } });
  };
  const iconBtn = (label, name, act, arg, cls) => W.uiIconButton({ label, icon: name, className: cls, attrs: { 'data-act': act, 'data-arg': arg } });
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, 3200); }

  /* ================= 模拟数据 ================= */
  // 能力条目 id：平台内容用 DEPS 的 key（可能需要安装 / 可能被停用）；角色模板自带的用 'b:名称'（随客户端提供）。
  const DEPS = {
    'agent:compliance': { kind: 'agent', name: '合规审阅员', desc: '对照制度条款审阅业务材料，列出需复核的差异及依据。' },
    'agent:weekly': { kind: 'agent', name: '周报助手', desc: '根据本周任务和产出生成结构清晰的周报。' },
    'agent:expense': { kind: 'agent', name: '费用助手', desc: '核对票据与报销规则，整理费用明细。' },
    'skill:summary': { kind: 'skill', name: '文档摘要', desc: '提取长文档的核心结论、关键数字与引用位置。', builtin: true },
    'skill:table': { kind: 'skill', name: '表格整理', desc: '统一表头与格式，把零散的表格整理成一张。' },
    'skill:dq': { kind: 'skill', name: '数据质量核验', desc: '检查缺失值、重复记录和汇总口径。' },
    'skill:weekly': { kind: 'skill', name: '周报生成', desc: '按固定结构生成周报。' },
    'skill:lit': { kind: 'skill', name: '文献检索', desc: '按关键词检索并整理文献清单。', failFirst: true },
    'skill:release': { kind: 'skill', name: '发布清单', desc: '生成发布检查清单。', hubDisabled: true },
    'skill:ocr': { kind: 'skill', name: 'OCR 文字识别', desc: '识别图片和扫描件里的文字。', needClient: '1.5.0' },
  };
  const KIND_LABEL = { agent: 'Agent', skill: 'Skill' };
  const CONNECTORS = { feishu: '飞书', 'tencent-meeting': '腾讯会议' };

  const ROLES = [
    { id: 'student', name: '学生', desc: '以真正理解而不是记忆为目标，按截止日和掌握度规划学习动作。', agents: ['学习研究Agent', '学习计划Agent', '练习反馈Agent'], skills: ['guided-learning', 'weekly-review', 'daily-priority', 'term-map', 'reading-notes'] },
    { id: 'scholar', name: '学者', desc: '把宽泛主题收敛为可研究的问题，构建文献证据表并核验引文。', agents: ['文献综述Agent', '研究设计评审Agent', '引文核验Agent'], skills: ['reproducibility', 'question-refinement', 'design-review', 'literature-evidence', 'academic-writing'] },
    { id: 'fde', name: 'FDE 交付', desc: '从客户业务成果出发澄清现状与约束，设计可签署的验收证据。', agents: ['解决方案草案Agent', '客户Context Agent', '集成验证Agent'], skills: ['integration-map', 'solution-design', 'acceptance-evidence', 'context-clarification', 'delivery-risk'] },
    { id: 'product_manager', name: '产品经理', desc: '从问题与证据出发定义需求、范围与验收，推动方案落地。', agents: ['PRD一致性检查Agent', '竞品研究Agent', '客户需求评估Agent'], skills: ['prd-user-stories', 'requirement-evidence', 'acceptance-evaluation', 'product-metrics', 'competitor-market-research', 'feature-prioritization'] },
    { id: 'project_manager', name: '项目经理', desc: '拆解里程碑与依赖，跟踪进度和风险，组织交付节奏。', agents: ['周度状态Agent', '项目风险扫描Agent', '项目计划Agent'], skills: ['meeting-actions', 'scope-wbs', 'milestone-plan', 'status-review', 'risk-dependency'] },
    { id: 'technical_writer', name: '技术写作', desc: '建立文档体系与术语规范，产出准确、可维护的技术内容。', agents: ['文档一致性检查Agent', '文档来源探索Agent', '文档变更影响Agent'], skills: ['terminology', 'source-extraction', 'information-architecture', 'technical-writing', 'version-diff'] },
    { id: 'recruiter', name: '招聘专员', desc: '梳理岗位画像，筛选与评估候选人，推进招聘流程。', agents: ['招聘评估缺口Agent', '简历批量解析Agent', '候选人对比Agent'], skills: ['feedback-summary', 'resume-evidence', 'interview-design', 'match-matrix', 'jd-intake'] },
    { id: 'software_engineer', name: '软件工程师', desc: '在现有代码库里实现与修复功能，按仓库规范验证改动。', agents: ['代码库探索Agent', '代码质量评审Agent', '测试运行Agent'], skills: ['review', 'implementation-plan', 'testing', 'debugging', 'repo-exploration'] },
    { id: 'ecommerce_ops', name: '电商运营', desc: '围绕商品、活动与数据复盘，制定并执行运营动作。', agents: ['商品诊断Agent', '活动复盘Agent', '店铺数据Agent'], skills: ['product-listing', 'campaign-plan', 'sales-review', 'customer-insight', 'pricing-check'] },
  ];
  const roleById = (id) => ROLES.find((r) => r.id === id);
  const roleIdByName = (n) => (ROLES.find((r) => r.name === n) || {}).id;

  const SCENES = [
    { id: 'education', name: '教育', icon: 'book-open', desc: '学生与学者的学习研究空间：课程管理、论文写作、知识体系构建', roles: ['student', 'scholar'] },
    { id: 'writing', name: '写作', icon: 'file-text', desc: '技术写作与知识管理空间：文档体系、术语治理、内容发布', roles: ['technical_writer'] },
    { id: 'workplace', name: '职场', icon: 'presentation', desc: '产品、项目与交付的专业协作空间：需求管理、进度追踪、方案交付', roles: ['product_manager', 'project_manager', 'fde'] },
    { id: 'custom', name: '自定义', icon: 'plus', desc: '自由拼装：不预设模板，自行选择角色与资源组合', roles: [] },
  ];
  const WS_TPL = [
    {
      id: 'hw-bid', name: '投标材料准备', icon: 'file-text', ver: '1.2.0',
      desc: '按招标文件整理资质、方案与报价材料，逐项核对缺漏。', roles: ['product_manager', 'project_manager'],
      instruction: '本空间用于【公司名称】参与「【投标项目名称】」的投标准备。\n1. 先通读招标文件，列出资格要求、评分项和提交格式；\n2. 对照公司资料逐项核对，缺失的列入补件清单；\n3. 报价表须与技术方案口径一致，有差异时先提示再修改。',
      fills: [{ key: '公司名称', hint: '投标主体全称' }, { key: '投标项目名称', hint: '招标公告里的项目名称' }],
      projectDir: 'required', dirDemo: '~/Documents/投标/城市更新项目',
      extras: ['agent:compliance', 'skill:summary', 'skill:table', 'skill:dq'],
    },
    {
      id: 'hw-course', name: '课程论文写作', icon: 'book-open', ver: '1.0.0',
      desc: '从选题、文献整理到成稿修改，按课程要求推进论文。', roles: ['student', 'scholar'],
      instruction: '本空间用于「【课程名称】」的课程论文。按老师给的要求控制篇幅与引用格式；每次修改先说明改了什么。',
      fills: [{ key: '课程名称', hint: '例如：城市规划原理' }],
      projectDir: 'optional', dirDemo: '~/Documents/课程/论文',
      extras: ['skill:summary', 'skill:lit'],
    },
    {
      id: 'hw-launch', name: '产品发布筹备', icon: 'zap', ver: '2.0.1',
      desc: '梳理发布清单、对外说明和回滚预案，按节点推进。', roles: ['product_manager'],
      instruction: '本空间用于产品发布筹备：先列发布清单与负责人，再写对外说明，最后核对回滚预案。',
      fills: [], projectDir: 'optional', dirDemo: '~/Projects/release',
      extras: ['skill:summary', 'skill:release', 'skill:ocr'],
    },
  ];
  const findWs = (id) => WS_TPL.find((t) => t.id === id);

  const BUILTIN_TASKS = [
    { id: 'tech_news', name: '科技早报', icon: 'globe', desc: '早晨汇总科技、AI 和产品动态，筛出适合办公人群快速浏览的重点。', seed: '汇总过去 24 小时科技、AI 和产品领域的重要动态，按主题分组，每条附一句要点和来源，输出适合快速浏览的简报。', schedule: { type: 'daily', hour: 8, minute: 30 } },
    { id: 'daily_wrapup', name: '每日工作收尾', icon: 'clipboard-list', desc: '下班前整理当天进展、风险和明日待办，适合个人复盘或团队同步。', seed: '帮我整理今天的工作收尾：列出今日主要进展、遇到的风险或阻塞、以及明天需要优先处理的待办事项。', schedule: { type: 'daily', hour: 18, minute: 0 } },
    { id: 'meeting_prep', name: '会议准备', icon: 'presentation', desc: '每天开始前梳理会议目标、待确认问题和需要提前准备的材料。', seed: '帮我准备今天的会议：梳理会议目标、需要确认的关键问题清单，以及应提前准备的材料和数据。', schedule: { type: 'daily', hour: 8, minute: 45 } },
    { id: 'meeting_digest', name: '会议整理', icon: 'clipboard-list', desc: '会后自动整理会议转写，输出决议、待办与责任人。', seed: '帮我整理今天的会议转写：提取关键决议、待办事项与责任人，并标出需要我跟进的部分。', schedule: { type: 'daily', hour: 19, minute: 0 } },
    { id: 'weekly_report', name: '周报草稿', icon: 'file-text', desc: '每周五生成一份结构化周报草稿，减少临下班补材料的成本。', seed: '帮我生成本周周报草稿，按「本周完成」「进行中」「下周计划」「风险与需要支持」四部分组织，保持简洁的要点式表达。', schedule: { type: 'weekly', weekday: 5, hour: 17, minute: 30 } },
    { id: 'project_health', name: '项目健康巡检', icon: 'zap', desc: '定期检查项目状态、近期变更和潜在风险，适合研发或运营项目。', seed: '对当前项目做一次健康巡检：概述整体状态、近期关键变更、潜在风险点，并给出建议的处理优先级。', schedule: { type: 'daily', hour: 10, minute: 0 } },
    { id: 'monthly_admin', name: '月度行政提醒', icon: 'star', desc: '月底前提醒整理发票、报销、续费、合同和常规行政待办。', seed: '帮我梳理本月的行政待办清单：发票、报销、订阅续费、合同到期等需要在月底前处理的事项，并按紧急程度排序。', schedule: { type: 'monthly', day: 25, hour: 10, minute: 0 } },
  ];
  // 平台任务模板：content 里的 {skill:x} / {conn:x} 渲染成输入框里的技能 / 连接器标签（与对话输入框一致）
  const TASK_TPL = [
    { id: 'ht-weekly', name: '项目周报汇总', icon: 'file-text', desc: '每周五汇总项目进展和风险，写入飞书文档。',
      content: '汇总本周「【项目名称】」的任务进展、已完成事项和风险，用 {skill:skill:weekly} 按「本周完成 / 风险 / 下周计划」整理成周报，通过 {conn:feishu} 写入文档「【周报文档名】」。',
      fills: [{ key: '项目名称', hint: '例如：城市更新项目' }, { key: '周报文档名', hint: '飞书里已有的文档名' }],
      recipient: 'agent:weekly', schedule: { type: 'weekly', weekday: 5, hour: 17, minute: 0 } },
    { id: 'ht-competitor', name: '竞品动态早报', icon: 'globe', desc: '每天早上整理竞品的产品更新和公开报道。',
      content: '整理过去 24 小时【关注的竞品】的产品更新和公开报道，用 {skill:skill:summary} 每家不超过三条，注明来源链接。',
      fills: [{ key: '关注的竞品', hint: '用顿号分隔' }], recipient: 'cogseed', schedule: { type: 'daily', hour: 9, minute: 0 } },
    { id: 'ht-meeting', name: '会后待办跟进', icon: 'clipboard-list', desc: '每天下班后读取会议转写，列出决定、待办和责任人。',
      content: '读取今天 {conn:tencent-meeting} 里的会议转写，列出决定、待办和责任人；待办写明截止时间。',
      fills: [], recipient: 'cogseed', schedule: { type: 'daily', hour: 19, minute: 0 } },
    { id: 'ht-month', name: '月末费用汇总', icon: 'star', desc: '每月最后一天汇总费用明细，标出超预算项。',
      content: '用 {skill:skill:dq} 汇总本月费用明细，按类别统计并标出超预算项。',
      fills: [], recipient: 'agent:expense', schedule: { type: 'monthly', day: 31, hour: 18, minute: 0 } },
    { id: 'ht-quarter', name: '季末对账提醒', icon: 'clock', desc: '季末前提醒完成对账，列出还没收到的单据。',
      content: '提醒我在季末前完成【对账范围】的对账，用 {skill:skill:dq} 列出还没收到的单据。',
      fills: [{ key: '对账范围', hint: '例如：供应商应付账款' }], recipient: 'cogseed', schedule: { type: 'one_time' } },
  ];
  const findTt = (id) => TASK_TPL.find((t) => t.id === id);
  const RECIPIENTS = [{ id: 'cogseed', name: 'CogSeed' }, { id: 'agent:weekly', name: '周报助手' }, { id: 'agent:compliance', name: '合规审阅员' }, { id: 'agent:expense', name: '费用助手' }];
  const recipientName = (id) => (RECIPIENTS.find((r) => r.id === id) || { name: id }).name;

  /* ================= 状态 ================= */
  const s = {};
  let uid = 0;
  const nextId = (p) => `${p}-${(uid += 1)}`;
  function reset() {
    (s.timers || []).forEach(clearTimeout);
    Object.assign(s, {
      module: 'workspace', wsView: 'center', spaceId: null, spaceTab: 'tasks', configOpen: false,
      auth: 'in', hub: 'ready', failed: new Set(), menuOpen: false, openMenu: null,
      installed: new Set(['agent:compliance', 'agent:weekly', 'agent:expense', 'skill:dq']),
      userOff: new Set(['agent:expense']), conns: { feishu: true, 'tencent-meeting': false },
      spaces: [], tasks: [], convs: [], chat: { mode: 'new', convId: null, spaceId: null, draft: '' },
      modal: null, popup: null, timers: [], other: '',
    });
    const bid = findWs('hw-bid');
    s.spaces = [
      { id: 'sp-bid', name: '城市更新项目投标', icon: 'file-text', updated: '3 天前', roles: ['product_manager', 'project_manager'], extras: [...bid.extras], text: '本空间用于青禾城市科技有限公司参与「老城区更新改造二期」的投标准备。\n1. 先通读招标文件，列出资格要求、评分项和提交格式；\n2. 对照公司资料逐项核对，缺失的列入补件清单；\n3. 报价表须与技术方案口径一致，有差异时先提示再修改。', dir: bid.dirDemo, tools: ['claude'], invalid: [], origin: { name: bid.name, at: '10月23日' } },
      { id: 'sp-ops', name: '季度经营分析', icon: 'presentation', updated: '2 天前', roles: ['product_manager', 'project_manager'], extras: ['skill:summary', 'skill:dq'], text: '按季度汇总经营指标，核对变化原因。', dir: '', tools: [], invalid: ['经营看板（平台已停用）'] },
      { id: 'sp-paper', name: '论文写作', icon: 'book-open', updated: '5 天前', roles: ['student', 'scholar'], extras: [], text: '学位论文的文献与章节管理。', dir: '', tools: [], invalid: [] },
    ];
    s.convs = [
      { id: 'c-5', title: '报价表与技术方案口径核对', spaceId: 'sp-bid', at: '今天 09:20', messages: [{ role: 'user', text: '核对报价表和技术方案里的数量、单价口径是否一致。' }, { role: 'bot', who: '合规审阅员', text: '[ 发现 3 处口径不一致，已列出位置和建议改法 ]' }] },
      { id: 'c-6', title: '补件清单整理', spaceId: 'sp-bid', at: '昨天', messages: [{ role: 'user', text: '对照资格要求，列出公司资料里缺的材料。' }, { role: 'bot', who: 'CogSeed', text: '[ 补件清单：营业执照副本、近三年审计报告… ]' }] },
      { id: 'c-1', title: '资格要求清单', spaceId: 'sp-bid', at: '3 天前', messages: [{ role: 'user', text: '先把招标文件里的资格要求列成清单。' }, { role: 'bot', who: 'CogSeed', text: '[ 按招标文件整理出的资格要求清单 ]' }] },
      { id: 'c-2', title: '三季度指标复盘', spaceId: 'sp-ops', at: '2 天前', messages: [{ role: 'user', text: '对比三季度和二季度的核心指标。' }, { role: 'bot', who: 'CogSeed', text: '[ 指标对比与变化原因 ]' }] },
      { id: 'c-3', title: '第二章修改', spaceId: 'sp-paper', at: '5 天前', messages: [{ role: 'user', text: '帮我检查第二章的引用格式。' }, { role: 'bot', who: 'CogSeed', text: '[ 引用格式检查结果 ]' }] },
      { id: 'c-4', title: '会后待办跟进 · 产品组', spaceId: null, at: '10/22', auto: true, messages: [{ role: 'user', auto: '自动化任务「会后待办跟进 · 产品组」：由定时计划发送', text: '读取今天腾讯会议里的会议转写，列出决定、待办和责任人。' }, { role: 'bot', who: 'CogSeed', text: '[ 10/22 会议的决定、待办与责任人 ]' }] },
    ];
    // 产物：任务里生成的文件（来源任务、生成者、时间、大小）
    s.artifacts = [
      { id: 'a1', spaceId: 'sp-bid', name: '报价口径差异说明.docx', ext: 'docx', type: 'document', size: '86 KB', conv: 'c-5', agent: '合规审阅员', time: '今天 09:41', group: '今天', order: 9 },
      { id: 'a2', spaceId: 'sp-bid', name: '报价表-核对版.xlsx', ext: 'xlsx', type: 'spreadsheet', size: '142 KB', conv: 'c-5', agent: '合规审阅员', time: '今天 09:38', group: '今天', order: 8 },
      { id: 'a3', spaceId: 'sp-bid', name: '补件清单.xlsx', ext: 'xlsx', type: 'spreadsheet', size: '38 KB', conv: 'c-6', agent: 'CogSeed', time: '昨天 17:05', group: '本周', order: 7 },
      { id: 'a4', spaceId: 'sp-bid', name: '技术方案-章节提纲.pptx', ext: 'pptx', type: 'presentation', size: '2.1 MB', conv: 'c-6', agent: 'CogSeed', time: '昨天 15:12', group: '本周', order: 6 },
      { id: 'a5', spaceId: 'sp-bid', name: '资格要求清单.pdf', ext: 'pdf', type: 'document', size: '412 KB', conv: 'c-1', agent: 'CogSeed', time: '10/23 11:30', group: '更早', order: 5 },
      { id: 'a6', spaceId: 'sp-bid', name: '投标进度看板.html', ext: 'html', type: 'web', size: '24 KB', conv: 'c-1', agent: 'CogSeed', time: '10/23 10:02', group: '更早', order: 4 },
      { id: 'a7', spaceId: 'sp-ops', name: '三季度指标对比.xlsx', ext: 'xlsx', type: 'spreadsheet', size: '96 KB', conv: 'c-2', agent: 'CogSeed', time: '10/24 16:20', group: '本周', order: 3 },
      { id: 'a8', spaceId: 'sp-paper', name: '第二章-引用检查.docx', ext: 'docx', type: 'document', size: '54 KB', conv: 'c-3', agent: 'CogSeed', time: '10/21 20:10', group: '更早', order: 2 },
    ];
    // 资产：经过确认、可持续复用的四类认知与能力
    s.assets = [
      { id: 's1', spaceId: 'sp-bid', type: 'rule', mark: '规', name: '报价与技术方案口径一致', desc: '数量、单价、交付周期在报价表和技术方案里必须一致；有差异先提示再改。' },
      { id: 's2', spaceId: 'sp-bid', type: 'template', mark: '模', name: '投标文件目录结构', desc: '商务部分 / 技术部分 / 报价部分 / 资格证明，按招标文件要求排序。' },
      { id: 's3', spaceId: 'sp-bid', type: 'personal', mark: '我', name: '投标主体信息', desc: '青禾城市科技有限公司；联系人与授权代表信息以最新授权书为准。' },
      { id: 's4', spaceId: 'sp-bid', type: 'skill_method', mark: '技', name: '补件清单生成方法', desc: '逐条对照资格要求，缺失项写明「材料名 / 出具单位 / 预计时间」。' },
      { id: 's5', spaceId: 'sp-ops', type: 'rule', mark: '规', name: '指标环比口径', desc: '环比统一按自然季度计算，剔除一次性收入。' },
    ];
    s.art = { q: '', type: 'all', source: 'all', group: 'time', sort: 'newest', view: 'list' };
    s.assetFilter = 'all';
    s.tasks = [
      { id: 't-meeting', title: '会后待办跟进 · 产品组', content: '读取今天腾讯会议里的会议转写，列出决定、待办和责任人；待办写明截止时间。', recipient: 'cogseed', schedule: { type: 'daily', hour: 19, minute: 0 }, enabled: true, last: '10/22 19:00', skip: '10/23 19:00 未执行：腾讯会议 未连接', skipConn: 'tencent-meeting' },
      { id: 't-wrap', title: '每日工作收尾', content: BUILTIN_TASKS[1].seed, recipient: 'cogseed', schedule: { type: 'daily', hour: 18, minute: 0 }, enabled: true, last: '10/23 18:00' },
      { id: 't-news', title: '科技早报', content: BUILTIN_TASKS[0].seed, recipient: 'cogseed', schedule: { type: 'daily', hour: 8, minute: 30 }, enabled: false, last: '' },
    ];
  }
  const later = (fn, ms) => { s.timers.push(setTimeout(fn, ms)); };
  const platformOn = () => s.auth === 'in' && s.hub === 'ready';
  const spaceById = (id) => s.spaces.find((x) => x.id === id);

  /* ---------- 能力条目 ---------- */
  const isBundled = (id) => id.startsWith('b:');
  const itemName = (id) => (isBundled(id) ? id.slice(2) : DEPS[id].name);
  const itemKind = (id, kindHint) => (isBundled(id) ? kindHint : DEPS[id].kind);
  /** ok 可用 / missing 需安装 / off 用户停用 / disabled 平台停用 / incompat 版本不兼容 */
  function depState(id) {
    if (isBundled(id) || id === 'cogseed') return 'ok';
    const d = DEPS[id];
    if (d.builtin) return 'ok';
    if (d.hubDisabled) return 'disabled';
    if (d.needClient) return 'incompat';
    if (!s.installed.has(id)) return 'missing';
    if (s.userOff.has(id)) return 'off';
    return 'ok';
  }
  const unavailableReason = (id) => { const st = depState(id); return st === 'disabled' ? '平台已停用这项内容' : st === 'incompat' ? `需要客户端 ${DEPS[id].needClient} 或更高版本` : ''; };
  /** 角色模板自带的能力（不可移除）+ 额外选的能力 */
  function capItems(roles, extras, kind) {
    const bundled = [];
    roles.forEach((rid) => { const r = roleById(rid); (kind === 'agent' ? r.agents : r.skills).forEach((n) => { const id = 'b:' + n; if (!bundled.includes(id)) bundled.push(id); }); });
    const extra = extras.filter((id) => !isBundled(id) && DEPS[id].kind === kind);
    return { bundled, extra, all: [...bundled, ...extra] };
  }

  /* ---------- 时间 ---------- */
  const WD = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const pad = (n) => String(n).padStart(2, '0');
  const lastDay = (y, m) => new Date(y, m + 1, 0).getDate();
  const fmtFull = (d) => `${d.getMonth() + 1}月${d.getDate()}日 ${WD[d.getDay()]} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  function summary(sc) {
    const hm = `${pad(sc.hour)}:${pad(sc.minute)}`;
    if (sc.type === 'one_time') { if (!sc.at) return '不重复 · 时间待选'; const d = new Date(sc.at); return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`; }
    if (sc.type === 'daily') return `每天 ${hm}`;
    if (sc.type === 'weekly') return `每${WD[sc.weekday]} ${hm}`;
    return `每月 ${sc.day} 日 ${hm}`;
  }
  function nextRun(sc) {
    if (sc.type === 'one_time') { if (!sc.at) return null; const d = new Date(sc.at); return d > NOW ? d : null; }
    const at = (d) => { d.setHours(sc.hour, sc.minute, 0, 0); return d; };
    if (sc.type === 'daily') { const d = at(new Date(NOW)); if (d <= NOW) d.setDate(d.getDate() + 1); return d; }
    if (sc.type === 'weekly') { const d = at(new Date(NOW)); let add = (sc.weekday - d.getDay() + 7) % 7; if (add === 0 && d <= NOW) add = 7; d.setDate(d.getDate() + add); return d; }
    for (let i = 0; i < 3; i += 1) {
      const y = NOW.getFullYear(), m = NOW.getMonth() + i;
      const d = at(new Date(y, m, Math.min(sc.day, lastDay(y, m))));
      if (d > NOW) return d;
    }
    return null;
  }
  /** 单次任务模板的时间已过：按模板的时分取下一个还没到的时间 */
  function rollForward(at) {
    const t = new Date(at);
    const d = new Date(NOW); d.setHours(t.getHours(), t.getMinutes(), 0, 0);
    if (d <= NOW) d.setDate(d.getDate() + 1);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  const fillText = (text, fills) => text.replace(/【([^】]+)】/g, (m, k) => ((fills[k] || '').trim() ? fills[k].trim() : m));
  /** 新建空间：指令里还留着的【…】，列成一行，点名字定位到指令里（不拦创建）。 */
  function wsRemainHtml(m) {
    const left = m.tplId ? remainingFills(m.text) : [];
    if (!left.length) return '';
    const t = findWs(m.tplId);
    const hint = (k) => ((t.fills.find((f) => f.key === k) || {}).hint || '');
    return `还有 ${left.length} 处待替换：${left.map((k) => `<button type="button" class="ap-ws-remain-link" data-act="locate-fill" data-arg="${esc(k)}" title="${esc(hint(k))}">${esc(k)}</button>`).join('、')}<small>点名字定位到指令里；没改完也可以创建</small>`;
  }
  const remainingFills = (text) => Array.from(new Set((text.match(/【([^】]+)】/g) || []).map((x) => x.slice(1, -1))));

  /* ================= 外壳 ================= */
  function paintShell() {
    $('#app-rail-items').innerHTML = W.uiAppRail({ activeModule: s.module === 'chat' ? 'task' : s.module === 'other' ? s.other : s.module });
    document.body.classList.toggle('shell-no-sidebar', s.module !== 'chat');
    ['workspace', 'auto', 'chat', 'other'].forEach((m) => $(`#panel-${m}`).classList.toggle('active', s.module === m));
    const acc = $('#hub-account-chip-root');
    acc.hidden = false;
    const out = s.auth === 'out';
    acc.innerHTML = W.uiUserMenuTrigger({ id: 'hub-account-chip', open: s.menuOpen, name: out ? '未登录' : '雨萱', description: out ? '登录后使用平台内容' : '个人工作空间', avatar: out ? { text: '?' } : { text: '雨', variant: 'gradient' }, ariaLabel: '用户菜单' })
      + '<div class="hub-chip-menu" id="ap-account-menu" role="menu" hidden></div>';
    paintMenu();
    const tools = $('#app-shell-tools');
    if (tools && W.uiSidebarTools && !tools.innerHTML) tools.innerHTML = W.uiSidebarTools({});
  }
  /** 账号菜单：沿用客户端的用户菜单面板。「原型演示」一项只在原型里有，用来模拟断网。 */
  function paintMenu() {
    const menu = $('#ap-account-menu'); if (!menu) return;
    menu.hidden = !s.menuOpen;
    const trigger = $('#hub-account-chip'); if (trigger) trigger.setAttribute('aria-expanded', String(s.menuOpen));
    if (!s.menuOpen) { menu.innerHTML = ''; return; }
    const out = s.auth === 'out';
    const items = out ? [{ action: 'login', label: '登录', icon: 'log-in' }]
      : [{ action: 'settings', label: '设置', icon: 'settings' }, { action: 'logout', label: '退出登录', icon: 'log-out', separatorBefore: true }];
    items.push({ action: 'offline', label: s.hub === 'error' ? '恢复网络（原型演示）' : '模拟断网（原型演示）', icon: 'refresh', separatorBefore: true });
    menu.innerHTML = W.uiUserMenuPanel({ avatar: out ? { text: '?' } : { text: '雨', variant: 'gradient' }, name: out ? '未登录' : '雨萱', description: out ? '登录后使用平台内容' : '个人工作空间', items });
    if (W.hydrateUiIcons) W.hydrateUiIcons(menu);
  }
  /** 小下拉菜单（空间卡片「更多」、任务行「更多」、执行者选择）。 */
  function menuHtml(items) {
    return `<div class="ap-menu" role="menu">${items.map((it) => (it.sep ? '<div class="hub-chip-menu-sep" role="separator"></div>'
      : `<button type="button" class="hub-chip-menu-item${it.danger ? ' is-danger' : ''}" role="menuitem" data-act="${esc(it.act)}" data-arg="${esc(it.arg || '')}"${it.disabled ? ' disabled' : ''}>${it.label}</button>`)).join('')}</div>`;
  }

  /* ================= 空间中心 ================= */
  function platformNotice(what) {
    if (s.auth === 'out') return `<div class="ap-inline-note" data-new="平台内容取不到时的一行提示"><span>登录后可以看到更多平台${what}。</span>${btn('登录', { size: 'sm', act: 'login' })}</div>`;
    if (s.hub === 'error') return `<div class="ap-inline-note is-warn" data-new="平台内容取不到时的一行提示"><span>暂时无法获取平台${what}，以上内置内容照常可用。</span>${btn('重试', { size: 'sm', act: 'retry' })}</div>`;
    return '';
  }
  function spaceCard(sp) {
    const convs = s.convs.filter((c) => c.spaceId === sp.id);
    const caps = { a: capItems(sp.roles, sp.extras, 'agent').all.length, k: capItems(sp.roles, sp.extras, 'skill').all.length };
    const open = s.openMenu === 'space:' + sp.id;
    return `<article class="ws-space-card ui-resource-card" data-act="open-space" data-arg="${esc(sp.id)}">
      <div class="ws-card-top"><div class="ws-space-name"><div class="ws-space-icon">${icon(sp.icon)}</div><div><h3>${esc(sp.name)}</h3><small>${esc(sp.updated)}</small></div></div>
        ${W.uiIconButton({ label: `${sp.name}的更多操作`, icon: 'more-horizontal', className: 'ws-more', attrs: { 'data-act': 'space-more', 'data-arg': sp.id } })}
        <div class="ws-more-menu" data-act="noop"${open ? '' : ' hidden'}>
          <div class="ws-more-row"><span>角色模板</span><strong>${esc(sp.roles.map((r) => roleById(r).name).join(' ') || '未选择')}</strong></div>
          <div class="ws-more-row"><span>Skill</span><strong>${caps.k} 项</strong></div>
          <div class="ws-more-row"><span>Agent</span><strong>${caps.a} 个</strong></div>
          ${sp.invalid.length ? `<div class="ws-more-row"><span>不可用引用</span><strong>${sp.invalid.length} 项</strong></div>` : ''}
          <div class="ws-more-actions">${W.uiButton({ label: '重命名', role: 'ghost', size: 'sm', className: 'ws-more-action', attrs: { 'data-act': 'rename-space', 'data-arg': sp.id } })}${W.uiButton({ label: '删除空间', role: 'danger', size: 'sm', className: 'ws-more-danger', attrs: { 'data-act': 'delete-space', 'data-arg': sp.id } })}</div>
        </div></div>
      <p class="ws-desc">${esc(sp.text.split('\n')[0])}</p><p class="ws-space-roles">${esc(sp.roles.map((r) => roleById(r).name).join(' + '))}</p>
      <div class="ws-recent"><div><small>最近</small><strong>${esc(convs[0] ? convs[0].title : '暂无最近任务')}</strong></div>
        ${W.uiButton({ label: '继续工作', role: 'ghost', size: 'sm', iconEnd: 'chevron-right', className: 'ws-card-action', attrs: { 'data-act': 'continue', 'data-arg': sp.id } })}</div></article>`;
  }
  const cardBottom = (left, label, act, arg) => `<div class="ws-template-bottom"><span>${left}</span>${W.uiButton({ label, role: 'ghost', size: 'sm', iconEnd: 'chevron-right', className: 'ws-card-action', attrs: { 'data-act': act, 'data-arg': arg } })}</div>`;
  const sceneCard = (sc) => `<article class="ws-template-card ws-scene-card" data-act="new-space" data-arg="scene:${esc(sc.id)}">
      <div class="ws-template-mark">${icon(sc.icon)}</div><h3>${esc(sc.name)}</h3><p>${esc(sc.desc)}</p>
      ${cardBottom(`${sc.roles.length ? esc(sc.roles.map((r) => roleById(r).name).join(' + ')) + ' · ' : ''}场景`, '用此场景创建', 'new-space', `scene:${sc.id}`)}</article>`;
  const hubSceneCard = (t) => `<article class="ws-template-card ws-scene-card" data-act="new-space" data-arg="hub:${esc(t.id)}" data-new="平台下发的空间模板，和内置场景同组、不打标签">
      <div class="ws-template-mark">${icon(t.icon)}</div><h3>${esc(t.name)}</h3><p>${esc(t.desc)}</p>
      ${cardBottom(`${esc(t.roles.map((r) => roleById(r).name).join(' + '))} · 场景`, '用此场景创建', 'new-space', `hub:${t.id}`)}</article>`;
  function vCenter() {
    const scenes = [...SCENES.slice(0, 3).map(sceneCard), ...(platformOn() ? WS_TPL.map(hubSceneCard) : []), sceneCard(SCENES[3])];
    return `<div class="ws-view">
      <div class="ws-center-header">${W.uiPageHeader({ title: '工作空间', actions: [{ label: '新建空间', icon: 'plus', attrs: { 'data-act': 'new-space', 'data-arg': 'blank' } }] })}</div>
      <div class="ws-refresh-notice" aria-hidden="true"></div>
      <div class="ws-center">
        <section class="ws-section"><div class="ws-section-head"><div class="ws-section-title"><h2>我的空间 <span>· ${s.spaces.length}</span></h2></div></div>
          ${s.spaces.length ? `<div class="ws-space-grid ui-resource-grid">${s.spaces.map(spaceCard).join('')}</div>` : W.uiEmptyState({ kind: 'actionable', title: '还没有工作空间', hint: '点击新建空间，或从下方模板开始。', action: { label: '新建空间', attrs: { 'data-act': 'new-space', 'data-arg': 'blank' } } })}</section>
        <section class="ws-section ws-template-section"><div class="ws-section-head"><div class="ws-section-title"><h2>从模板创建</h2></div></div>
          <div class="ws-create-group-label">场景</div>
          <div class="ws-template-grid ws-scene-grid ui-resource-grid">${scenes.join('')}</div>
          ${platformNotice('场景模板')}
          ${''/* 评审意见：不再单独展示「角色模板」分组。角色模板不由 Hub 分发（来源是个人本体），只作为可引用的资源，在「能力配置 → 角色」里选。与现有客户端不同，待确认。 */}
        </section>
      </div></div>`;
  }

  /* ================= 新建空间（内置场景 / 角色模板 / 空白 / 平台模板 共用一个弹窗）================= */
  function openWsCreate(src) {
    const [type, id] = src.split(':');
    const base = { type, tplId: null, name: '', tag: '', fills: {}, text: '', dir: '', dirRequired: false, dirDemo: '~/Projects/my-project', tools: ['claude'], roles: [], extras: [], required: [], error: '', dropped: [] };
    if (type === 'hub') {
      const t = findWs(id);
      Object.assign(base, { tplId: id, name: t.name, tag: `${t.name}模板`, text: t.instruction, dirRequired: t.projectDir === 'required', dirDemo: t.dirDemo, roles: [...t.roles], extras: [...t.extras], required: [...t.extras] });
    } else if (type === 'scene') {
      const sc = SCENES.find((x) => x.id === id);
      Object.assign(base, { name: sc.id === 'custom' ? '' : sc.name, tag: sc.id === 'custom' ? '' : `${sc.name}场景`, roles: [...sc.roles] });
    } else if (type === 'role') {
      const r = roleById(id);
      Object.assign(base, { name: r.name, tag: `${r.name}模板`, roles: [id] });
    }
    s.modal = { kind: 'ws', ...base };
    renderModal();
  }
  const wsExtras = (m) => m.extras.filter((k) => !m.dropped.includes(k));
  function chip(id, primary) {
    const st = depState(id);
    const tag = st === 'missing' ? '<small class="ap-chip-state">未安装</small>' : st === 'off' ? '<small class="ap-chip-state">已停用</small>'
      : (st === 'disabled' || st === 'incompat') ? '<small class="ap-chip-state is-bad">暂不可用</small>' : '';
    return `<i${tag ? ' class="ap-chip-pending" data-new="本机还没有 / 不可用的能力"' : ''}>${primary ? '<b class="ws-chip-tag">主</b>' : ''}${esc(itemName(id))}${tag}</i>`;
  }
  const toolTile = (sel, id, name, letter, locked, act) => `<button type="button" class="ws-tool-tile${sel.includes(id) || locked ? ' selected' : ''}${locked ? ' locked' : ''}" ${locked ? 'disabled' : `data-act="${act}" data-arg="${id}"`} aria-pressed="${sel.includes(id) || locked}"><span class="ws-tool-logo">${letter}</span><span>${name}</span></button>`;
  /** 一行展示：需要处理的（未安装 / 已停用 / 暂不可用）排最前，超出部分折叠成「+N」，点它打开「调整」看全部。 */
  function compactChips(ids, act, kind, max) {
    const pending = ids.filter((id) => depState(id) !== 'ok');
    const ordered = [...pending, ...ids.filter((id) => depState(id) === 'ok')];
    const shown = ordered.slice(0, Math.max(max, pending.length));
    const rest = ordered.length - shown.length;
    if (!ordered.length) return '<i>未选择</i>';
    return shown.map((x) => chip(x)).join('') + (rest > 0 ? `<button type="button" class="ap-chip-more" data-act="${act}" data-arg="${kind}" title="查看全部" data-new="超出折叠，点开即调整">+${rest}</button>` : '');
  }
  function capRowsHtml(roles, extras, adjustAct) {
    const ag = capItems(roles, extras, 'agent'), sk = capItems(roles, extras, 'skill');
    const row = (k, label, ic, count, chipsHtml) => `<div class="ws-cap-row"><div class="ws-cap-icon">${icon(ic)}</div>
      <div class="ws-cap-main"><div class="ws-cap-top"><strong>${label}</strong><span>${count}</span></div><div class="ws-chips ap-chips-one-line">${chipsHtml}</div></div>
      ${W.uiButton({ label: '调整', size: 'sm', attrs: { 'data-act': adjustAct, 'data-arg': k } })}</div>`;
    return `<div class="ws-cap-list">
      ${row('role', '角色', 'users', roles.length, roles.length ? roles.map((r, i) => `<i>${i === 0 ? '<b class="ws-chip-tag">主</b>' : ''}${esc(roleById(r).name)}</i>`).join('') : '<i>未选择</i>')}
      ${row('task', 'Task Agent', 'terminal', ag.all.length, compactChips(ag.all, adjustAct, 'task', 2))}
      ${row('skill', 'Skill', 'sparkles', sk.all.length, compactChips(sk.all, adjustAct, 'skill', 3))}</div>`;
  }
  function wsModalHtml(m) {
    const t = m.tplId ? findWs(m.tplId) : null;
    const dirLabel = m.dirRequired ? '本地项目目录' : '本地项目目录（可选）';
    const removedRequired = m.required.filter((k) => !m.extras.includes(k));
    return `<div class="ui-modal-overlay ws-scrim" data-act="close-modal">
      <section class="ui-modal ui-modal--lg ws-dialog ap-ws-wide" role="dialog" aria-modal="true" aria-label="新建空间" data-act="noop">
        <header class="ui-modal__header ws-dialog-head"><div><h2>新建空间</h2>${m.tag ? `<span>${esc(m.tag)}</span>` : ''}</div>${iconBtn('关闭', 'x', 'close-modal')}</header>
        <div class="ui-modal__body ws-dialog-body ap-ws-cols"><div class="ap-ws-left">
          <div class="ws-form-grid">
            <label class="full"><span>空间名称 <em>必填</em></span>${W.uiInput({ id: 'ap-ws-name', value: m.name, placeholder: '请输入空间名称', attrs: { 'data-field': 'name', maxlength: '60', autocomplete: 'off' } })}</label>
            <label class="full"><span>${dirLabel}${m.dirRequired ? ' <em>必填</em>' : ''}</span>
              <div class="ws-import-picker" id="ap-ws-dir" data-act="pick-dir" role="button" tabindex="0"${m.dirRequired ? ' data-new="模板可以要求必须选项目目录"' : ''}>
                <span class="ws-import-icon">${icon('folder')}</span>
                <span class="ws-import-name${m.dir ? '' : ' is-empty'}">${esc(m.dir ? m.dir.split('/').pop() : '未选择')}</span>
                ${m.dir ? `<span class="ws-import-clear" data-act="clear-dir" role="button" tabindex="0" title="清除">${icon('x')}</span><span class="ws-import-change">更换</span>` : '<span class="ws-import-pick">选择文件夹</span>'}</div></label>
            <div class="ws-tool-strip">
              <div class="ws-tool-strip-head"><strong>可协作 AI 工具 Agent</strong><small>任务中可通过 @ 明确调用</small></div>
              <div class="ws-tool-row">${toolTile(m.tools, 'cogseed', 'CogSeed', 'CS', true)}${toolTile(m.tools, 'claude', 'Claude Code', 'CC', false, 'tool')}${toolTile(m.tools, 'codex', 'Codex', 'CX', false, 'tool')}</div>
            </div>
            <label class="full instruction"><span>默认目标/指令 <em>${m.text.length} / 500</em></span>
              ${W.uiTextarea({ id: 'ap-ws-text', value: m.text, placeholder: '填写空间的背景、目标、工作方式、输出要求等', attrs: { 'data-field': 'text', maxlength: '500', rows: '6' } })}</label>
            <p class="full ap-ws-remain" id="ap-ws-remain" data-new="模板留空的地方：一行提示，点名字定位"${wsRemainHtml(m) ? '' : ' hidden'}>${wsRemainHtml(m)}</p>
          </div></div>
          <div class="ap-ws-right">
          <div class="ws-cap-heading"><div><h3>能力配置</h3><p>${m.tplId || m.roles.length ? '空间模板已同步预置指令与推荐能力，可按需调整。' : '角色、Task Agent 与 Skill 均为可选，可按需添加。'}</p></div></div>
          ${capRowsHtml(m.roles, wsExtras(m), 'adjust-create')}
          ${removedRequired.length ? `<p class="ap-hint-warn ap-hint-block">你去掉了模板需要的 ${esc(removedRequired.map(itemName).join('、'))}，相关的指令可能用不上；仍可以创建。</p>` : ''}
          </div>
        </div>
        <footer class="ui-modal__footer ws-dialog-foot"><small>创建后将自动进入空间的第一个新任务。</small>
          <div>${btn('取消', { act: 'close-modal' })}${btn('创建空间', { role: 'primary', act: 'ws-submit' })}</div></footer>
      </section></div>`;
  }
  /** 校验不过：和现有新建空间一样弹一条提示，并把焦点移到要处理的地方（不加红框）。 */
  function wsBlock(msg, focusSel) {
    toast(msg);
    const el = document.querySelector(focusSel);
    if (el) { el.scrollIntoView({ block: 'center' }); el.focus(); }
  }
  function submitWs() {
    const m = s.modal;
    if (!m.name.trim()) return wsBlock('请填写空间名称', '#ap-ws-name');
    if (m.dirRequired && !m.dir) return wsBlock('这个模板需要在你的项目目录里工作，请先选择目录', '#ap-ws-dir');
    const extras = wsExtras(m);
    const bad = extras.filter((k) => ['disabled', 'incompat'].includes(depState(k)));
    if (bad.length) { s.popup = { type: 'unavailable', keys: bad, ctx: 'ws' }; return renderModal(); }
    const need = extras.filter((k) => ['missing', 'off'].includes(depState(k)));
    if (need.length) { s.popup = { type: 'install', keys: need, stage: 'confirm', ctx: 'ws' }; return renderModal(); }
    createSpace();
  }
  function createSpace() {
    const m = s.modal;
    const sp = { id: nextId('sp'), name: m.name.trim(), icon: m.tplId ? findWs(m.tplId).icon : 'folder', updated: '刚刚', roles: [...m.roles], extras: wsExtras(m), text: m.text || '', dir: m.dir, tools: [...m.tools], invalid: [], ...(m.tplId ? { origin: { name: findWs(m.tplId).name, at: '10月26日' } } : {}) };
    s.spaces = [sp, ...s.spaces];
    s.modal = null; s.popup = null; renderModal();
    openNewTask(sp.id);
    toast(`空间「${sp.name}」已创建，已进入空间的第一个新任务`);
  }

  /* ================= 选择空间能力（真实客户端的「调整」弹窗）================= */
  function openAbility(target, kind) {
    const src = target === 'create' ? s.modal : spaceById(s.spaceId);
    const required = target === 'create' ? s.modal.required : [];
    s.ability = { target, kind: kind === 'task' ? 'agent' : kind, roles: [...src.roles], extras: [...(target === 'create' ? wsExtras(s.modal) : src.extras)], required, q: '' };
    renderModal();
  }
  function abilityCatalog(kind) {
    if (kind === 'role') return ROLES.map((r) => ({ id: r.id, name: r.name, desc: r.desc }));
    const bundledAll = []; ROLES.forEach((r) => (kind === 'agent' ? r.agents : r.skills).forEach((n) => { if (!bundledAll.includes(n)) bundledAll.push(n); }));
    const hub = Object.keys(DEPS).filter((k) => DEPS[k].kind === kind).map((k) => ({ id: k, name: DEPS[k].name, desc: DEPS[k].desc }));
    return [...hub, ...bundledAll.map((n) => ({ id: 'b:' + n, name: n, desc: '随角色模板提供' }))];
  }
  function abilityHtml(a) {
    const kinds = [['role', '角色'], ['agent', 'Task Agent'], ['skill', 'Skill']];
    const list = abilityCatalog(a.kind).filter((o) => !a.q || o.name.toLowerCase().includes(a.q.toLowerCase()));
    const bundled = capItems(a.roles, [], a.kind === 'role' ? 'agent' : a.kind).bundled;
    let body;
    if (a.kind === 'role') {
      const card = (o) => { const idx = a.roles.indexOf(o.id); const picked = idx >= 0;
        return `<div class="ws-option-card ${picked ? 'selected' : ''} ${idx === 0 ? 'is-primary' : picked ? 'is-secondary' : ''}" data-act="ab-toggle" data-arg="${o.id}">
          <span class="ws-check">${picked ? '✓' : ''}</span><div><strong>${esc(o.name)}</strong>${picked ? `<em class="ws-role-badge${idx === 0 ? ' is-primary' : ''}">${idx === 0 ? '主角色' : '副角色'}</em>` : ''}<p>${esc(o.desc)}</p></div>
          ${picked && idx > 0 ? W.uiButton({ label: '设为主', size: 'sm', className: 'ws-role-primary-btn', attrs: { 'data-act': 'ab-primary', 'data-arg': o.id } }) : ''}</div>`; };
      // 评审意见：勾选后不前移，保持目录原顺序，只在原位标「主角色 / 副角色」（与现有客户端不同，需设计确认）
      body = `<div class="ws-ability-limit-hint">最多选择 3 个角色模板（1 主 + 2 副），首个勾选的作为主角色。</div><div class="ws-option-grid">${list.map(card).join('')}</div>`;
    } else {
      body = `<div class="ap-ability-search">${W.uiInput({ id: 'ap-ab-q', type: 'search', value: a.q, placeholder: `搜索${a.kind === 'agent' ? ' Task Agent' : ' Skill'}`, attrs: { 'data-field': 'ab-q', autocomplete: 'off' } })}</div>
        <div class="ws-option-grid">${list.map((o) => {
          const isB = bundled.includes(o.id); const sel = isB || a.extras.includes(o.id); const st = depState(o.id); const need = a.required.includes(o.id);
          const tags = [isB ? '<em>模板内置</em>' : '', need ? '<em>模板需要</em>' : '', st === 'missing' ? '<em class="ap-em-muted">未安装</em>' : '', st === 'off' ? '<em class="ap-em-muted">已停用</em>' : '', (st === 'disabled' || st === 'incompat') ? '<em class="ap-em-bad">暂不可用</em>' : ''].join('');
          return `<button type="button" class="ws-option-card ${sel ? 'selected' : ''}" data-act="ab-toggle" data-arg="${esc(o.id)}"${isB ? ' data-bundled="1"' : ''}>
            <span class="ws-check">${sel ? '✓' : ''}</span><div><strong>${esc(o.name)}</strong>${tags}<p>${esc(o.desc)}</p>${need && !sel ? '<p class="ap-need-warn">模板需要它，去掉后相关的指令可能用不上</p>' : ''}</div></button>`;
        }).join('') || W.uiEmptyState({ kind: 'quiet', title: '没有匹配的结果' })}</div>`;
    }
    const count = (k) => (k === 'role' ? a.roles.length : capItems(a.roles, a.extras, k).all.length);
    return `<div class="ui-modal-overlay ws-scrim ws-ability-scrim ap-ability-scrim" data-act="ab-close">
      <section class="ui-modal ws-ability-dialog" role="dialog" aria-modal="true" data-act="noop">
        <header class="ui-modal__header ws-ability-head"><div><h2>选择空间能力</h2><p>角色决定工作视角，Task Agent 与 Skill 提供专项执行能力。</p></div>${iconBtn('关闭', 'x', 'ab-close')}</header>
        <div class="ui-modal__body ws-ability-main">
          <nav>${kinds.map(([k, l]) => `<button class="${a.kind === k ? 'active' : ''}" data-act="ab-tab" data-arg="${k}">${l}<span>${count(k)}</span></button>`).join('')}</nav>
          <div class="ws-ability-pane">${body}</div>
        </div>
        <footer class="ui-modal__footer ws-ability-foot"><div></div><div>${btn('取消', { act: 'ab-close' })}${btn('保存选择', { role: 'primary', act: 'ab-save' })}</div></footer>
      </section></div>`;
  }

  /* ================= 空间页 / 空间设置 ================= */
  function vSpace() {
    const sp = spaceById(s.spaceId); if (!sp) return vCenter();
    const convs = s.convs.filter((c) => c.spaceId === sp.id);
    const arts = s.artifacts.filter((a) => a.spaceId === sp.id);
    const assets = s.assets.filter((a) => a.spaceId === sp.id);
    const tabs = [['tasks', '任务', convs.length], ['artifacts', '产物', arts.length], ['assets', '资产', assets.filter((a) => !a.revoked).length]];
    let pane;
    if (s.spaceTab === 'tasks') {
      pane = convs.length ? `<div class="ws-toolbar"><span>${convs.length} 个任务 · 按最近更新时间排序</span></div><div class="ws-session-list">${convs.map((c) => `<div class="ws-session-row"><span class="ws-session-icon">${icon('file-text')}</span>
        <button type="button" class="ws-session-open" data-act="open-conv" data-arg="${c.id}"><strong>${esc(c.title)}</strong><small>${esc(c.at)}</small></button>
        ${W.uiButton({ label: '移出空间', role: 'ghost', size: 'sm', className: 'ws-task-remove', attrs: { 'data-act': 'unbind-conv', 'data-arg': c.id } })}</div>`).join('')}</div>`
        : W.uiEmptyState({ kind: 'actionable', title: '该空间暂无任务。', hint: '点右上角「新建任务」在标准对话框里开始第一项任务。', action: { label: '新建任务', attrs: { 'data-act': 'new-task', 'data-arg': sp.id } } });
    } else if (s.spaceTab === 'artifacts') {
      pane = artifactsPane(arts, convs);
    } else {
      pane = assetsPane(assets);
    }
    return `<div class="ws-view ws-space-page${s.configOpen ? ' ws-config-open' : ''}">
      <div class="ws-space-main"><div class="ws-refresh-notice" aria-hidden="true"></div>
        <header class="ws-space-head"><div class="ws-space-head-row">
          <div class="ws-space-titlebar">${W.uiShellHeaderSlot ? W.uiShellHeaderSlot() : ''}${W.uiIconButton({ label: '返回空间中心', icon: 'chevron-left', className: 'ws-back', attrs: { 'data-act': 'back-center' } })}<h1>${esc(sp.name)}</h1></div>
          <div class="ws-space-head-actions">${btn('空间设置', { size: 'sm', act: 'config' })}${btn('新建任务', { role: 'primary', size: 'sm', icon: 'plus', act: 'new-task', arg: sp.id })}</div></div>
          <nav class="ws-space-tabs" role="tablist">${tabs.map(([k, l, n]) => `<button type="button" class="${s.spaceTab === k ? 'active' : ''}" role="tab" aria-selected="${s.spaceTab === k}" data-act="space-tab" data-arg="${k}">${l}<span>${n}</span></button>`).join('')}</nav></header>
        <div class="ws-space-pane" role="tabpanel">${pane}</div>
      </div>${s.configOpen ? vConfig(sp) : ''}</div>`;
  }
  /* ---------- 产物（沿用真实客户端的产物页：搜索 / 来源 / 分组 / 排序 / 视图 + 类型分段）---------- */
  const ART_TYPES = [['all', '全部'], ['document', '文档'], ['spreadsheet', '表格'], ['presentation', '演示文稿'], ['web', '网页']];
  const convTitle = (id) => (s.convs.find((c) => c.id === id) || { title: '已删除的任务' }).title;
  function artifactsPane(arts, convs) {
    if (!arts.length) return `<div class="ws-art-empty"><h3>该空间暂无产物。</h3><p>在任务对话中生成的成果会自动沉淀到这里，也可在新建空间时导入本地文件夹。</p></div>`;
    const A = s.art;
    let items = arts.filter((a) => (A.type === 'all' || a.type === A.type) && (A.source === 'all' || a.conv === A.source)
      && (!A.q || `${a.name} ${convTitle(a.conv)} ${a.agent}`.toLowerCase().includes(A.q.toLowerCase())));
    items = items.slice().sort((x, y) => (A.sort === 'name' ? x.name.localeCompare(y.name, 'zh') : A.sort === 'oldest' ? x.order - y.order : y.order - x.order));
    const sel = (field, value, opts, label) => `<div class="ws-art-select"><select class="form-input ui-control ui-input ap-art-select" aria-label="${label}" data-art="${field}">${opts.map(([v, l]) => `<option value="${esc(v)}"${v === value ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></div>`;
    const sources = Array.from(new Set(arts.map((a) => a.conv)));
    const typeCount = (t) => (t === 'all' ? arts.length : arts.filter((a) => a.type === t).length);
    const toolbar = `<div class="ws-art-toolbar"><div class="ws-art-toolbar-main">
        <label class="ws-art-search-wrap"><span class="ws-art-search-icon">${icon('search')}</span>${W.uiInput({ id: 'ap-art-q', type: 'search', value: A.q, placeholder: '搜索产物名称、来源任务或 Agent', attrs: { 'data-field': 'art-q', autocomplete: 'off', 'aria-label': '搜索产物' } })}</label>
        <div class="ws-art-toolbar-controls">
          ${sel('source', A.source, [['all', '全部来源任务'], ...sources.map((c) => [c, convTitle(c)])], '按来源任务筛选')}
          ${sel('group', A.group, [['time', '按时间分组'], ['source', '按任务分组']], '分组方式')}
          ${sel('sort', A.sort, [['newest', '最近更新'], ['oldest', '最早更新'], ['name', '按名称排序']], '排序方式')}
          <div class="ws-art-view-toggle" role="group" aria-label="显示方式">
            ${W.uiIconButton({ label: '列表视图', icon: 'list', className: `ws-art-view-button${A.view === 'list' ? ' is-active' : ''}`, attrs: { 'data-act': 'art-view', 'data-arg': 'list', 'aria-pressed': String(A.view === 'list') } })}
            ${W.uiIconButton({ label: '卡片视图', icon: 'layout-grid', className: `ws-art-view-button${A.view === 'grid' ? ' is-active' : ''}`, attrs: { 'data-act': 'art-view', 'data-arg': 'grid', 'aria-pressed': String(A.view === 'grid') } })}
          </div></div></div>
      <div class="ws-art-toolbar-secondary">
        ${W.uiSegmentedControl({ ariaLabel: '按类型筛选', className: 'ws-art-chips', value: A.type, items: ART_TYPES.map(([v, l]) => ({ value: v, label: l, count: typeCount(v), attrs: { 'data-act': 'art-type', 'data-arg': v } })) })}
        <div class="ws-art-summary">${items.length === arts.length ? `共 ${items.length} 个产物` : `找到 ${items.length} 个产物`}</div></div></div>`;
    if (!items.length) return `${toolbar}<div class="ws-art-results"><div class="ws-art-empty"><h3>没有找到匹配的产物</h3><p>可以尝试更换关键词或清除筛选条件。</p></div></div>`;
    const groups = [];
    items.forEach((a) => { const key = A.group === 'source' ? convTitle(a.conv) : a.group; let g = groups.find((x) => x[0] === key); if (!g) { g = [key, []]; groups.push(g); } g[1].push(a); });
    const actions = (a) => `<div class="ws-art-row-actions">${W.uiButton({ label: '打开', role: 'ghost', size: 'sm', className: 'ws-art-open', attrs: { 'data-act': 'art-open', 'data-arg': a.id } })}
        ${W.uiIconButton({ label: '更多操作', icon: 'more-horizontal', className: 'ws-art-more', attrs: { 'data-act': 'art-more', 'data-arg': a.id, 'aria-expanded': String(s.openMenu === 'art:' + a.id) } })}
        ${s.openMenu === 'art:' + a.id ? menuHtml([{ label: '引用到新任务', act: 'art-ref', arg: a.id }, { label: '在原任务中查看', act: 'art-source', arg: a.id }, { label: '在访达中显示', act: 'art-reveal', arg: a.id }]) : ''}</div>`;
    const badge = (a) => `<div class="ws-art-file-icon ext-${esc(a.ext)}">${esc(a.ext.toUpperCase())}</div>`;
    const row = (a) => `<article class="ws-artifact-row" data-act="art-open" data-arg="${a.id}" tabindex="0" role="button" aria-label="打开 ${esc(a.name)}">
        <div class="ws-art-file-main">${badge(a)}<div class="ws-art-file-namewrap"><div class="ws-art-file-name" title="${esc(a.name)}">${esc(a.name)}</div><div class="ws-art-file-meta">由 ${esc(a.agent)} 生成 · ${esc(a.time)}</div></div></div>
        <div class="ws-art-source"><div class="ws-art-source-label">${esc(convTitle(a.conv))}</div><div class="ws-art-source-meta">可追溯至原任务</div></div>
        <div class="ws-art-type-size"><strong>${esc(a.ext.toUpperCase())}</strong>${esc(a.size)}</div>${actions(a)}</article>`;
    const card = (a) => `<article class="ws-artifact-card" data-act="art-open" data-arg="${a.id}" tabindex="0" role="button" aria-label="打开 ${esc(a.name)}">
        <div class="ws-art-card-preview"><div class="ws-art-card-preview-box"><div class="ws-art-paper"><div class="ws-art-paper-title"></div><div class="ws-art-paper-line"></div><div class="ws-art-paper-line"></div><div class="ws-art-paper-line short"></div><div class="ws-art-paper-line"></div></div></div></div>
        <div class="ws-art-card-body"><div class="ws-art-card-head">${badge(a)}<div class="ws-art-file-namewrap"><div class="ws-art-file-name" title="${esc(a.name)}">${esc(a.name)}</div><div class="ws-art-file-meta">${esc(a.ext.toUpperCase())} · ${esc(a.size)}</div></div></div>
          <div class="ws-art-source-label">${esc(convTitle(a.conv))}</div><div class="ws-art-source-meta">由 ${esc(a.agent)} 生成 · ${esc(a.time)}</div>
          <div class="ws-art-card-foot"><span class="ws-art-file-meta">可追溯至原任务</span>${actions(a)}</div></div></article>`;
    return `${toolbar}<div class="ws-art-results"><div class="ws-art-content">${groups.map(([label, vals]) => `<section class="ws-art-group"><h2 class="ws-art-group-title">${esc(label)} <span>${vals.length}</span></h2>
      ${A.view === 'grid' ? `<div class="ws-art-grid-shell">${vals.map(card).join('')}</div>` : `<div class="ap-art-list">${vals.map(row).join('')}</div>`}</section>`).join('')}</div></div>`;
  }
  /* ---------- 资产（沿用真实客户端的资产页：说明条 + 四类分段 + 资产卡）---------- */
  const ASSET_TYPES = [['all', '全部'], ['personal', '个人身份与偏好'], ['rule', '决策规则与方法'], ['template', '文档模板及项目事实'], ['skill_method', '可复用的技能']];
  function assetsPane(assets) {
    if (!assets.length) return W.uiEmptyState({ kind: 'explained', title: '暂无沉淀资产', hint: '该空间暂无沉淀资产。空间内任务产出的认知确认后会沉淀到这里。', icon: 'archive' });
    const items = assets.filter((a) => s.assetFilter === 'all' || a.type === s.assetFilter);
    return `<div class="ws-info-note"><span>i</span><div><strong>资产仅包含四类经过确认、可持续复用的认知与能力。</strong></div></div>
      ${W.uiSegmentedControl({ ariaLabel: '空间资产', className: 'ws-asset-filters', value: s.assetFilter, items: ASSET_TYPES.map(([v, l]) => ({ value: v, label: l, count: `${v === 'all' ? assets.length : assets.filter((a) => a.type === v).length} 项`, attrs: { 'data-act': 'asset-filter', 'data-arg': v } })) })}
      <div class="ws-asset-grid">${items.map((a) => `<article class="ws-asset-card${a.revoked ? ' is-revoked' : ''}"><div class="ws-asset-mark mark-${esc(a.type)}">${esc(a.mark)}</div>
        <div><h3>${esc(a.name)}</h3><p>${esc(a.desc)}</p><footer>${esc(ASSET_TYPES.find((x) => x[0] === a.type)[1])}${a.revoked ? ' · 已撤销' : ''}</footer></div>
        ${a.revoked ? '' : W.uiIconButton({ label: '撤销资产', icon: 'x', variant: 'danger', className: 'ws-unbind', attrs: { 'data-act': 'revoke-asset', 'data-arg': a.id } })}</article>`).join('')}</div>`;
  }

  function vConfig(sp) {
    // 同新建弹窗：一行展示，超出折叠成「+N」，点它打开「调整」看全部
    const card = (k, label, ic, list, max) => {
      const shown = list.slice(0, max); const rest = list.length - shown.length;
      return `<div class="ws-config-ability-card ${k}"><div class="ws-config-ability-icon">${icon(ic)}</div>
      <div class="ws-config-ability-content"><div class="ws-config-ability-title"><strong>${label}</strong><span>${list.length}</span></div>
        <div class="ws-config-ability-chips ap-chips-one-line">${list.length ? shown.map((n, i) => `<span>${k === 'role' && i === 0 ? '<b class="ws-chip-tag">主</b>' : ''}${esc(n)}</span>`).join('') + (rest > 0 ? `<button type="button" class="ap-chip-more" data-act="adjust-config" data-arg="${k}" title="查看全部">+${rest}</button>` : '') : '<em>未选择</em>'}</div></div>
      ${btn('调整', { size: 'sm', cls: 'ws-ability-edit', act: 'adjust-config', arg: k })}</div>`;
    };
    const agents = capItems(sp.roles, sp.extras, 'agent').all.map(itemName);
    const skills = capItems(sp.roles, sp.extras, 'skill').all.map(itemName);
    const baseNames = (sp.tools || []).map((x) => ({ claude: 'Claude Code', codex: 'Codex' }[x])).filter(Boolean);
    return `<aside class="ws-config-panel">
      <header><h2>空间设置</h2>${W.uiIconButton({ label: '关闭', icon: 'x', className: 'ws-drawer-close', attrs: { 'data-act': 'config' } })}</header>
      <div class="ws-config-body">
        <section><label>默认目标/指令</label>${W.uiTextarea({ id: 'ap-config-text', value: sp.draft != null ? sp.draft : sp.text, placeholder: '填写空间的背景、目标、工作方式、输出要求等', attrs: { maxlength: '4000', 'data-field': 'config-text' } })}
          <div class="ws-config-actions">${btn('保存', { role: 'primary', size: 'sm', act: 'save-instructions' })}<span class="ws-config-hint">配置更新后，从下一次交互开始生效。</span></div></section>
        <section><label>当前对话 Agent</label><div class="ws-agent-row"><span>${baseNames.length ? 'CC' : 'CS'}</span><div><strong>${esc(baseNames.join('、') || '未设置')}</strong><small>承接空间内任务</small></div>${btn('调整', { size: 'sm', cls: 'ws-ability-edit', act: 'edit-base' })}</div></section>
        <section class="ws-config-ability"><label>能力配置</label>${card('role', '角色', 'users', sp.roles.map((r) => roleById(r).name), 3)}${card('task', 'Task Agent', 'terminal', agents, 1)}${card('skill', 'Skill', 'sparkles', skills, 2)}</section>
        <section class="ap-inline-section"><label>主 Skill</label><div class="ws-config-row"><span class="ws-config-value">${esc(sp.mainSkill ? itemName(sp.mainSkill) : '未设置')}</span>${btn('选择', { size: 'sm', act: 'pick-main' })}</div></section>
        <section class="ap-inline-section"><label>失效引用</label><div class="ws-config-row"><span class="ws-config-value">${sp.invalid.length ? `${sp.invalid.length} 项 · ${esc(sp.invalid.join('、'))}` : '无失效引用'}</span>${sp.invalid.length ? btn('清理', { size: 'sm', act: 'prune' }) : ''}</div></section>
        ${sp.origin ? `<section class="ap-inline-section ap-config-origin" data-new="来源记录，不提示版本和更新"><label>来源</label><div class="ws-config-row"><span class="ws-config-value">由「${esc(sp.origin.name)}」模板创建 · ${esc(sp.origin.at)}</span></div></section>` : ''}
      </div></aside>`;
  }

  /* ================= 任务（会话）================= */
  function openNewTask(spaceId) { s.module = 'chat'; s.chat = { mode: 'new', convId: null, spaceId: spaceId || null, draft: '' }; render(); }
  function openConv(id) { s.module = 'chat'; s.chat = { mode: 'conv', convId: id, spaceId: null, draft: '' }; render(); }
  function composerHtml(spaceId, placeholder) {
    const sp = spaceId ? spaceById(spaceId) : null;
    return `<div class="new-chat-input-wrapper"><div class="new-chat-input-area">
      <textarea id="ap-chat-input" rows="2" placeholder="${esc(placeholder)}" data-field="chat">${esc(s.chat.draft)}</textarea>
      <div class="chat-bottom-bar">
        <button type="button" class="chat-attach-btn" data-act="toast" data-arg="选择要上传的附件（原型不读取本机文件）">+</button><span class="chat-composer-divider" aria-hidden="true"></span>
        <button type="button" class="chat-recipient-chip" data-act="toast" data-arg="选择智能体、技能、连接器或资料库文件（沿用现有选择器）"><span class="chat-recipient-prefix">@</span><span class="chat-recipient-name">CogSeed</span></button>
        ${sp ? `<button type="button" class="workspace-chip" title="当前空间：${esc(sp.name)}" data-act="toast" data-arg="当前在「${esc(sp.name)}」空间里；切换空间沿用现有选择器">${icon('layout-grid', 'workspace-chip-icon')}<span class="workspace-chip-prefix">工作空间：</span><span class="workspace-chip-label">${esc(sp.name)}</span>${icon('chevron-down', 'workspace-chip-chevron')}</button>` : ''}
        <span class="ap-flex"></span>
        <button type="button" class="chat-send-btn" data-act="send" aria-label="发送">${icon('send', 'send-icon')}</button>
      </div></div></div>`;
  }
  function vChat() {
    const convList = s.convs.map((c) => `<div class="conv-item${s.chat.mode === 'conv' && s.chat.convId === c.id ? ' active' : ''}" data-act="open-conv" data-arg="${c.id}"><div class="conv-item-row"><div class="conv-item-title">${esc(c.title)}</div><span class="conv-item-time">${esc(c.at)}</span></div></div>`).join('');
    $('#conversation-list').innerHTML = convList || '<div class="conv-empty">还没有任务</div>';
    if (s.chat.mode === 'new') {
      const sp = s.chat.spaceId ? spaceById(s.chat.spaceId) : null;
      return `${W.uiPageHeader({ title: '新建任务' })}
        <div class="new-chat-center ap-new-chat">
          <div class="new-chat-header"><h2 class="new-chat-greeting">${sp ? `在「${esc(sp.name)}」里开始一个任务` : '早上好，雨萱'}</h2></div>
          ${composerHtml(s.chat.spaceId, '输入 @ 选择智能体、技能')}
          ${sp ? `<p class="ap-fine ap-center">空间的目标和指令会自动带上${sp.dir ? `，在「${esc(sp.dir.split('/').pop())}」目录里工作` : ''}。</p>` : ''}
        </div>`;
    }
    const c = s.convs.find((x) => x.id === s.chat.convId);
    const sp = c.spaceId ? spaceById(c.spaceId) : null;
    return `<header class="ui-page-header chat-header">${W.uiShellHeaderSlot ? W.uiShellHeaderSlot() : ''}
        <div class="chat-header-main ui-page-header__body">${sp ? `<nav class="chat-header-breadcrumb"><a href="#" data-act="open-space" data-arg="${sp.id}">${esc(sp.name)}</a><span aria-hidden="true">/</span></nav>` : ''}
          <div class="chat-header-title-row"><h1 class="chat-header-title ui-page-header__title">${esc(c.title)}</h1></div></div></header>
      <div class="ap-chat-body">${c.messages.map((msg) => (msg.role === 'user'
        ? `<div class="ap-msg is-user">${msg.auto ? `<small>${esc(msg.auto)}</small>` : ''}${esc(msg.text)}</div>`
        : `<div class="ap-msg"><strong>${esc(msg.who)}</strong>${msg.typing ? '<span class="ap-typing">正在处理…</span>' : esc(msg.text)}</div>`)).join('')}</div>
      <div class="ap-chat-composer">${composerHtml(c.spaceId, '继续输入…')}</div>`;
  }
  function sendMessage() {
    const text = (s.chat.draft || '').trim();
    if (!text) { toast('先输入要做的事'); return; }
    let c;
    if (s.chat.mode === 'new') {
      c = { id: nextId('c'), title: text.slice(0, 18), spaceId: s.chat.spaceId, at: '刚刚', messages: [] };
      s.convs = [c, ...s.convs];
      if (c.spaceId) { const sp = spaceById(c.spaceId); if (sp) sp.updated = '刚刚'; }
      s.chat = { mode: 'conv', convId: c.id, spaceId: null, draft: '' };
    } else { c = s.convs.find((x) => x.id === s.chat.convId); s.chat.draft = ''; }
    c.messages.push({ role: 'user', text });
    const reply = { role: 'bot', who: 'CogSeed', typing: true, text: '' };
    c.messages.push(reply);
    render();
    later(() => { reply.typing = false; reply.text = `[ 示意：CogSeed 按${c.spaceId ? '空间的目标和指令' : '你的要求'}处理「${text.slice(0, 20)}」的结果 ]`; if (s.module === 'chat') render(); }, 900);
  }

  /* ================= 自动化 ================= */
  function taskMeta(task) {
    const parts = [];
    if (task.skip) parts.push(task.skip);
    if (!task.enabled) parts.push('已暂停');
    parts.push(summary(task.schedule));
    parts.push(task.last ? `上次：${task.last}` : '尚未运行');
    return parts.join(' · ');
  }
  const tplCard = (t, act, meta) => `<button type="button" class="auto-tpl-card ui-resource-card" data-act="${act}" data-arg="${esc(t.id)}"${act === 'task-tpl' ? ' data-new="平台下发的任务模板，和内置示例同组"' : ''}>
      <span class="auto-tpl-card-ico">${icon(t.icon, 'auto-tpl-ico')}</span>
      <span class="auto-tpl-card-body"><span class="auto-tpl-card-name">${esc(t.name)}</span><span class="auto-tpl-card-desc">${esc(t.desc)}</span>${meta ? `<span class="auto-tpl-card-meta">${esc(meta)}</span>` : ''}</span></button>`;
  function vAuto() {
    const rows = s.tasks.map((task) => {
      const open = s.openMenu === 'task:' + task.id;
      return `<div class="ap-auto-row${task.skip ? ' has-skip' : ''}"${task.skip ? ' data-new="到点时依赖失效：本次不执行，写明原因"' : ''}>${W.uiResourceCard({ layout: 'compact-row', title: task.title, description: taskMeta(task), className: 'auto-row', menu: { label: '更多', attrs: { 'data-act': 'task-more', 'data-arg': task.id } } })}
        ${open ? menuHtml([{ label: '立即运行', act: 'task-run', arg: task.id }, { label: '编辑', act: 'task-edit', arg: task.id }, { label: task.enabled ? '停用' : '启用', act: 'task-toggle', arg: task.id }, { sep: true }, { label: '删除', act: 'task-delete', arg: task.id, danger: true }]) : ''}</div>`;
    }).join('');
    const cards = [...BUILTIN_TASKS.map((t) => tplCard(t, 'task-builtin', summary(t.schedule))), ...(platformOn() ? TASK_TPL.map((t) => tplCard(t, 'task-tpl', t.schedule.type === 'one_time' ? '不重复' : summary(t.schedule))) : [])];
    cards.push(`<button type="button" class="auto-tpl-card ui-resource-card is-blank" data-act="task-blank"><span class="auto-tpl-card-ico">${icon('plus', 'auto-tpl-ico')}</span><span class="auto-tpl-card-body"><span class="auto-tpl-card-name">从空白创建</span><span class="auto-tpl-card-desc">自定义任务指令与执行计划。</span></span></button>`);
    return `<div id="auto-page-header">${W.uiPageHeader({ title: '自动化', meta: `${s.tasks.length} 项任务`, actions: [{ label: '新建自动化任务', icon: 'plus', attrs: { 'data-act': 'task-blank' } }] })}</div>
      <div class="auto-scroll">
        <div class="auto-intro">按计划自动执行任务，让 AI 替你处理重复工作</div>
        <div class="auto-list">${rows}</div>
        <div class="auto-templates is-compact"><div class="auto-tpl-subhead">从模板快速添加</div>
          <div class="auto-tpl-grid ui-resource-grid">${cards.join('')}</div>${platformNotice('任务模板')}</div>
      </div>`;
  }

  /* ================= 新建 / 编辑自动化任务（空白 / 内置示例 / 平台模板 共用现有表单）================= */
  function openTaskDialog(src) {
    const [type, id] = src.split(':');
    const m = { kind: 'task', type, tplId: null, editId: null, content: '', fills: {}, recipient: 'cogseed', schedule: { type: 'daily', hour: 9, minute: 0 }, pickTime: false, title: '', enabled: true, error: '', attachments: [], recipientOpen: false };
    if (type === 'hub') {
      const t = findTt(id);
      // 模板正文直接放进任务内容，用户在内容里改；技能 / 连接器保持为标签
      Object.assign(m, { tplId: id, content: t.content, recipient: t.recipient, schedule: { ...t.schedule }, title: t.name });
      // 平台的单次任务模板不带时间（Hub 不存绝对时间），由用户自己选日期
      if (m.schedule.type === 'one_time') { m.schedule = { type: 'one_time', at: '', hour: 9, minute: 0 }; m.pickTime = true; }
    } else if (type === 'builtin') {
      const t = BUILTIN_TASKS.find((x) => x.id === id);
      Object.assign(m, { content: t.seed, schedule: { ...t.schedule }, title: t.name });
    } else if (type === 'edit') {
      const t = s.tasks.find((x) => x.id === id);
      Object.assign(m, { editId: id, content: t.content, recipient: t.recipient, schedule: { ...t.schedule }, title: t.title, enabled: t.enabled });
    }
    s.modal = m; renderModal();
  }
  function taskDeps(m) {
    const keys = []; let conns = [];
    if (m.recipient !== 'cogseed') keys.push(m.recipient);
    // 以内容里实际留着的标签为准：用户删掉的技能 / 连接器不再检查
    (m.content.match(/\{skill:([^}]+)\}/g) || []).forEach((x) => keys.push(x.slice(7, -1)));
    conns = (m.content.match(/\{conn:([^}]+)\}/g) || []).map((x) => x.slice(6, -1));
    return { keys, conns };
  }
  function editorHtml(m) {
    return esc(m.content)
      .replace(/【([^】]+)】/g, (x, k) => `<span class="ap-blank">【${esc(k)}】</span>`)
      .replace(/\{skill:([^}]+)\}/g, (x, k) => `<span class="chat-use-inline-chip is-skill" contenteditable="false" data-tok="{skill:${esc(k)}}"><span class="chat-use-inline-prefix">技能</span><span class="chat-use-inline-name">${esc(DEPS[k].name)}</span></span>`)
      .replace(/\{conn:([^}]+)\}/g, (x, k) => `<span class="chat-use-inline-chip is-connector" contenteditable="false" data-tok="{conn:${esc(k)}}"><span class="chat-use-inline-prefix">连接器</span><span class="chat-use-inline-name">${esc(CONNECTORS[k])}</span></span>`);
  }
  function scheduleRow(m) {
    const sc = m.schedule;
    const sel = (name, value, opts) => `<select class="form-input ui-control ui-input ap-select" data-sched="${name}">${opts.map((o) => `<option value="${o[0]}"${String(o[0]) === String(value) ? ' selected' : ''}>${o[1]}</option>`).join('')}</select>`;
    let cell = '';
    if (sc.type === 'weekly') cell = `<div class="form-row ui-field auto-schedule-cell"><div class="ui-field__label-row"><span class="ui-field__label">星期</span></div>${sel('weekday', sc.weekday, [1, 2, 3, 4, 5, 6, 0].map((d) => [d, WD[d]]))}</div>`;
    if (sc.type === 'monthly') cell = `<div class="form-row ui-field auto-schedule-cell"><div class="ui-field__label-row"><span class="ui-field__label">日期</span></div>${sel('day', sc.day, Array.from({ length: 31 }, (_, i) => [i + 1, `${i + 1} 日`]))}</div>`;
    const at = sc.type === 'one_time' && sc.at ? new Date(sc.at) : null;
    if (sc.type === 'one_time') cell = `<div class="form-row ui-field auto-schedule-cell"><div class="ui-field__label-row"><label>日期</label></div><input class="form-input ui-control ui-input ui-date-control" type="date" data-sched="date" value="${at ? `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}` : ''}"></div>`;
    const h = at ? at.getHours() : sc.hour, mi = at ? at.getMinutes() : sc.minute;
    return `<div class="auto-schedule-row"><div class="form-row ui-field auto-schedule-cell"><div class="ui-field__label-row"><span class="ui-field__label">频率</span></div>${sel('type', sc.type, [['one_time', '不重复'], ['daily', '每天'], ['weekly', '每周'], ['monthly', '每月']])}</div>${cell}
      <div class="form-row ui-field auto-schedule-cell"><div class="ui-field__label-row"><span class="ui-field__label">时间</span></div><div class="auto-time-row">${sel('hour', h, Array.from({ length: 24 }, (_, i) => [i, pad(i)]))}<span class="auto-time-sep">:</span>${sel('minute', mi, Array.from({ length: 12 }, (_, i) => [i * 5, pad(i * 5)]))}</div></div></div>`;
  }
  function taskModalHtml(m) {
    const t = m.tplId ? findTt(m.tplId) : null;
    return `<div class="modal-overlay ui-dialog-overlay ui-modal-overlay ap-overlay" data-act="close-modal">
      <section class="modal ui-dialog ui-modal ui-modal--lg auto-task-dialog modal-standard" role="dialog" aria-modal="true" aria-labelledby="ap-task-title" data-act="noop">
        <header class="ui-modal__header"><div class="ui-modal__heading"><h2 class="modal-title ui-dialog-title ui-modal__title auto-task-dialog-title" id="ap-task-title">${m.editId ? '编辑自动化任务' : '新建自动化任务'}</h2></div>${iconBtn('关闭', 'x', 'close-modal')}</header>
        <div class="modal-body ui-modal__body auto-task-dialog-body">
          <div class="ui-field ui-form__item ui-form__item--wide auto-content-field">
            <div class="ui-field__label-row"><label>任务内容</label><span class="ui-field__requirement">必填</span></div>
            <div class="new-chat-input-wrapper auto-composer-wrapper"><div class="new-chat-input-area">
              ${m.attachments.length ? `<div class="ap-attachments">${m.attachments.map((a, i) => `<span class="ap-attachment">${icon('file-text')}${esc(a)}<button type="button" data-act="att-remove" data-arg="${i}" aria-label="移除">×</button></span>`).join('')}</div>` : ''}
              <div class="chat-rich-editor ap-editor" id="ap-task-editor" contenteditable="true" role="textbox" aria-multiline="true" aria-label="任务内容" data-placeholder="输入 @ 选择智能体、技能、连接器或资料库文件" data-field="content">${editorHtml(m)}</div>
              <div class="chat-bottom-bar"><button type="button" class="chat-attach-btn" data-act="att-add" title="上传附件">+</button><span class="chat-composer-divider" aria-hidden="true"></span>
                <span class="ap-recipient-wrap"><button type="button" class="chat-recipient-chip" data-act="recipient-open"><span class="chat-recipient-prefix">@</span><span class="chat-recipient-name">${esc(recipientName(m.recipient))}</span></button>
                ${m.recipientOpen ? menuHtml(RECIPIENTS.map((r) => ({ label: `${esc(r.name)}${r.id !== 'cogseed' && depState(r.id) === 'off' ? '<small class="ap-chip-state">已停用</small>' : ''}`, act: 'recipient-pick', arg: r.id }))) : ''}</span></div>
            </div></div>
          </div>
          ${scheduleRow(m)}
          ${m.pickTime && !m.schedule.at ? '<p class="ap-hint-warn" data-new="单次模板不带时间，由用户选择">这是一次性任务，模板没有指定时间，请选择执行日期。</p>' : ''}
          <div class="form-row ui-field"><div class="ui-field__label-row"><label for="ap-task-name">标题（可选）</label><span class="ui-field__requirement">选填</span></div>${W.uiInput({ id: 'ap-task-name', value: m.title, placeholder: '留空则用任务内容首行', attrs: { 'data-field': 'title' } })}</div>
          <div class="form-row ui-field"><label class="auto-enabled-label"><input type="checkbox" data-field="enabled"${m.enabled ? ' checked' : ''}><span>启用</span></label></div>
          <div class="auto-dialog-error" id="ap-task-error" role="alert"${m.errorMsg ? '' : ' hidden'}>${esc(m.errorMsg || '')}</div>
        </div>
        <footer class="modal-actions ui-modal__footer">${btn('取消', { act: 'close-modal' })}${btn(m.editId ? '保存' : '创建', { role: 'primary', act: 'task-submit' })}</footer>
      </section></div>`;
  }
  function readEditor() {
    const m = s.modal; const ed = document.querySelector('.ap-editor');
    if (!ed) return;
    let out = '';
    const walk = (node) => node.childNodes.forEach((c) => {
      if (c.nodeType === 3) out += c.nodeValue;
      else if (c.dataset && c.dataset.tok) out += c.dataset.tok;
      else if (c.nodeName === 'BR') out += '\n';
      else { if (c.nodeName === 'DIV' && out && !out.endsWith('\n')) out += '\n'; walk(c); }
    });
    walk(ed);
    m.content = out.replace(/\n+$/, '');
  }
  function submitTask() {
    readEditor();
    const m = s.modal; const t = m.tplId ? findTt(m.tplId) : null;
    // 和现有表单一样：底部一行错误文字 + 焦点移到要处理的字段（不加红框）
    const block = (msg, sel) => { m.errorMsg = msg; renderModal(); const el = document.querySelector(sel); if (el) { el.scrollIntoView({ block: 'center' }); el.focus(); } };
    m.errorMsg = '';
    if (!m.content.trim()) return block('请填写任务内容', '#ap-task-editor');
    // 模板留空的【…】没替换：底部提示 + 选中第一处，拦住创建（定时任务到点自动执行，漏填没人当场发现）
    const left = remainingFills(m.content);
    if (left.length) { block(`任务内容里还有 ${left.length} 处没替换：${left.join('、')}`, '#ap-task-editor'); selectInEditor(`【${left[0]}】`); return; }
    if (m.schedule.type === 'one_time' && !m.schedule.at) return block('请选择执行日期', '[data-sched="date"]');
    if (!nextRun(m.schedule)) return block('这个时间已经过去，请选一个之后的时间', '[data-sched="date"], [data-sched="hour"]');
    const { keys, conns } = taskDeps(m);
    const conn = conns.find((c) => !s.conns[c]);
    if (conn) { s.popup = { type: 'connect', conn, stage: 'confirm' }; return renderModal(); }
    const bad = keys.filter((k) => ['disabled', 'incompat'].includes(depState(k)));
    if (bad.length) { s.popup = { type: 'unavailable', keys: bad, ctx: 'task' }; return renderModal(); }
    const need = keys.filter((k) => ['missing', 'off'].includes(depState(k)));
    if (need.length) { s.popup = { type: 'install', keys: need, stage: 'confirm', ctx: 'task' }; return renderModal(); }
    saveTask(m.enabled);
  }
  /** 在任务内容里选中某段文字（用于定位没替换的【…】）。 */
  function selectInEditor(text) {
    const ed = document.getElementById('ap-task-editor'); if (!ed) return;
    const tw = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      const i = n.nodeValue.indexOf(text);
      if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + text.length); const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r); return; }
    }
  }
  function saveTask(enabled) {
    const m = s.modal; const t = m.tplId ? findTt(m.tplId) : null;
    const content = m.content.replace(/\{skill:([^}]+)\}/g, (x, k) => `${DEPS[k].name} 技能`).replace(/\{conn:([^}]+)\}/g, (x, k) => `${CONNECTORS[k]} 连接器`);
    const title = (m.title || '').trim() || content.split('\n')[0].slice(0, 20);
    if (m.editId) {
      Object.assign(s.tasks.find((x) => x.id === m.editId), { title, content, recipient: m.recipient, schedule: { ...m.schedule }, enabled });
    } else {
      s.tasks = [{ id: nextId('t'), title, content, recipient: m.recipient, schedule: { ...m.schedule }, enabled, last: '' }, ...s.tasks];
    }
    const editing = !!m.editId;
    s.modal = null; s.popup = null; renderModal(); render();
    const nr = nextRun(m.schedule);
    toast(editing ? '已保存' : enabled ? `已创建，下次执行：${nr ? fmtFull(nr) : '—'}` : '已创建，当前未启用，不会执行');
  }
  function runTaskNow(id) {
    const task = s.tasks.find((x) => x.id === id);
    if (task.recipient !== 'cogseed' && depState(task.recipient) !== 'ok') { toast(`所选智能体「${recipientName(task.recipient)}」不可用，请编辑任务重新选择`); return; }
    const c = { id: nextId('c'), title: task.title, spaceId: null, at: '刚刚', auto: true, messages: [{ role: 'user', auto: `自动化任务「${task.title}」：立即运行`, text: task.content }, { role: 'bot', who: recipientName(task.recipient), typing: true, text: '' }] };
    s.convs = [c, ...s.convs];
    task.lastManual = '刚刚';
    openConv(c.id);
    later(() => { c.messages[1].typing = false; c.messages[1].text = `[ 示意：「${task.title}」这次运行的结果 ]`; if (s.module === 'chat') render(); }, 900);
  }

  /* ================= 确认小窗 ================= */
  function popupHtml(p) {
    const list = (keys) => `<ul class="ap-popup-list">${keys.map((k) => `<li><span>${esc(DEPS[k].name)}</span><small>${KIND_LABEL[DEPS[k].kind]}${depState(k) === 'off' ? ' · 你之前停用了它，会重新启用' : ''}${unavailableReason(k) ? ' · ' + esc(unavailableReason(k)) : ''}</small></li>`).join('')}</ul>`;
    let title = '', body = '', actions = '';
    const what = p.ctx === 'task' ? '任务' : '空间';
    if (p.type === 'install') {
      const n = p.keys.length; const allOff = p.keys.every((k) => depState(k) === 'off');
      if (p.stage === 'confirm') {
        title = allOff ? `需要重新启用 ${n} 项能力` : `还需要准备 ${n} 项能力`;
        body = allOff ? `<p>创建这个${what}要用到下面的能力，你之前停用了它。确认后会重新启用，然后直接创建${what}。</p>${list(p.keys)}`
          : `<p>创建这个${what}需要用到下面的能力，本机还没有。确认后会自动安装，装好后直接创建${what}。</p>${list(p.keys)}`;
        actions = btn('取消', { act: 'popup-cancel' }) + btn(allOff ? `启用并创建${what}` : `安装并创建${what}`, { role: 'primary', act: 'install-go' });
      } else if (p.stage === 'running') {
        title = '正在安装…';
        body = `<p>正在安装 ${esc(p.keys.map((k) => DEPS[k].name).join('、'))}，完成后自动创建${what}。</p><div class="ap-progress"><span></span></div>`;
        actions = btn('安装中…', { role: 'primary', loading: true, disabled: true });
      } else {
        title = '安装没有完成';
        body = `<p>「${esc(DEPS[p.failKey].name)}」安装失败：网络中断。已经装好的会保留，重试只补装缺的；${what}还没有创建。</p>`;
        actions = btn('取消', { act: 'popup-cancel' }) + btn('重试', { role: 'primary', act: 'install-go' });
      }
    } else if (p.type === 'unavailable') {
      title = `有 ${p.keys.length} 项能力暂时无法使用`;
      body = `<p>${p.ctx === 'task' ? '这个任务用到的下列能力暂时无法使用。可以先创建但不启用，等能力恢复后再启用。' : '这个模板用到的下列能力暂时无法使用。可以不带它们创建空间，之后在「空间设置 → 能力配置」里再加。'}</p>${list(p.keys)}`;
      actions = btn('取消', { act: 'popup-cancel' }) + btn(p.ctx === 'task' ? '创建但暂不启用' : `不带这 ${p.keys.length} 项创建`, { role: 'primary', act: 'unavail-go' });
    } else if (p.type === 'connect') {
      const name = CONNECTORS[p.conn];
      title = `需要先连接${name}`;
      body = p.stage === 'confirm' ? `<p>这个任务要通过${name}读取内容。连接需要你在${name}里授权，授权只保存在本机。</p>` : `<p>请在打开的页面里完成${name}授权…</p><div class="ap-progress"><span></span></div>`;
      actions = p.stage === 'confirm' ? btn('取消', { act: 'popup-cancel' }) + btn(`连接${name}`, { role: 'primary', act: 'connect-go' }) : btn('等待授权…', { role: 'primary', loading: true, disabled: true });
    } else if (p.type === 'trust') {
      title = '信任这个工作空间？';
      body = `<p class="ap-path">${esc(p.dir)}</p><p>确认后，Agent 会在该目录读写文件、执行命令，并读取其中的 Skill 与 AGENTS.md。只选择你信任的目录。</p>`;
      actions = btn('取消', { act: 'popup-cancel' }) + btn('信任并继续', { role: 'primary', act: 'trust-go' });
    } else if (p.type === 'rename') {
      title = '重命名空间';
      body = W.uiInput({ id: 'ap-rename', value: p.value, attrs: { 'data-field': 'rename', maxlength: '60' } });
      actions = btn('取消', { act: 'popup-cancel' }) + btn('保存', { role: 'primary', act: 'rename-go' });
    } else if (p.type === 'confirm-delete') {
      title = p.what === 'space' ? '删除空间？' : '删除这个自动化任务？';
      body = `<p>${p.what === 'space' ? '空间里的任务会移出空间，保留在任务列表里；这个操作不能撤销。' : '删除后不会再按计划执行；已经执行过生成的会话会保留。'}</p>`;
      actions = btn('取消', { act: 'popup-cancel' }) + btn('删除', { role: 'danger', act: 'delete-go' });
    } else if (p.type === 'base-agent') {
      title = '选择基础 Agent';
      body = `<p>可多选：所有被选中的 Agent 都会承接空间内任务。</p><div class="ws-view ap-inline-host"><div class="ws-tool-row">${toolTile(p.tools, 'cogseed', 'CogSeed', 'CS', true)}${toolTile(p.tools, 'claude', 'Claude Code', 'CC', false, 'base-tool')}${toolTile(p.tools, 'codex', 'Codex', 'CX', false, 'base-tool')}</div></div>`;
      actions = btn('取消', { act: 'popup-cancel' }) + btn('保存', { role: 'primary', act: 'base-save' });
    } else if (p.type === 'main-skill') {
      title = '选择主 Skill';
      body = `<div class="ap-radio-list">${['', ...p.options].map((id) => `<label><input type="radio" name="ap-main" value="${esc(id)}"${(p.value || '') === id ? ' checked' : ''} data-field="main-skill"> ${esc(id ? itemName(id) : '不设置')}</label>`).join('')}</div>`;
      actions = btn('取消', { act: 'popup-cancel' }) + btn('保存', { role: 'primary', act: 'main-save' });
    }
    return `<div class="ui-modal-overlay ap-popup-scrim"><section class="ui-modal ui-modal--sm"${['install', 'unavailable', 'connect'].includes(p.type) ? ' data-new="一步完成：安装 / 连接后自动创建"' : ''} role="dialog" aria-modal="true" aria-labelledby="ap-popup-title">
        <header class="ui-modal__header"><div class="ui-modal__heading"><h2 class="ui-modal__title" id="ap-popup-title">${esc(title)}</h2></div></header>
        <div class="ui-modal__body ap-popup-body">${body}</div><footer class="ui-modal__footer">${actions}</footer></section></div>`;
  }
  function installGo() {
    const p = s.popup; p.stage = 'running'; renderModal();
    later(() => {
      const failKey = p.keys.find((k) => DEPS[k].failFirst && !s.failed.has(k));
      if (failKey) { s.failed.add(failKey); p.failKey = failKey; p.stage = 'failed'; renderModal(); return; }
      p.keys.forEach((k) => { s.installed.add(k); s.userOff.delete(k); });
      if (p.ctx === 'ws') createSpace(); else saveTask(s.modal.enabled);
    }, 1100);
  }

  /* ================= 其他模块（本期不涉及）================= */
  const OTHER_TITLES = { kb: '知识库', recall: '认知资产', connections: '智能体 / 技能 / 连接', 'run-center': '运行与协作', settings: '设置', search: '全局搜索' };
  function vOther() {
    return `${W.uiPageHeader({ title: OTHER_TITLES[s.other] || '' })}<div class="ap-other">${W.uiEmptyState({ kind: 'quiet', title: '本原型未覆盖此模块', hint: '这个模块不在 S5 范围内，保持现状。' })}</div>`;
  }

  /* ================= 渲染 ================= */
  function renderModal() {
    const root = $('#modal-root');
    let html = '';
    // 真实客户端把空间相关弹窗渲染在 #ws-view 里，样式按 .ws-view 层级写，这里保持同样的层级
    if (s.modal) html += s.modal.kind === 'ws' ? `<div class="ws-view ap-modal-host">${wsModalHtml(s.modal)}</div>` : taskModalHtml(s.modal);
    if (s.ability) html += `<div class="ws-view ap-modal-host">${abilityHtml(s.ability)}</div>`;
    if (s.popup) html += popupHtml(s.popup);
    root.innerHTML = html;
    if (W.hydrateUiIcons) W.hydrateUiIcons(root);
  }
  function render() {
    paintShell();
    if (s.module === 'workspace') $('#ws-view').outerHTML = `<div class="ws-view" id="ws-view">${s.wsView === 'space' ? vSpace() : vCenter()}</div>`;
    if (s.module === 'auto') $('#auto-view').innerHTML = vAuto();
    if (s.module === 'chat') { $('#chat-view').innerHTML = vChat(); const b = $('.ap-chat-body'); if (b) b.scrollTop = b.scrollHeight; }
    if (s.module === 'other') $('#other-view').innerHTML = vOther();
    if (W.hydrateUiIcons) W.hydrateUiIcons(document);
  }

  /* ---------- 事件 ---------- */
  const go = (fn) => { fn(); };
  document.addEventListener('click', (e) => {
    if (e.target.closest('#hub-account-chip')) { s.menuOpen = !s.menuOpen; paintMenu(); return; }
    const chipAct = e.target.closest('[data-chip-action]');
    if (chipAct) {
      const a = chipAct.getAttribute('data-chip-action');
      s.menuOpen = false; paintMenu();
      if (a === 'login') { s.auth = 'in'; render(); toast('已登录（示意：真实客户端走现有登录流程）'); }
      else if (a === 'logout') { s.auth = 'out'; render(); toast('已退出登录：平台模板不再显示，内置内容照常可用'); }
      else if (a === 'offline') { s.hub = s.hub === 'error' ? 'ready' : 'error'; render(); toast(s.hub === 'error' ? '已模拟断网：平台模板暂时取不到' : '网络已恢复'); }
      else { s.module = 'other'; s.other = 'settings'; render(); }
      return;
    }
    if (s.menuOpen && !e.target.closest('#ap-account-menu')) { s.menuOpen = false; paintMenu(); }
    const shellAct = e.target.closest('[data-shell-action]');
    if (shellAct) {
      const a = shellAct.getAttribute('data-shell-action');
      if (a === 'collapse-sidebar') document.body.classList.add('shell-sidebar-hidden');
      else if (a === 'expand-sidebar') document.body.classList.remove('shell-sidebar-hidden');
      else { s.module = 'other'; s.other = 'search'; render(); }
      return;
    }
    const el = e.target.closest('[data-act], [data-rail-module]');
    // 点在下拉菜单外：收起
    if (s.openMenu && !(el && ['space-more', 'task-more', 'art-more'].includes(el.getAttribute('data-act'))) && !e.target.closest('.ap-menu, .ws-more-menu')) { s.openMenu = null; render(); }
    if (s.modal && s.modal.recipientOpen && !e.target.closest('.ap-recipient-wrap')) { s.modal.recipientOpen = false; readEditor(); renderModal(); }
    if (!el) return;
    if (el.hasAttribute('data-rail-module')) {
      const mod = el.getAttribute('data-rail-module');
      s.modal = null; s.popup = null; s.ability = null; renderModal();
      if (mod === 'workspace') { s.module = 'workspace'; s.wsView = 'center'; s.configOpen = false; }
      else if (mod === 'auto') s.module = 'auto';
      else if (mod === 'task') { s.module = 'chat'; s.chat = { mode: 'new', convId: null, spaceId: null, draft: '' }; }
      else { s.module = 'other'; s.other = mod; }
      render(); return;
    }
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') return;
    const act = el.getAttribute('data-act'); const arg = el.getAttribute('data-arg');
    if (act === 'noop') return;
    if (['space-more', 'continue', 'rename-space', 'delete-space', 'task-more'].includes(act) || el.closest('.ws-more-menu')) e.stopPropagation();
    switch (act) {
      case 'close-modal':
        if (s.popup || s.ability) return;
        if (e.target.closest('[data-act="noop"]') && !e.target.closest('button[data-act="close-modal"]')) return;
        s.modal = null; renderModal(); break;
      case 'toast': toast(arg); break;
      case 'login': s.auth = 'in'; render(); toast('已登录（示意：真实客户端走现有登录流程）'); break;
      case 'retry': s.hub = 'ready'; render(); break;
      // 空间中心
      case 'new-space': openWsCreate(arg); break;
      case 'open-space': if (e.target.closest('.ws-more, .ws-more-menu, .ws-card-action')) break; e.preventDefault(); s.module = 'workspace'; s.wsView = 'space'; s.spaceId = arg; s.spaceTab = 'tasks'; s.configOpen = false; render(); break;
      case 'continue': { const c = s.convs.find((x) => x.spaceId === arg); if (c) openConv(c.id); else openNewTask(arg); break; }
      case 'space-more': s.openMenu = s.openMenu === 'space:' + arg ? null : 'space:' + arg; render(); break;
      case 'rename-space': s.openMenu = null; s.popup = { type: 'rename', id: arg, value: spaceById(arg).name }; render(); renderModal(); break;
      case 'delete-space': s.openMenu = null; s.popup = { type: 'confirm-delete', what: 'space', id: arg }; render(); renderModal(); break;
      case 'back-center': s.wsView = 'center'; s.configOpen = false; render(); break;
      case 'space-tab': s.spaceTab = arg; render(); break;
      // 产物
      case 'art-view': s.art.view = arg; render(); break;
      case 'art-type': s.art.type = arg; render(); break;
      case 'art-open': { const a = s.artifacts.find((x) => x.id === arg); toast(`用系统默认应用打开「${a.name}」（原型不读取本机文件）`); break; }
      case 'art-more': s.openMenu = s.openMenu === 'art:' + arg ? null : 'art:' + arg; render(); break;
      case 'art-ref': { s.openMenu = null; const a = s.artifacts.find((x) => x.id === arg); s.module = 'chat'; s.chat = { mode: 'new', convId: null, spaceId: a.spaceId, draft: `参考「${a.name}」，` }; render(); break; }
      case 'art-source': { s.openMenu = null; const a = s.artifacts.find((x) => x.id === arg); if (s.convs.some((c) => c.id === a.conv)) openConv(a.conv); else { render(); toast('原任务已删除'); } break; }
      case 'art-reveal': { s.openMenu = null; const a = s.artifacts.find((x) => x.id === arg); render(); toast(`在访达中显示「${a.name}」（原型不读取本机文件）`); break; }
      // 资产
      case 'asset-filter': s.assetFilter = arg; render(); break;
      case 'revoke-asset': { const a = s.assets.find((x) => x.id === arg); a.revoked = true; render(); toast(`已撤销「${a.name}」，之后的任务不再使用它`); break; }
      case 'open-conv': if (el.tagName === 'A') e.preventDefault(); openConv(arg); break;
      case 'unbind-conv': { const c = s.convs.find((x) => x.id === arg); c.spaceId = null; render(); toast('已移出空间，任务仍在任务列表里'); break; }
      case 'new-task': openNewTask(arg); break;
      case 'config': s.configOpen = !s.configOpen; render(); break;
      case 'save-instructions': { const sp = spaceById(s.spaceId); if (sp.draft != null) { sp.text = sp.draft; sp.draft = null; } render(); toast('已保存，从下一次交互开始生效'); break; }
      case 'edit-base': s.popup = { type: 'base-agent', tools: [...(spaceById(s.spaceId).tools || [])] }; renderModal(); break;
      case 'base-tool': { const p = s.popup; p.tools = p.tools.includes(arg) ? p.tools.filter((x) => x !== arg) : [...p.tools, arg]; renderModal(); break; }
      case 'base-save': spaceById(s.spaceId).tools = s.popup.tools; s.popup = null; renderModal(); render(); toast('已保存'); break;
      case 'pick-main': { const sp = spaceById(s.spaceId); s.popup = { type: 'main-skill', options: capItems(sp.roles, sp.extras, 'skill').all, value: sp.mainSkill || '' }; renderModal(); break; }
      case 'main-save': spaceById(s.spaceId).mainSkill = s.popup.value || null; s.popup = null; renderModal(); render(); toast('已保存'); break;
      case 'prune': { const sp = spaceById(s.spaceId); sp.invalid = []; render(); toast('已清理失效引用'); break; }
      case 'adjust-config': openAbility('config', arg); break;
      // 新建空间弹窗
      case 'tool': { const m = s.modal; m.tools = m.tools.includes(arg) ? m.tools.filter((x) => x !== arg) : [...m.tools, arg]; renderModal(); break; }
      case 'pick-dir': if (e.target.closest('[data-act="clear-dir"]')) break; s.popup = { type: 'trust', dir: s.modal.dirDemo }; renderModal(); break;
      case 'clear-dir': s.modal.dir = ''; renderModal(); break;
      case 'trust-go': s.modal.dir = s.popup.dir; if (s.modal.error === 'dir') s.modal.error = ''; s.popup = null; renderModal(); break;
      case 'adjust-create': openAbility('create', arg); break;
      case 'ws-submit': submitWs(); break;
      case 'locate-fill': {
        const ta = document.getElementById('ap-ws-text'); const mark = `【${arg}】`; const i = ta ? ta.value.indexOf(mark) : -1;
        if (i >= 0) { ta.focus(); ta.setSelectionRange(i, i + mark.length); }
        break;
      }
      // 选择空间能力
      case 'ab-close': if (e.target.closest('[data-act="noop"]') && !e.target.closest('button[data-act="ab-close"]')) break; s.ability = null; renderModal(); break;
      case 'ab-tab': s.ability.kind = arg; s.ability.q = ''; renderModal(); break;
      case 'ab-toggle': {
        const a = s.ability;
        if (e.target.closest('[data-act="ab-primary"]')) break;
        if (a.kind === 'role') {
          if (a.roles.includes(arg)) a.roles = a.roles.filter((x) => x !== arg);
          else if (a.roles.length >= 3) { toast('最多选择 3 个角色模板'); break; } else a.roles.push(arg);
        } else if (el.hasAttribute('data-bundled')) { toast('这是角色模板内置的能力，去掉对应角色才能移除'); break; }
        else a.extras = a.extras.includes(arg) ? a.extras.filter((x) => x !== arg) : [...a.extras, arg];
        renderModal(); break;
      }
      case 'ab-primary': { const a = s.ability; a.roles = [arg, ...a.roles.filter((x) => x !== arg)]; renderModal(); break; }
      case 'ab-save': {
        const a = s.ability;
        if (a.target === 'create') { const m = s.modal; m.roles = a.roles; m.extras = a.extras; m.dropped = []; }
        else { const sp = spaceById(s.spaceId); sp.roles = a.roles; sp.extras = a.extras; const miss = a.extras.filter((k) => ['missing', 'off'].includes(depState(k))); miss.forEach((k) => { s.installed.add(k); s.userOff.delete(k); }); if (miss.length) toast(`已安装并加入：${miss.map(itemName).join('、')}`); else toast('已保存'); }
        s.ability = null; renderModal(); render(); break;
      }
      // 小窗
      case 'popup-cancel': s.popup = null; renderModal(); break;
      case 'install-go': installGo(); break;
      case 'unavail-go':
        if (s.popup.ctx === 'ws') { s.modal.dropped = [...s.modal.dropped, ...s.popup.keys]; s.popup = null; submitWs(); }
        else { s.popup = null; saveTask(false); }
        break;
      case 'connect-go': {
        const p = s.popup; p.stage = 'running'; renderModal();
        later(() => {
          s.conns[p.conn] = true; s.popup = null;
          s.tasks.forEach((tk) => { if (tk.skipConn === p.conn) { delete tk.skip; delete tk.skipConn; } });
          renderModal(); submitTask();
        }, 1100);
        break;
      }
      case 'rename-go': { const v = (s.popup.value || '').trim(); if (!v) { toast('名称不能为空'); break; } spaceById(s.popup.id).name = v; s.popup = null; renderModal(); render(); break; }
      case 'delete-go': {
        const p = s.popup;
        if (p.what === 'space') { s.spaces = s.spaces.filter((x) => x.id !== p.id); s.convs.forEach((c) => { if (c.spaceId === p.id) c.spaceId = null; }); }
        else s.tasks = s.tasks.filter((x) => x.id !== p.id);
        s.popup = null; renderModal(); render(); toast('已删除'); break;
      }
      // 自动化
      case 'task-blank': openTaskDialog('blank'); break;
      case 'task-builtin': openTaskDialog('builtin:' + arg); break;
      case 'task-tpl': openTaskDialog('hub:' + arg); break;
      case 'task-more': s.openMenu = s.openMenu === 'task:' + arg ? null : 'task:' + arg; render(); break;
      case 'task-run': s.openMenu = null; runTaskNow(arg); break;
      case 'task-edit': s.openMenu = null; render(); openTaskDialog('edit:' + arg); break;
      case 'task-toggle': { s.openMenu = null; const t = s.tasks.find((x) => x.id === arg); t.enabled = !t.enabled; render(); toast(t.enabled ? '已启用' : '已停用'); break; }
      case 'task-delete': s.openMenu = null; s.popup = { type: 'confirm-delete', what: 'task', id: arg }; render(); renderModal(); break;
      case 'recipient-open': readEditor(); s.modal.recipientOpen = !s.modal.recipientOpen; renderModal(); break;
      case 'recipient-pick': readEditor(); s.modal.recipient = arg; s.modal.recipientOpen = false; renderModal(); break;
      case 'att-add': readEditor(); s.modal.attachments.push(`附件${s.modal.attachments.length + 1}.pdf`); renderModal(); toast('示意：真实客户端会打开系统文件选择'); break;
      case 'att-remove': readEditor(); s.modal.attachments.splice(Number(arg), 1); renderModal(); break;
      case 'task-submit': submitTask(); break;
      // 会话
      case 'send': sendMessage(); break;
      default: break;
    }
  });
  document.addEventListener('input', (e) => {
    const el = e.target; if (!el) return;
    const f = el.getAttribute('data-field');
    if (f === 'chat') { s.chat.draft = el.value; return; }
    if (f === 'config-text') { spaceById(s.spaceId).draft = el.value; return; }
    if (f === 'rename' && s.popup) { s.popup.value = el.value; return; }
    if (f === 'art-q') { s.art.q = el.value; const pos = el.selectionStart; render(); const n = document.getElementById('ap-art-q'); if (n) { n.focus(); n.setSelectionRange(pos, pos); } return; }
    if (f === 'ab-q' && s.ability) { s.ability.q = el.value; const pos = el.selectionStart; renderModal(); const n = document.getElementById('ap-ab-q'); if (n) { n.focus(); n.setSelectionRange(pos, pos); } return; }
    const m = s.modal; if (!m) return;
    if (m.kind === 'ws') {
      if (f === 'name') { m.name = el.value; return; }
      if (f === 'text') { m.text = el.value; const c = el.closest('label').querySelector('em'); if (c) c.textContent = `${m.text.length} / 500`; const rm = document.getElementById('ap-ws-remain'); if (rm) { const h = wsRemainHtml(m); rm.innerHTML = h; rm.hidden = !h; } return; }
    } else {
      if (f === 'title') m.title = el.value;
      if (f === 'content') readEditor();
    }
  });
  document.addEventListener('change', (e) => {
    const el = e.target;
    if (el.getAttribute('data-field') === 'main-skill' && s.popup) { s.popup.value = el.value; return; }
    if (el.hasAttribute('data-art')) { s.art[el.getAttribute('data-art')] = el.value; render(); return; }
    const m = s.modal; if (!m || m.kind !== 'task') return;
    if (el.getAttribute('data-field') === 'enabled') { m.enabled = el.checked; readEditor(); renderModal(); return; }
    const k = el.getAttribute('data-sched'); if (!k) return;
    readEditor();
    const sc = m.schedule; const v = el.value;
    if (k === 'type') {
      const hm = sc.type === 'one_time' && sc.at ? { hour: new Date(sc.at).getHours(), minute: new Date(sc.at).getMinutes() } : { hour: sc.hour, minute: sc.minute };
      m.schedule = v === 'one_time' ? { type: 'one_time', at: rollForward(`2026-01-01T${pad(hm.hour)}:${pad(hm.minute)}`) } : v === 'weekly' ? { type: 'weekly', weekday: 5, ...hm } : v === 'monthly' ? { type: 'monthly', day: 31, ...hm } : { type: 'daily', ...hm };
    } else if (sc.type === 'one_time' && !sc.at) {
      // 还没选日期：先记住时分，选了日期再拼成完整时间
      if (k === 'date' && v) { sc.at = `${v}T${pad(sc.hour)}:${pad(sc.minute)}`; delete sc.hour; delete sc.minute; }
      else if (k === 'hour' || k === 'minute') sc[k] = Number(v);
    } else if (sc.type === 'one_time') {
      const d = new Date(sc.at);
      if (k === 'date') { const [y, mo, da] = v.split('-').map(Number); d.setFullYear(y, mo - 1, da); }
      if (k === 'hour') d.setHours(Number(v));
      if (k === 'minute') d.setMinutes(Number(v));
      sc.at = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } else { sc[k] = Number(v); }
    m.errorMsg = '';
    renderModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if (s.popup) s.popup = null; else if (s.ability) s.ability = null; else s.modal = null; renderModal(); }
    if (e.key === 'Enter' && !e.shiftKey && e.target && e.target.id === 'ap-chat-input') { e.preventDefault(); sendMessage(); }
  });

  window.addEventListener('DOMContentLoaded', () => { reset(); render(); renderModal(); });
  W.__s5 = { state: s, reset, render, renderModal, openWsCreate, openTaskDialog, openNewTask, toast };
})();
