/** Uses the real CogSeed folder-import, Sentry and runner paths. Isolated user
 * root avoids altering a colleague's configuration. No risk overrides/mocks. */
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

async function main() {
const zip = path.resolve(process.argv[2]);
const output = path.resolve(process.argv[3]);
const root = await fs.mkdtemp('/private/tmp/meshseed-skill-import-');
const extracted = path.join(root, 'Unpacked Skill');
await fs.mkdir(extracted);
execFileSync('/usr/bin/unzip', ['-q', zip, '-d', extracted]);
process.env.COGSEED_WORKSPACE_ROOT = path.join(root, 'data');
process.env.COGSEED_PC_DIR = process.cwd();
process.env.COGSEED_UID = 'skill-verification';
const { activateUser } = await import('../../../src/main/features/users.ts');
activateUser('skill-verification');
const { createFromDirForUser } = await import('../../../src/main/features/skills.ts');
const result = await createFromDirForUser('skill-verification', null, null, path.join(extracted, 'meshseed-account'));
assert.equal(result.ok, true, JSON.stringify(result));
assert.equal(result.seedModelText, false);
assert.ok(result.skill?.id);
assert.ok(['pass', 'restricted'].includes(result.securityPass?.outcome ?? ''));
const skillId = result.skill!.id;
const installed = path.join(process.env.COGSEED_WORKSPACE_ROOT, 'skill-verification', 'cloud', 'skills', skillId);
for (const relative of ['scripts/check.js', 'scripts/bridge.js', 'scripts/lib/opencli-daemon.js', 'scripts/query.js', 'scripts/create.js', 'scripts/lib/meeting.js']) {
  assert.deepEqual(await fs.readFile(path.join(installed, relative)), await fs.readFile(path.join(extracted, 'meshseed-account', relative)));
}
// Resolve by installed skill ID, not by a trusted directory override.
const env = { ...process.env, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' };
delete env.COGSEED_RUN_SKILL_DIR;
const node = path.resolve('resources/runtime/node/darwin-arm64/bin/node');
const invoke = (args: string[]) => JSON.parse(execFileSync(node, ['bin/run-skill.cjs', skillId, 'check', '--', ...args], { env, encoding: 'utf8' }));
assert.equal(invoke(['--execute']).state, 'invalid_arguments');
const identity = invoke([]);
assert.equal(identity.ok, true, JSON.stringify(identity));
const invokeOperation = (script: string, input: Record<string, unknown>) => JSON.parse(execFileSync(node, ['bin/run-skill.cjs',skillId,script,'--',JSON.stringify(input)],{env,encoding:'utf8'}));
const context = invokeOperation('query',{operation:'context'});
assert.equal(context.ok,true,JSON.stringify(context));
assert.ok(context.stages.length > 0);
const tasks = invokeOperation('query',{operation:'tasks',limit:3});
assert.equal(tasks.ok,true,JSON.stringify(tasks));
let detailVerified = false;
if (tasks.tasks.length) {
  const detail = invokeOperation('query',{operation:'task',task_key:tasks.tasks[0].task_key});
  assert.equal(detail.ok,true,JSON.stringify(detail));
  assert.equal(detail.task.task_key,tasks.tasks[0].task_key);
  detailVerified = true;
}
const preview=invokeOperation('create',{title:`[仅预览] Skill 0.2.0 安装验证 ${Date.now()}`,stage:String(context.stages[0].id),description:'仅验证预览接口，不授权实际创建。'});
assert.equal(preview.ok,true,JSON.stringify(preview));
assert.equal(preview.mode,'preview');
// Deliberately omit acknowledgement: this must fail before any remote access.
const refused=invokeOperation('create',{mode:'execute',preview_id:preview.preview_id});
assert.equal(refused.ok,false);
const { scanSkillDir } = await import('../../../src/main/features/security/sentry-adapter.ts');
const sourceScan=await scanSkillDir(path.join(extracted,'meshseed-account'),'community',{detail:true});
await fs.writeFile(path.join(path.dirname(output),'security-report.json'),JSON.stringify(sourceScan,null,2)+'\n');
const report = {
  verifiedAt: new Date().toISOString(), packageSha256: createHash('sha256').update(await fs.readFile(zip)).digest('hex'),
  platform: process.platform, arch: process.arch, import: { ok: true, skillId, source: 'real CogSeed createFromDirForUser', isolatedUserRoot: root },
  security: result.securityPass, execution: { runner: 'bin/run-skill.cjs', node: execFileSync(node, ['--version'], {encoding:'utf8'}).trim(), minimalPath: true, writeArgumentRejected: true, identity },
  meeting: { stages:context.stages.length,members:context.members.length,taskTotal:tasks.total,taskDetailVerified:detailVerified,preview: {mode:preview.mode,projectId:preview.project_id,actor:preview.actor,fields:preview.preview},executionWithoutConfirmationRejected:!refused.ok },
  remoteWrites: 0,
};
await fs.writeFile(output, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ import: true, security: result.securityPass?.outcome, identity, stages:context.stages.length,members:context.members.length,taskTotal:tasks.total,detailVerified,preview:preview.mode,remoteWrites:0,report: output }));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
