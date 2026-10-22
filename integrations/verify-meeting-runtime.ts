/** Live smoke for the repaired native execution path. Uses owning APIs and
 * the real connector manager, but a deterministic model to avoid unrelated
 * external mutations. Creates and removes only its own workspace probe. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

async function main() {
  const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const root = path.join(os.homedir(), '.cogseed/runtime-variants/cogseed/data');
  const registry = JSON.parse(fs.readFileSync(path.join(root, 'users.json'), 'utf8'));
  const uid = registry.dev_current_user_id;
  const [cid, agentId, recordFileId] = process.argv.slice(2);
  assert.ok(cid && agentId && recordFileId, 'supply conversation, Agent and recording ids');
  process.env.COGSEED_WORKSPACE_ROOT = root;
  process.env.COGSEED_PC_DIR = repo;
  process.env.COGSEED_RUNTIME_VARIANT = 'cogseed';
  const users = await import('../src/main/features/users');
  users.setUseDevCurrentUserId(true);
  users.activateUser(uid);
  const agents = await import('../src/main/features/agents');
  assert.ok(await agents.getAgentForChatDispatch(uid, agentId));
  const workspace = await (await import('../src/main/features/group_chat/conv_workspace')).getConversationWorkspacePath(uid, cid);
  const policy = await (await import('../src/main/features/cogseed_backend/runtime-tool-policy')).resolveRuntimeToolPolicyForRun(uid, cid, workspace);
  const protocol = await import('../src/main/features/cogseed_runtime/protocol');
  const requestId = `req-smoke-${crypto.randomBytes(6).toString('hex')}`;
  const normalized = protocol.normalizeRuntimeRunRequest(uid, {
    task: 'Verify transcript reuse and workspace writes.', request_id: requestId,
    agent_id: agentId, runtime_session_id: `mruntime-${requestId.slice(4)}`,
    working_dir: workspace, tool_policy: policy,
  }, { allowedRoots: [workspace] });
  assert.equal(normalized.ok, true);
  if (!normalized.ok) throw new Error('invalid smoke scope');
  assert.deepEqual(normalized.request.writable_roots, [workspace]);
  assert.ok(normalized.request.read_only_roots?.includes(workspace));
  const { runtimeKernelRequestFromProtocol } = await import('../src/main/features/cogseed_runtime/runtime-executor');
  const request = runtimeKernelRequestFromProtocol(normalized.request);
  const { runDesktopConnectorTool } = await import('../src/main/features/cogseed_backend/desktop-connectors');
  const { createRuntimeToolRunner } = await import('../src/main/features/cogseed_runtime/kernel/tools/runner');
  const { runRuntimeExecutionLoop } = await import('../src/main/features/cogseed_runtime/kernel/execution-loop');
  const { _setActionApprovalBroadcastForTest } = await import('../src/main/features/action_approval');
  let approvalRequests = 0;
  // Observe any unexpected popup and fail closed instead of waiting ten
  // minutes or changing the user's existing permissions.
  _setActionApprovalBroadcastForTest(() => { approvalRequests += 1; return false; });
  const calls: string[] = [];
  let paragraphs = 0;
  const scratch = path.join(workspace, `.meeting-runtime-smoke-${crypto.randomBytes(6).toString('hex')}.md`);
  const existed = fs.existsSync(workspace);
  const tools = createRuntimeToolRunner({
    userId: uid, runtimeSessionId: request.runtimeSessionId, requestId,
    agentId, allowedRoots: request.readOnlyRoots, writableRoots: request.writableRoots,
    toolPolicy: request.toolPolicy,
    hostToolClient: { async call(call: any) {
      assert.equal(call.name, 'desktop_connector_call_tool');
      calls.push(call.input.tool_name);
      const result = await runDesktopConnectorTool(uid, call.name, call.input, normalized.request);
      assert.ok(!result.isError, 'live transcript read must succeed');
      const data = JSON.parse(result.content);
      paragraphs = Array.isArray(data.paragraphs) ? data.paragraphs.length : Number(data.paragraphCount ?? 0);
      assert.ok(paragraphs > 0, 'live transcript must contain paragraphs');
      // Keep the private transcript in the real tool result; never print it.
      return result;
    } } as any,
  });
  let round = 0;
  const events: string[] = [];
  try {
    for await (const event of runRuntimeExecutionLoop(request, {
      maxToolRounds: 4,
      toolRunner: tools,
      modelAdapter: { async *stream(input) {
        round += 1;
        assert.ok(input.message.includes(workspace), 'the model must know its approved workspace');
        if (!input.message.includes(`"record_file_id": "${recordFileId}"`)) {
          yield { type: 'tool_call' as const, call: { id: `read-${round}`, name: 'call_connector_tool', arguments: {
            connector_id: 'tencent-meeting', tool_name: 'get_transcript_paragraphs', arguments: { record_file_id: recordFileId },
          } } };
        } else if (!input.message.includes('name="search_files"')) {
          yield { type: 'tool_call' as const, call: { id: 'lookup', name: 'search_files', arguments: { query: '.meeting-runtime-smoke' } } };
        } else if (!input.message.includes('written path=')) {
          yield { type: 'tool_call' as const, call: { id: 'save', name: 'write_file', arguments: { path: scratch, content: '# Runtime workspace smoke\n' } } };
        } else {
          yield { type: 'delta' as const, text: 'smoke-completed' };
        }
        yield { type: 'done' as const };
      } },
    })) {
      events.push(event.type);
      assert.notEqual(event.type, 'error', event.error);
    }
    assert.equal(events.at(-1), 'result');
    assert.equal(calls.length, 1, 'the successful transcript must be reused across later rounds');
    assert.equal(approvalRequests, 0, 'reads must not receive an extra Runtime approval gate');
    assert.equal(fs.readFileSync(scratch, 'utf8'), '# Runtime workspace smoke\n');
    const outside = await tools.run('write_file', { path: path.join(os.tmpdir(), 'outside-meeting-scope.md'), content: 'must not write' });
    assert.equal(outside.isError, true);
    const report = { verifiedAt: new Date().toISOString(), agentId, liveConnectorReadCalls: calls.length,
      paragraphs, approvalPopups: approvalRequests, workspaceTransferred: true, writeAndReadBack: true,
      outsideWorkspaceDenied: true, scratchRemoved: true, model: 'deterministic smoke; real meeting interaction remains for user acceptance' };
    const file = path.join(repo, 'dist-dev/intelligent-meeting-agent-install/runtime-fix-verification.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report));
  } finally {
    _setActionApprovalBroadcastForTest(null);
    if (fs.existsSync(scratch)) fs.unlinkSync(scratch);
    if (!existed) { try { fs.rmdirSync(workspace); } catch { /* preserve concurrent user output */ } }
    await (await import('../src/main/features/connectors/manager')).shutdownAll();
  }
}
main().catch((error) => { console.error(error instanceof Error ? error.message : 'smoke failed'); process.exitCode = 1; });
