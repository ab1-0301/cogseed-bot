/* 评审引导：只在原型里有，不属于产品界面。
   - 左下角「评审引导」：选一个场景 →「带我去」把原型摆到起点，并高亮下一步要点的位置；
     按提示点下去就会自动进入下一步，不需要来回找。
   - 「标出本期新增」：给本期新做的界面加虚线框和说明，其余都是 develop 现有界面。 */
(function () {
  'use strict';
  const W = window;
  const $ = (sel) => document.querySelector(sel);
  const api = () => W.__s5;
  const st = () => api().state;

  // 每个场景：setup 把原型摆到起点；steps 依次高亮。
  // 一步结束的条件：until() 为真；没有 until 时，点中高亮元素即结束；note 步骤点「下一步」结束。
  const toWs = (spaceId) => () => { const a = api(); a.reset(); const s = a.state; s.module = 'workspace'; if (spaceId) { s.wsView = 'space'; s.spaceId = spaceId; s.spaceTab = 'tasks'; } a.render(); a.renderModal(); };
  const toAuto = () => { const a = api(); a.reset(); a.state.module = 'auto'; a.render(); a.renderModal(); };
  const inChat = () => st().module === 'chat';
  const popup = (type, stage) => () => !!st().popup && st().popup.type === type && (!stage || st().popup.stage === stage);
  const noModal = () => !st().modal && !st().popup;

  const GROUPS = [
    { title: '空间模板', items: [
      { id: 'ws-bid', title: '用平台模板新建空间', sub: '要选项目目录，指令里有留空的地方',
        setup: toWs(),
        steps: [
          { sel: '[data-act="new-space"][data-arg="hub:hw-bid"]', tip: '平台下发的空间模板和内置场景在同一组，不打标签。点「投标材料准备」。' },
          { sel: '#ap-ws-dir', tip: '新建空间弹窗保留了现有全部功能区，模板内容直接填进去。这个模板要求本地项目目录，点这里选。' },
          { sel: '[data-act="trust-go"]', tip: '沿用现有的目录信任确认。' },
          { sel: '#ap-ws-remain', note: true, tip: '模板里留空的【…】直接在指令里改。指令下面这行列出还有哪几处，点名字光标会跳过去并选中。没改完也能创建，AI 会在对话里再问。' },
          { sel: '[data-act="ws-submit"]', until: () => inChat() || popup('install')(), tip: '点「创建空间」。空间名称、项目目录没填时会弹一条提示并把光标移过去（和现有表单一致，不加红框）。' },
          { sel: '[data-act="install-go"]', until: inChat, tip: '模板要用的「表格整理」本机还没有：不用先去别处装，点「安装并创建空间」一步完成。' },
          { sel: '.ap-chat', note: true, tip: '创建成功后直接进入这个空间的第一个新任务。' },
        ] },
      { id: 'ws-course', title: '模板要的能力本机还没有', sub: '一步安装并创建；第一次安装会模拟失败',
        setup: toWs(),
        steps: [
          { sel: '[data-act="new-space"][data-arg="hub:hw-course"]', tip: '点「课程论文写作」。' },
          { sel: '#ap-ws-remain', note: true, tip: '指令里留空的「课程名称」可以现在改，也可以先不管。能力配置里虚线的条目是本机还没有的。' },
          { sel: '[data-act="ws-submit"]', until: popup('install'), tip: '点「创建」。不用先去别处安装：会弹出要安装的清单。' },
          { sel: '[data-act="install-go"]', until: popup('install', 'failed'), tip: '点「安装并创建」，装好后直接创建空间。' },
          { sel: '[data-act="install-go"]', until: inChat, tip: '这里故意模拟一次网络中断：已装好的保留，重试只补装缺的，空间还没创建。点「重试」。' },
          { sel: '.ap-chat', note: true, tip: '装好后自动创建空间并进入第一个新任务。' },
        ] },
      { id: 'ws-launch', title: '模板里有暂时不能用的能力', sub: '平台已停用 / 需要更新客户端',
        setup: toWs(),
        steps: [
          { sel: '[data-act="new-space"][data-arg="hub:hw-launch"]', tip: '点「产品发布筹备」。' },
          { sel: '[data-act="ws-submit"]', until: popup('unavailable'), tip: '直接点「创建」。' },
          { sel: '[data-act="unavail-go"]', until: inChat, tip: '说明哪几项不能用、为什么；可以不带它们先创建，之后在空间设置里再加。' },
        ] },
      { id: 'ws-origin', title: '已建空间：来源记录', sub: '模板和空间脱离，只记一笔来源',
        setup: toWs('sp-bid'),
        steps: [
          { sel: '[data-act="config"]', tip: '打开「空间设置」。' },
          { sel: '.ap-config-origin', note: true, tip: '只记录来自哪个模板，不提示版本、不推送更新；模板之后怎么变都不影响这个空间。' },
        ] },
      { id: 'ws-invalid', title: '已建空间：失效引用', sub: '平台停用了空间里用到的能力',
        setup: toWs('sp-ops'),
        steps: [
          { sel: '[data-act="config"]', tip: '打开「空间设置」。' },
          { sel: '[data-act="prune"]', tip: '失效的引用列在这里，可以一键清理。' },
        ] },
      { id: 'ws-content', title: '空间里的任务、产物、资产', sub: '现有功能，确认没有缺失',
        setup: toWs('sp-bid'),
        steps: [
          { sel: '[data-act="space-tab"][data-arg="artifacts"]', tip: '点「产物」：任务里生成的文件。' },
          { sel: '[data-act="space-tab"][data-arg="assets"]', tip: '点「资产」：确认过、可复用的规则和方法。' },
          { sel: '[data-act="space-tab"][data-arg="tasks"]', tip: '回到「任务」。' },
        ] },
    ] },
    { title: '定时任务模板', items: [
      { id: 'tt-weekly', title: '用平台模板新建定时任务', sub: '内容里有留空的地方、要安装技能',
        setup: toAuto,
        steps: [
          { sel: '[data-act="task-tpl"][data-arg="ht-weekly"]', tip: '平台任务模板和内置示例在同一组。点「项目周报汇总」。' },
          { sel: '#ap-task-editor', note: true, tip: '任务内容里的技能、连接器显示成标签，和对话输入框一致；它们就是这个任务要用到的东西，创建时自动检查，不需要另外勾选。' },
          { sel: '[data-act="task-submit"]', until: () => !!st().modal && /没替换/.test(st().modal.errorMsg || ''), tip: '内容里标黄的【…】是模板留空的地方。先不改，直接点「创建」：底部会提示还有几处没替换，并选中第一处，不能创建。' },
          { sel: '#ap-task-editor .ap-blank', until: () => !!st().modal && !/【[^】]+】/.test(st().modal.content), tip: '在内容里把标黄的两处改成你的信息。技能、连接器标签也可以删，删掉的创建时不再检查。' },
          { sel: '[data-act="task-submit"]', until: popup('install'), tip: '再点「创建」。' },
          { sel: '[data-act="install-go"]', until: noModal, tip: '本机没有「周报整理」技能：一步安装并创建任务。' },
        ] },
      { id: 'tt-meeting', title: '任务要先连接第三方', sub: '腾讯会议还没连接',
        setup: toAuto,
        steps: [
          { sel: '[data-act="task-tpl"][data-arg="ht-meeting"]', tip: '点「会后待办跟进」。' },
          { sel: '[data-act="task-submit"]', until: popup('connect'), tip: '点「创建」。' },
          { sel: '[data-act="connect-go"]', until: noModal, tip: '先连接腾讯会议，授权完成后直接创建任务。' },
        ] },
      { id: 'tt-quarter', title: '单次任务模板：自己选时间', sub: '平台不存具体日期，由用户选择',
        setup: toAuto,
        steps: [
          { sel: '[data-act="task-tpl"][data-arg="ht-quarter"]', tip: '点「季末对账提醒」，它是一次性任务。' },
          { sel: '.ap-hint-warn', note: true, tip: '平台的单次模板不带具体日期，日期留空并提示你选择；时间先给一个默认值，可以改。' },
          { sel: '#ap-task-editor .ap-blank', until: () => !!st().modal && !/【[^】]+】/.test(st().modal.content), tip: '先把内容里标黄的【对账范围】改成你的信息。' },
          { sel: '[data-act="task-submit"]', until: () => !!st().modal && st().modal.errorMsg === '请选择执行日期', tip: '不选日期直接点「创建」：底部会提示「请选择执行日期」，光标移到日期框。' },
          { sel: '[data-sched="date"]', until: () => !!st().modal && !!st().modal.schedule.at, tip: '选一个之后的日期（选今天之前的日期，创建时会提示时间已经过去）。' },
          { sel: '[data-act="task-submit"]', until: noModal, tip: '点「创建」。' },
        ] },
      { id: 'tt-month', title: '执行智能体被你停用了', sub: '重新启用后创建',
        setup: toAuto,
        steps: [
          { sel: '[data-act="task-tpl"][data-arg="ht-month"]', tip: '点「月末费用汇总」，它指定「费用助手」执行，你之前停用了它。' },
          { sel: '[data-act="task-submit"]', until: popup('install'), tip: '点「创建」。' },
          { sel: '[data-act="install-go"]', until: noModal, tip: '确认重新启用，然后直接创建。' },
        ] },
      { id: 'tt-skip', title: '到点时依赖失效', sub: '本次不执行，写明原因',
        setup: toAuto,
        steps: [
          { sel: '.ap-auto-row.has-skip', note: true, tip: '到点时发现连接器断开：这次跳过，在列表里写明原因，恢复后下次照常执行。' },
        ] },
    ] },
    { title: '账号与网络', items: [
      { id: 'acc', title: '未登录 / 平台内容取不到', sub: '内置内容照常可用',
        setup: toWs(),
        steps: [
          { sel: '#hub-account-chip', tip: '打开左下角的用户菜单。' },
          { sel: '[data-chip-action="offline"]', tip: '「模拟断网」只在原型里有。' },
          { sel: '.ap-inline-note', note: true, tip: '平台模板那一组换成一行提示，内置场景不受影响。再从用户菜单点一次可恢复。' },
        ] },
    ] },
  ];
  const ALL = GROUPS.flatMap((g) => g.items);

  const g = { open: true, run: null, step: 0, showNew: false };
  const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function paint() {
    const root = $('#ap-guide');
    if (!g.open) { root.innerHTML = '<button type="button" class="ap-guide-pill" data-g="open">评审引导</button>'; return; }
    const toggle = `<label class="ap-guide-toggle"><input type="checkbox" data-g="new"${g.showNew ? ' checked' : ''}> 标出本期新增</label>`;
    if (g.run) {
      const sc = ALL.find((x) => x.id === g.run); const stp = sc.steps[g.step];
      const done = g.step >= sc.steps.length;
      root.innerHTML = `<div class="ap-guide-card"><header><strong>${esc(sc.title)}</strong><button type="button" class="ap-guide-x" data-g="close" aria-label="收起">×</button></header>
        <div class="ap-guide-run">${done ? '<p>这个场景看完了。</p>' : `<small>第 ${g.step + 1} / ${sc.steps.length} 步</small><p>${esc(stp.tip)}</p>${$(stp.sel) ? '' : '<p class="ap-guide-wait">（等界面出现…）</p>'}`}</div>
        <footer><button type="button" data-g="list">← 全部场景</button><span>${done ? '' : stp.note ? '<button type="button" class="is-primary" data-g="next">下一步</button>' : ''}<button type="button" data-g="redo">重来</button></span></footer>${toggle}</div>`;
      return;
    }
    root.innerHTML = `<div class="ap-guide-card"><header><strong>评审引导</strong><button type="button" class="ap-guide-x" data-g="close" aria-label="收起">×</button></header>
      <p class="ap-guide-intro">选一个场景，原型会跳到起点并高亮下一步要点的地方。也可以不用引导，直接在界面里点。</p>
      <div class="ap-guide-list">${GROUPS.map((grp) => `<h4>${esc(grp.title)}</h4>${grp.items.map((it) => `<button type="button" data-g="go" data-id="${it.id}"><b>${esc(it.title)}</b><small>${esc(it.sub)}</small></button>`).join('')}`).join('')}</div>${toggle}</div>`;
  }

  function start(id) { g.run = id; g.step = 0; g.scrolled = null; ALL.find((x) => x.id === id).setup(); paint(); }
  function advance() { g.step += 1; paint(); }

  // 高亮框跟着目标走（界面会重绘，按选择器反复找）
  function track() {
    const ring = $('#ap-guide-ring');
    const sc = g.run && ALL.find((x) => x.id === g.run); const stp = sc && sc.steps[g.step];
    if (stp && stp.until && stp.until()) { advance(); }
    const el = stp && $(stp.sel);
    if (!el || !el.getClientRects().length) { ring.hidden = true; } else {
      // 每一步第一次找到目标时滚到可见处
      const key = `${g.run}:${g.step}`;
      if (g.scrolled !== key) { g.scrolled = key; el.scrollIntoView({ block: 'nearest' }); }
      const r = el.getBoundingClientRect();
      ring.hidden = false;
      Object.assign(ring.style, { left: `${r.left - 4}px`, top: `${r.top - 4}px`, width: `${r.width + 8}px`, height: `${r.height + 8}px` });
      // 引导面板挡住目标时换到另一侧
      const box = $('#ap-guide'); const p = box.getBoundingClientRect();
      const hit = r.left < p.right && r.right > p.left && r.top < p.bottom && r.bottom > p.top;
      if (hit && r.width < innerWidth / 2) box.classList.toggle('is-right');
    }
    const wait = $('#ap-guide .ap-guide-wait');
    if (stp && (!!wait) === !!el) paint();
  }

  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-g]');
    if (b && b.closest('#ap-guide')) {
      const a = b.getAttribute('data-g');
      if (a === 'open') { g.open = true; paint(); }
      else if (a === 'close') { g.open = false; g.run = null; paint(); }
      else if (a === 'list') { g.run = null; paint(); }
      else if (a === 'go') start(b.getAttribute('data-id'));
      else if (a === 'redo') start(g.run);
      else if (a === 'next') advance();
      return;
    }
    const sc = g.run && ALL.find((x) => x.id === g.run); const stp = sc && sc.steps[g.step];
    if (stp && !stp.note && !stp.until && e.target.closest(stp.sel)) setTimeout(advance, 0);
  }, true);
  document.addEventListener('change', (e) => {
    if (e.target.matches('#ap-guide [data-g="new"]')) { g.showNew = e.target.checked; document.body.classList.toggle('ap-show-new', g.showNew); }
  });

  W.__guide = { track, current: () => { const sc = g.run && ALL.find((x) => x.id === g.run); return sc && sc.steps[g.step]; } };
  W.addEventListener('DOMContentLoaded', () => {
    document.body.insertAdjacentHTML('beforeend', '<div class="ap-guide" id="ap-guide"></div><div class="ap-guide-ring" id="ap-guide-ring" hidden></div>');
    paint();
    setInterval(track, 250);
  });
})();
