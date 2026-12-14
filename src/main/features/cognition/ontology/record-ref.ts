/**
 * Resolve the id forms the model and legacy callers actually hold:
 * - formal ontology id: `rule-cognition-ppt-visual-design`
 * - module-scoped citation: `mod-personal/rule-cognition-ppt-visual-design`
 * - retired asset alias: `aa-91ca...` (compatibility.assetAliases or source.refs)
 */
import { safeId } from '../../../storage';
import { loadCognitionStoreSync } from '../../cognition_kernel/store';
import { legacyAssetAliasFor } from '../object-compat';
import { OntologyError } from './model';
import { readOntologyView } from './service';
import { assessOntologyAgentReadSources, ontologyWithAdmittedSources, type OntologySourceContext } from './source-admission';
import { safeMdReadRefId } from '../ontology-md/ref-id';
import { shouldPreferOntologyMdForStanding } from '../ontology-md/standing';
import { readOntologyMd } from '../ontology-md/store';

export function stripOntologyModulePrefix(value: string): string {
  return String(value || '').replace(/^[A-Za-z0-9_-]+\//, '').trim();
}

function recordModuleId(record: { kind: string; moduleId?: string }): string | undefined {
  return record.kind === 'module' ? undefined : record.moduleId;
}

export async function resolveOntologyRecordRefForUser(
  userId: string,
  raw: string,
  agentContext?: OntologySourceContext,
): Promise<{ recordId: string; moduleId?: string; via: 'exact' | 'scoped' | 'alias' }> {
  const text = String(raw || '').trim();
  if (!text) throw new OntologyError('invalid_input', 'recordId 不能为空');

  const stripped = stripOntologyModulePrefix(text);
  const candidates = stripped !== text ? [text, stripped] : [text];
  for (const candidate of candidates) {
    const typed = /^md-(rule|entity|concept):([A-Za-z0-9_-]{1,120}):(.+)$/.exec(candidate);
    if (typed) {
      const kind = typed[1] as 'rule' | 'entity' | 'concept';
      const docId = typed[2];
      if (readOntologyMd(userId, docId)) {
        return {
          recordId: safeMdReadRefId(kind, docId, typed[3]),
          moduleId: docId,
          via: stripped !== text && candidate === stripped ? 'scoped' : 'exact',
        };
      }
    }
    const docRef = /^md:([A-Za-z0-9_-]{1,120})$/.exec(candidate);
    if (docRef && readOntologyMd(userId, docRef[1])) {
      return {
        recordId: `md:${docRef[1]}`,
        moduleId: docRef[1],
        via: stripped !== text && candidate === stripped ? 'scoped' : 'exact',
      };
    }
  }
  if (safeId(text) && shouldPreferOntologyMdForStanding(userId)) {
    const bareDocId = text === 'mod-personal' ? 'personal' : text.replace(/^mod-/, '');
    const mdDoc = readOntologyMd(userId, text) || readOntologyMd(userId, bareDocId);
    if (mdDoc) {
      return { recordId: `md:${mdDoc.id}`, moduleId: mdDoc.id, via: 'exact' };
    }
  }

  const original = await readOntologyView(userId);
  const doc = agentContext === undefined ? original : ontologyWithAdmittedSources(original,
    await assessOntologyAgentReadSources(userId, original, agentContext));

  const exact = doc.records[text];
  if (exact) return { recordId: exact.id, ...(recordModuleId(exact) ? { moduleId: recordModuleId(exact) } : {}), via: 'exact' };

  const scoped = /^([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)$/.exec(text);
  if (scoped) {
    const record = doc.records[scoped[2]];
    if (record && (record.kind === 'module' ? record.id === scoped[1] : record.moduleId === scoped[1])) {
      return { recordId: record.id, ...(recordModuleId(record) ? { moduleId: recordModuleId(record) } : {}), via: 'scoped' };
    }
  }

  let aliasId: string | undefined;
  try {
    const store = loadCognitionStoreSync(userId);
    const alias = legacyAssetAliasFor(store, text);
    aliasId = alias?.recordId || alias?.ontologyRefs?.find((ref) => ref.recordId)?.recordId;
  } catch {
    aliasId = undefined;
  }
  if (aliasId) {
    const record = doc.records[aliasId];
    if (record) return { recordId: record.id, ...(recordModuleId(record) ? { moduleId: recordModuleId(record) } : {}), via: 'alias' };
  }

  for (const record of Object.values(doc.records)) {
    if (record.source?.refs?.some((ref) => ref.kind === 'asset' && ref.id === text)) {
      return { recordId: record.id, ...(recordModuleId(record) ? { moduleId: recordModuleId(record) } : {}), via: 'alias' };
    }
  }

  throw new OntologyError('not_found', '该记录当前不存在或不可读取；可用主题查询或资产 id 再试。');
}
