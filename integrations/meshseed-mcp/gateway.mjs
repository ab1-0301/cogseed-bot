/** Standalone MCP integration, not Electron main. Uses the pinned OpenCLI browser
 * runtime and unmodified repository-managed MeshSeed adapter. No global adapter
 * installation, cookie export, arbitrary command execution, or daemon replacement.
 * OpenCLI alone owns its external Browser Bridge daemon and browser session. */
import { browserSession, getBrowserFactory } from './node_modules/@jackwener/opencli/dist/src/runtime.js';
import { BASE_URL, meshseedGet, resolveTaskByKey } from './vendor/adapter/utils.js';
import { loadTaskCreateContext, prepareTaskCreation, executeTaskCreation } from './vendor/adapter/task-create-shared.js';

export async function bridgeStatus() {
  let response;
  try {
    response = await fetch('http://127.0.0.1:19825/status', {
      headers: { 'X-OpenCLI': '1' }, redirect: 'error', signal: AbortSignal.timeout(2500),
    });
  } catch (error) {
    const code = error.cause?.code ?? error.code;
    if (code === 'ECONNREFUSED') return { state: 'stopped' };
    throw new Error('无法访问本机 Browser Bridge。请检查系统权限和本地网络；不会自动重启已有服务。');
  }
  if (!response.ok) throw new Error('本机 Browser Bridge 状态接口异常。');
  const s = await response.json();
  if (s.ok !== true || typeof s.extensionConnected !== 'boolean') throw new Error('本机端口不是兼容的 OpenCLI 服务。');
  if (s.daemonVersion !== '1.8.6') throw new Error(`OpenCLI 服务版本不兼容：需要 1.8.6。请先由使用者处理版本切换，不会自动停止现有服务。`);
  const profiles = (s.profiles ?? []).filter(p => p.extensionConnected).map(p => ({ id: p.contextId }));
  return { state: s.extensionConnected ? 'ready' : 'extension-disconnected', profiles };
}

async function session(fn) {
  const health = await bridgeStatus();
  const profile = process.env.MESHSEED_BROWSER_PROFILE || undefined;
  if (health.state === 'extension-disconnected') throw new Error('请打开 Chrome 并启用 OpenCLI Browser Bridge 扩展，然后重新检查连接。');
  if ((health.profiles?.length ?? 0) > 1 && !profile) {
    throw new Error(`检测到多个浏览器配置，请在 CogSeed 环境变量填写 MESHSEED_BROWSER_PROFILE=所选ID。可选 ID：${health.profiles.map(p => p.id).join(', ')}`);
  }
  // A stopped daemon can be started by OpenCLI with the bundled Node binary.
  // A live mismatched daemon is rejected above, never restarted or killed.
  return browserSession(getBrowserFactory('meshseed'), async page => {
    await page.goto(`${BASE_URL}/task`);
    return fn(page);
  }, { session: 'meshseed-mcp', contextId: profile, siteSession: 'persistent', surface: 'adapter' });
}

async function identity(page) {
  const p = await meshseedGet(page, '/api/auth/profile');
  if (!Number.isInteger(p?.id)) throw new Error('请先在 Chrome 登录 MeshSeed。');
  return { id: p.id, name: String(p.name ?? p.username ?? p.id) };
}

export const gateway = {
  async context(projectId) {
    return session(async page => {
      const actor = await identity(page);
      const stages = await meshseedGet(page, `/api/projects/${projectId}/stages`);
      const members = await meshseedGet(page, `/api/projects/${projectId}/members`);
      return { actor, project_id: projectId, stages: (stages ?? []).map(s => ({ id: s.id, name: s.name })),
        members: (members ?? []).map(m => ({ id: m.userId, name: m.name })), task_page_url: `${BASE_URL}/task` };
    });
  },
  async prepare(projectId, input) {
    return session(async page => {
      const actor = await identity(page);
      const context = await loadTaskCreateContext(page, projectId);
      const prepared = prepareTaskCreation(context, input);
      return { actor, preview: prepared.preview, body: prepared.body };
    });
  },
  async execute(projectId, input, expected, beforeWrite) {
    return session(async page => {
      const actor = await identity(page);
      if (actor.id !== expected.actor.id) throw new Error('登录账号已改变，请重新预览并确认。');
      const context = await loadTaskCreateContext(page, projectId);
      const prepared = prepareTaskCreation(context, input);
      if (JSON.stringify(prepared.body) !== JSON.stringify(expected.body)) throw new Error('任务字段或负责人映射已变化，请重新预览并确认。');
      beforeWrite();
      const result = await executeTaskCreation(page, projectId, context, prepared);
      return { ...result, actor, task_page_url: `${BASE_URL}/task` };
    });
  },
  async task(projectId, key) {
    return session(async page => {
      const actor = await identity(page);
      const { detail: t } = await resolveTaskByKey(page, key, projectId);
      return { actor, id: t.id, task_key: t.taskKey, title: t.title, description: t.description,
        assignee: t.assignee ? { id: t.assignee.id, name: t.assignee.name } : null,
        status: t.status, start_date: t.startDate, end_date: t.endDate, task_page_url: `${BASE_URL}/task` };
    });
  },
};
