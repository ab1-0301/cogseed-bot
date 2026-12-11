/** Pinned OpenCLI transport. Each call gets a private endpoint policy; the
 * default account entry remains read-only. Creation arms one exact POST only
 * after its stored preview is revalidated. No caller-supplied browser code. */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { meshseedGet, BASE_URL } from 'meshseed-adapter';
import { requestDaemon } from 'opencli-transport';
import { serializeFunctionForEval } from 'opencli-evaluate';

const VERSION = '1.8.6';
function fail(state, error, profiles = []) {
  return { ok: false, state, account: null, profiles, error };
}

async function status() {
  try {
    const response = await requestDaemon('/status');
    if (!response.ok) throw new Error('bad_status');
    const data = await response.json();
    if (data.ok !== true || typeof data.extensionConnected !== 'boolean') throw new Error('bad_status');
    return data;
  } catch (e) {
    if (e.cause?.code === 'ECONNREFUSED') return null;
    throw new Error('bridge_unavailable');
  }
}

async function startBridge(skillId, skillDir) {
  const pcDir = process.env.COGSEED_PC_DIR;
  if (!pcDir || !path.isAbsolute(pcDir)) throw new Error('runner_missing');
  // This fixed child entry goes through the canonical runner too. Never invokes
  // a shell, global command, download, launch service, or another skill.
  const child = spawn(process.execPath,
    [path.join(pcDir, 'bin', 'run-skill.cjs'), skillId, 'bridge'], {
      detached: true, stdio: 'ignore',
      env: { ...process.env, COGSEED_RUN_SKILL_DIR: skillDir },
    });
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  child.unref();
}

export async function withSession({ args = [], skillId, skillDir }, run, access = {}) {
  let profile;
  if (args.length === 2 && args[0] === '--profile' && /^[A-Za-z0-9_-]{1,128}$/.test(args[1])) {
    profile = args[1];
  } else if (args.length !== 0) {
    return fail('invalid_arguments', '仅支持无参数检查，或 --profile 浏览器配置ID。');
  }
  if (process.platform !== 'darwin') return fail('unsupported_platform', '此包当前仅验证 macOS。');
  let health;
  try {
    health = await status();
    if (!health) {
      await startBridge(skillId, skillDir);
      for (let i = 0; i < 30; i++) {
        await new Promise(resolve => setTimeout(resolve, 500));
        health = await status();
        if (health && (health.extensionConnected || health.profiles?.some(p => p.extensionConnected) || health.daemonVersion !== VERSION)) break;
      }
    }
  } catch {
    return fail('bridge_unavailable', '无法连接本机 OpenCLI 桥接服务，请检查本地网络权限及 CogSeed 运行环境后重试。');
  }
  if (!health) return fail('bridge_unavailable', '桥接服务未启动，请检查 CogSeed 运行环境和本机 19825 端口。');
  if (health.daemonVersion !== VERSION) return fail('version_mismatch', '已有 OpenCLI 服务版本不兼容，本包需要 1.8.6；请由使用者处理版本切换。未停止已有服务。');
  const profiles = (health.profiles ?? []).filter(p => p.extensionConnected).map(p => ({ id: p.contextId }));
  if (profiles.length > 1 && !profile) return fail('profile_required', '检测到多个 Chrome 配置，请选择一个 profiles 中的 ID。', profiles);
  if (profile && !profiles.some(p => p.id === profile)) return fail('profile_disconnected', '所选 Chrome 配置未连接，请检查扩展或重新选择。', profiles);
  if (!health.extensionConnected && profiles.length === 0) return fail('extension_disconnected', '请打开 Chrome，安装或启用 OpenCLI Browser Bridge 扩展，登录 MeshSeed 后重试。');
  const contextId = profile ?? profiles[0]?.id;
  const session = `meshseed-account-${randomUUID()}`;
  const routing = { session, surface: 'browser', ...(contextId ? { contextId } : {}) };
  async function command(action, params, timeout = 30) {
    const response = await requestDaemon('/command', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, timeout: (timeout + 5) * 1000,
      body: JSON.stringify({ id: randomUUID(), action, ...routing, ...params, timeout, deadlineAt: Date.now() + timeout * 1000 }),
    });
    const result = await response.json();
    if (!response.ok || result.ok !== true) throw new Error('browser_command_failed');
    return result;
  }
  try {
    const navigation = await command('bind', {});
    if (!navigation.data?.url || new URL(navigation.data.url).origin !== BASE_URL) throw new Error('请在 Chrome 选中已登录的 MeshSeed 标签页后重试。');
    if (!navigation.page) throw new Error('missing_page');
    // Use the explicitly opened Chrome tab; never create blank automation tabs
    // or navigate away from user content. Probe readiness before site auth.
    let loaded = false;
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        const readiness = await command('exec', { page: navigation.page,
          code: serializeFunctionForEval(expected => ({ ready: location.origin === expected && document.readyState !== 'loading' }), [BASE_URL]) }, 3);
        if (readiness.data?.ready === true) { loaded = true; break; }
      } catch { /* A read-only readiness probe may race document navigation. */ }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    if (!loaded) throw new Error('MeshSeed 页面尚未就绪，请检查公司网络，并确认 Chrome 能打开 MeshSeed 后重试。');
    const page = {
      async evaluate(fn, input) {
        const projectPrefix = `/api/projects/${access.projectId}/`;
        const readAllowed = input.method === 'GET' && input.body === undefined && (
          input.path === '/api/auth/profile' || (Number.isSafeInteger(access.projectId) && (
            ['stages', 'members', 'modules'].some(suffix => input.path === projectPrefix + suffix)
            || (input.path.startsWith(projectPrefix) && /^tasks\?page=\d+&pageSize=\d+$/.test(input.path.slice(projectPrefix.length)))
            || /^\/api\/tasks\/\d+$/.test(input.path)
          ))
        );
        if (typeof fn !== 'function' || (!readAllowed && !(access.authorizePost?.(input)))) {
          throw new Error('endpoint_policy_rejected');
        }
        // Recheck inside the same browser evaluation as the adapter call: a user
        // may have navigated the bound tab since its initial readiness check.
        const code = `(() => { if (location.origin !== ${JSON.stringify(BASE_URL)}) throw new Error('MeshSeed origin changed'); return ${serializeFunctionForEval(fn, [input])}; })()`;
        const result = await command('exec', { page: navigation.page, code });
        return result.data;
      },
    };
    const account = await meshseedGet(page, '/api/auth/profile');
    if (!Number.isInteger(account?.id)) return fail('login_required', '请先在所选 Chrome 配置中登录 MeshSeed，再次检查。', profiles);
    if (run) return await run(page, { id: account.id, name: String(account.name ?? account.username ?? account.id), profile_id: contextId ?? null });
    return { ok: true, state: 'ready', account: { id: account.id, name: String(account.name ?? account.username ?? account.id) }, profiles, error: null };
  } catch (e) {
    const login = /HTTP 401|login token is missing/.test(e.message);
    return fail(login ? 'login_required' : 'request_failed', login
      ? '请先在所选 Chrome 配置中登录 MeshSeed，再次检查。'
      : String(e.message ?? '请求失败').slice(0, 800), profiles);
  }
}

export default async function check(context) { return withSession(context); }
