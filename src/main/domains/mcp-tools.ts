import { createHash } from 'node:crypto';
import type { Tool } from '@earendil-works/pi-ai';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod/v4';
import { createLogger } from '../infra/logger';
import { richResult, tool, type RegisteredTool, type ToolContext } from '../tools/registry';
import type { Connectors } from './connectors';
import type { TaskEvidence } from './task-evidence';

type Entry = ReturnType<Connectors['connectedTools']>[number];
const slug = (text: string) => text.replace(/[^a-zA-Z0-9_-]+/g, '_');
const prefix = 'mcp__', separator = '__';
const baseName = (e: Entry) => prefix + slug(e.connector_name) + separator + slug(e.name);
const argsSchema = z.record(z.string(), z.unknown());
const nameLimit = 64, hashLength = 8;

function toolNames(entries: Entry[]) {
  const counts = new Map<string, number>();
  const bases = entries.map(baseName);
  for (const base of bases) counts.set(base, (counts.get(base) ?? 0) + 1);
  // Reserve literal names first so a generated suffix cannot shadow a server's actual name.
  const reserved = new Set(bases.filter(base => base.length <= nameLimit && counts.get(base) === 1));
  return entries.map((entry, i) => {
    const base = bases[i]!;
    if (base.length <= nameLimit && counts.get(base) === 1) return base;
    const connector = slug(entry.connector_name), action = slug(entry.name);
    const room = nameLimit - prefix.length - separator.length - 1 - hashLength;
    const connectorLength = Math.min(connector.length, Math.max(Math.floor(room / 2), room - action.length));
    const stem = prefix + connector.slice(0, connectorLength) + separator + action.slice(0, room - connectorLength);
    let name: string, salt = 0;
    do {
      const hash = createHash('sha256').update(JSON.stringify([entry.connector_id, entry.name, salt++])).digest('hex').slice(0, hashLength);
      name = stem + '_' + hash;
    } while (reserved.has(name));
    reserved.add(name);
    return name;
  });
}

export async function callBridge(connectors: Connectors, evidence: TaskEvidence, connectorId: string, name: string,
  args: Record<string, unknown>, ctx: ToolContext) {
  await ctx.ask({ kind: 'bridge', connector_id: connectorId, connector_name: connectors.name(connectorId),
    tool_name: name, arguments: args }, ctx.signal);
  const result = await connectors.call(connectorId, name, args, ctx.signal);
  await evidence.connector(ctx.runId, result, ctx.workspace).catch(err =>
    createLogger('task-evidence').warn('Unable to record evidence for a completed connector call', { runId: ctx.runId, err }));
  return result;
}

function contentOf(result: CallToolResult) {
  const text = result.content.flatMap(part => part.type === 'image' ? [] :
    [part.type === 'text' ? part.text : JSON.stringify(part)]).join('\n');
  const images = result.content.flatMap(part => part.type === 'image' ?
    [{ type: 'image' as const, mimeType: part.mimeType, data: part.data }] : []);
  return richResult(text || (result.structuredContent ? JSON.stringify(result.structuredContent) : ''), images, result.isError);
}

export async function projectMcpTools(connectors: Connectors, evidence: TaskEvidence, signal: AbortSignal): Promise<RegisteredTool[]> {
  const entries = connectors.connectedTools(signal).sort((a, b) =>
    a.connector_id.localeCompare(b.connector_id, 'en') || a.name.localeCompare(b.name, 'en'));
  const names = toolNames(entries);
  return entries.map((entry, i) => {
    const parameters: Record<string, unknown> = { ...entry.inputSchema, type: 'object', properties: entry.inputSchema.properties ?? {} };
    delete parameters.$schema;
    return tool({
      name: names[i]!,
      description: '[MCP: ' + entry.connector_name + '] ' + (entry.description || entry.name),
      input: argsSchema,
      readOnly: entry.annotations?.readOnlyHint === true,
      risk: 'elevated',
      execute: async (args, ctx) => contentOf(await callBridge(connectors, evidence, entry.connector_id, entry.name, args, ctx))
    }, parameters as Tool['parameters']);
  });
}
