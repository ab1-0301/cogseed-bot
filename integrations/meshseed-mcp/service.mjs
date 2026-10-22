/** Public MCP operation boundary. Preview binds the exact task and browser identity.
 * Persist 'sending' before dispatch: interruption/unknown outcome never replays POST.
 * The caller's workflow obtains human authorization; a preview id is not consent.
 * Standalone connector state is per OS account, independent of CogSeed user files. */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export class Service {
  constructor(gateway, stateDir, projectId = 11) {
    this.gateway = gateway; this.stateDir = stateDir; this.projectId = projectId;
    if (!Number.isSafeInteger(projectId) || projectId < 1) throw new Error('项目 ID 必须是正整数。');
    this.queue = Promise.resolve();
  }
  call(name, args = {}) {
    const job = this.queue.then(() => this.run(name, args));
    this.queue = job.catch(() => {});
    return job;
  }
  save(file, value) {
    const temp = `${file}.${randomUUID()}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
    fs.renameSync(temp, file);
  }
  async run(name, args) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('参数必须是对象。');
    if (name === 'get_task_context') return this.gateway.context(this.projectId);
    if (name === 'get_task') {
      if (typeof args.task_key !== 'string' || !/^[A-Za-z0-9]+-\d+(?:\.\d+)*$/.test(args.task_key)) throw new Error('请提供精确任务编号。');
      return this.gateway.task(this.projectId, args.task_key);
    }
    if (name !== 'create_task') throw new Error('未知工具。');
    const allowed = new Set(['mode', 'preview_id', 'title', 'description', 'stage', 'assignee', 'end_date']);
    for (const key of Object.keys(args)) if (!allowed.has(key)) throw new Error(`不支持的字段：${key}`);
    const mode = args.mode ?? 'preview';
    if (mode !== 'preview' && mode !== 'execute') throw new Error('mode 必须是 preview 或 execute。');
    fs.mkdirSync(this.stateDir, { recursive: true, mode: 0o700 });
    if (mode === 'preview') {
      if (args.preview_id !== undefined) throw new Error('预览时不能提供 preview_id。');
      for (const key of ['title', 'stage']) if (typeof args[key] !== 'string' || !args[key].trim()) throw new Error(`${key} 必填。`);
      for (const key of ['description', 'assignee', 'end_date']) if (args[key] !== undefined && typeof args[key] !== 'string') throw new Error(`${key} 必须是文本。`);
      if ((args.description?.length ?? 0) > 12000) throw new Error('描述过长，请精简至 12000 字符以内。');
      const input = Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'mode'));
      const prepared = await this.gateway.prepare(this.projectId, input);
      const id = randomUUID();
      this.save(path.join(this.stateDir, `${id}.json`), { projectId: this.projectId, input, prepared, status: 'preview', expires: Date.now() + 30 * 60_000 });
      return { mode: 'preview', preview_id: id, project_id: this.projectId, ...prepared,
        instruction: '向用户展示任务和执行身份，明确确认后只传 mode=execute 和 preview_id。预览不是授权。' };
    }
    if (Object.keys(args).some(k => !['mode', 'preview_id'].includes(k))) throw new Error('执行只能提供 preview_id；修改内容必须重新预览。');
    if (typeof args.preview_id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(args.preview_id)) throw new Error('无效 preview_id。');
    const file = path.join(this.stateDir, `${args.preview_id}.json`);
    // A per-preview exclusive file covers multiple CogSeed processes. A crashed
    // lock fails closed; the user checks remote state rather than stealing it.
    let fd;
    try { fd = fs.openSync(`${file}.lock`, 'wx', 0o600); }
    catch { throw new Error('该预览正在执行或之前执行被中断，请先核查远端任务；不会重复创建。'); }
    try {
      const record = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (record.projectId !== this.projectId) throw new Error('项目已改变，请重新预览。');
      if (record.status === 'done') return { ...record.result, replayed: true };
      if (record.status !== 'preview') throw new Error('上次创建结果待核实。请查询 MeshSeed，不会自动重试。');
      if (record.expires < Date.now()) throw new Error('预览已过期，请重新预览并确认。');
      const result = await this.gateway.execute(this.projectId, record.input, record.prepared, () => {
        record.status = 'sending'; this.save(file, record);
      });
      if (result.mode !== 'executed' || result.verified !== true) throw new Error('创建结果尚未验证，请查询任务，不要重试。');
      record.status = 'done'; record.result = result; this.save(file, record);
      return result;
    } finally { fs.closeSync(fd); fs.unlinkSync(`${file}.lock`); }
  }
}
