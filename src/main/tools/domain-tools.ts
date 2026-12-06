import { randomUUID } from 'node:crypto';
import { z } from 'zod/v4';
import type { Knowledge } from '../domains/knowledge';
import type { Library } from '../domains/library';
import type { Connectors } from '../domains/connectors';
import type { TaskEvidence } from '../domains/task-evidence';
import type { Artifacts } from '../domains/artifacts';
import { tool, type ToolContext } from './registry';
import { callBridge } from '../domains/mcp-tools';

export function domainTools(knowledge: Knowledge, library: Library, connectors: Connectors, artifacts: Artifacts, evidence: TaskEvidence,
  delegate: (peer: string, brief: string, ctx: ToolContext) => Promise<unknown>) {
  const query = z.strictObject({ query: z.string().min(1), limit: z.number().int().min(1).max(100).optional() });
  return [
    tool({
      name: 'knowledge_query', description: 'Search knowledge in the current space.', input: query, readOnly: true, risk: 'safe',
      execute: ({ query, limit }, ctx) => knowledge.searchHybrid(query, ctx.spaceId, limit)
    }),
    tool({
      name: 'knowledge_write', description: 'Record a fact, entity or note. Rules and profile changes enter the learning inbox for review.',
      input: z.strictObject({ id: z.string().min(1).optional(), kind: z.enum(['fact', 'rule', 'entity', 'profile', 'note']), title: z.string(), body: z.string().min(1) }), readOnly: false, risk: 'workspace',
      execute: (item, ctx) => {
        if (item.id) knowledge.assertScope(item.id, ctx.spaceId);
        return item.kind === 'rule' || item.kind === 'profile' ? knowledge.capture(item.kind, item.body, ctx.runId, ctx.spaceId)
        : knowledge.upsert({ ...item, id: item.id ?? randomUUID(), spaceId: ctx.spaceId }, ctx.runId);
      }
    }),
    tool({
      name: 'library_search', description: 'Search indexed library files and return matching passages.', input: query, readOnly: true, risk: 'safe',
      execute: ({ query, limit }) => library.hits(query, limit)
    }),
    tool({
      name: 'kb_list', description: 'List indexed knowledge-base files.', input: z.strictObject({ path: z.string().optional() }), readOnly: true, risk: 'safe',
      execute: ({ path }) => library.list(path)
    }),
    tool({
      name: 'kb_read', description: 'Read extracted knowledge-base text by file ID or path.',
      input: z.strictObject({ id_or_path: z.string().min(1), offset: z.number().int().min(0).optional(), limit: z.number().int().positive().max(200_000).optional() }), readOnly: true, risk: 'safe',
      execute: ({ id_or_path, offset, limit }) => library.read(id_or_path, offset, limit)
    }),
    tool({
      name: 'list_connector_tools', description: 'Discover tools on enabled, connected services.', input: z.strictObject({}), readOnly: true, risk: 'safe',
      execute: (_, ctx) => connectors.tools(ctx.signal)
    }),
    tool({
      name: 'list_connector_resources', description: 'List resources published by connected services.', input: z.strictObject({}),
      readOnly: true, risk: 'safe', execute: (_, ctx) => connectors.resources(ctx.signal)
    }),
    tool({
      name: 'read_connector_resource', description: 'Read a resource URI from a connected service.',
      input: z.strictObject({ connector_id: z.string().min(1), uri: z.string().min(1) }), readOnly: true, risk: 'safe',
      execute: ({ connector_id, uri }, ctx) => connectors.readResource(connector_id, uri, ctx.signal)
    }),
    tool({
      name: 'list_connector_prompts', description: 'List prompt templates published by connected services.', input: z.strictObject({}),
      readOnly: true, risk: 'safe', execute: (_, ctx) => connectors.prompts(ctx.signal)
    }),
    tool({
      name: 'get_connector_prompt', description: 'Get the messages in a named service prompt with its arguments.',
      input: z.strictObject({ connector_id: z.string().min(1), name: z.string().min(1), arguments: z.record(z.string(), z.string()).optional() }),
      readOnly: true, risk: 'safe', execute: (input, ctx) => connectors.getPrompt(input.connector_id, input.name, input.arguments ?? {}, ctx.signal)
    }),
    tool({
      name: 'call_connector_tool', description: 'Call a named tool on a connected service with the supplied arguments.',
      input: z.strictObject({ connector_id: z.string(), name: z.string(), arguments: z.record(z.string(), z.unknown()) }), readOnly: false, risk: 'elevated',
      execute: (input, ctx) => callBridge(connectors, evidence, input.connector_id, input.name, input.arguments, ctx)
    }),
    tool({
      name: 'create_artifact', description: 'Publish a standalone HTML bundle with an index.html entry.',
      input: z.strictObject({ files: z.array(z.strictObject({ path: z.string().min(1), content: z.string().max(1_000_000) })).min(1).max(64) }),
      readOnly: false, risk: 'workspace', execute: ({ files }, ctx) => artifacts.create(ctx.cid, ctx.runId, files, ctx.signal)
    }),
    tool({
      name: 'delegate_task', description: 'Delegate a self-contained brief to an enabled peer and receive its result.',
      input: z.strictObject({ peer_id: z.string().min(1), brief: z.string().min(1) }), readOnly: false, risk: 'elevated', commanderOnly: true, timeoutMs: 300_000,
      execute: ({ peer_id, brief }, ctx) => delegate(peer_id, brief, ctx)
    }),
  ];
}
