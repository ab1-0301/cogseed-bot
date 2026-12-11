/**
 * Strangler Fig writeback bridge: keeps `<uid>/cloud/ontology/<id>/ONTOLOGY.md` synchronized
 * whenever Approvals (`candidate-service`), Nightly Scan (`scan/proposals`), KSTAR Evolution
 * (`evolution-ontology`), or Rollbacks commit through `commitOntologyCommand`.
 *
 * Guarded by `hasAnyOntologyMd(userId)`: untouched legacy unit tests that never created
 * `ONTOLOGY.md` are unaffected, while every migrated user workspace immediately sees approved
 * rules, entities, relations, facts, and concepts inside `ONTOLOGY.md` with version snapshots.
 */
import { createLogger } from '../../../logger';
import type { OntologyDocument, OntologyRecord } from '../ontology/model';
import type { OntologyMdDocument, OntologyMdFact, OntologyMdRelation, OntologyMdScope } from './model';
import { legacyModuleIdToMdId } from './migrate';
import {
  createOntologyMd,
  hasAnyOntologyMd,
  mutateOntologyMd,
  readOntologyMd,
  setOntologyMdStatus,
} from './store';

const log = createLogger('ontology-md.sync-bridge');

function targetOntologyIdForModule(moduleId: string): string | null {
  if (!moduleId || moduleId === 'mod-skills') return null;
  return legacyModuleIdToMdId(moduleId);
}

function mapScope(raw: unknown): { scope: OntologyMdScope; scopeId?: string } {
  const s = (raw && typeof raw === 'object') ? (raw as Record<string, unknown>) : {};
  const kind = String(s.kind || 'personal');
  if (kind === 'project') {
    const id = typeof s.projectId === 'string' ? s.projectId : typeof s.id === 'string' ? s.id : undefined;
    return { scope: 'project', ...(id ? { scopeId: id } : {}) };
  }
  if (kind === 'workspace') {
    const id = typeof s.workspaceId === 'string' ? s.workspaceId : typeof s.id === 'string' ? s.id : undefined;
    return { scope: 'workspace', ...(id ? { scopeId: id } : {}) };
  }
  return { scope: 'personal' };
}

function isLegacyProjection(doc: OntologyMdDocument, moduleId: string): boolean {
  return doc.parsed.meta.access === 'owner_only'
    && doc.versions.some(row => row.actor === 'migration' && row.sourceRef === `legacy-module:${moduleId}`);
}

function entityRelationsAndFacts(
  doc: OntologyDocument,
  entityId: string,
): { relations: OntologyMdRelation[]; facts: OntologyMdFact[] } {
  const relations: OntologyMdRelation[] = [];
  const facts: OntologyMdFact[] = [];
  const today = new Date().toISOString().slice(0, 10);
  for (const rec of Object.values(doc.records)) {
    if (rec.kind !== 'assertion' || rec.status !== 'active' || rec.subjectId !== entityId) continue;
    const def = doc.records[rec.definitionId];
    const pred = (def && 'name' in def && typeof def.name === 'string' && def.name.trim())
      ? def.name.trim()
      : rec.definitionId;
    const status = rec.validity?.until && rec.validity.until <= today
      ? '历史'
      : rec.certainty === 'unknown'
        ? '待核对'
        : rec.certainty === 'inferred'
          ? '推断'
          : '当前';
    if (rec.object.kind === 'entity') {
      const targetRec = doc.records[rec.object.id];
      const targetName = (targetRec && 'name' in targetRec && typeof targetRec.name === 'string')
        ? targetRec.name
        : rec.object.id;
      relations.push({ predicate: pred, target: targetName, targetKind: 'entity', status, sources: [] });
    } else {
      const val = typeof rec.object.value === 'boolean'
        ? (rec.object.value ? '是' : '否')
        : String(rec.object.value ?? '').trim();
      if (val) facts.push({ key: pred, value: val, status, sources: [] });
    }
  }
  return { relations, facts };
}

async function ensureModuleDocExists(userId: string, doc: OntologyDocument, moduleId: string): Promise<string | null> {
  const targetId = targetOntologyIdForModule(moduleId);
  if (!targetId) return null;
  const existing = readOntologyMd(userId, targetId);
  if (existing) return isLegacyProjection(existing, moduleId) ? targetId : null;
  const mod = doc.records[moduleId];
  if (!mod || mod.kind !== 'module') return null;
  const { scope, scopeId } = mapScope(mod.scope);
  await createOntologyMd(userId, {
    id: targetId,
    title: mod.name || targetId,
    description: mod.description || '',
    scope,
    ...(scopeId ? { scopeId } : {}),
    access: 'owner_only',
    status: mod.status === 'active' ? 'active' : 'archived',
    actor: 'migration',
    sourceRef: `legacy-module:${moduleId}`,
    summary: `同步本体模块「${mod.name || targetId}」`,
  });
  return targetId;
}

/**
 * Mirrors committed ontology records into `<uid>/cloud/ontology/<id>/ONTOLOGY.md`.
 * Best-effort: never throws out of `commitOntologyCommand`.
 */
export async function syncCommittedOntologyToMd(
  userId: string,
  doc: OntologyDocument,
  changedIds: readonly string[],
  summaryPrefix = '同步写入',
): Promise<void> {
  try {
    if (!changedIds.length || !hasAnyOntologyMd(userId)) return;
    const syncedEntityIds = new Set<string>();

    for (const id of changedIds) {
      const record: OntologyRecord | undefined = doc.records[id];
      if (!record) continue;

      if (record.kind === 'module') {
        const targetId = targetOntologyIdForModule(record.id);
        if (!targetId) continue;
        const existing = readOntologyMd(userId, targetId);
        if (!existing) {
          if (record.status === 'active') await ensureModuleDocExists(userId, doc, record.id);
          continue;
        }
        if (!isLegacyProjection(existing, record.id)) continue;
        const { scope, scopeId } = mapScope(record.scope);
        await mutateOntologyMd(userId, targetId, {
          kind: 'updateMeta',
          title: record.name || existing.parsed.meta.title,
          description: record.description ?? existing.parsed.meta.description,
          scope,
          ...(scopeId ? { scopeId } : {}),
          access: 'owner_only',
        }, { actor: 'system', summary: `${summaryPrefix}：${record.name || targetId}` });
        const desiredStatus = record.status === 'active' ? 'active' : 'archived';
        if (existing.parsed.meta.status !== desiredStatus) {
          await setOntologyMdStatus(userId, targetId, desiredStatus, 'system');
        }
        continue;
      }

      if (record.kind === 'reference') continue;

      const targetId = await ensureModuleDocExists(userId, doc, record.moduleId);
      if (!targetId) continue;

      if (record.kind === 'rule') {
        const title = String(record.name || record.id).trim();
        if (!title) continue;
        if (record.status !== 'active') {
          await mutateOntologyMd(userId, targetId, { kind: 'deleteRule', ruleTitle: title }, {
            actor: 'system',
            summary: `${summaryPrefix}（停用规则）：${title}`,
          });
        } else {
          const exc = typeof (record as unknown as Record<string, unknown>).exception === 'string'
            ? String((record as unknown as Record<string, unknown>).exception).trim()
            : '';
          const cond = typeof (record as unknown as Record<string, unknown>).when === 'string'
            ? String((record as unknown as Record<string, unknown>).when).trim()
            : '';
          const body = String(record.requirement || '').trim();
          const lastHist = [...doc.history].reverse().find((h) => h.after?.id === record.id);
          const prevTitle = lastHist?.before?.kind === 'rule' && lastHist.before.name !== title
            ? lastHist.before.name
            : undefined;
          if (body) {
            await mutateOntologyMd(userId, targetId, {
              kind: 'upsertRule',
              title,
              ...(prevTitle ? { previousTitle: prevTitle } : {}),
              body,
              ...(cond ? { condition: cond } : {}),
              ...(exc ? { exception: exc } : {}),
            }, {
              actor: 'system',
              summary: `${summaryPrefix}：${title}`,
            });
          }
        }
        continue;
      }

      if (record.kind === 'definition') {
        if (record.status !== 'active') continue;
        const name = String(record.name || '').trim();
        const description = String(record.description || '').trim();
        if (!name || !description) continue;
        await mutateOntologyMd(userId, targetId, {
          kind: 'upsertConcept',
          name,
          description,
          boundary: '',
        }, {
          actor: 'system',
          summary: `${summaryPrefix}（概念）：${name}`,
        });
        continue;
      }

      if (record.kind === 'entity' || record.kind === 'assertion') {
        const entityId = record.kind === 'entity' ? record.id : record.subjectId;
        if (!entityId || syncedEntityIds.has(entityId)) continue;
        syncedEntityIds.add(entityId);
        const entityRec = doc.records[entityId];
        if (!entityRec || entityRec.kind !== 'entity' || entityRec.status !== 'active') continue;
        const typeRec = doc.records[entityRec.typeId];
        const entityType = (typeRec && 'name' in typeRec && typeof typeRec.name === 'string') ? typeRec.name : '';
        const { relations, facts } = entityRelationsAndFacts(doc, entityRec.id);
        await mutateOntologyMd(userId, targetId, {
          kind: 'upsertEntity',
          name: entityRec.name,
          ...(entityType ? { entityType } : {}),
          ...(entityRec.description ? { summary: entityRec.description } : {}),
          relations,
          facts,
        }, {
          actor: 'system',
          summary: `${summaryPrefix}（实体）：${entityRec.name}`,
        });
      }
    }
  } catch (error) {
    log.warn('failed to mirror committed ontology changes to ONTOLOGY.md', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
