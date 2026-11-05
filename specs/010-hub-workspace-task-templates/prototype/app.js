/* S5 · 工作空间模板与定时任务模板分发 —— 客户端侧原型（里层页面），v0.1（对应 Brief v0.1，2026-10-22）。
   结构对照客户端真实页面：一级侧栏 →「空间中心」「自动化」。样式来自客户端真实 CSS，控件来自 ui*.js 组件工厂（见 app.html）。
   本期要看的设计点：
     · 入口：平台模板放在它被使用的地方 —— 空间中心「从模板创建」、自动化「从模板快速添加」，与内置模板分组并列（「内置」「平台」）。
       不在「智能体 / 技能 / 连接」页新增模板页（待评审确认，见计划 D-入口）。
     · 空间模板：预填名称、目标 / 指令、角色、Agent、Skill；用户填待填项、选本地文件夹；依赖逐项显示来源与状态，缺的就地安装；全部满足才能创建。
     · 任务模板：预填内容、建议周期、执行 Agent、Skill、连接器类型；用户选连接器实例、作用项目、确认本机执行与下次执行时间。
       获取后默认不启用：可以「保存，暂不启用」，也可以确认后直接「启用」。
     · 实例记录来源与版本；模板更新不改已建实例；模板停用只阻止新建，已有实例显示来源状态。
     · 触发时依赖失效：本次不执行，在任务下方说明原因与处理入口，不自动停用。
     · 未登录 / 断网：平台模板不可获取；内置模板和已建实例照常可用。
   外层导览条仅评审用，真实客户端里没有。
   全部为内存模拟数据：不接 IPC、账号、Hub；刷新会重置。名称、版本、内容均为示意，须与 Hub 端确认真实字段。
   「现在」固定为 2026-10-23（周五）10:00，方便看下次执行时间。 */
(function () {
  'use strict';

  const W = window;
  const NOW = new Date(2026, 9, 23, 10, 0);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = (sel) => document.querySelector(sel);
  const icon = (name) => (W.uiIconHtml ? W.uiIconHtml(name, 'ui-icon') : '');
  const btn = (label, o) => {
    const x = o || {};
    return W.uiButton({ label, role: x.role || 'secondary', size: x.size || 'md', icon: x.icon, iconEnd: x.iconEnd, disabled: x.disabled, loading: x.loading, className: x.cls, attrs: { 'data-act': x.act, 'data-arg': x.arg, title: x.title } });
  };
  const pill = (label, tone) => W.uiStatusPill({ label, tone });
  const note = (kind, title, body) => `<div class="ap-note ap-note--${kind}" role="status"><p><strong>${esc(title)}</strong></p>${body ? `<p>${esc(body)}</p>` : ''}</div>`;
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, 3200); }

  /* ---------- 导览（里层是唯一数据源）---------- */
  const TOUR = [
    { key: 'ws', label: '空间中心 · 从模板创建', group: 'main' },
    { key: 'ws-create', label: '平台空间模板 · 新建', group: 'main' },
    { key: 'ws-created', label: '创建后的空间', group: 'main' },
    { key: 'auto', label: '自动化 · 从模板添加', group: 'main' },
    { key: 'task-confirm', label: '平台任务模板 · 确认启用', group: 'main' },
    { key: 'task-list', label: '任务列表 · 来源与启用', group: 'main' },
    { key: 'ws-deps', label: '空间依赖不可用', group: 'edge' },
    { key: 'task-install', label: '任务依赖需安装 · 月末', group: 'edge' },
    { key: 'task-connector', label: '连接器未连接', group: 'edge' },
    { key: 'task-past', label: '单次时间已过', group: 'edge' },
    { key: 'task-skipped', label: '触发时依赖失效', group: 'edge' },
    { key: 'source-disabled', label: '来源模板已停用', group: 'edge' },
    { key: 'source-updated', label: '来源模板有新版本', group: 'edge' },
    { key: 'logged-out', label: '未登录', group: 'edge' },
    { key: 'offline', label: '断网 / 平台不可用', group: 'edge' },
    { key: 'ws-course', label: '空间模板 · 依赖都已在本机' },
  ];

  /* ---------- 模拟数据 ----------
     依赖的 key 只在原型内部用；src 决定界面上的来源标签（内置 / 平台），不靠 id 形态判断。 */
  const DEPS = {
    'role:product_manager': { kind: '角色', name: '产品经理', src: 'builtin' },
    'role:project_manager': { kind: '角色', name: '项目经理', src: 'builtin' },
    'role:student': { kind: '角色', name: '学生', src: 'builtin' },
    'role:scholar': { kind: '角色', name: '学者', src: 'builtin' },
    'agent:cogseed': { kind: 'Agent', name: 'CogSeed 主智能体', src: 'builtin' },
    'agent:compliance': { kind: 'Agent', name: '合规审阅员', src: 'hub', ver: '1.0.0' },
    'agent:weekly': { kind: 'Agent', name: '周报助手', src: 'hub', ver: '1.0.4' },
    'skill:summary': { kind: 'Skill', name: '文档摘要', src: 'builtin' },
    'skill:table': { kind: 'Skill', name: '表格整理', src: 'hub', ver: '1.0.3' },
    'skill:dq': { kind: 'Skill', name: '数据质量核验', src: 'hub', ver: '1.4.0' },
    'skill:weekly': { kind: 'Skill', name: '周报生成', src: 'hub', ver: '1.1.0' },
    'skill:release': { kind: 'Skill', name: '发布清单', src: 'hub', ver: '1.0.0', hubDisabled: true },
    'skill:ocr': { kind: 'Skill', name: 'OCR 文字识别', src: 'hub', ver: '2.0.0', needClient: '1.5.0' },
  };
  const CONN_TYPES = { 'feishu-doc': '飞书文档', 'tencent-meeting': '腾讯会议' };

  const BUILTIN_SCENES = [
    { id: 'education', name: '教育', icon: 'book-open', desc: '学生与学者的学习研究空间：课程管理、论文写作、知识体系构建', roles: '学生 + 学者' },
    { id: 'writing', name: '写作', icon: 'file-text', desc: '技术写作与知识管理空间：文档体系、术语治理、内容发布', roles: '技术写作者' },
    { id: 'workplace', name: '职场', icon: 'presentation', desc: '产品、项目与交付的专业协作空间：需求管理、进度追踪、方案交付', roles: '产品经理 + 项目经理 + FDE' },
    { id: 'custom', name: '自定义', icon: 'plus', desc: '自由拼装：不预设模板，自行选择角色与资源组合', roles: '' },
  ];

  const WS_TPL = [
    {
      id: 'hw-bid', name: '投标材料准备', ver: '1.2.0', icon: 'file-text',
      desc: '按招标文件整理资质、方案与报价材料，逐项核对缺漏。',
      goal: '按时提交完整、口径一致的投标材料',
      instruction: '本空间用于 {{公司名称}} 参与「{{投标项目名称}}」的投标准备。\n1. 先通读招标文件，列出资格要求、评分项和提交格式；\n2. 对照公司资料逐项核对，缺失的列入补件清单；\n3. 报价表须与技术方案口径一致，有差异时先提示再修改。',
      fills: [{ key: '公司名称', hint: '投标主体全称' }, { key: '投标项目名称', hint: '招标公告里的项目名称' }],
      folder: { required: true, label: '招标文件所在文件夹', demo: '~/Documents/投标/城市更新项目' },
      roles: ['role:product_manager', 'role:project_manager'], agents: ['agent:compliance'], skills: ['skill:summary', 'skill:table', 'skill:dq'],
    },
    {
      id: 'hw-course', name: '课程论文写作', ver: '1.0.0', icon: 'book-open',
      desc: '从选题、文献整理到成稿修改，按课程要求推进论文。',
      goal: '按课程要求完成一篇论文',
      instruction: '本空间用于「{{课程名称}}」的课程论文。按老师给的要求控制篇幅与引用格式；每次修改先说明改了什么。',
      fills: [{ key: '课程名称', hint: '例如：城市规划原理' }],
      folder: { required: false, label: '本地文件夹（可选）', demo: '~/Documents/课程/论文' },
      roles: ['role:student', 'role:scholar'], agents: [], skills: ['skill:summary'],
    },
    {
      id: 'hw-launch', name: '产品发布筹备', ver: '2.0.1', icon: 'zap',
      desc: '梳理发布清单、对外说明和回滚预案，按节点推进。',
      goal: '按计划完成一次产品发布',
      instruction: '本空间用于产品发布筹备：先列发布清单与负责人，再写对外说明，最后核对回滚预案。',
      fills: [],
      folder: { required: false, label: '本地文件夹（可选）', demo: '~/Projects/release' },
      roles: ['role:product_manager'], agents: [], skills: ['skill:release', 'skill:ocr'],
    },
  ];

  const BUILTIN_TASKS = [
    { id: 'tech_news', name: '科技早报', icon: 'globe', desc: '早晨汇总科技、AI 和产品动态，筛出适合办公人群快速浏览的重点。', schedule: { type: 'daily', hour: 8, minute: 30 } },
    { id: 'daily_wrapup', name: '每日工作收尾', icon: 'clipboard-list', desc: '下班前整理当天进展、风险和明日待办，适合个人复盘或团队同步。', schedule: { type: 'daily', hour: 18, minute: 0 } },
    { id: 'meeting_prep', name: '会议准备', icon: 'presentation', desc: '每天开始前梳理会议目标、待确认问题和需要提前准备的材料。', schedule: { type: 'daily', hour: 8, minute: 45 } },
    { id: 'meeting_digest', name: '会议整理', icon: 'clipboard-list', desc: '会后自动整理会议转写，输出决议、待办与责任人。', schedule: { type: 'daily', hour: 19, minute: 0 } },
    { id: 'weekly_report', name: '周报草稿', icon: 'file-text', desc: '每周五生成一份结构化周报草稿，减少临下班补材料的成本。', schedule: { type: 'weekly', weekday: 5, hour: 17, minute: 30 } },
    { id: 'project_health', name: '项目健康巡检', icon: 'zap', desc: '定期检查项目状态、近期变更和潜在风险，适合研发或运营项目。', schedule: { type: 'daily', hour: 10, minute: 0 } },
    { id: 'monthly_admin', name: '月度行政提醒', icon: 'star', desc: '月底前提醒整理发票、报销、续费、合同和常规行政待办。', schedule: { type: 'monthly', day: 25, hour: 10, minute: 0 } },
    { id: 'blank', name: '从空白创建', icon: 'plus', desc: '自定义任务指令与执行计划。', schedule: null },
  ];

  const TASK_TPL = [
    {
      id: 'ht-weekly', name: '项目周报汇总', ver: '1.1.0', icon: 'file-text',
      desc: '每周五汇总项目进展和风险，写入飞书文档。',
      content: '汇总本周「{{项目名称}}」的任务进展、已完成事项和风险，按「本周完成 / 风险 / 下周计划」整理成周报，写入飞书文档「{{周报文档名}}」。',
      fills: [{ key: '项目名称', hint: '例如：城市更新项目' }, { key: '周报文档名', hint: '飞书里已有的文档名' }],
      schedule: { type: 'weekly', weekday: 5, hour: 17, minute: 0 }, agent: 'agent:weekly', skills: ['skill:weekly'], connectors: ['feishu-doc'],
    },
    {
      id: 'ht-competitor', name: '竞品动态早报', ver: '1.0.0', icon: 'globe',
      desc: '每天早上整理竞品的产品更新和公开报道。',
      content: '整理过去 24 小时 {{关注的竞品}} 的产品更新和公开报道，每家不超过三条，注明来源链接。',
      fills: [{ key: '关注的竞品', hint: '用顿号分隔，例如：A 产品、B 产品' }],
      schedule: { type: 'daily', hour: 9, minute: 0 }, agent: 'agent:cogseed', skills: ['skill:summary'], connectors: [],
    },
    {
      id: 'ht-meeting', name: '会后待办跟进', ver: '1.0.2', icon: 'clipboard-list',
      desc: '每天下班后读取会议转写，列出决定、待办和责任人。',
      content: '读取今天的会议转写，列出决定、待办和责任人；待办写明截止时间。',
      fills: [],
      schedule: { type: 'daily', hour: 19, minute: 0 }, agent: 'agent:cogseed', skills: ['skill:summary'], connectors: ['tencent-meeting'],
    },
    {
      id: 'ht-month', name: '月末费用汇总', ver: '1.0.0', icon: 'star',
      desc: '每月最后一天汇总费用明细，标出超预算项。',
      content: '汇总本月费用明细，按类别统计并标出超预算项。',
      fills: [],
      schedule: { type: 'monthly', day: 31, hour: 18, minute: 0 }, agent: 'agent:cogseed', skills: ['skill:table'], connectors: [],
    },
    {
      id: 'ht-quarter', name: '季末对账提醒', ver: '1.0.0', icon: 'clock',
      desc: '季末前提醒完成对账，列出还没收到的单据。',
      content: '提醒我在季末前完成 {{对账范围}} 的对账，列出还没收到的单据。',
      fills: [{ key: '对账范围', hint: '例如：供应商应付账款' }],
      schedule: { type: 'one_time', at: '2026-09-30T10:00' }, agent: 'agent:cogseed', skills: ['skill:dq'], connectors: [],
    },
  ];
  const findWs = (id) => WS_TPL.find((t) => t.id === id);
  const findTt = (id) => TASK_TPL.find((t) => t.id === id);

  /* ---------- 状态 ---------- */
  const s = {};
  function reset() {
    Object.assign(s, {
      key: 'ws', page: 'ws', auth: 'in', hub: 'ready',
      installed: new Set(['agent:compliance', 'agent:weekly', 'skill:dq', 'skill:weekly']),
      userOff: new Set(), busy: null, busyCreate: false,
      conns: { 'feishu-doc': [{ id: 'feishu-work', name: '飞书 · 工作账号' }], 'tencent-meeting': [] },
      tplStatus: {}, newVer: {},
      spaces: [
        { id: 'sp-ops', name: '季度经营分析', icon: 'presentation', updated: '2 天前', desc: '按季度汇总经营指标，核对变化原因', roles: '产品经理 + 项目经理', recent: '三季度指标复盘' },
        { id: 'sp-paper', name: '论文写作', icon: 'book-open', updated: '5 天前', desc: '学位论文的文献与章节管理', roles: '学生 + 学者', recent: '第二章修改' },
      ],
      tasks: [
        { id: 't-wrap', title: '每日工作收尾', schedule: { type: 'daily', hour: 18, minute: 0 }, enabled: true },
        { id: 't-news', title: '科技早报', schedule: { type: 'daily', hour: 8, minute: 30 }, enabled: false },
      ],
      spaceId: null, modal: null,
    });
  }

  /* ---------- 依赖状态 ---------- */
  function depState(key) {
    const d = DEPS[key];
    if (!d) return 'unknown';
    if (s.busy === key) return 'installing';
    if (d.src === 'builtin') return 'ready';
    if (d.hubDisabled) return 'disabled';
    if (d.needClient) return 'incompat';
    if (!s.installed.has(key)) return 'needs';
    if (s.userOff.has(key)) return 'user_off';
    return 'ready';
  }
  /** 不可用的依赖分两类：用户能就地处理的（安装 / 启用）和暂时处理不了的（平台停用 / 版本不兼容 / 无法识别）。 */
  function depBlockers(keys) {
    const bad = keys.map((k) => depState(k)).filter((st) => st !== 'ready');
    const fixable = bad.filter((st) => st === 'needs' || st === 'user_off' || st === 'installing').length;
    const stuck = bad.length - fixable;
    const out = [];
    if (fixable) out.push(`安装或启用 ${fixable} 项能力`);
    if (stuck) out.push(`${stuck} 项能力暂时不可用（见上方说明），目前无法使用这个模板`);
    return out;
  }
  function depRow(key) {
    const d = DEPS[key], st = depState(key);
    const srcTag = d.src === 'builtin' ? '内置' : `平台${d.ver ? ' · v' + d.ver : ''}`;
    const sub = {
      ready: d.src === 'builtin' ? '随客户端提供，本机直接使用' : '已安装，本机直接使用',
      needs: '平台提供，还没安装',
      installing: '正在安装…',
      disabled: '平台已停用这项内容，暂时无法使用',
      incompat: `需要客户端 ${d.needClient} 或更高版本`,
      user_off: '你之前停用了它，启用后才能使用',
      unknown: '无法识别这项依赖',
    }[st];
    const status = {
      ready: pill('可用', 'success'), needs: pill('需安装', 'attention'), installing: pill('安装中', 'neutral'),
      disabled: pill('平台已停用', 'critical'), incompat: pill('版本不兼容', 'critical'), user_off: pill('已停用', 'attention'), unknown: pill('无法识别', 'critical'),
    }[st];
    const action = st === 'needs' ? btn('安装', { size: 'sm', role: 'primary', act: 'install', arg: key })
      : st === 'installing' ? btn('安装中…', { size: 'sm', loading: true, disabled: true })
      : st === 'user_off' ? btn('启用', { size: 'sm', act: 'enable-dep', arg: key }) : '';
    return `<li class="ap-dep"><span class="ap-dep__kind">${esc(d.kind)}</span>
      <span class="ap-dep__name"><strong>${esc(d.name)} <span class="ap-src"><b>${esc(srcTag)}</b></span></strong><small>${esc(sub)}</small></span>
      <span class="ap-dep__act">${status}${action}</span></li>`;
  }

  /* ---------- 时间 ---------- */
  const WD = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const pad = (n) => String(n).padStart(2, '0');
  const fmt = (d) => `${d.getMonth() + 1}月${d.getDate()}日 ${WD[d.getDay()]} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const lastDay = (y, m) => new Date(y, m + 1, 0).getDate();
  function nextRun(sc) {
    if (!sc) return null;
    if (sc.type === 'one_time') { const d = sc.at ? new Date(sc.at) : null; return d && d > NOW ? d : null; }
    const at = (d) => { d.setHours(sc.hour, sc.minute, 0, 0); return d; };
    if (sc.type === 'daily') { const d = at(new Date(NOW)); if (d <= NOW) d.setDate(d.getDate() + 1); return d; }
    if (sc.type === 'weekly') { const d = at(new Date(NOW)); let add = (sc.weekday - d.getDay() + 7) % 7; if (add === 0 && d <= NOW) add = 7; d.setDate(d.getDate() + add); return d; }
    if (sc.type === 'monthly') {
      for (let i = 0; i < 3; i += 1) {
        const y = NOW.getFullYear(), m = NOW.getMonth() + i;
        const d = at(new Date(y, m, Math.min(sc.day, lastDay(y, m))));
        if (d > NOW) return d;
      }
    }
    return null;
  }
  function scheduleText(sc) {
    if (!sc) return '';
    const hm = `${pad(sc.hour)}:${pad(sc.minute)}`;
    if (sc.type === 'one_time') { const d = sc.at ? new Date(sc.at) : null; return d ? `单次 · ${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}` : '单次 · 待选择时间'; }
    if (sc.type === 'daily') return `每天 ${hm}`;
    if (sc.type === 'weekly') return `每${WD[sc.weekday]} ${hm}`;
    return `每月 ${sc.day} 日 ${hm}`;
  }
  const fillText = (text, fills) => text.replace(/\{\{([^}]+)\}\}/g, (m, k) => (fills[k] && fills[k].trim() ? fills[k].trim() : `{{${k}}}`));
  const previewHtml = (text, fills) => esc(text).replace(/\{\{([^}]+)\}\}/g, (m, k) => {
    const v = fills[k] && fills[k].trim();
    return `<span class="ap-token${v ? ' is-filled' : ''}">${esc(v || k)}</span>`;
  });
  const missingFills = (tpl, fills) => tpl.fills.filter((f) => !(fills[f.key] || '').trim());
  const fillInputs = (t, m) => t.fills.map((f) => `<label>${esc(f.key)}${W.uiInput({ id: `ap-fill-${f.key}`, value: m.fills[f.key] || '', placeholder: f.hint, attrs: { 'data-fill': f.key, autocomplete: 'off', 'aria-label': f.key } })}</label>`).join('');

  /* ================= 空间中心 ================= */
  const platformBlocked = () => s.auth === 'out' || s.hub === 'error';
  function platformNotice(what) {
    if (s.auth === 'out') return `<div class="marketplace-reconcile-banner ap-banner" role="status"><span>登录后可以查看和使用平台${what}；内置${what}照常可用。</span>${btn('登录', { size: 'sm', act: 'login' })}</div>`;
    if (s.hub === 'error') return `<div class="ap-note-row">${note('warn', `暂时无法获取平台${what}`, `内置${what}和已创建的内容照常可用。`)}${btn('重试', { size: 'sm', act: 'retry' })}</div>`;
    return '';
  }
  function spaceCard(sp) {
    const origin = sp.origin ? `<p class="ws-space-roles">${esc(`平台模板 · ${sp.origin.name} v${sp.origin.ver}`)}</p>` : `<p class="ws-space-roles">${esc(sp.roles)}</p>`;
    return `<article class="ws-space-card ui-resource-card" data-act="open-space" data-arg="${esc(sp.id)}">
      <div class="ws-card-top"><div class="ws-space-name"><div class="ws-space-icon">${icon(sp.icon)}</div><div><h3>${esc(sp.name)}</h3><small>${esc(sp.updated)}</small></div></div></div>
      <p class="ws-desc">${esc(sp.desc)}</p>${origin}
      <div class="ws-recent"><div><small>最近</small><strong>${esc(sp.recent || '暂无最近任务')}</strong></div>
        ${btn('继续工作', { role: 'ghost', size: 'sm', iconEnd: 'chevron-right', cls: 'ws-card-action', act: 'open-space', arg: sp.id })}</div></article>`;
  }
  function sceneCard(sc) {
    return `<article class="ws-template-card ws-scene-card" data-act="toast" data-arg="内置场景沿用现有新建流程（本期不改）">
      <div class="ws-template-mark">${icon(sc.icon)}</div><h3>${esc(sc.name)}</h3><p>${esc(sc.desc)}</p>
      <div class="ws-template-bottom"><span>${sc.roles ? esc(sc.roles) + ' · ' : ''}场景</span>${btn('用此场景创建', { role: 'ghost', size: 'sm', iconEnd: 'chevron-right', cls: 'ws-card-action' })}</div></article>`;
  }
  function wsTplCard(t) {
    const n = t.roles.length + t.agents.length + t.skills.length;
    return `<article class="ws-template-card" data-act="ws-tpl" data-arg="${esc(t.id)}">
      <div class="ws-template-mark">${icon(t.icon)}</div><h3>${esc(t.name)}</h3><p>${esc(t.desc)}</p>
      <div class="ws-template-bottom"><span class="ap-src"><b>平台 · v${esc(t.ver)}</b>${esc(n)} 项能力</span>${btn('用此模板创建', { role: 'ghost', size: 'sm', iconEnd: 'chevron-right', cls: 'ws-card-action', act: 'ws-tpl', arg: t.id })}</div></article>`;
  }
  function vCenter() {
    const hubTpls = platformBlocked() ? [] : WS_TPL.filter((t) => s.tplStatus[t.id] !== 'disabled');
    return `<div class="ws-view">
      <div class="ws-center-header">${W.uiPageHeader({ title: '工作空间', actions: [{ label: '新建空间', icon: 'plus', attrs: { 'data-act': 'toast', 'data-arg': '空白新建沿用现有流程（本期不改）' } }] })}</div>
      <div class="ws-refresh-notice" aria-hidden="true"></div>
      <div class="ws-center">
        <section class="ws-section"><div class="ws-section-head"><div class="ws-section-title"><h2>我的空间 <span>· ${s.spaces.length}</span></h2></div></div>
          <div class="ws-space-grid ui-resource-grid">${s.spaces.map(spaceCard).join('')}</div></section>
        <section class="ws-section ws-template-section"><div class="ws-section-head"><div class="ws-section-title"><h2>从模板创建</h2></div></div>
          <div class="ws-create-group-label">场景</div>
          <div class="ws-template-grid ws-scene-grid ui-resource-grid">${BUILTIN_SCENES.map(sceneCard).join('')}</div>
          <div class="ws-create-group-label">平台模板</div>
          <p class="ap-group-note">由 CogSeed 官方发布。创建前会列出需要的能力，缺的可以就地安装。</p>
          ${platformNotice('模板')}
          ${hubTpls.length ? `<div class="ws-template-grid ui-resource-grid">${hubTpls.map(wsTplCard).join('')}</div>` : ''}
        </section>
      </div></div>`;
  }

  /* ================= 新建空间（平台模板）================= */
  function openWsCreate(tplId) {
    if (platformBlocked()) { toast(s.auth === 'out' ? '请先登录' : '暂时无法获取平台模板'); return; }
    const t = findWs(tplId);
    s.modal = { type: 'ws', tplId, name: t.name, fills: {}, folder: '' };
    renderModal();
  }
  function wsBlockers(m) {
    const t = findWs(m.tplId), out = [];
    if (!m.name.trim()) out.push('填写空间名称');
    const miss = missingFills(t, m.fills); if (miss.length) out.push(`填写待填项（还差 ${miss.length} 项）`);
    if (t.folder.required && !m.folder) out.push(`选择${t.folder.label}`);
    out.push(...depBlockers([...t.roles, ...t.agents, ...t.skills]));
    return out;
  }
  function wsModalHtml(m) {
    const t = findWs(m.tplId);
    const status = s.tplStatus[t.id];
    const blockers = wsBlockers(m);
    const folder = t.folder;
    return `<div class="ui-modal-overlay ws-scrim" data-act="close-modal">
      <section class="ui-modal ui-modal--lg ws-dialog" role="dialog" aria-modal="true" aria-label="新建空间" data-act="noop">
        <header class="ui-modal__header ws-dialog-head"><div><h2>新建空间</h2><span>${esc(t.name)}模板</span></div>
          ${W.uiIconButton({ label: '关闭', icon: 'x', attrs: { 'data-act': 'close-modal' } })}</header>
        <div class="ui-modal__body ws-dialog-body">
          <p class="ap-origin"><span class="ap-src"><b>平台 · v${esc(t.ver)}</b></span>空间会记下来源模板和版本；以后模板更新，不会改动这个空间。</p>
          ${status === 'updated' ? note('info', `平台已发布 v${s.newVer[t.id]}`, '这里按新版本创建；已创建的空间保持原样。') : ''}
          <div class="ws-form-grid">
            <label class="full"><span>空间名称 <em>必填</em></span>${W.uiInput({ id: 'ap-ws-name', value: m.name, attrs: { 'data-field': 'name', maxlength: '60', autocomplete: 'off' } })}</label>
            <label class="full"><span>${esc(folder.label)}${folder.required ? ' <em>必填</em>' : ''}</span>
              <div class="ws-import-picker" data-act="pick-folder" role="button" tabindex="0">
                <span class="ws-import-icon">${icon('folder')}</span>
                <span class="ws-import-name${m.folder ? '' : ' is-empty'}">${esc(m.folder || (folder.required ? '未选择——这个模板需要读取你本地的文件' : '未选择——空间创建后为空'))}</span>
                <span class="ws-import-pick">${m.folder ? '更换' : '选择文件夹'}</span></div></label>
          </div>
          ${t.fills.length ? `<h3 class="ap-section-title">待填项<small>模板不含个人信息，这些由你在本机填写</small></h3>
            <div class="ap-fill-grid">${fillInputs(t, m)}</div>` : ''}
          <h3 class="ap-section-title">默认目标 / 指令<small>创建后可在空间设置里修改</small></h3>
          <p class="ap-preview" id="ap-ws-preview">${previewHtml(t.instruction, m.fills)}</p>
          <h3 class="ap-section-title">需要的能力<small>${esc([...t.roles, ...t.agents, ...t.skills].length)} 项 · 全部可用后才能创建</small></h3>
          <ul class="ap-deps">${[...t.roles, ...t.agents, ...t.skills].map(depRow).join('')}</ul>
          <p class="ap-fine">角色会带上它预设的 Agent 和 Skill，重复的只算一次。空间里有某个 Skill，不代表空间里的每个 Agent 都能用它——各 Agent 仍按自己的技能范围工作。</p>
        </div>
        <footer class="ui-modal__footer ws-dialog-foot" id="ap-ws-foot">${wsFootHtml(m, blockers)}</footer>
      </section></div>`;
  }
  function wsFootHtml(m, blockers) {
    const b = blockers || wsBlockers(m);
    return `<small class="ap-foot-hint${b.length ? ' is-block' : ''}">${esc(b.length ? `还需要：${b.join('、')}` : '创建后将自动进入空间的第一个新任务。')}</small>
      <div>${btn('取消', { act: 'close-modal' })}${btn(s.busyCreate ? '创建中…' : '创建空间', { role: 'primary', disabled: b.length > 0 || s.busyCreate, loading: s.busyCreate, act: 'ws-confirm' })}</div>`;
  }
  function confirmWs() {
    const m = s.modal; const t = findWs(m.tplId);
    if (wsBlockers(m).length || s.busyCreate) return;
    s.busyCreate = true; renderModal();
    setTimeout(() => {
      s.busyCreate = false;
      const sp = { id: 'sp-' + t.id, name: m.name.trim(), icon: t.icon, updated: '刚刚', desc: t.goal, roles: '', recent: '', origin: { tplId: t.id, name: t.name, ver: s.tplStatus[t.id] === 'updated' ? s.newVer[t.id] : t.ver }, fills: { ...m.fills }, folder: m.folder };
      s.spaces = [sp, ...s.spaces.filter((x) => x.id !== sp.id)];
      s.modal = null; renderModal();
      s.page = 'space'; s.spaceId = sp.id; render();
      toast('已创建空间（重复点击或重试不会重复创建）');
    }, 700);
  }

  /* ================= 空间详情（只看来源相关）================= */
  function vSpace() {
    const sp = s.spaces.find((x) => x.id === s.spaceId);
    if (!sp) return vCenter();
    const t = sp.origin && findWs(sp.origin.tplId);
    const st = sp.origin && s.tplStatus[sp.origin.tplId];
    let originNote = '';
    if (sp.origin) {
      if (s.hub === 'error' || s.auth === 'out') originNote = note('info', `来自平台模板「${sp.origin.name}」v${sp.origin.ver}`, '暂时无法确认这个模板在平台上的最新状态；空间照常可用。');
      else if (st === 'disabled') originNote = note('warn', `来源模板「${sp.origin.name}」已在平台停用`, '这个空间的配置不受影响，可以继续使用；只是不能再用这个模板创建新空间。');
      else if (st === 'updated') originNote = `<div class="ap-note-row">${note('info', `来源模板已更新到 v${s.newVer[sp.origin.tplId]}`, `这个空间按 v${sp.origin.ver} 创建，不会自动更新。需要新版本时可以另建一个空间。`)}${btn('查看新版本', { size: 'sm', act: 'ws-tpl', arg: sp.origin.tplId })}</div>`;
      else originNote = note('info', `来自平台模板「${sp.origin.name}」v${sp.origin.ver}`, '模板以后更新，不会改动这个空间。');
    }
    const caps = t ? [...t.roles, ...t.agents, ...t.skills].map((k) => DEPS[k].name).join('、') : sp.roles;
    return `<div class="ws-view ws-space-page"><div class="ws-space-main">
      <div class="ws-refresh-notice" aria-hidden="true"></div>
      <header class="ws-space-head"><div class="ws-space-head-row">
        <div class="ws-space-titlebar">${W.uiIconButton({ label: '返回空间中心', icon: 'chevron-left', className: 'ws-back', attrs: { 'data-act': 'page', 'data-arg': 'ws' } })}<h1>${esc(sp.name)}</h1></div>
        <div class="ws-space-head-actions">${btn('空间设置', { size: 'sm', act: 'toast', arg: '空间设置沿用现有页面；来源信息也显示在那里' })}${btn('新建任务', { role: 'primary', size: 'sm', icon: 'plus', act: 'toast', arg: '进入空间的第一个新任务（沿用现有流程）' })}</div></div>
        <nav class="ws-space-tabs" role="tablist"><button type="button" class="active" role="tab" aria-selected="true">任务<span>0</span></button><button type="button" role="tab" aria-selected="false">产物<span>0</span></button><button type="button" role="tab" aria-selected="false">资产<span>0</span></button></nav>
      </header>
      <div class="ap-space-body">
        <div class="ap-space-origin">${originNote}</div>
        ${sp.origin ? `<p class="ap-fine">能力：${esc(caps)}${sp.folder ? ` · 本地文件夹：${esc(sp.folder)}` : ''}</p>` : ''}
        ${W.uiEmptyState({ kind: 'actionable', title: '还没有任务', hint: '从这里开始第一个任务，空间的目标和指令会自动带上。', action: { label: '新建任务', attrs: { 'data-act': 'toast', 'data-arg': '进入新任务（沿用现有流程）' } } })}
      </div></div></div>`;
  }

  /* ================= 自动化 ================= */
  function taskRow(task) {
    const nr = task.enabled ? nextRun(task.schedule) : null;
    const desc = `${scheduleText(task.schedule)} · ${task.enabled ? (nr ? `下次 ${fmt(nr)}` : '没有下次执行时间') : '未启用'}${task.origin ? ' · 本机' : ''}`;
    const row = W.uiResourceCard({ layout: 'compact-row', title: task.title, description: desc, className: 'auto-row', menu: { label: '更多操作', attrs: { 'data-act': 'toast', 'data-arg': '立即运行 / 编辑 / 启用停用 / 删除：沿用现有菜单' } } });
    let sub = '';
    if (task.origin) {
      const st = s.tplStatus[task.origin.tplId];
      const src = `来自平台模板「${task.origin.name}」v${task.origin.ver}`;
      if (task.skip) {
        sub = `<div class="ap-task-note is-warn"><span>${esc(`${task.skip.at} 未执行：${task.skip.reason}。处理后下次按时执行，任务保持启用。`)}</span>${btn(task.skip.fixLabel, { size: 'sm', act: 'fix-skip', arg: task.id })}</div>`;
      } else if (!task.enabled) {
        sub = `<div class="ap-task-note"><span>${esc(src)} · 已获取，还没启用，不会执行</span>${btn('确认并启用', { size: 'sm', act: 'task-edit', arg: task.id })}</div>`;
      } else if (s.hub === 'error' || s.auth === 'out') {
        sub = `<div class="ap-task-note"><span>${esc(src)} · 暂时无法确认模板的最新状态，任务照常执行</span></div>`;
      } else if (st === 'disabled') {
        sub = `<div class="ap-task-note is-warn"><span>${esc(`来源模板「${task.origin.name}」已在平台停用；任务配置不受影响，照常执行`)}</span></div>`;
      } else if (st === 'updated') {
        sub = `<div class="ap-task-note"><span>${esc(`${src} · 平台已发布 v${s.newVer[task.origin.tplId]}，这个任务不会自动更新`)}</span>${btn('查看新版本', { size: 'sm', act: 'task-tpl', arg: task.origin.tplId })}</div>`;
      } else {
        sub = `<div class="ap-task-note"><span>${esc(src)}</span></div>`;
      }
    }
    return `<div class="ap-task">${row}${sub}</div>`;
  }
  function builtinTaskCard(t) {
    const meta = t.schedule ? `<span class="auto-tpl-card-meta">${esc(scheduleText(t.schedule))}</span>` : '';
    return `<button type="button" class="auto-tpl-card ui-resource-card${t.id === 'blank' ? ' is-blank' : ''}" data-act="toast" data-arg="内置模板沿用现有创建表单（本期不改）">
      <span class="auto-tpl-card-ico">${W.uiIconHtml(t.icon, 'auto-tpl-ico')}</span>
      <span class="auto-tpl-card-body"><span class="auto-tpl-card-name">${esc(t.name)}</span><span class="auto-tpl-card-desc">${esc(t.desc)}</span>${meta}</span></button>`;
  }
  function hubTaskCard(t) {
    return `<button type="button" class="auto-tpl-card ui-resource-card" data-act="task-tpl" data-arg="${esc(t.id)}">
      <span class="auto-tpl-card-ico">${W.uiIconHtml(t.icon, 'auto-tpl-ico')}</span>
      <span class="auto-tpl-card-body"><span class="auto-tpl-card-name">${esc(t.name)}</span><span class="auto-tpl-card-desc">${esc(t.desc)}</span>
        <span class="auto-tpl-card-meta ap-src"><b>平台 · v${esc(t.ver)}</b>建议 ${esc(scheduleText(t.schedule))}</span></span></button>`;
  }
  function vAuto() {
    const hubTpls = platformBlocked() ? [] : TASK_TPL.filter((t) => s.tplStatus[t.id] !== 'disabled');
    return `<section class="panel ui-resource-page active" id="panel-auto"><div class="auto-view">
      <div id="auto-page-header">${W.uiPageHeader({ title: '自动化', meta: s.tasks.length ? `${s.tasks.length} 个任务` : '', actions: [{ label: '新建任务', icon: 'plus', attrs: { 'data-act': 'toast', 'data-arg': '空白新建沿用现有表单' } }] })}</div>
      <div class="auto-scroll">
        <div class="auto-intro">按计划自动执行任务，让 AI 替你处理重复工作</div>
        <div class="auto-list" id="auto-list">${s.tasks.map(taskRow).join('')}</div>
        <div class="auto-templates is-compact" id="auto-templates">
          <div class="auto-tpl-subhead">从模板快速添加 · 内置</div>
          <div class="auto-tpl-grid ui-resource-grid">${BUILTIN_TASKS.map(builtinTaskCard).join('')}</div>
          <div class="auto-tpl-subhead">从模板快速添加 · 平台</div>
          <p class="ap-group-note">由 CogSeed 官方发布。获取后不会自动执行，确认依赖、项目和执行时间后再启用。</p>
          ${platformNotice('任务模板')}
          ${hubTpls.length ? `<div class="auto-tpl-grid ui-resource-grid">${hubTpls.map(hubTaskCard).join('')}</div>` : ''}
        </div>
      </div></div></section>`;
  }

  /* ================= 任务模板确认 ================= */
  function openTaskTpl(tplId, taskId) {
    if (!taskId && platformBlocked()) { toast(s.auth === 'out' ? '请先登录' : '暂时无法获取平台模板'); return; }
    const t = findTt(tplId);
    const existing = taskId ? s.tasks.find((x) => x.id === taskId) : null;
    const sc = existing ? { ...existing.schedule } : { ...t.schedule };
    let pastAt = null;
    if (!existing && sc.type === 'one_time') { pastAt = sc.at; sc.at = ''; }
    s.modal = { type: 'task', tplId, taskId: taskId || null, fills: existing ? { ...existing.fills } : {}, schedule: sc, pastAt, project: existing ? existing.project : '', conn: existing ? { ...existing.conn } : {}, date: '', time: '10:00' };
    // 已有连接实例时默认选第一个；没有则留空
    t.connectors.forEach((ct) => { if (!s.modal.conn[ct] && s.conns[ct].length) s.modal.conn[ct] = s.conns[ct][0].id; });
    renderModal();
  }
  function taskBlockers(m) {
    const t = findTt(m.tplId), out = [];
    const miss = missingFills(t, m.fills); if (miss.length) out.push(`填写待填项（还差 ${miss.length} 项）`);
    out.push(...depBlockers([t.agent, ...t.skills]));
    const unbound = t.connectors.filter((ct) => !m.conn[ct]); if (unbound.length) out.push(`连接${unbound.map((c) => CONN_TYPES[c]).join('、')}`);
    if (!nextRun(m.schedule)) out.push(m.schedule.type === 'one_time' ? '选择一个还没过去的执行时间' : '设置执行时间');
    return out;
  }
  function scheduleFields(m) {
    const sc = m.schedule;
    const freq = W.uiSelect({ id: 'ap-freq', native: true, ariaLabel: '频率', value: sc.type, options: [{ value: 'one_time', label: '单次' }, { value: 'daily', label: '每天' }, { value: 'weekly', label: '每周' }, { value: 'monthly', label: '每月' }], attrs: { 'data-sched': 'type' } });
    const hm = sc.type === 'one_time' ? '' : `<label class="ap-field"><span>时间</span><input class="form-input ui-control ui-input" type="time" value="${pad(sc.hour)}:${pad(sc.minute)}" data-sched="hm" /></label>`;
    let extra = '';
    if (sc.type === 'weekly') extra = `<label class="ap-field"><span>星期</span>${W.uiSelect({ id: 'ap-wd', native: true, ariaLabel: '星期', value: String(sc.weekday), options: [1, 2, 3, 4, 5, 6, 0].map((d) => ({ value: String(d), label: WD[d] })), attrs: { 'data-sched': 'weekday' } })}</label>`;
    if (sc.type === 'monthly') extra = `<label class="ap-field"><span>日期</span>${W.uiSelect({ id: 'ap-md', native: true, ariaLabel: '日期', value: String(sc.day), options: Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: `${i + 1} 日` })), attrs: { 'data-sched': 'day' } })}${sc.day > 28 ? '<small>没有这一天的月份，在当月最后一天执行</small>' : ''}</label>`;
    if (sc.type === 'one_time') {
      const d = sc.at ? new Date(sc.at) : null;
      const past = d && d <= NOW;
      extra = `<label class="ap-field"><span>日期</span><input class="form-input ui-control ui-input" type="date" min="2026-10-23" value="${d ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` : ''}" data-sched="date" /></label>
        <label class="ap-field"><span>时间</span><input class="form-input ui-control ui-input" type="time" value="${d ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : (m.time || '10:00')}" data-sched="time" /></label>`;
      if (m.pastAt && !sc.at) { const p = new Date(m.pastAt); extra += `<p class="ap-error full">${esc(`模板里的时间（${p.getMonth() + 1}月${p.getDate()}日 ${pad(p.getHours())}:${pad(p.getMinutes())}）已经过去，请重新选择。`)}</p>`; }
      if (past) extra += '<p class="ap-error full">这个时间已经过去，请选一个之后的时间。</p>';
    }
    return `<label class="ap-field"><span>频率</span>${freq}<small>模板建议：${esc(scheduleText(findTt(m.tplId).schedule))}</small></label>${extra}${hm}`;
  }
  function connRows(t, m) {
    return t.connectors.map((ct) => {
      const list = s.conns[ct];
      const control = list.length
        ? W.uiSelect({ id: `ap-conn-${ct}`, native: true, ariaLabel: CONN_TYPES[ct], value: m.conn[ct] || '', options: list.map((c) => ({ value: c.id, label: `${c.name}（已连接）` })), attrs: { 'data-conn': ct } })
        : `<span class="ap-inline">${pill('未连接', 'attention')}${btn(s.busy === 'conn:' + ct ? '连接中…' : `连接${CONN_TYPES[ct]}`, { size: 'sm', role: 'primary', act: 'connect', arg: ct, loading: s.busy === 'conn:' + ct, disabled: s.busy === 'conn:' + ct })}</span>`;
      return `<li class="ap-dep"><span class="ap-dep__kind">连接器</span><span class="ap-dep__name"><strong>${esc(CONN_TYPES[ct])}</strong><small>${list.length ? '选择用哪个账号；授权只保存在本机' : '模板只说明需要哪类连接器，账号由你在本机连接和授权'}</small></span><span class="ap-dep__act">${control}</span></li>`;
    }).join('');
  }
  function taskModalHtml(m) {
    const t = findTt(m.tplId);
    const nr = nextRun(m.schedule);
    const projects = [{ value: '', label: '不关联项目' }, ...s.spaces.map((sp) => ({ value: sp.id, label: sp.name }))];
    return `<div class="ui-modal-overlay ws-scrim" data-act="close-modal">
      <section class="ui-modal ui-modal--lg auto-task-dialog" role="dialog" aria-modal="true" aria-label="确认任务模板" data-act="noop">
        <header class="ui-modal__header ws-dialog-head"><div><h2>${m.taskId ? '确认并启用' : '使用任务模板'}</h2><span>${esc(t.name)}</span></div>
          ${W.uiIconButton({ label: '关闭', icon: 'x', attrs: { 'data-act': 'close-modal' } })}</header>
        <div class="ui-modal__body ws-dialog-body">
          <p class="ap-origin"><span class="ap-src"><b>平台 · v${esc(t.ver)}</b></span>获取模板不会执行任务。任务会记下来源模板和版本；模板以后更新，不会改动这个任务。</p>
          ${t.fills.length ? `<h3 class="ap-section-title">待填项<small>模板不含个人信息，这些由你在本机填写</small></h3>
            <div class="ap-fill-grid">${fillInputs(t, m)}</div>` : ''}
          <h3 class="ap-section-title">任务内容<small>保存后可在编辑里修改</small></h3>
          <p class="ap-preview" id="ap-task-preview">${previewHtml(t.content, m.fills)}</p>
          <h3 class="ap-section-title">执行需要<small>启用和每次执行前都会检查</small></h3>
          <ul class="ap-deps">${depRow(t.agent).replace('<span class="ap-dep__kind">Agent</span>', '<span class="ap-dep__kind">执行者</span>')}${t.skills.map(depRow).join('')}${connRows(t, m)}</ul>
          <h3 class="ap-section-title">执行计划</h3>
          <div class="ap-form-grid">
            ${scheduleFields(m)}
            <label class="ap-field"><span>作用项目</span>${W.uiSelect({ id: 'ap-proj', native: true, ariaLabel: '作用项目', value: m.project, options: projects, attrs: { 'data-proj': '1' } })}</label>
            <div class="ap-field"><span>执行设备</span><div class="ap-next-run"><span>本机（MacBook Pro）</span></div><small>只在这台设备上按时执行；应用关闭或休眠时错过的不会补执行</small></div>
            <div class="ap-next-run full" id="ap-next"><span>下次执行</span><strong>${esc(nr ? fmt(nr) : '—')}</strong></div>
          </div>
        </div>
        <footer class="ui-modal__footer ws-dialog-foot" id="ap-task-foot">${taskFootHtml(m)}</footer>
      </section></div>`;
  }
  function taskFootHtml(m) {
    const b = taskBlockers(m);
    return `<small class="ap-foot-hint${b.length ? ' is-block' : ''}">${esc(b.length ? `启用前还需要：${b.join('、')}` : '启用后按计划在本机执行。')}</small>
      <div>${btn('取消', { act: 'close-modal' })}${btn('保存，暂不启用', { act: 'task-save', arg: '0' })}${btn('启用', { role: 'primary', disabled: b.length > 0, act: 'task-save', arg: '1' })}</div>`;
  }
  function saveTask(enable) {
    const m = s.modal; const t = findTt(m.tplId);
    if (enable && taskBlockers(m).length) return;
    const title = t.fills.length && m.fills[t.fills[0].key] ? `${t.name} · ${m.fills[t.fills[0].key].trim()}` : t.name;
    const rec = { id: m.taskId || 't-' + t.id, title, schedule: { ...m.schedule }, enabled: !!enable, origin: { tplId: t.id, name: t.name, ver: s.tplStatus[t.id] === 'updated' ? s.newVer[t.id] : t.ver }, fills: { ...m.fills }, project: m.project, conn: { ...m.conn }, content: fillText(t.content, m.fills) };
    s.tasks = [rec, ...s.tasks.filter((x) => x.id !== rec.id)];
    s.modal = null; renderModal(); s.page = 'auto'; render();
    const nr = nextRun(rec.schedule);
    toast(enable ? `已启用，下次执行：${nr ? fmt(nr) : '—'}` : '已保存，未启用；不会执行，之后可在列表里确认启用');
  }

  /* ================= 外壳 ================= */
  function renderModal() {
    const root = $('#modal-root');
    if (!s.modal) { root.innerHTML = ''; return; }
    root.innerHTML = s.modal.type === 'ws' ? wsModalHtml(s.modal) : taskModalHtml(s.modal);
    if (W.hydrateUiIcons) W.hydrateUiIcons(root);
  }
  /** 输入时只刷新预览和底栏，避免重建输入框丢焦点。 */
  function refreshModalLive() {
    const m = s.modal; if (!m) return;
    if (m.type === 'ws') {
      const t = findWs(m.tplId);
      $('#ap-ws-preview').innerHTML = previewHtml(t.instruction, m.fills);
      $('#ap-ws-foot').innerHTML = wsFootHtml(m);
    } else {
      const t = findTt(m.tplId);
      $('#ap-task-preview').innerHTML = previewHtml(t.content, m.fills);
      $('#ap-task-foot').innerHTML = taskFootHtml(m);
    }
  }
  function paintSidebar() {
    const list = $('#conversation-list');
    if (list && !list.innerHTML) list.innerHTML = [['三季度指标复盘', '2天'], ['第二章修改', '5天'], ['每日工作收尾', '1天']].map((c) => `<div class="conv-item"><div class="conv-item-row"><div class="conv-item-title">${esc(c[0])}</div><span class="conv-item-time">${esc(c[1])}</span></div></div>`).join('');
    $('#nav-ws').classList.toggle('active', s.page !== 'auto');
    $('#nav-auto').classList.toggle('active', s.page === 'auto');
    const root = $('#hub-account-chip-root'); if (!root || !W.uiUserMenuTrigger) return;
    const out = s.auth === 'out';
    root.innerHTML = W.uiUserMenuTrigger({ id: 'hub-account-chip', open: false, name: out ? '未登录' : '雨萱', description: out ? '登录后使用平台内容' : '个人工作空间', avatar: out ? { text: '?' } : { text: '雨', variant: 'gradient' }, ariaLabel: '用户菜单' });
    if (W.hydrateUiIcons) W.hydrateUiIcons(root);
  }
  function render() {
    const main = $('#main-content');
    main.innerHTML = s.page === 'auto' ? vAuto()
      : `<section class="panel ui-resource-page active" id="panel-workspace"><div class="app-top-drag-strip" aria-hidden="true"></div>${s.page === 'space' ? vSpace() : vCenter()}</section>`;
    if (W.hydrateUiIcons) W.hydrateUiIcons(main);
    paintSidebar();
    try { parent.postMessage({ type: 'state', key: s.key }, '*'); } catch (e) { /* 独立打开时忽略 */ }
  }

  function seedBidSpace(extra) {
    const t = findWs('hw-bid');
    s.spaces.unshift({ id: 'sp-hw-bid', name: '城市更新项目投标', icon: t.icon, updated: '3 天前', desc: t.goal, roles: '', recent: '资格要求清单', origin: { tplId: t.id, name: t.name, ver: t.ver }, folder: t.folder.demo, ...(extra || {}) });
  }
  function seedWeeklyTask(extra) {
    s.tasks.unshift({ id: 't-ht-weekly', title: '项目周报汇总 · 城市更新项目', schedule: { type: 'weekly', weekday: 5, hour: 17, minute: 0 }, enabled: true, origin: { tplId: 'ht-weekly', name: '项目周报汇总', ver: '1.1.0' }, fills: { 项目名称: '城市更新项目', 周报文档名: '城市更新周报' }, project: 'sp-hw-bid', conn: { 'feishu-doc': 'feishu-work' }, ...(extra || {}) });
  }
  function go(key) {
    reset();
    s.key = TOUR.some((t) => t.key === key) ? key : 'ws';
    switch (s.key) {
      case 'ws-create': openWsCreate('hw-bid'); break;
      case 'ws-course': openWsCreate('hw-course'); break;
      case 'ws-deps': openWsCreate('hw-launch'); break;
      case 'ws-created': seedBidSpace(); s.page = 'space'; s.spaceId = 'sp-hw-bid'; break;
      case 'auto': s.page = 'auto'; break;
      case 'task-confirm': s.page = 'auto'; openTaskTpl('ht-weekly'); break;
      case 'task-install': s.page = 'auto'; openTaskTpl('ht-month'); break;
      case 'task-connector': s.page = 'auto'; openTaskTpl('ht-meeting'); break;
      case 'task-past': s.page = 'auto'; openTaskTpl('ht-quarter'); break;
      case 'task-list':
        s.page = 'auto'; seedBidSpace(); seedWeeklyTask();
        s.tasks.unshift({ id: 't-ht-competitor', title: '竞品动态早报 · A 产品、B 产品', schedule: { type: 'daily', hour: 9, minute: 0 }, enabled: false, origin: { tplId: 'ht-competitor', name: '竞品动态早报', ver: '1.0.0' }, fills: { 关注的竞品: 'A 产品、B 产品' }, project: '', conn: {} });
        break;
      case 'task-skipped':
        s.page = 'auto'; seedBidSpace(); s.userOff.add('skill:weekly');
        seedWeeklyTask({ skip: { at: '10月16日 周五 17:00', reason: '需要的技能「周报生成」已被你停用', fixLabel: '去启用', dep: 'skill:weekly' } });
        break;
      case 'source-disabled':
        seedBidSpace(); seedWeeklyTask(); s.tplStatus['hw-bid'] = 'disabled'; s.tplStatus['ht-weekly'] = 'disabled'; s.page = 'space'; s.spaceId = 'sp-hw-bid';
        break;
      case 'source-updated':
        seedBidSpace(); seedWeeklyTask(); s.tplStatus['hw-bid'] = 'updated'; s.newVer['hw-bid'] = '1.3.0'; s.tplStatus['ht-weekly'] = 'updated'; s.newVer['ht-weekly'] = '1.2.0'; s.page = 'space'; s.spaceId = 'sp-hw-bid';
        break;
      case 'logged-out': s.auth = 'out'; seedBidSpace(); break;
      case 'offline': s.hub = 'error'; seedBidSpace(); seedWeeklyTask(); break;
      default: break;
    }
    try { history.replaceState(null, '', '?v=' + encodeURIComponent(s.key)); } catch (e) { /* 忽略 */ }
    render(); renderModal();
  }

  /* ---------- 事件 ---------- */
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]'); if (!el) return;
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') return;
    const act = el.getAttribute('data-act'); const arg = el.getAttribute('data-arg');
    if (act === 'noop') { if (e.target === el) return; return; }
    switch (act) {
      case 'page': s.page = arg; s.modal = null; renderModal(); render(); break;
      case 'open-space': s.page = 'space'; s.spaceId = arg; render(); break;
      case 'ws-tpl': openWsCreate(arg); break;
      case 'task-tpl': openTaskTpl(arg); break;
      case 'task-edit': { const tk = s.tasks.find((x) => x.id === arg); if (tk) openTaskTpl(tk.origin.tplId, tk.id); break; }
      case 'close-modal': if (e.target.closest('[data-act="noop"]') && !e.target.closest('button[data-act="close-modal"]')) break; s.modal = null; renderModal(); break;
      case 'pick-folder': s.modal.folder = findWs(s.modal.tplId).folder.demo; renderModal(); toast('示意：真实客户端弹出系统文件夹选择'); break;
      case 'install':
        if (s.auth === 'out') { toast('请先登录'); break; }
        s.busy = arg; renderModal();
        setTimeout(() => { s.installed.add(arg); s.busy = null; renderModal(); toast(`已安装「${DEPS[arg].name}」`); }, 900);
        break;
      case 'enable-dep': s.userOff.delete(arg); renderModal(); toast(`已启用「${DEPS[arg].name}」`); break;
      case 'connect':
        s.busy = 'conn:' + arg; renderModal();
        setTimeout(() => { s.conns[arg] = [{ id: arg + '-1', name: `${CONN_TYPES[arg]} · 个人账号` }]; if (s.modal) s.modal.conn[arg] = arg + '-1'; s.busy = null; renderModal(); toast(`已连接${CONN_TYPES[arg]}（示意：真实客户端走现有连接器授权流程）`); }, 900);
        break;
      case 'ws-confirm': confirmWs(); break;
      case 'task-save': saveTask(arg === '1'); break;
      case 'fix-skip': { const tk = s.tasks.find((x) => x.id === arg); if (tk && tk.skip) { s.userOff.delete(tk.skip.dep); delete tk.skip; render(); toast('已启用「周报生成」；下次按时执行'); } break; }
      case 'login': s.auth = 'in'; render(); toast('已登录（示意：真实客户端走现有登录流程）'); break;
      case 'retry': s.hub = 'ready'; render(); break;
      case 'toast': toast(arg); break;
      default: break;
    }
  });
  document.addEventListener('input', (e) => {
    const el = e.target; const m = s.modal; if (!m || !el) return;
    if (el.hasAttribute('data-fill')) { m.fills[el.getAttribute('data-fill')] = el.value; refreshModalLive(); return; }
    if (el.getAttribute('data-field') === 'name') { m.name = el.value; refreshModalLive(); }
  });
  document.addEventListener('change', (e) => {
    const el = e.target; const m = s.modal; if (!m || !el) return;
    const k = el.getAttribute('data-sched');
    if (k) {
      const sc = m.schedule;
      if (k === 'type') {
        const keepHm = sc.type === 'one_time' ? { hour: 10, minute: 0 } : { hour: sc.hour, minute: sc.minute };
        m.schedule = el.value === 'one_time' ? { type: 'one_time', at: '' } : el.value === 'weekly' ? { type: 'weekly', weekday: 5, ...keepHm } : el.value === 'monthly' ? { type: 'monthly', day: 31, ...keepHm } : { type: 'daily', ...keepHm };
      } else if (k === 'hm') { const [h, mi] = el.value.split(':').map(Number); sc.hour = h; sc.minute = mi; }
      else if (k === 'weekday') sc.weekday = Number(el.value);
      else if (k === 'day') sc.day = Number(el.value);
      else if (k === 'date' || k === 'time') {
        if (k === 'time') m.time = el.value;
        const dateEl = document.querySelector('[data-sched="date"]'); const timeEl = document.querySelector('[data-sched="time"]');
        sc.at = dateEl && dateEl.value ? `${dateEl.value}T${(timeEl && timeEl.value) || '10:00'}` : '';
      }
      renderModal(); return;
    }
    if (el.hasAttribute('data-conn')) { m.conn[el.getAttribute('data-conn')] = el.value; refreshModalLive(); return; }
    if (el.hasAttribute('data-proj')) { m.project = el.value; }
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && s.modal) { s.modal = null; renderModal(); } });

  const announce = () => { try { parent.postMessage({ type: 'ready', tour: TOUR.map((t) => ({ key: t.key, label: t.label, group: t.group || 'other' })) }, '*'); parent.postMessage({ type: 'state', key: s.key }, '*'); } catch (e) { /* 独立打开时忽略 */ } };
  window.addEventListener('message', (e) => { const d = e.data || {}; if (d.type === 'go') go(d.key); else if (d.type === 'hello') announce(); });
  window.addEventListener('DOMContentLoaded', () => {
    if (W.hydrateUiIcons) W.hydrateUiIcons(document);
    const q = new URLSearchParams(location.search).get('v');
    go(q || 'ws');
    announce();
  });
  W.__s5 = { state: s, go, nextRun };
})();
