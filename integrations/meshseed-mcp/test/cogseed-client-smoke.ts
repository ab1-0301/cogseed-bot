/** Read-only compatibility check through the actual production CogSeed client.
 * COGSEED_WORKSPACE_ROOT must point to an isolated temporary test directory. */
import assert from 'node:assert/strict';
import { McpConnection } from '../../../src/main/features/connectors/mcp-client';
import { validateCustomTransport } from '../../../src/main/features/connectors/custom-transport';

async function main() {
  const transport = validateCustomTransport({ kind: 'stdio', command: process.argv[2], args: [], env: {} });
  const connection = new McpConnection('meshseed-installation-verification', transport);
  try {
    await connection.connect();
    const tools = await connection.listTools();
    assert.deepEqual(tools.map(t => t.name), ['get_task_context', 'create_task', 'get_task']);
    const result = await connection.callTool('get_task_context', {}) as { isError?: boolean; content: Array<{ text: string }> };
    assert.notEqual(result.isError, true, result.content?.[0]?.text);
    const context = JSON.parse(result.content[0].text);
    assert.equal(context.project_id, 11);
    assert.ok(context.actor.id);
    process.stdout.write(JSON.stringify({ ok: true, tools: tools.map(t => t.name), actor: context.actor, stages: context.stages.length, members: context.members.length, remote_writes: 0 }) + '\n');
  } finally { await connection.close(); }
}
main().catch(error => { process.stderr.write(String(error.message) + '\n'); process.exitCode = 1; });
