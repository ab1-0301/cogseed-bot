import { gateway } from './gateway.mjs';
try {
  const context = await gateway.context(Number(process.env.MESHSEED_PROJECT_ID || 11));
  process.stdout.write(`连接成功\n当前账号：${context.actor.name}（${context.actor.id}）\n项目 ID：${context.project_id}\n可读取阶段：${context.stages.length} 个\n可读取成员：${context.members.length} 人\n本次仅查询，未创建或修改任务。\n`);
} catch (error) {
  process.stderr.write(`连接尚未就绪：${String(error.message).slice(0, 1000)}\n请确认公司内网/VPN、Chrome 登录及 Browser Bridge 扩展。\n`);
  process.exitCode = 1;
}
