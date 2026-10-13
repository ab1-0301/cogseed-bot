/** Meeting operations over the unmodified adapter. Preview storage is per
 * CogSeed user and machine, outside the skill package. A confirmed marker is a
 * caller acknowledgement, not proof of human consent; SKILL.md mandates it. */
import path from 'node:path';
import { withSession } from './check.mjs';
import { Service } from '../meshseed-mcp/service.mjs';
import { meshseedGet, listAllProjectTasks, flattenTasks, resolveTaskByKey, STATUS_LABELS } from 'meshseed-adapter';
import { loadTaskCreateContext, prepareTaskCreation, executeTaskCreation, resolveStage } from 'meshseed-create';
import { resolveMember } from 'meshseed-fields';

function taskView(t) {
  return { id: t.id, task_key: t.taskKey, title: t.title, stage_id: t.stageId ?? t.stage?.id ?? null,
    assignee: t.assignee ? { id: t.assignee.id, name: t.assignee.name } : null,
    status: STATUS_LABELS[t.status] ?? t.status, end_date: t.endDate ?? null };
}
function parse(args, kind) {
  if (args.length !== 1 || args[0].length > 20000) throw new Error('请提供一个 JSON 对象参数。');
  const input = JSON.parse(args[0]);
  if (!input || Array.isArray(input) || typeof input !== 'object') throw new Error('参数必须是 JSON 对象。');
  const allowed = kind === 'query'
    ? ['operation','project_id','profile','task_key','stage','assignee','search','offset','limit']
    : ['project_id','profile','mode','confirmed','preview_id','title','description','stage','assignee','end_date'];
  for (const key of Object.keys(input)) if (!allowed.includes(key)) throw new Error(`不支持的参数：${key}`);
  const projectId = input.project_id ?? 11;
  if (!Number.isSafeInteger(projectId) || projectId < 1) throw new Error('project_id 必须是正整数。');
  if (input.profile !== undefined && (typeof input.profile !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.profile))) throw new Error('无效浏览器配置 ID。');
  return { input, projectId };
}
function stateDir() {
  const root = process.env.COGSEED_WORKSPACE_ROOT;
  const uid = process.env.COGSEED_UID;
  if (!root || !path.isAbsolute(root) || !uid || !/^[A-Za-z0-9_-]+$/.test(uid)) throw new Error('缺少 CogSeed 用户运行环境，无法保存创建预览。');
  return path.join(root, uid, 'local', 'skill-state', 'meshseed-account');
}

export function makeGateway(context, profile) {
  async function session(projectId, callback) {
    let expectedPost = null, used = false;
    const access = { projectId, authorizePost(input) {
      if (used || !expectedPost || input.method !== 'POST' || input.path !== `/api/projects/${projectId}/tasks`
        || JSON.stringify(input.body) !== JSON.stringify(expectedPost.body)) return false;
      expectedPost.beforeWrite(); // durable sending state immediately before dispatch
      used = true;
      return true;
    } };
    const value = await withSession({ ...context, args: profile ? ['--profile',profile] : [] }, async (page, actor) => ({
      ok: true, value: await callback(page, actor, (body, beforeWrite) => { expectedPost = {body,beforeWrite}; }),
    }), access);
    if (!value.ok) throw new Error(value.error);
    return value.value;
  }
  return {
    context: projectId => session(projectId, async (page, actor) => ({ actor, project_id: projectId,
      stages: (await meshseedGet(page, `/api/projects/${projectId}/stages`)).map(s=>({id:s.id,name:s.name})),
      members: (await meshseedGet(page, `/api/projects/${projectId}/members`)).map(m=>({id:m.userId,name:m.name})),
    })),
    task: (projectId,key) => session(projectId, async (page,actor) => {
      const { detail } = await resolveTaskByKey(page,key,projectId);
      return { actor, project_id:projectId, task:{...taskView(detail), description:detail.description ?? '', start_date:detail.startDate ?? null} };
    }),
    tasks: (projectId,options) => session(projectId, async (page,actor) => {
      let tasks = flattenTasks(await listAllProjectTasks(page,projectId));
      if (options.stage) {
        const stage=resolveStage(await meshseedGet(page,`/api/projects/${projectId}/stages`),options.stage);
        tasks=tasks.filter(t=>t.stageId===stage.id);
      }
      if (options.assignee) {
        const member=resolveMember(await meshseedGet(page,`/api/projects/${projectId}/members`),options.assignee);
        tasks=tasks.filter(t=>(t.assignee?.id ?? t.assigneeId)===member.userId);
      }
      if (options.search) tasks=tasks.filter(t=>String(t.title).toLowerCase().includes(options.search.toLowerCase()));
      const offset=options.offset ?? 0, limit=options.limit ?? 50;
      return { actor,project_id:projectId,total:tasks.length,offset,limit,next_offset:offset+limit<tasks.length?offset+limit:null,tasks:tasks.slice(offset,offset+limit).map(taskView) };
    }),
    prepare: (projectId,input) => session(projectId, async (page,actor) => {
      const prepared=prepareTaskCreation(await loadTaskCreateContext(page,projectId),input);
      return {actor,body:prepared.body,preview:prepared.preview};
    }),
    execute: (projectId,input,expected,beforeWrite) => session(projectId, async (page,actor,armPost) => {
      if (actor.id!==expected.actor.id || actor.profile_id!==expected.actor.profile_id) throw new Error('账号或浏览器配置已变化，请重新预览并确认。');
      const context=await loadTaskCreateContext(page,projectId);
      const prepared=prepareTaskCreation(context,input);
      if (JSON.stringify(prepared.body)!==JSON.stringify(expected.body) || JSON.stringify(prepared.preview)!==JSON.stringify(expected.preview)) throw new Error('任务字段或名称映射已变化，请重新预览并确认。');
      armPost(prepared.body,beforeWrite);
      return {actor,...await executeTaskCreation(page,projectId,context,prepared)};
    }),
  };
}

export async function query(context) {
  try {
    const {input,projectId}=parse(context.args,'query');
    const operation=input.operation ?? 'context';
    const allowed=operation==='context' ? ['operation','project_id','profile'] : operation==='task'
      ? ['operation','project_id','profile','task_key'] : ['operation','project_id','profile','stage','assignee','search','offset','limit'];
    if (!['context','stages','members','tasks','task'].includes(operation)) throw new Error('operation 支持 context、stages、members、tasks、task。');
    if (['stages','members'].includes(operation)) allowed.splice(0,allowed.length,'operation','project_id','profile');
    if (Object.keys(input).some(k=>!allowed.includes(k))) throw new Error('当前查询不支持这些参数。');
    for (const key of ['stage','assignee','search']) if (input[key]!==undefined && (typeof input[key]!=='string' || !input[key].trim())) throw new Error(`${key} 必须是非空文本。`);
    if (input.offset!==undefined && (!Number.isSafeInteger(input.offset)||input.offset<0)) throw new Error('offset 必须是非负整数。');
    if (input.limit!==undefined && (!Number.isSafeInteger(input.limit)||input.limit<1||input.limit>100)) throw new Error('limit 范围为 1-100。');
    const gateway=makeGateway(context,input.profile);
    let result;
    if (operation==='tasks') result=await gateway.tasks(projectId,input);
    else if (operation==='task') result=await new Service(gateway,'',projectId).call('get_task',{task_key:input.task_key});
    else {
      result=await gateway.context(projectId);
      if (operation==='stages') delete result.members;
      if (operation==='members') delete result.stages;
    }
    return {ok:true,...result};
  } catch(e) { return {ok:false,error:String(e.message).slice(0,800)}; }
}

export async function create(context) {
  try {
    const {input,projectId}=parse(context.args,'create');
    const {project_id,profile,confirmed,...args}=input;
    if (args.mode==='execute' && confirmed!==true) throw new Error('需要先展示完整预览并获得用户明确确认，再设置 confirmed=true；预览 ID 不代表授权。');
    if (args.mode!=='execute' && confirmed!==undefined) throw new Error('预览阶段不能提供 confirmed。');
    const result=await new Service(makeGateway(context,profile),stateDir(),projectId).call('create_task',args);
    return {ok:true,...result};
  } catch(e) { return {ok:false,error:String(e.message).slice(0,800)}; }
}
