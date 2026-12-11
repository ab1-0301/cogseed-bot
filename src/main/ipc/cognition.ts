import { readKstarEpisode } from '../features/kstar/episode-store';
import { readKstarReview } from '../features/kstar/review-service';
import { confirmKstarReview, KstarReviewChangedError, kstarReviewRevision } from '../features/kstar/task-closure';
import { readKstarTrace, resolveKstarEpisodeTraceRef } from '../features/kstar/trace';
import { captureSessionAccountGuard } from '../model/core-agent/session-store';
import { changeOntologyModuleLifecycle, commitOntologyCommand, previewOntologyCommand, readOntologyView, archiveOntologyHistory } from '../features/cognition/ontology/service';
import { previewOntologyAccessPromotion, promoteOntologyAccess } from '../features/cognition/ontology/access-promotion';
import { editOntologyDocument } from '../features/cognition/ontology/document-edit';
import { buildOntologyExport } from '../features/cognition/ontology/export';
import { listOntologyUsageReceipts } from '../features/cognition/ontology/usage-receipt';
import { listGraphSnapshotEntries, type OntologyGraphScope } from '../features/cognition/ontology/graph-snapshot';
import { SYSTEM_ONTOLOGY_MODULE_IDS } from '../features/cognition/skill-home';
import { requestGraphGeneration } from '../features/cognition/ontology/graph-generation';
import { ontologyRecordsKnownAt, searchOntologyRecords } from '../features/cognition/ontology/query';
import { OntologyError } from '../features/cognition/ontology/model';
import {
  buildOntologyMdGraph,
  createOntologyMd,
  ensureOntologyMdMigrated,
  listOntologiesMd,
  mutateOntologyMd,
  OntologyMdError,
  readOntologyMd,
  readOntologyMdVersion,
  rollbackOntologyMd,
  saveOntologyMd,
  searchOntologiesMd,
  setOntologyMdStatus,
  type OntologyMdAccess,
  type OntologyMdMutation,
  type OntologyMdScope,
} from '../features/cognition/ontology-md';
import { getCurrentUiLang, getRendererTables } from '../i18n';
import { safeId } from '../storage';
import { BrowserWindow, dialog } from 'electron';

interface IpcContext {
  userId: string;
}

type Payload = Record<string, unknown>;

function positiveInteger(value: unknown, field: string, fallback: number): number {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error(`invalid cognition ${field}`);
  return parsed;
}

/** Archive bounds allow 0 (trim everything) but never negative or oversized. */
function nonNegativeInteger(value: unknown, field: string, fallback: number, maximum: number): number {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > maximum) throw new OntologyError('invalid_input', `invalid ${field}`);
  return parsed;
}

const ONTOLOGY_ERROR_DETAIL_NUMBERS = ['limit', 'current', 'receipts', 'history', 'entries', 'submitted'] as const;
const ONTOLOGY_ERROR_REMEDIES = new Set(['archive_history', 'export_and_split']);

/** Only ontology capacity diagnostics may cross the IPC boundary, and only
 * fixed non-negative counts plus a known remedy token. No messages or paths. */
export function ontologyErrorDetails(channel: string, error: unknown): Record<string, unknown> | undefined {
  if (!channel.startsWith('cognition.ontology.') && !channel.startsWith('cognition.ontologyMd.')) return undefined;
  const details = (error as { details?: unknown })?.details;
  if (!details || typeof details !== 'object' || Array.isArray(details)) return undefined;
  const source = details as Record<string, unknown>;
  const bounded: Record<string, unknown> = {};
  for (const key of ONTOLOGY_ERROR_DETAIL_NUMBERS) {
    const value = source[key];
    if (Number.isSafeInteger(value) && Number(value) >= 0) bounded[key] = value;
  }
  if (typeof source.remedy === 'string' && ONTOLOGY_ERROR_REMEDIES.has(source.remedy)) bounded.remedy = source.remedy;
  return Object.keys(bounded).length ? bounded : undefined;
}

function ontologyId(value: unknown, field: string): string {
  if (!safeId(value) || typeof value !== 'string' || value.length > 160) throw new OntologyError('invalid_input', `invalid ${field}`);
  return value;
}
function ontologyText(value: unknown, field: string, max = 500): string {
  if (typeof value !== 'string' || value.trim().length > max) throw new OntologyError('invalid_input', `invalid ${field}`);
  return value.trim();
}
function ontologyModuleIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 20) throw new OntologyError('invalid_input', 'invalid ontology module selection');
  return [...new Set(value.map(id => ontologyId(id, 'ontology module id')))];
}

function ontologyRevision(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new OntologyError('invalid_input', 'invalid knowledge revision');
  return parsed;
}

// 旧版 CognitionAsset 的全部自有入口（list/get/create/evidence.add/confirm/
// defer/reuse/capture）已下线：list 由 ipc/index.ts 以能力资产语义注册；
// 正式候选生产者走 recall.candidates.save 主链。
export const invokeHandlers = {
  'recall.kstar.episode.read': async ({ episodeId }: Payload, ctx: IpcContext) => {
    if (typeof episodeId !== 'string' || !safeId(episodeId)) throw new Error('invalid kstar episode id');
    const episode = await readKstarEpisode(ctx.userId, episodeId);
    if (!episode) throw new Error('kstar episode not found');
    let review: { expectedResult?: string; actualResult?: string; outcome?: string; attribution?: string; confidence?: number; lesson?: string } | null = null;
    try {
      const record = await readKstarReview(ctx.userId, episodeId);
      if (record) {
        review = {
          ...(record.lesson !== undefined && String(record.lesson || '').trim() ? { lesson: String(record.lesson).slice(0, 600) } : {}),
          ...(record.expectedResult !== undefined ? { expectedResult: String(record.expectedResult).slice(0, 400) } : {}),
          ...(record.actualResult !== undefined ? { actualResult: String(record.actualResult).slice(0, 400) } : {}),
          ...(record.outcome !== undefined ? { outcome: String(record.outcome) } : {}),
          ...(record.attribution !== undefined ? { attribution: String(record.attribution) } : {}),
          ...(record.confidence !== undefined ? { confidence: Number(record.confidence) } : {}),
        };
      }
    } catch {
      // 复盘记录缺席只少一截展示，不阻断 episode 详情。
    }
    const traceRef = await resolveKstarEpisodeTraceRef(ctx.userId, episode);
    return {
      ok: true,
      episode: {
        id: episode.id,
        traceRef,
        goal: String(episode.t?.userGoal || '').slice(0, 400),
        status: String(episode.r?.status || ''),
        finalText: String(episode.r?.finalText || '').slice(0, 600),
        sessionId: String(episode.sessionId || ''),
        at: String(episode.createdAt || ''),
      },
      review,
    };
  },
  'kstar.review.confirm': async ({ episodeId, verdict, reason, expectedRevision }: Payload, ctx: IpcContext) => {
    if (typeof episodeId !== 'string' || !safeId(episodeId) || !['met', 'partial', 'not_met', 'skip'].includes(String(verdict))) {
      return { ok: false, error: 'invalid kstar review input' };
    }
    if (reason !== undefined && (typeof reason !== 'string' || reason.length > 1_000)) {
      return { ok: false, error: 'invalid kstar review input' };
    }
    if (expectedRevision !== undefined && (typeof expectedRevision !== 'string' || !/^[a-f0-9]{64}$/.test(expectedRevision))) {
      return { ok: false, error: 'invalid kstar review revision' };
    }
    try {
      const assertCurrent = typeof expectedRevision === 'string' ? captureSessionAccountGuard(ctx.userId) : undefined;
      const result = await confirmKstarReview(ctx.userId, episodeId, {
        ...(assertCurrent && typeof expectedRevision === 'string' ? { expectedRevision, isCurrent: () => { assertCurrent(); return true; } } : {}),
        verdict: verdict as 'met' | 'partial' | 'not_met' | 'skip',
        ...(typeof reason === 'string' && reason.trim() ? { reason: reason.trim() } : {}),
      });
      return { ok: true, ...(assertCurrent && result.review ? { revision: kstarReviewRevision(result.episode, result.review) } : {}) };
    } catch (error) {
      return { ok: false, error: (error as Error).message, ...(error instanceof KstarReviewChangedError ? { code: 'E_KSTAR_REVIEW_CHANGED' } : {}) };
    }
  },
  'kstar.review.read': async ({ episodeId }: Payload, ctx: IpcContext) => {
    if (typeof episodeId !== 'string' || !safeId(episodeId)) return { ok: false, error: 'invalid kstar review episode id' };
    try {
      const review = await readKstarReview(ctx.userId, episodeId);
      if (!review) return { ok: true, review: null };
      const episode = await readKstarEpisode(ctx.userId, episodeId);
      const canConfirm = review.reviewState === 'needs_confirmation' && review.reviewStatus !== 'skipped';
      return { ok: true, review: {
        reviewState: review.reviewState,
        expectedResult: review.expectedResult,
        actualResult: review.actualResult,
        lesson: review.lesson,
        outcome: review.outcome,
        attribution: review.attribution,
        confidence: review.confidence,
        canConfirm: Boolean(episode && canConfirm),
        revision: episode ? kstarReviewRevision(episode, review) : undefined,
      } };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  },
  'kstar.trace.read': async ({ conversationId, taskId }: Payload, ctx: IpcContext) => {
    if ((conversationId === undefined && taskId === undefined)
      || (conversationId !== undefined && (typeof conversationId !== 'string' || !safeId(conversationId)))
      || (taskId !== undefined && (typeof taskId !== 'string' || !safeId(taskId)))) return { ok: false, error: 'invalid kstar trace input' };
    try {
      return { ok: true, trace: await readKstarTrace(ctx.userId, {
        ...(typeof conversationId === 'string' ? { conversationId } : {}),
        ...(typeof taskId === 'string' ? { taskId } : {}),
      }) };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  },
  // 本体页面直接消费统一认知主档；保存和预览共用同一领域命令，不再写旧图谱文件。
  'cognition.ontology.module.lifecycle': async (payload: Payload, ctx: IpcContext) => {
    if (typeof payload.moduleId !== 'string' || !safeId(payload.moduleId) || (payload.intent !== 'archive' && payload.intent !== 'delete' && payload.intent !== 'restore')
      || typeof payload.expectedRevision !== 'number' || !Number.isSafeInteger(payload.expectedRevision) || payload.expectedRevision < 0
      || typeof payload.expectedVersion !== 'number' || !Number.isSafeInteger(payload.expectedVersion) || payload.expectedVersion < 1)
      throw new OntologyError('invalid_input', 'invalid module lifecycle request');
    return changeOntologyModuleLifecycle(ctx.userId, { moduleId: payload.moduleId, intent: payload.intent, expectedRevision: payload.expectedRevision, expectedVersion: payload.expectedVersion });
  },
  'cognition.ontology.snapshot': async (_payload: Payload, ctx: IpcContext) => ({
    ontology: await readOntologyView(ctx.userId),
    graphSnapshots: await listGraphSnapshotEntries(ctx.userId),
    systemModuleIds: [...SYSTEM_ONTOLOGY_MODULE_IDS],
  }),
  'cognition.knowledge.resolve': async (payload: Payload, ctx: IpcContext) => {
    const id = String(payload.assetId || payload.id || '');
    if (id.startsWith('md:') || id.startsWith('md-rule:') || id.startsWith('md-entity:') || id.startsWith('md-concept:')) {
      const { resolveOntologyMdDeepLink } = await import('../features/cognition/harness/cognition-harness');
      return { target: resolveOntologyMdDeepLink(ctx.userId, id) };
    }
    const valid = safeId(id) || (id.startsWith('skill:') && safeId(id.slice(6)));
    if (!valid) throw new OntologyError('invalid_input', 'invalid knowledge id');
    const { resolveKnowledgeTarget } = await import('../features/cognition/object-compat');
    return { target: resolveKnowledgeTarget(ctx.userId, id) ?? null };
  },
  'cognition.ontology.graph.snapshot': async (_payload: Payload, ctx: IpcContext) => ({
    entries: await listGraphSnapshotEntries(ctx.userId),
  }),
  'cognition.ontology.graph.generate': async (payload: Payload, ctx: IpcContext) => {
    const scope: OntologyGraphScope = payload.scope === 'global'
      ? { kind: 'global' }
      : payload.scope === 'module'
        ? { kind: 'module', moduleId: ontologyId(payload.moduleId, 'module id') }
        : (() => { throw new OntologyError('invalid_input', 'invalid ontology graph scope'); })();
    const at = payload.at === undefined ? undefined : ontologyText(payload.at, 'graph date', 10);
    const contentScale = payload.contentScale === 'schema' ? 'schema' : 'instances';
    const entry = await requestGraphGeneration({ userId: ctx.userId, scope, ...(at ? { at } : {}), contentScale });
    return { entry };
  },
  'cognition.ontology.document.edit': async (payload: Payload, ctx: IpcContext) => editOntologyDocument(ctx.userId, payload),
  'cognition.ontology.search': async (payload: Payload, ctx: IpcContext) => ({
    results: searchOntologyRecords(await readOntologyView(ctx.userId), ontologyText(payload.query, 'query', 200),
      typeof payload.moduleId === 'string' && payload.moduleId ? ontologyId(payload.moduleId, 'module id') : undefined),
  }),
  'cognition.ontology.history.get': async (payload: Payload, ctx: IpcContext) => {
    const doc = await readOntologyView(ctx.userId), recordId = ontologyId(payload.recordId, 'record id');
    const limit = Math.min(500, positiveInteger(payload.limit, 'history limit', 100));
    const record = doc.records[recordId];
    if (!record) throw new OntologyError('not_found', 'ontology record unavailable');
    const relatedIds = new Set([recordId]);
    if (record?.kind === 'entity') for (const item of Object.values(doc.records)) {
      if (item.kind === 'assertion' && (item.subjectId === recordId || item.object.kind === 'entity' && item.object.id === recordId)) relatedIds.add(item.id);
    }
    const allHistory = doc.history.filter(row => relatedIds.has(row.after.id));
    const history = allHistory.slice(-limit).reverse();
    const usage = (await listOntologyUsageReceipts(ctx.userId)).filter(row => relatedIds.has(row.recordId)).slice(-limit).reverse();
    const version = payload.version === undefined ? undefined : positiveInteger(payload.version, 'record version', 1);
    const snapshot = version === undefined || version === record?.version ? record
      : [...doc.history].reverse().find(row => row.after.id === recordId && row.after.version === version)?.after;
    if (version !== undefined && !snapshot) throw new OntologyError('not_found', 'ontology version unavailable');
    return { history, record: snapshot || null, usage, historyTruncated: allHistory.length > limit };
  },
  'cognition.ontology.history.archive': async (payload: Payload, ctx: IpcContext) => archiveOntologyHistory(
    ctx.userId,
    nonNegativeInteger(payload.keepHistory, 'history keep', 500, 100000),
    nonNegativeInteger(payload.keepReceipts, 'receipt keep', 500, 20000),
  ),
  'cognition.ontology.command.preview': async (payload: Payload, ctx: IpcContext) => {
    const outcome = previewOntologyCommand(ctx.userId, payload.command);
    return { receipt: outcome.receipt, duplicate: outcome.duplicate,
      changes: outcome.receipt.changedIds.map(id => outcome.document.records[id]) };
  },
  'cognition.ontology.command.commit': async (payload: Payload, ctx: IpcContext) => commitOntologyCommand(ctx.userId, payload.command),
  'cognition.ontology.access.preview': async (payload: Payload, ctx: IpcContext) => previewOntologyAccessPromotion(ctx.userId, ontologyModuleIds(payload.moduleIds)),
  'cognition.ontology.access.promote': async (payload: Payload, ctx: IpcContext) => promoteOntologyAccess(ctx.userId, ontologyModuleIds(payload.moduleIds)),
  'cognition.ontology.export': async (payload: Payload, ctx: IpcContext) => {
    const moduleId = payload.moduleId !== undefined ? ontologyId(payload.moduleId, 'ontology module id') : undefined;
    const { json, bytes } = await buildOntologyExport(ctx.userId, moduleId);
    const base = (moduleId ? moduleId : 'ontology').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40) || 'ontology';
    const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    const labels = getRendererTables()[getCurrentUiLang()];
    const options = { title: labels['ontologyWorkspace.exportDialogTitle'] || 'Export ontology JSON snapshot',
      defaultPath: `cogseed-ontology-${base}-${Date.now()}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }] };
    const result = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return { ok: true, canceled: true };
    const fs = await import('node:fs');
    fs.writeFileSync(result.filePath, json, 'utf-8');
    return { ok: true, canceled: false, filePath: result.filePath, bytes };
  },
  // ── Markdown-first 本体（ONTOLOGY.md）新内核接口 ──
  'cognition.ontologyMd.list': async (payload: Payload, ctx: IpcContext) => {
    const account = captureSessionAccountGuard(ctx.userId);
    const migration = await ensureOntologyMdMigrated(ctx.userId, account);
    account();
    const includeArchived = payload.includeArchived === true;
    const items = listOntologiesMd(ctx.userId, { includeArchived });
    return { items, migration };
  },
  'cognition.ontologyMd.read': async (payload: Payload, ctx: IpcContext) => {
    const account = captureSessionAccountGuard(ctx.userId);
    await ensureOntologyMdMigrated(ctx.userId, account);
    account();
    const id = ontologyId(payload.id, 'ontology id');
    const doc = readOntologyMd(ctx.userId, id);
    if (!doc) throw new OntologyMdError('not_found', 'ontology not found');
    return { doc };
  },
  'cognition.ontologyMd.create': async (payload: Payload, ctx: IpcContext) => {
    const account = captureSessionAccountGuard(ctx.userId);
    await ensureOntologyMdMigrated(ctx.userId, account);
    account();
    const title = ontologyText(payload.title, 'title', 200);
    if (!title) throw new OntologyMdError('invalid_input', 'title is required');
    const description = payload.description === undefined ? '' : ontologyText(payload.description, 'description', 1000);
    const scope: OntologyMdScope = payload.scope === 'project' || payload.scope === 'workspace' ? payload.scope : 'personal';
    const scopeId = typeof payload.scopeId === 'string' && payload.scopeId.trim() ? ontologyId(payload.scopeId, 'scope id') : undefined;
    const access: OntologyMdAccess = payload.access === 'owner_only' ? 'owner_only' : 'task';
    const id = typeof payload.id === 'string' && payload.id.trim() ? ontologyId(payload.id, 'ontology id') : undefined;
    const markdown = typeof payload.markdown === 'string' ? payload.markdown : undefined;
    if (scope !== 'personal' && !scopeId) throw new OntologyMdError('invalid_input', 'scope id is required');
    const doc = await createOntologyMd(ctx.userId, { id, title, description, scope, scopeId, access, markdown, assertCurrent: account });
    return { doc };
  },
  'cognition.ontologyMd.save': async (payload: Payload, ctx: IpcContext) => {
    const account = captureSessionAccountGuard(ctx.userId);
    const id = ontologyId(payload.id, 'ontology id');
    if (typeof payload.markdown !== 'string') throw new OntologyMdError('invalid_input', 'markdown must be a string');
    const expectedVersion = payload.expectedVersion === undefined ? undefined : positiveInteger(payload.expectedVersion, 'expectedVersion', 1);
    const summary = typeof payload.summary === 'string' ? payload.summary.trim().slice(0, 200) : undefined;
    const expectedRaw = typeof payload.expectedRaw === 'string' ? payload.expectedRaw : undefined;
    const doc = await saveOntologyMd(ctx.userId, id, payload.markdown,
      { expectedVersion, expectedRaw, summary, actor: 'user', assertCurrent: account, preserveAuthority: true });
    return { doc };
  },
  'cognition.ontologyMd.mutate': async (payload: Payload, ctx: IpcContext) => {
    const account = captureSessionAccountGuard(ctx.userId);
    const id = ontologyId(payload.id, 'ontology id');
    const mutation = payload.mutation as OntologyMdMutation | undefined;
    if (!mutation || typeof mutation !== 'object'
      || !['upsertRule', 'deleteRule', 'upsertEntity', 'upsertConcept', 'toggleIssue', 'updateMeta'].includes(mutation.kind)) {
      throw new OntologyMdError('invalid_input', 'invalid mutation payload');
    }
    const expectedVersion = payload.expectedVersion === undefined ? undefined : positiveInteger(payload.expectedVersion, 'expectedVersion', 1);
    const doc = await mutateOntologyMd(ctx.userId, id, mutation,
      { expectedVersion, actor: 'user', assertCurrent: account, preserveAuthority: true });
    return { doc };
  },
  'cognition.ontologyMd.version': async (payload: Payload, ctx: IpcContext) => {
    const id = ontologyId(payload.id, 'ontology id');
    const version = positiveInteger(payload.version, 'version', 1);
    const markdown = readOntologyMdVersion(ctx.userId, id, version);
    if (markdown === null) throw new OntologyMdError('not_found', 'version not found');
    return { id, version, markdown };
  },
  'cognition.ontologyMd.rollback': async (payload: Payload, ctx: IpcContext) => {
    const account = captureSessionAccountGuard(ctx.userId);
    const id = ontologyId(payload.id, 'ontology id');
    const targetVersion = positiveInteger(payload.targetVersion, 'targetVersion', 1);
    const expectedVersion = payload.expectedVersion === undefined ? undefined : positiveInteger(payload.expectedVersion, 'expectedVersion', 1);
    const expectedRaw = typeof payload.expectedRaw === 'string' ? payload.expectedRaw : undefined;
    const doc = await rollbackOntologyMd(ctx.userId, id, targetVersion,
      { expectedVersion, expectedRaw, assertCurrent: account, preserveAuthority: true });
    return { doc };
  },
  'cognition.ontologyMd.lifecycle': async (payload: Payload, ctx: IpcContext) => {
    const account = captureSessionAccountGuard(ctx.userId);
    const id = ontologyId(payload.id, 'ontology id');
    const expectedVersion = payload.expectedVersion === undefined ? undefined : positiveInteger(payload.expectedVersion, 'expectedVersion', 1);
    const expectedRaw = typeof payload.expectedRaw === 'string' ? payload.expectedRaw : undefined;
    if (payload.intent === 'archive' || payload.intent === 'restore') return {
      doc: await setOntologyMdStatus(ctx.userId, id, payload.intent === 'archive' ? 'archived' : 'active', 'user',
        { expectedVersion, expectedRaw, assertCurrent: account }),
    };
    throw new OntologyMdError('invalid_input', 'invalid lifecycle intent');
  },
  'cognition.ontologyMd.search': async (payload: Payload, ctx: IpcContext) => {
    const account = captureSessionAccountGuard(ctx.userId);
    await ensureOntologyMdMigrated(ctx.userId, account);
    account();
    const query = ontologyText(payload.query, 'query', 200);
    const ontologyIdFilter = typeof payload.ontologyId === 'string' && payload.ontologyId.trim()
      ? ontologyId(payload.ontologyId, 'ontology id')
      : undefined;
    const includeArchived = payload.includeArchived === true;
    return { hits: searchOntologiesMd(ctx.userId, query, { includeArchived, ontologyId: ontologyIdFilter }) };
  },
  'cognition.ontologyMd.graph': async (payload: Payload, ctx: IpcContext) => {
    const account = captureSessionAccountGuard(ctx.userId);
    await ensureOntologyMdMigrated(ctx.userId, account);
    account();
    const ontologyIdFilter = typeof payload.ontologyId === 'string' && payload.ontologyId.trim()
      ? ontologyId(payload.ontologyId, 'ontology id')
      : undefined;
    return { graph: buildOntologyMdGraph(ctx.userId, ontologyIdFilter) };
  },
};
