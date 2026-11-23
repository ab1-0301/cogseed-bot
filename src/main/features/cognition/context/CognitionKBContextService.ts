/** Unified read projection for knowledge-agent and core-agent turns.
 * Each source keeps its native admission gate; this service only merges bounded,
 * citation-bearing views. It deliberately does not index ontology JSON or raw
 * KSTAR episodes into the vector store. */

import { createHash, randomUUID } from 'node:crypto';
import { createLogger } from '../../../logger';
import { askMaterials } from '../../../model/core-agent/ask-materials';
import { runOntologyTaskQuery } from '../ontology/task-query';
import type { OntologyQueryFactRow, OntologyQueryRuleRow } from '../ontology/task-query';
import { analyzeMathQuery } from '../../kb_agent/math/query-understanding';
import { listAbilityAssets } from '../../recall/asset-service';
import type { RecallAbilityAssetRecord } from '../../recall/candidate-service';
import { evaluateAssetRuntimeEligibility } from '../runtime-eligibility';
import { retrieveLocalMathGraph } from '../../kb_agent/graph/math-graph-local-provider';
import type { MathCandidateGraph } from '../../kb_agent/graph/math-graph-types';
import { recordCognitionContextTrace, type RecordCognitionContextTraceInput } from './receipts';
import type {
  CognitionContextMode,
  CognitionContextRequest,
  KBContextPacket,
  KstarContextPacket,
  OntologyContextPacket,
  OntologyContextRecordType,
  UnifiedCognitionContextPacket,
} from './types';

const log = createLogger('cognition-context');

const CONTEXT_STATEMENT_MAX_CHARS = 1_200;

export const KB_AGENT_TOOL_ALLOWLIST = Object.freeze([
  'kb_list',
  'kb_search',
  'kb_read',
  'material_search',
  'material_list',
  'kb_context',
  'create_artifact',
]);

export const KB_AGENT_TOOL_DENYLIST = Object.freeze([
  'bash',
  'write_file',
  'edit_file',
  'delete_file',
  'create_cognition',
  'edit_cognition',
  'messaging_send',
  'messaging_send_file',
  'p3394_send',
  'list_connector_tools',
  'call_connector_tool',
  'add_custom_connector',
]);

export interface RetrieveMathGraphDeps {
  userId: string;
  domain: string;
  query: string;
  seedLabels?: string[];
  maxNodes?: number;
  maxHops?: number;
  maxEdges?: number;
  includeCandidate?: boolean;
}

export interface BuildCognitionContextDeps {
  askMaterials?: typeof askMaterials;
  runOntologyTaskQuery?: typeof runOntologyTaskQuery;
  listAbilityAssets?: typeof listAbilityAssets;
  retrieveMathGraph?: (input: RetrieveMathGraphDeps) => Promise<MathCandidateGraph>;
  recordTrace?: (input: RecordCognitionContextTraceInput) => Promise<void>;
  now?: () => Date;
}

function boundedText(value: unknown, max = CONTEXT_STATEMENT_MAX_CHARS): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function kbPacketFromHits(
  input: CognitionContextRequest,
  result: Awaited<ReturnType<typeof askMaterials>>,
): KBContextPacket {
  return {
    query: input.query,
    scope: {
      userId: input.userId,
      ...(input.spaceId !== undefined ? { spaceId: input.spaceId } : {}),
      ...(input.dir !== undefined ? { dir: input.dir } : {}),
    },
    chunks: result.hits.slice(0, input.maxKbChunks ?? 8).map(hit => ({
      chunkId: `${hit.path}#chunk:${hit.chunkIdx}`,
      path: hit.path,
      chunkIndex: hit.chunkIdx,
      ...(hit.title ? { title: hit.title } : {}),
      text: boundedText(hit.snippet, 2_000),
      score: Number(hit.score.toFixed(6)),
      citation: `${hit.path}#chunk ${hit.chunkIdx}`,
      source: hit.source,
      scope: hit.scope,
    })),
    ...(result.hasEvidence ? {} : { noMaterial: true }),
    ...(result.reason ? { reason: result.reason } : {}),
  };
}

function ontologyRecordType(kind: string): OntologyContextRecordType {
  switch (kind) {
    case 'definition': return 'definition';
    case 'entity': return 'entity';
    case 'assertion': return 'fact';
    case 'rule': return 'rule';
    default: return 'concept';
  }
}

function recordsFromOntologyRows(
  facts: readonly OntologyQueryFactRow[],
  rules: readonly OntologyQueryRuleRow[],
  maxRecords: number,
): OntologyContextPacket['records'] {
  const records: OntologyContextPacket['records'] = [];
  for (const row of facts) {
    records.push({
      recordId: row.source.recordId,
      moduleId: row.module.id,
      recordType: 'fact',
      statement: boundedText(row.statement),
      version: row.source.version,
      citation: row.citation,
      confidence: row.match === 'matched' ? 0.9 : 0.5,
    });
  }
  for (const row of rules) {
    records.push({
      recordId: row.source.recordId,
      moduleId: row.module.id,
      recordType: 'rule',
      statement: boundedText(row.conversationGuidance || row.requirement),
      version: row.source.version,
      citation: row.citation,
      confidence: row.match === 'matched' ? 0.9 : row.match === 'unknown' ? 0.4 : 0.5,
    });
  }
  const seen = new Set<string>();
  return records.filter(row => {
    const key = `${row.moduleId}/${row.recordId}@${row.version}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, maxRecords);
}

async function buildOntologyPacket(
  input: CognitionContextRequest,
  deps: BuildCognitionContextDeps,
  now: Date,
): Promise<OntologyContextPacket> {
  if (input.mode === 'strict_kb') {
    return { query: input.query, modules: [], records: [], degradationReason: 'disabled_by_mode' };
  }
  const query = deps.runOntologyTaskQuery || runOntologyTaskQuery;
  try {
    const result = await query({
      userId: input.userId,
      query: input.query,
      at: now.toISOString().slice(0, 10),
      purpose: 'kb_qa',
      context: {
        ...(input.spaceId ? { workspaceId: input.spaceId } : {}),
        ...(input.agentId ? { agentId: input.agentId } : {}),
        taskText: input.query,
        operation: 'inspect',
      },
      limits: {
        maxRecords: Math.max(10, input.maxOntologyRecords ?? 8) * 4,
        maxFacts: Math.max(10, input.maxOntologyRecords ?? 8) * 3,
        maxRules: Math.max(4, input.maxOntologyRecords ?? 8),
      },
    });
    const records = recordsFromOntologyRows(result.facts, result.rules, input.maxOntologyRecords ?? 8);
    const permissionFiltered = result.scopeExcluded.ownerOnly.records
      + result.scopeExcluded.otherScope.records > 0;
    return {
      query: input.query,
      modules: result.modules.slice(0, 12).map(module => ({
        moduleId: module.id,
        title: boundedText(module.name, 200),
        version: result.revision,
        visibility: module.scope.kind,
      })),
      records,
      relations: result.conflicts.slice(0, 8).map(conflict => ({
        fromRecordId: conflict.sources[0]?.recordId || conflict.key,
        relation: 'conflicts-with' as const,
        toRecordId: conflict.sources[1]?.recordId || conflict.key,
      })),
      ...(records.length ? {} : { degradationReason: permissionFiltered ? 'permission_filtered' : 'ontology_empty' }),
    };
  } catch {
    // The unified context is fail-open at the bundle level: KB evidence can still
    // answer. Ontology failure is visible in degradation and must not hide scope errors.
    return {
      query: input.query,
      modules: [],
      records: [],
      degradationReason: 'query_error',
    };
  }
}

function assetType(asset: RecallAbilityAssetRecord): KstarContextPacket['applicableAssets'][number]['assetType'] {
  if (asset.type === 'rule') return 'rule';
  if (asset.type === 'fact') return 'fact';
  if (asset.type === 'skill_method') return 'skill';
  if (asset.type === 'template') return 'checklist';
  if (asset.type === 'cognition') return 'cognition';
  return 'method';
}

function relevanceScore(asset: RecallAbilityAssetRecord, query: string): number {
  const haystack = [
    asset.title,
    asset.statement,
    asset.value,
    ...(asset.tags || []),
    ...(asset.applicableWhen || []),
  ].filter(Boolean).join('\n').toLocaleLowerCase();
  const terms = query.toLocaleLowerCase().split(/[\s,.，。？?！!;；:：()（）\[\]{}]+/).filter(term => term.length > 1);
  if (!terms.length) return 0;
  return terms.reduce((score, term) => score + (haystack.includes(term) ? 1 : 0), 0) / terms.length;
}

function confidenceForAsset(asset: RecallAbilityAssetRecord): number {
  switch (asset.maturity) {
    case 'effectiveness_validated': return 0.9;
    case 'transfer_validated': return 0.8;
    case 'bud': return 0.6;
    default: return asset.lifecycleStatus === 'user_confirmed_unverified' ? 0.5 : 0.35;
  }
}

async function buildKstarPacket(
  input: CognitionContextRequest,
  deps: BuildCognitionContextDeps,
): Promise<KstarContextPacket> {
  if (input.mode === 'strict_kb') {
    return {
      query: input.query,
      applicableRules: [],
      applicableAssets: [],
      relatedPastTasks: [],
      forecasts: [],
      evidenceRefs: [],
      degradationReason: 'disabled_by_mode',
    };
  }
  const listAssets = deps.listAbilityAssets || listAbilityAssets;
  try {
    const assets = await listAssets(input.userId);
    const runtimeContext = {
      ...(input.spaceId ? { workspaceId: input.spaceId } : {}),
      ...(input.agentId ? { agentId: input.agentId } : {}),
      taskText: input.query,
      operation: 'inspect' as const,
    };
    const usable = assets
      .map(asset => ({ asset, eligibility: evaluateAssetRuntimeEligibility(asset, runtimeContext) }))
      .filter(row => row.eligibility.accessAllowed)
      .map(row => ({ ...row, score: relevanceScore(row.asset, input.query) }))
      .filter(row => row.score > 0)
      .sort((left, right) => right.score - left.score
        || confidenceForAsset(right.asset) - confidenceForAsset(left.asset))
      .slice(0, input.maxKstarAssets ?? 6);
    const applicableAssets = usable.map(({ asset }) => ({
      assetId: asset.id,
      assetType: assetType(asset),
      title: boundedText(asset.title, 200),
      statement: boundedText(asset.statement),
      version: asset.activeVersion || asset.version,
      citation: `kstar:${asset.id}@${asset.activeVersion || asset.version}`,
      confidence: confidenceForAsset(asset),
      status: asset.lifecycleStatus === 'user_confirmed_unverified' ? 'active' as const : 'candidate' as const,
      evidenceRefs: asset.evidenceRefs.map(ref => `${ref.kind}:${ref.id}`),
    }));
    return {
      query: input.query,
      applicableRules: [],
      applicableAssets,
      relatedPastTasks: [],
      forecasts: [],
      evidenceRefs: [...new Set(applicableAssets.flatMap(asset => asset.evidenceRefs))],
      ...(applicableAssets.length ? {} : { degradationReason: 'kstar_empty' }),
    };
  } catch {
    return {
      query: input.query,
      applicableRules: [],
      applicableAssets: [],
      relatedPastTasks: [],
      forecasts: [],
      evidenceRefs: [],
      degradationReason: 'query_error',
    };
  }
}

function estimatedTokens(text: string): number {
  // Coarse host-side budget guard. Exact provider tokenization must not run here.
  const cjk = (text.match(/[\u3400-\u9fff]/g) || []).length;
  const ascii = text.length - cjk;
  return Math.max(1, Math.round(cjk * 0.75 + ascii / 4));
}

function contextAsText(packet: UnifiedCognitionContextPacket): string {
  return JSON.stringify(packet);
}

export function formatCognitionContextPrompt(packet: UnifiedCognitionContextPacket): string {
  const intentLines = packet.intent ? [
    `- intent: ${packet.intent.intent}`,
    ...(packet.intent.problemType ? [`- problemType: ${packet.intent.problemType}`] : []),
    ...(packet.intent.concepts.length ? [`- concepts: ${packet.intent.concepts.join(', ')}`] : []),
  ] : [];
  const kbLines = packet.kb.chunks.map(chunk =>
    `- [KB] ${chunk.citation} score=${chunk.score.toFixed(4)}\n  ${chunk.text}`,
  );
  const ontologyLines = packet.ontology.records.map(record =>
    `- [Ontology] ${record.citation} ${record.statement}`,
  );
  const kstarLines = packet.kstar.applicableAssets.map(asset =>
    `- [KSTAR${asset.status === 'candidate' ? '/candidate' : ''}] ${asset.citation} ${asset.statement}`,
  );
  const graphNodes = packet.mathGraph?.nodes ?? [];
  const graphNodeById = new Map(graphNodes.map(node => [node.nodeId, node]));
  const graphNodeLines = graphNodes.map(node => {
    const status = node.status === 'approved' ? '' : '/candidate';
    return `- [Graph${status}] ${node.nodeType}: ${node.name} — ${node.statement ?? ''} [mathgraph:node:${node.nodeId}]`;
  });
  const graphEdgeLines = packet.mathGraph?.edges.map(edge => {
    const from = graphNodeById.get(edge.fromNodeId)?.name ?? edge.fromNodeId;
    const to = graphNodeById.get(edge.toNodeId)?.name ?? edge.toNodeId;
    const allEndpointNodes = [edge.fromNodeId, edge.toNodeId]
      .map(id => graphNodeById.get(id))
      .filter(Boolean) as typeof graphNodes;
    const status = allEndpointNodes.some(node => node.status !== 'approved') ? '/candidate' : '';
    return `- [Graph relation${status}] ${from} ${edge.relation} ${to}`;
  }) ?? [];
  const graphLines = [...graphNodeLines, ...graphEdgeLines];
  const degradationLines = Object.entries(packet.degradation)
    .filter(([, reason]) => Boolean(reason))
    .map(([source, reason]) => `- ${source}: ${reason}`);
  return [
    '## Unified cognition context',
    'Use only the evidence below for factual claims. Cite each claim with the exact marker.',
    intentLines.length ? ['Query understanding:', ...intentLines].join('\n') : '',
    packet.kb.noMaterial ? 'KB: no material.' : ['KB evidence:', ...kbLines].join('\n'),
    packet.ontology.records.length ? ['Ontology evidence:', ...ontologyLines].join('\n') : `Ontology: unavailable${packet.ontology.degradationReason ? ` (${packet.ontology.degradationReason})` : ''}.`,
    packet.kstar.applicableAssets.length ? ['KSTAR experience:', ...kstarLines].join('\n') : `KSTAR: unavailable${packet.kstar.degradationReason ? ` (${packet.kstar.degradationReason})` : ''}.`,
    packet.mathGraph?.nodes.length || packet.mathGraph?.edges.length ? ['Math knowledge graph (candidate unless marked approved):', ...graphLines].join('\n') : `Math graph: unavailable${packet.mathGraph?.degradationReason ? ` (${packet.mathGraph.degradationReason})` : ''}.`,
    degradationLines.length ? ['Degradation:', ...degradationLines].join('\n') : 'Degradation: none.',
    `Trace: ${packet.traceId}`,
  ].join('\n\n');
}

function emptyLocalGraph(userId: string): MathCandidateGraph {
  return {
    graphId: `math-graph:${userId}:math-calculus`,
    userId,
    domain: 'math-calculus',
    status: 'empty',
    nodes: [],
    edges: [],
    evidence: [],
    traversal: [],
    citations: [],
    degradationReason: 'graph_unavailable',
    tokenEstimate: 0,
  };
}

export async function buildCognitionKBContext(
  input: CognitionContextRequest,
  deps: BuildCognitionContextDeps = {},
): Promise<UnifiedCognitionContextPacket> {
  const now = deps.now ? deps.now() : new Date();
  const understanding = analyzeMathQuery(input.query);
  const [kbResult, ontologyPacket, kstarPacket, mathGraphResult] = await Promise.all([
    (deps.askMaterials || askMaterials)({
      userId: input.userId,
      ...(input.spaceId ? { spaceId: input.spaceId } : {}),
      ...(input.dir ? { dir: input.dir } : {}),
      ...(input.cid && input.mode !== 'strict_kb' ? { cid: input.cid, attachments: true } : {}),
      query: input.query,
      k: input.maxKbChunks ?? 8,
    }),
    buildOntologyPacket(input, deps, now),
    buildKstarPacket(input, deps),
    input.mode === 'strict_kb'
      ? Promise.resolve(undefined as MathCandidateGraph | undefined)
      : (deps.retrieveMathGraph || retrieveLocalMathGraph)({
          userId: input.userId,
          domain: 'math-calculus',
          query: input.query,
          seedLabels: [understanding.problemType, ...understanding.concepts].filter(Boolean),
          maxNodes: 12,
          maxHops: 1,
          maxEdges: 20,
          includeCandidate: true,
        }).catch(() => emptyLocalGraph(input.userId)),
  ]);
  const kb = kbPacketFromHits(input, kbResult);
  const mathGraph = input.mode === 'strict_kb'
    ? undefined
    : mathGraphResult ?? emptyLocalGraph(input.userId);
  const packet: UnifiedCognitionContextPacket = {
    schemaVersion: 2,
    userId: input.userId,
    traceId: input.traceId ?? randomUUID(),
    mode: input.mode,
    query: input.query,
    intent: understanding,
    kb,
    ontology: ontologyPacket,
    kstar: kstarPacket,
    mathGraph,
    citations: {
      kb: kb.chunks.map(chunk => chunk.citation),
      ontology: ontologyPacket.records.map(record => record.citation),
      kstar: kstarPacket.applicableAssets.map(asset => asset.citation),
      mathGraph: mathGraph?.citations ?? [],
    },
    receipts: {
      readReceiptIds: [
        ...kb.chunks.map(chunk => `kb-read:${chunk.chunkId}`),
        ...ontologyPacket.records.map(record => `ontology-read:${record.citation}`),
        ...(mathGraph?.nodes.map(node => `math-graph-node-read:${node.nodeId}`) ?? []),
        ...(mathGraph?.edges.map(edge => `math-graph-edge-read:${edge.edgeId}`) ?? []),
      ],
      injectionReceiptIds: kstarPacket.applicableAssets.map(asset => `kstar-inject:${asset.citation}`),
      graphReadReceiptIds: mathGraph?.nodes.map(node => `math-graph-read:${node.nodeId}`) ?? [],
    },
    degradation: {
      ...(kb.noMaterial && kb.reason ? { kb: kb.reason } : {}),
      ...(ontologyPacket.degradationReason ? { ontology: ontologyPacket.degradationReason } : {}),
      ...(kstarPacket.degradationReason ? { kstar: kstarPacket.degradationReason } : {}),
      ...(mathGraph?.degradationReason ? { mathGraph: mathGraph.degradationReason } : {}),
    },
    tokenBudget: {
      kb: estimatedTokens(JSON.stringify(kb)),
      ontology: estimatedTokens(JSON.stringify(ontologyPacket)),
      kstar: estimatedTokens(JSON.stringify(kstarPacket)),
      mathGraph: estimatedTokens(JSON.stringify(mathGraph ?? {})),
      total: estimatedTokens(contextAsText({ kb, ontology: ontologyPacket, kstar: kstarPacket, mathGraph } as UnifiedCognitionContextPacket)),
    },
  };
  if (input.taskRunId && deps.recordTrace) {
    try {
      await deps.recordTrace({
        userId: input.userId,
        traceId: packet.traceId,
        taskRunId: input.taskRunId,
        entry: input.mode === 'core_agent' ? 'core_agent' : input.mode === 'kb_agent' ? 'kbqa_agent' : 'kbqa_strict',
        mode: input.mode,
        eventType: 'context_built',
        query: input.query,
        packet,
      });
    } catch (error) {
      log.warn('cognition context trace write failed', { traceId: packet.traceId, error: (error as Error).message });
    }
  }
  return packet;
}

export type CognitionAnswerVerificationStatus =
  | 'pass'
  | 'low-confidence'
  | 'strip-citations';

export interface CognitionAnswerVerification {
  status: CognitionAnswerVerificationStatus;
  hallucinatedCitations: string[];
  unsupportedSourceTypes: Array<'kb' | 'ontology' | 'kstar' | 'mathGraph'>;
}

function extractUnifiedCitations(answer: string): { kb: string[]; ontology: string[]; kstar: string[]; mathGraph: string[] } {
  const kb = [...new Set([...answer.matchAll(/([A-Za-z0-9._\-/\u3400-\u9fff]+)#chunk\s*(\d+)/g)]
    .map(match => `${match[1]}#chunk ${match[2]}`))];
  const ontology = [...new Set([...answer.matchAll(/\[\[?(ontology:[^\]\n]+)\]?\]?/gi)]
    .map(match => match[1]))];
  const kstar = [...new Set([...answer.matchAll(/\[?(kstar:[^\]\s,，。;；)]+)/gi)]
    .map(match => match[1]))];
  const mathGraph = [...new Set([...answer.matchAll(/\[?(mathgraph:(?:node|edge):[^\]\s,，。;；)]+)/gi)]
    .map(match => match[1]))];
  return { kb, ontology, kstar, mathGraph };
}

/** Deterministic citation reconciliation across the three unified sources.
 * Semantic claim judging remains caller-specific; this catches fake citations
 * before the answer reaches the knowledge workbench. */
export function verifyCognitionAnswer(
  answer: string,
  packet: Pick<UnifiedCognitionContextPacket, 'citations'>,
): CognitionAnswerVerification {
  const cited = extractUnifiedCitations(answer);
  const normalize = (value: string) => value.replace(/^\[\[?/, '').replace(/\]\]?$/, '');
  const allowed = {
    kb: new Set(packet.citations.kb),
    ontology: new Set(packet.citations.ontology.map(normalize)),
    kstar: new Set(packet.citations.kstar.map(normalize)),
    mathGraph: new Set(packet.citations.mathGraph ?? []),
  };
  const hallucinatedCitations = [
    ...cited.kb.filter(citation => !allowed.kb.has(citation)),
    ...cited.ontology.map(normalize).filter(citation => !allowed.ontology.has(citation)),
    ...cited.kstar.map(normalize).filter(citation => !allowed.kstar.has(citation)),
    ...cited.mathGraph.filter(citation => !allowed.mathGraph.has(citation)),
  ];
  const unsupportedSourceTypes: CognitionAnswerVerification['unsupportedSourceTypes'] = [];
  if (cited.kb.length && !allowed.kb.size) unsupportedSourceTypes.push('kb');
  if (cited.ontology.length && !allowed.ontology.size) unsupportedSourceTypes.push('ontology');
  if (cited.kstar.length && !allowed.kstar.size) unsupportedSourceTypes.push('kstar');
  if (cited.mathGraph.length && !(packet.citations.mathGraph?.length)) unsupportedSourceTypes.push('mathGraph');
  const status: CognitionAnswerVerificationStatus = hallucinatedCitations.length || unsupportedSourceTypes.length
    ? 'strip-citations'
    : packet.citations.kb.length || packet.citations.ontology.length || packet.citations.kstar.length || packet.citations.mathGraph?.length
      ? 'pass'
      : 'low-confidence';
  return { status, hallucinatedCitations, unsupportedSourceTypes };
}
