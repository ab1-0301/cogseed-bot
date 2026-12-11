import { z } from 'zod';
import { invokeContract } from './bridge';

const episodeRow = z.object({
  id: z.string(),
  createdAt: z.string().optional(),
  status: z.string().optional(),
  goal: z.string().optional(),
  summary: z.string().optional(),
});

const listContract = {
  channel: 'kstar.episodes.list',
  result: z.object({
    ok: z.literal(true),
    total: z.number(),
    episodes: z.array(episodeRow),
  }),
} as const;

const episodeContract = {
  channel: 'recall.kstar.episode.read',
  result: z.object({
    ok: z.literal(true),
    episode: z.object({
      id: z.string(),
      goal: z.string().optional(),
      status: z.string().optional(),
      finalText: z.string().optional(),
      sessionId: z.string().optional(),
      traceRef: z.union([z.object({ taskId: z.string() }), z.object({ conversationId: z.string() })]).optional(),
      at: z.string().optional(),
    }),
    review: z.object({
      expectedResult: z.string().optional(),
      actualResult: z.string().optional(),
      lesson: z.string().optional(),
      outcome: z.string().optional(),
      attribution: z.string().optional(),
      confidence: z.number().optional(),
    }).nullable(),
  }),
} as const;

const reviewContract = {
  channel: 'kstar.review.read',
  result: z.object({
    ok: z.literal(true),
    review: z.object({
      reviewState: z.enum(['inferred', 'needs_confirmation', 'confirmed', 'unknown']).optional(),
      expectedResult: z.string().optional(),
      actualResult: z.string().optional(),
      canConfirm: z.boolean().optional(),
      lesson: z.string().optional(),
      outcome: z.string().optional(),
      attribution: z.string().optional(),
      confidence: z.number().optional(),
      revision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    }).nullable(),
  }),
} as const;

const traceContract = {
  channel: 'kstar.trace.read',
  result: z.object({
    ok: z.literal(true),
    trace: z.object({
      conversationId: z.string(),
      taskId: z.string().optional(),
      nodes: z.array(z.object({
        stage: z.string(), status: z.string(), at: z.string().optional(),
        primaryId: z.string().optional(), parentId: z.string().optional(),
        source: z.string().optional(), summary: z.string().optional(),
        errorCode: z.string().optional(), degradedReason: z.string().optional(),
      }).passthrough()),
      generatedAt: z.string().optional(),
    }).passthrough(),
  }),
} as const;

const confirmContract = {
  channel: 'kstar.review.confirm',
  result: z.object({ ok: z.literal(true), revision: z.string().regex(/^[a-f0-9]{64}$/) }),
} as const;

export type KstarEpisodeRow = z.output<typeof episodeRow>;
export type KstarEpisodeDetail = z.output<typeof episodeContract.result>['episode'];
export type KstarEpisodeReview = z.output<typeof episodeContract.result>['review'];
export type KstarReviewState = z.output<typeof reviewContract.result>['review'];
export type KstarTrace = z.output<typeof traceContract.result>['trace'];
export type KstarVerdict = 'met' | 'partial' | 'not_met' | 'skip';

export async function listKstarEpisodes(limit = 50) {
  return invokeContract(listContract, { limit });
}

export async function readKstarEpisode(episodeId: string) {
  return invokeContract(episodeContract, { episodeId });
}

export async function readKstarReviewState(episodeId: string) {
  return invokeContract(reviewContract, { episodeId });
}

export async function readKstarTrace(ref: NonNullable<KstarEpisodeDetail['traceRef']>) {
  return (await invokeContract(traceContract, ref)).trace;
}

export async function confirmKstarReview(episodeId: string, verdict: KstarVerdict, expectedRevision: string, reason?: string) {
  return invokeContract(confirmContract, { episodeId, verdict, expectedRevision, ...(reason ? { reason } : {}) });
}

const knowledgeAsset = z.object({
  id: z.string(), title: z.string(), statement: z.string(), scope: z.string(),
  status: z.string(), version: z.string(), activeVersion: z.string().optional(),
  home: z.string().optional(),
  ontologyRefs: z.array(z.object({ recordId: z.string().optional(), moduleId: z.string().optional() })).optional(),
});

const knowledgeVersions = z.array(z.object({
  version: z.string(), at: z.string(),
  snapshot: z.object({ title: z.string(), statement: z.string() }),
}));
const usageReceipts = z.array(z.object({
  id: z.string(), assetVersion: z.string(), taskRunId: z.string(),
  status: z.string(), boundary: z.string(), createdAt: z.string(),
}));
const sourceRef = z.object({ id: z.string(), kind: z.string(), title: z.string().optional() });
const chainSchema = z.object({
  sourceRefs: z.array(sourceRef), usedInSessions: z.number(),
  withheld: z.array(z.object({ reason: z.string(), at: z.string() })),
});
const assetEvidence = z.object({
  ref: sourceRef,
  state: z.enum(['available', 'unavailable', 'missing', 'unrecorded', 'read_failed', 'changed', 'ambiguous', 'unmatched']),
  title: z.string().optional(),
  excerpt: z.string().optional(),
  location: z.object({ startLine: z.number().int().positive(), endLine: z.number().int().positive() }).optional(),
});

export type KnowledgeAsset = z.output<typeof knowledgeAsset>;
export type KnowledgeDetail = Awaited<ReturnType<typeof readKnowledgeDetail>>;
export type KnowledgeAssetEvidence = z.output<typeof assetEvidence>;
export type ArchiveKnowledgeCommand = {
  commandId: string;
  expectedRevision: number;
  actions: [{ intent: 'archive'; recordId: string; expectedVersion: number; sourceLabel: string }];
};

export async function listKnowledgeAssets() {
  const contract = { channel: 'cognition.assets.list', result: z.object({ assets: z.array(knowledgeAsset) }) };
  return (await invokeContract(contract, {})).assets;
}

export async function readKnowledgeDetail(assetId: string) {
  const payload = { assetId };
  const [{ asset }, { versions }, { items }, { chain }] = await Promise.all([
    invokeContract({ channel: 'cognition.assets.read', result: z.object({ asset: knowledgeAsset }) }, payload),
    invokeContract({ channel: 'cognition.assets.versions.list', result: z.object({ versions: knowledgeVersions }) }, payload),
    invokeContract({ channel: 'cognition.assets.usage.list', result: z.object({ items: usageReceipts }) }, payload),
    invokeContract({ channel: 'recall.cognitionChain.read', result: z.object({ chain: chainSchema }) }, payload),
  ]);
  if (asset.id !== assetId) throw new Error('Knowledge service returned another asset');
  return { asset, versions, items, chain };
}

export async function readKnowledgeAssetEvidence(assetId: string): Promise<KnowledgeAssetEvidence[]> {
  const { items } = await invokeContract({
    channel: 'recall.reviewEvidence.read', result: z.object({ ok: z.literal(true), items: z.array(assetEvidence) }),
  }, { assetId });
  return items;
}

const ontologyRecord = z.object({
  id: z.string(), status: z.string(), version: z.number().int().positive(),
  source: z.object({ refs: z.array(sourceRef).optional() }),
});

export async function prepareKnowledgeArchive(asset: KnowledgeAsset, sourceLabel: string, isCurrent: () => boolean) {
  const { ontology } = await invokeContract({
    channel: 'cognition.ontology.snapshot',
    result: z.object({ ontology: z.object({ revision: z.number().int().nonnegative(), records: z.record(ontologyRecord) }) }),
  }, {});
  const record = ontology.records[asset.id];
  if (!isCurrent() || !record || record.status !== 'active' || String(record.version) !== asset.version) return null;
  const command: ArchiveKnowledgeCommand = {
    commandId: `archive-${crypto.randomUUID()}`,
    expectedRevision: ontology.revision,
    actions: [{ intent: 'archive', recordId: record.id, expectedVersion: record.version, sourceLabel }],
  };
  const preview = await invokeContract({
    channel: 'cognition.ontology.command.preview',
    result: z.object({ changes: z.array(ontologyRecord) }),
  }, { command });
  if (!preview.changes.some(row => row.id === asset.id && row.status === 'archived')) {
    throw new Error('Archive preview did not include the selected record');
  }
  return command;
}

export async function archiveKnowledgeAsset(command: ArchiveKnowledgeCommand) {
  await invokeContract({
    channel: 'cognition.ontology.command.commit', result: z.object({
      receipt: z.object({ commandId: z.literal(command.commandId), changedIds: z.array(z.string()) }),
    }),
  }, { command });
}
