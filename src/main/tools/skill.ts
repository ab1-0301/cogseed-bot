import { cp, lstat, mkdir, mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { z } from 'zod/v4';
import { AppError } from '../infra/errors';
import { capture } from '../infra/child';
import { cliSearchPath, wrapOsSandbox } from '../infra/sandbox';
import { withSandboxNetwork } from '../infra/sandbox-network';
import type { Skills } from '../domains/skills';
import { skillDigest } from '../../../bin/skill-digest.cjs';
import { tool, type RegisteredTool } from './registry';
import { outputSpill } from './output';

async function findNode(name: string) {
  for (const dir of (await cliSearchPath()).split(delimiter)) {
    const file = join(dir, process.platform === 'win32' ? name + '.exe' : name);
    if (await stat(file).then(info => info.isFile(), () => false)) return realpath(file);
  }
  throw new AppError('E_SKILL_RUNTIME', 'Node runtime is unavailable');
}
export function skillTool(skills: Skills, node: string, runner: string, permitted: (bot: string, skill: string) => boolean): RegisteredTool[] {
  return [
    tool({ name: 'skill_list', description: 'List available and enabled skills.', input: z.strictObject({}), readOnly: true, risk: 'safe', execute: async (_, ctx) => (await skills.list()).filter(s => s.enabled && permitted(ctx.botId, s.id)) }),
    tool({ name: 'skill_read', description: 'Read a skill document or relative reference file.', input: z.strictObject({ skill_id: z.string().min(1), path: z.string().min(1).optional() }), readOnly: true, risk: 'safe',
      execute: ({ skill_id, path }, ctx) => {
        if (!permitted(ctx.botId, skill_id)) throw new AppError('E_SKILL_SCOPE', 'Skill is not assigned to this bot');
        return path ? skills.readFile(skill_id, path) : skills.get(skill_id);
      } }),
    tool({
    name: 'run_skill', description: 'Run a trusted skill script by its full file name.', readOnly: false, risk: 'elevated', timeoutMs: 300_000,
    input: z.strictObject({ skill_id: z.string().min(1), script: z.string().min(1), args: z.array(z.string()).max(64) }),
    execute: async ({ skill_id, script, args }, ctx) => {
      if (!permitted(ctx.botId, skill_id)) throw new AppError('E_SKILL_SCOPE', 'Skill is not assigned to this bot');
      const windows = process.platform === 'win32';
      if (windows && ctx.allowedDomains?.length) throw new AppError('E_SANDBOX_NETWORK_UNAVAILABLE', 'Windows cannot enforce a domain fence');
      const { digest, trusted, dir } = await skills.inspect(skill_id, script);
      const approved = await ctx.ask({ interactive: windows, kind: 'action', title: 'Trust and run skill',
        summary: skill_id + '/' + script + ' · SHA-256 ' + digest, target: { kind: 'skill', skillId: skill_id, script } },
        ctx.signal, trusted && !windows ? 'allow' : 'ask');
      if (windows && approved !== 'approved') throw new AppError('E_APPROVAL_DENIED', 'Local skill execution requires confirmation');
      if (!trusted && approved === 'approved') await skills.trust(skill_id, digest);
      const temporary = await mkdtemp(join(tmpdir(), 'cogseed-skill-'));
      try {
        const root = await realpath(temporary), snapshot = join(root, skill_id), scratch = join(root, '.tmp');
        await mkdir(scratch);
        await cp(dir, snapshot, { recursive: true, filter: async file => {
          const info = await lstat(file);
          if (!info.isFile() && !info.isDirectory()) throw new AppError('E_SKILL_PATH', 'Skill tree contains an unsupported entry');
          return true;
        } });
        if (await skillDigest(snapshot) !== digest) throw new AppError('E_SKILL_DIGEST', 'Skill contents changed before execution');
        const executable = isAbsolute(node) ? await realpath(node) : await findNode(node);
        const runtime = resolve(dirname(runner), dirname(dirname(runner)).endsWith('app.asar.unpacked') ? '../../runtime' : '../resources/runtime');
        const roots = [dirname(await realpath(runner)), dirname(executable)];
        if (await stat(runtime).then(info => info.isDirectory(), () => false)) roots.push(runtime);
        return await withSandboxNetwork(ctx.allowedDomains ?? [], ctx.signal, async (proxyPort, env) => {
          const wrapped = await wrapOsSandbox(executable, [runner, '--host-context', skill_id, script, '--', ...args], {
            ...(windows && { windowsPolicy: 'approved-unsandboxed' }), cwd: snapshot, writeRoots: [snapshot, scratch, ctx.workspace], readRoots: roots,
            ...(proxyPort !== undefined && { proxyPort })
          });
          return capture(wrapped.cmd, wrapped.args, wrapped.cwd, ctx.signal,
            { skillDir: await realpath(snapshot), workspace: ctx.workspace, scratch, botId: ctx.botId, treeDigest: digest, preStaged: true }, env, undefined, outputSpill(ctx));
        });
      } finally { await rm(temporary, { recursive: true, force: true }); }
    }
    })
  ];
}
