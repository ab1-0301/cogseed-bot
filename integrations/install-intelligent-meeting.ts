/** Developer installation flow. Uses the same owning feature APIs as IPC;
 * never hand-edits user Agent, Skill, marketplace or config files. Explicit
 * --install / --update is required for asset mutations. Verification does
 * not execute a meeting, publish outputs or write to a task system. */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';

async function main() {
  const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const root = path.join(os.homedir(), '.cogseed/runtime-variants/cogseed/data');
  const registry = JSON.parse(fs.readFileSync(path.join(root, 'users.json'), 'utf8'));
  const userId = registry.dev_current_user_id;
  assert.equal(typeof userId, 'string');
  assert.ok(registry.users.some((user: { user_id: string }) => user.user_id === userId));
  const draft = JSON.parse(fs.readFileSync(path.join(repo, 'integrations/intelligent-meeting-agent-draft/agent/agent-definition.draft.json'), 'utf8'));
  const userCloud = path.join(root, userId, 'cloud');
  const internalSkills = ['meeting-minutes', 'meeting-task-breakdown'];
  const readJson = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
  const findAgents = () => {
    const found: Array<{ agent_id: string; name: string; workflow: string; source: string }> = [];
    for (const source of ['cloud', 'local/marketplace']) {
      const dir = path.join(root, userId, source, 'agents');
      if (!fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir)) {
        const file = path.join(dir, name, 'agent.json');
        if (!fs.existsSync(file)) continue;
        const value = readJson(file);
        if (value.name === draft.name) found.push({ ...value, source });
      }
    }
    return found;
  };
  const connectorsFile = path.join(userCloud, 'config/connectors.json');
  const connectorRegistry = fs.existsSync(connectorsFile) ? readJson(connectorsFile) : { connections: {} };
  // Read only public connector metadata. Do not hydrate or inspect secrets.
  const tencent = Object.values(connectorRegistry.connections).filter((item: any) =>
    item.display_name === '腾讯会议' && (item.tools_cache || []).some((tool: any) => tool.name === 'get_transcript')) as Array<{ id: string; display_name: string; status?: { kind: string } }>;
  const meshseedId = 'meshseed-account';
  const hasMeshseed = [path.join(userCloud, 'skills', meshseedId), path.join(root, userId, 'local/marketplace/skills', meshseedId)]
    .some((dir) => fs.existsSync(path.join(dir, 'scripts/query.js')) && fs.existsSync(path.join(dir, 'scripts/create.js')));
  const snapshot = {
    user: `${userId.slice(0, 8)}…${userId.slice(-4)}`,
    agentName: draft.name,
    matchingAgents: findAgents().map(({ agent_id, name, source }) => ({ agent_id, name, source })),
    internalSkills: internalSkills.map((id) => ({ id, exists: fs.existsSync(path.join(userCloud, 'skills', id, 'SKILL.md')) })),
    externalMeshseedPresent: hasMeshseed,
    tencent: tencent.map(({ id, display_name, status }) => ({ id, name: display_name, status: status?.kind })),
  };
  process.stdout.write(`${JSON.stringify(snapshot, null, 2)}\n`);
  const installing = process.argv.includes('--install');
  const updating = process.argv.includes('--update');
  if (!installing && !updating && !process.argv.includes('--verify')) return;

  process.env.COGSEED_WORKSPACE_ROOT = root;
  process.env.COGSEED_PC_DIR = repo;
  process.env.COGSEED_RUNTIME_VARIANT = 'cogseed';
  const users = await import('../src/main/features/users.ts');
  users.setUseDevCurrentUserId(true);
  // Bind the existing active dev profile via the normal lifecycle. This is
  // not a profile switch or a new user; no account credentials are read.
  users.activateUser(userId);
  assert.equal(users.getActiveUserId(), userId);
  const skillApi = await import('../src/main/features/skills.ts');
  const agentApi = await import('../src/main/features/agents.ts');
  const skillRegistry = await import('../src/main/model/core-agent/skill-registry.ts');
  const quality = await import('../src/main/quality/index.ts');
  assert.equal(quality.validateAgentSpec({ agentJson: draft }).ok, true);

  const revision = 'two-stage-v03';
  const report: any = { verifiedAt: new Date().toISOString(), revision, user: snapshot.user, source: 'owning feature APIs used by CogSeed IPC', skillImports: [], externalDependencies: { meshseed: hasMeshseed, tencent: snapshot.tencent }, archiveMode: 'task_produced_files_on_completed', runtimeLimitations: ['archive_is_asynchronous_after_completed', 'model_behavior_requires_real_meeting_acceptance'], remoteWrites: 0 };
  const reportDir = path.join(repo, 'dist-dev/intelligent-meeting-agent-install');
  if (updating) {
    const matches = findAgents();
    assert.equal(matches.length, 1, 'must update exactly one existing Agent');
    const current = matches[0];
    assert.equal(current.source, 'cloud');
    const backupDir = path.join(reportDir, `before-${revision}`);
    fs.mkdirSync(backupDir, { recursive: true });
    const backupAgent = path.join(backupDir, 'agent.before.json');
    if (!fs.existsSync(backupAgent)) fs.writeFileSync(backupAgent, JSON.stringify(current, null, 2) + '\n');
    const commonEdits = ['SKILL.md', 'references/input-contract.md', 'references/output-contract.md', 'references/validation-contract.md', 'references/ontology-mapping.md', 'references/eval-cases.yaml', 'evals/evals.json'];
    for (const id of internalSkills) {
      const installed = path.join(userCloud, 'skills', id);
      const source = path.join(repo, 'integrations/intelligent-meeting-agent-draft/skills', id);
      assert.ok(fs.existsSync(path.join(installed, 'SKILL.md')), `missing installed ${id}`);
      assert.equal(quality.validateSkillDir(source).ok, true);
      const changed: string[] = [];
      for (const rel of commonEdits) {
        const content = fs.readFileSync(path.join(source, rel), 'utf8');
        const before = fs.readFileSync(path.join(installed, rel), 'utf8');
        if (content === before) continue;
        const backup = path.join(backupDir, id, rel);
        fs.mkdirSync(path.dirname(backup), { recursive: true });
        if (!fs.existsSync(backup)) fs.writeFileSync(backup, before);
        const result = await skillApi.writeSkillFileForEditCheckedForUser(userId, id, rel, content);
        assert.equal(result.ok, true, JSON.stringify(result));
        changed.push(rel);
      }
      // Patch routing through the metadata editor; preserve installed status
      // and other owning-runtime metadata rather than copying _meta.json.
      const sourceMeta = readJson(path.join(source, '_meta.json'));
      const metadata = await skillApi.applySkillMetadataForEditForUser(userId, id, {
        category: sourceMeta.category,
        routing: {
          applicable_domain: sourceMeta.routing.applicable_domain,
          negative_examples: sourceMeta.routing.negative_examples,
          prerequisites: sourceMeta.routing.prerequisites,
        },
      });
      assert.equal(metadata.ok, true, JSON.stringify(metadata));
      const { reverifySkillDeep } = await import('../src/main/features/skill_reverify.ts');
      const trust = await reverifySkillDeep(userId, id);
      assert.ok(['pass', 'risk'].includes(trust.decision), `skill admission failed: ${id}: ${trust.decision}`);
      report.skillImports.push({ id, updatedFiles: changed, securityDecision: trust.decision, rescanned: trust.rescanned, scanMode: trust.receipt?.scanMode });
    }
    const updated = await agentApi.updateCustomAgentForUser(userId, current.agent_id, {
      workflow: draft.workflow,
      description_zh: draft.description_zh,
      knowhow: draft.knowhow,
      standards: draft.standards,
    });
    assert.ok(updated);
    assert.equal(updated.agent_id, current.agent_id);
    report.updated = true;
    report.agentId = updated.agent_id;
  }
  if (installing) {
    assert.ok(findAgents().length <= 1, 'ambiguous same-name Agent; no writes');
    for (const id of internalSkills) {
      const source = path.join(repo, 'integrations/intelligent-meeting-agent-draft/skills', id);
      const installed = path.join(userCloud, 'skills', id);
      if (fs.existsSync(path.join(installed, 'SKILL.md'))) {
        assert.equal(fs.readFileSync(path.join(installed, 'SKILL.md'), 'utf8'), fs.readFileSync(path.join(source, 'SKILL.md'), 'utf8'), `existing ${id} differs; do not overwrite`);
        report.skillImports.push({ id, reused: true });
        continue;
      }
      const body = fs.readFileSync(path.join(source, 'SKILL.md'), 'utf8');
      const description = /^description:\s*"(.*)"$/m.exec(body)?.[1];
      assert.ok(description);
      const result = await skillApi.createFromDirForUser(userId, id, description, source);
      assert.equal(result.ok, true, JSON.stringify({ error: result.error, securityBlocked: result.securityBlocked, securityUnavailable: result.securityUnavailable }));
      assert.equal(result.skill?.id, id, 'unexpected resolved skill id');
      report.skillImports.push({ id, security: result.securityPass, created: true });
    }
    const matches = findAgents();
    const existing = matches[0];
    if (existing) assert.equal(existing.source, 'cloud', 'existing same-name Agent is read-only');
    const { agent_id: candidateId, ...options } = draft;
    const configuredSkills = [...internalSkills, ...(hasMeshseed ? [meshseedId] : [])];
    const optionsWithDependencies = { ...options, skill_list: configuredSkills };
    const installedAgent = existing
      ? await agentApi.updateCustomAgentForUser(userId, existing.agent_id, optionsWithDependencies)
      : await agentApi.createCustomAgentForUser(userId, optionsWithDependencies);
    assert.ok(installedAgent?.agent_id);
    // Only this Agent's dependency links are changed; existing connector
    // authorizations and user enable/disable preferences are preserved.
    if (tencent.length === 1) {
      await agentApi.updateCustomAgentForUser(userId, installedAgent.agent_id, { enabled_connectors: [tencent[0].id] });
    }
    agentApi.setAgentEnabledForUser(userId, installedAgent.agent_id, true);
    report.agentId = installedAgent.agent_id;
    report.created = !existing;
  }

  const matches = findAgents();
  assert.equal(matches.length, 1);
  const agentId = matches[0].agent_id;
  const listed = await agentApi.listAgentsForUser(userId);
  const agent = listed.find((item) => item.agent_id === agentId);
  assert.ok(agent, 'Agent missing from the API used by the intelligent-agent list');
  assert.equal(agent.name, draft.name);
  assert.equal(agent.category, 'office');
  assert.equal(agent.interactive, true);
  assert.equal(agent.enabled, true);
  assert.ok(agent.workflow.includes('### 4. 保存转写并登记产物'));
  assert.ok(agent.workflow.includes('### 5. 生成纪要并单独审阅'));
  assert.ok(agent.workflow.includes('### 6. 保存确认版后单独问阶段选择'));
  assert.ok(agent.workflow.includes('### 7. 按需进入候选任务拆分'));
  assert.ok(agent.workflow.includes('选择暂不需要 → 正常完成纪要整理'));
  assert.ok(agent.workflow.includes('旧合并表单中的任务勾选不是确认纪要后独立选择拆分的依据'));
  assert.equal(agent.workflow.trim(), draft.workflow.trim(), 'installed workflow differs from the reviewed source');
  assert.ok(agent.workflow.includes('publish_outputs({paths:'));
  assert.ok(agent.workflow.includes('completed 终态自动'));
  assert.ok(!agent.workflow.includes('暂停实际任务创建'));
  const visibleSkills = await skillRegistry.listSkillSpecsForUser(userId, { forAgentId: agentId });
  for (const id of internalSkills) {
    assert.ok(agent.skill_list?.includes(id), `Agent dependency missing ${id}`);
    assert.ok(visibleSkills.some((item) => item.id === id), `Skill not available to Agent: ${id}`);
    if (installing) skillApi.setSkillEnabledForUser(userId, id, true);
    const source = path.join(repo, 'integrations/intelligent-meeting-agent-draft/skills', id);
    const installed = path.join(userCloud, 'skills', id);
    for (const rel of ['SKILL.md', 'references/input-contract.md', 'references/output-contract.md', 'references/validation-contract.md', 'references/ontology-mapping.md', 'references/eval-cases.yaml', 'evals/evals.json']) {
      const actual = fs.readFileSync(path.join(installed, rel), 'utf8');
      const expected = fs.readFileSync(path.join(source, rel), 'utf8');
      assert.equal(rel === 'SKILL.md' ? actual.split('---').slice(2).join('---').trim() : actual, rel === 'SKILL.md' ? expected.split('---').slice(2).join('---').trim() : expected, `installed ${id}/${rel} differs from source`);
    }
    const actualMeta = readJson(path.join(installed, '_meta.json'));
    const expectedMeta = readJson(path.join(source, '_meta.json'));
    assert.equal(actualMeta.category, expectedMeta.category);
    for (const [key, expected] of Object.entries(expectedMeta.routing)) {
      assert.deepEqual(actualMeta.routing?.[key], expected, `installed routing differs: ${id}/${key}`);
    }
  }
  if (hasMeshseed) assert.ok(agent.skill_list?.includes(meshseedId));
  const dispatch = await agentApi.getAgentForChatDispatch(userId, agentId);
  assert.ok(dispatch, 'Agent rejected by dispatch eligibility');
  fs.mkdirSync(reportDir, { recursive: true });
  report.agentId = agentId;
  report.agentName = agent.name;
  report.listed = true;
  report.dispatchEligible = true;
  report.installedWorkflowAndSkillContractsMatchSource = true;
  report.resolvedSkills = agent.skill_list;
  report.retainedAdditionalSkills = agent.skill_list?.filter((id) => ![...internalSkills, meshseedId].includes(id));
  report.unchangedSettings = { connectors: agent.enabled_connectors, runtime: agent.runtime?.kind || 'in_process' };
  report.agentFile = path.join(userCloud, 'agents', agentId, 'agent.json');
  report.skillsVisible = visibleSkills.filter((item) => agent.skill_list?.includes(item.id)).map((item) => ({ id: item.id, name: item.name }));
  fs.writeFileSync(path.join(reportDir, installing ? 'installation.json' : updating ? `${revision}-update.json` : `${revision}-verification.json`), JSON.stringify(report, null, 2) + '\n');
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
main().then(() => process.exit(0)).catch((error) => { process.stderr.write(`${error.stack || error.message}\n`); process.exit(1); });
