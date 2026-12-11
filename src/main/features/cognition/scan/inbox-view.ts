import { readOntologyDocument } from '../ontology/service';
import type { OntologyDocument, OntologyRecord } from '../ontology/model';
import { readOntologyMd } from '../ontology-md/store';
import type { CognitionProposal } from './types';

export interface ScanProposalChange {
  key: string;
  before: string;
  after: string;
}

export interface ScanProposalField {
  key: string;
  value: string;
}

export interface ScanProposalEvidence {
  reviews: number;
  conversations: number;
  structural: number;
}

/** One cited evidence item, kept raw so the renderer owns the wording. */
export interface ScanProposalEvidenceItem {
  kind: 'review' | 'conversation';
  outcome: string;
  attribution: string;
  confidence: number | null;
  title: string;
  turns: number | null;
  text: string;
}

export interface ScanProposalView {
  action: CognitionProposal['action'];
  targetKind: 'ontology' | 'skill' | null;
  targetRecordKind: string;
  targetTitle: string;
  targetVersion: number | null;
  /** 认知资产列表里的目标 id；技能资产投影带 `skill-` 前缀，与技能自身 id 不同。 */
  assetId: string;
  moduleTitle: string;
  mergeIntoTitle: string;
  mergeIntoVersion: number | null;
  changes: ScanProposalChange[];
  createFields: ScanProposalField[];
  reason: string;
  evidence: ScanProposalEvidence;
  evidenceItems: ScanProposalEvidenceItem[];
}

function text(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map((entry) => text(entry)).filter(Boolean).join('、');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function effectText(effect: unknown): string {
  if (!effect || typeof effect !== 'object') return '';
  const row = effect as Record<string, unknown>;
  const kind = String(row.kind || '');
  if (kind === 'note') return '';
  if (kind === 'required_section') return String(row.name || '');
  if (kind === 'choice') return [row.key, row.value].filter(Boolean).join(' = ');
  if (kind === 'include_recipient') return String(row.entityId || '');
  return text(effect);
}

function recordTitle(doc: OntologyDocument, record: OntologyRecord | undefined): string {
  if (!record) return '';
  if (record.kind === 'rule' || record.kind === 'module' || record.kind === 'definition' || record.kind === 'entity') {
    return record.name;
  }
  if (record.kind === 'assertion') {
    const subject = doc.records[record.subjectId];
    const definition = doc.records[record.definitionId];
    return [subject?.kind === 'entity' ? subject.name : record.subjectId,
      definition?.kind === 'definition' ? definition.name : record.definitionId].filter(Boolean).join(' · ');
  }
  return record.id;
}

function moduleTitle(doc: OntologyDocument | null, moduleId: string): string {
  if (!doc || !moduleId) return '';
  const module = doc.records[moduleId];
  return module?.kind === 'module' ? module.name : moduleId;
}

function ontologyChanges(doc: OntologyDocument | null, proposal: CognitionProposal): ScanProposalChange[] {
  const record = doc && proposal.target ? doc.records[proposal.target.id] : undefined;
  return Object.entries(proposal.patch || {}).map(([key, after]) => ({
    key,
    before: record ? text((record as unknown as Record<string, unknown>)[key]) : '',
    after: text(after),
  }));
}

function skillChanges(proposal: CognitionProposal): ScanProposalChange[] {
  const patch = proposal.skillPatch;
  if (!patch) return [];
  const after = patch.replace ?? patch.content ?? '';
  if (!patch.find && !after) return [];
  return [{ key: 'body', before: text(patch.find), after: text(after) }];
}

function createFields(doc: OntologyDocument | null, proposal: CognitionProposal): ScanProposalField[] {
  const record = (proposal.createRecord || {}) as Record<string, unknown>;
  const fields: ScanProposalField[] = [];
  const push = (key: string, value: unknown) => {
    const rendered = text(value);
    if (rendered) fields.push({ key, value: rendered });
  };
  const kind = String(record.kind || '');
  const moduleId = String(record.moduleId || '');
  const module = moduleTitle(doc, moduleId);
  if (kind === 'rule') {
    push('name', record.name);
    push('module', module);
    push('requirement', record.requirement);
    push('condition', record.condition);
    push('exception', record.exception);
    push('strength', record.strength);
    push('effect', effectText(record.effect));
    push('access', record.access);
  } else if (kind === 'entity') {
    const type = doc && typeof record.typeId === 'string' ? doc.records[record.typeId] : undefined;
    push('name', record.name);
    push('module', module);
    push('type', type?.kind === 'definition' ? type.name : record.typeId);
    push('description', record.description);
    push('aliases', record.aliases);
  } else if (kind === 'assertion') {
    const subject = doc && typeof record.subjectId === 'string' ? doc.records[record.subjectId] : undefined;
    const definition = doc && typeof record.definitionId === 'string' ? doc.records[record.definitionId] : undefined;
    const object = record.object as Record<string, unknown> | undefined;
    push('subject', subject?.kind === 'entity' ? subject.name : record.subjectId);
    push('definition', definition?.kind === 'definition' ? definition.name : record.definitionId);
    push('value', object?.kind === 'literal' ? object.value : object?.id);
    push('module', module);
  } else if (kind === 'skill') {
    push('name', record.name);
    push('description', record.description);
    push('body', record.body);
  }
  return fields;
}

function createTitle(doc: OntologyDocument | null, proposal: CognitionProposal): string {
  const record = (proposal.createRecord || {}) as Record<string, unknown>;
  if (record.kind === 'assertion') {
    const subject = doc && typeof record.subjectId === 'string' ? doc.records[record.subjectId] : undefined;
    const definition = doc && typeof record.definitionId === 'string' ? doc.records[record.definitionId] : undefined;
    return [subject?.kind === 'entity' ? subject.name : record.subjectId,
      definition?.kind === 'definition' ? definition.name : record.definitionId].filter(Boolean).join(' · ');
  }
  return String(record.name || '');
}

function evidenceCounts(proposal: CognitionProposal): ScanProposalEvidence {
  const counts: ScanProposalEvidence = { reviews: 0, conversations: 0, structural: 0 };
  for (const label of proposal.evidenceLabels || []) {
    if (String(label).startsWith('review:')) counts.reviews += 1;
    else if (String(label).startsWith('conversation:')) counts.conversations += 1;
    else if (String(label).startsWith('structural:')) counts.structural += 1;
  }
  return counts;
}

function describeOntologyMdPatch(
  userId: string,
  proposal: CognitionProposal,
): ScanProposalView {
  const patch = proposal.ontologyMdPatch!;
  let mdDoc: ReturnType<typeof readOntologyMd> = null;
  try {
    mdDoc = readOntologyMd(userId, patch.ontologyId);
  } catch {
    // Keep the persisted proposal reviewable if its asset is unavailable.
  }
  const modTitle = mdDoc?.parsed.meta.title || patch.ontologyId;
  const mut = patch.mutation;
  const changes: ScanProposalChange[] = [];
  const fields: ScanProposalField[] = [];
  let targetRecordKind = 'rule';
  let targetTitle = String(proposal.target?.title || '');

  if (mut.kind === 'upsertRule') {
    targetRecordKind = 'rule';
    targetTitle = mut.title;
    const allRules = mdDoc ? mdDoc.parsed.rules : [];
    const existing = allRules.find((r) => r.title === (mut.previousTitle || mut.title));
    if (existing) {
      if (existing.title !== mut.title) changes.push({ key: 'name', before: existing.title, after: mut.title });
      if ((existing.condition || '') !== (mut.condition || '')) {
        changes.push({ key: 'condition', before: existing.condition || '', after: mut.condition || '' });
      }
      if (existing.body !== mut.body) changes.push({ key: 'requirement', before: existing.body, after: mut.body });
      if ((existing.exception || '') !== (mut.exception || '')) {
        changes.push({ key: 'exception', before: existing.exception || '', after: mut.exception || '' });
      }
    } else {
      fields.push({ key: 'name', value: mut.title });
      fields.push({ key: 'module', value: modTitle });
      if (mut.condition) fields.push({ key: 'condition', value: mut.condition });
      fields.push({ key: 'requirement', value: mut.body });
      if (mut.exception) fields.push({ key: 'exception', value: mut.exception });
    }
  } else if (mut.kind === 'deleteRule') {
    targetRecordKind = 'rule';
    targetTitle = mut.ruleTitle;
    const allRules = mdDoc ? mdDoc.parsed.rules : [];
    const existing = allRules.find((r) => r.title === mut.ruleTitle);
    if (existing) changes.push({ key: 'requirement', before: existing.body, after: '' });
  } else if (mut.kind === 'upsertEntity') {
    targetRecordKind = 'entity';
    targetTitle = mut.name;
    const existing = mdDoc?.parsed.entities.find((e) => e.name === (mut.previousName || mut.name));
    if (existing) {
      if ((existing.summary || '') !== (mut.summary || '')) {
        changes.push({ key: 'description', before: existing.summary || '', after: mut.summary || '' });
      }
    } else {
      fields.push({ key: 'name', value: mut.name });
      fields.push({ key: 'module', value: modTitle });
      if (mut.entityType) fields.push({ key: 'type', value: mut.entityType });
      if (mut.summary) fields.push({ key: 'description', value: mut.summary });
    }
  } else if (mut.kind === 'upsertConcept') {
    targetRecordKind = 'definition';
    targetTitle = mut.name;
    const existing = mdDoc?.parsed.concepts.find((c) => c.name === mut.name);
    if (existing) {
      if (existing.description !== mut.description) {
        changes.push({ key: 'description', before: existing.description, after: mut.description });
      }
    } else {
      fields.push({ key: 'name', value: mut.name });
      fields.push({ key: 'module', value: modTitle });
      fields.push({ key: 'description', value: mut.description });
    }
  }

  return {
    action: proposal.action,
    targetKind: 'ontology',
    targetRecordKind,
    targetTitle,
    targetVersion: patch.expectedVersion ?? proposal.targetVersion ?? null,
    assetId: String(proposal.target?.id || `md:${patch.ontologyId}`),
    moduleTitle: modTitle,
    mergeIntoTitle: '',
    mergeIntoVersion: null,
    changes,
    createFields: fields,
    reason: String(proposal.summary || ''),
    evidence: evidenceCounts(proposal),
    evidenceItems: (proposal.evidenceDetails || [])
      .filter((item) => item.kind === 'review' || item.kind === 'conversation')
      .map((item) => ({
        kind: item.kind as 'review' | 'conversation',
        outcome: item.outcome || '',
        attribution: item.attribution || '',
        confidence: typeof item.confidence === 'number' ? item.confidence : null,
        title: item.title || '',
        turns: typeof item.turns === 'number' ? item.turns : null,
        text: item.text || '',
      })),
  };
}

export function describeScanProposal(userId: string, proposal: CognitionProposal): ScanProposalView {
  if (proposal.ontologyMdPatch) {
    return describeOntologyMdPatch(userId, proposal);
  }
  let doc: OntologyDocument | null = null;
  try {
    doc = readOntologyDocument(userId);
  } catch {
    doc = null;
  }
  const record = doc && proposal.target?.kind === 'ontology' ? doc.records[proposal.target.id] : undefined;
  const targetKind = proposal.target?.kind === 'skill' ? 'skill' : proposal.target?.kind === 'ontology' ? 'ontology' : null;
  const changes = proposal.action === 'modify'
    ? (targetKind === 'skill' ? skillChanges(proposal) : ontologyChanges(doc, proposal))
    : proposal.action === 'merge' && targetKind === 'skill' ? skillChanges(proposal) : [];
  return {
    action: proposal.action,
    targetKind,
    targetRecordKind: targetKind === 'skill' ? 'skill' : String(record?.kind || proposal.createRecord?.kind || ''),
    targetTitle: targetKind === 'skill' ? String(proposal.target?.title || '')
      : proposal.action === 'create' ? createTitle(doc, proposal)
        : recordTitle(doc, record) || String(proposal.target?.title || ''),
    targetVersion: proposal.targetVersion ?? proposal.target?.version ?? null,
    assetId: targetKind === 'skill' ? `skill-${String(proposal.target?.id || '')}` : String(proposal.target?.id || ''),
    moduleTitle: targetKind === 'ontology' && record && 'moduleId' in record
      ? moduleTitle(doc, String((record as { moduleId?: string }).moduleId || ''))
      : typeof proposal.createRecord?.moduleId === 'string' ? moduleTitle(doc, proposal.createRecord.moduleId) : '',
    mergeIntoTitle: String(proposal.mergeInto?.title || ''),
    mergeIntoVersion: proposal.mergeIntoVersion ?? proposal.mergeInto?.version ?? null,
    changes,
    createFields: proposal.action === 'create' ? createFields(doc, proposal) : [],
    reason: String(proposal.summary || ''),
    evidence: evidenceCounts(proposal),
    evidenceItems: (proposal.evidenceDetails || [])
      .filter((item) => item.kind === 'review' || item.kind === 'conversation')
      .map((item) => ({
        kind: item.kind as 'review' | 'conversation',
        outcome: item.outcome || '',
        attribution: item.attribution || '',
        confidence: typeof item.confidence === 'number' ? item.confidence : null,
        title: item.title || '',
        turns: typeof item.turns === 'number' ? item.turns : null,
        text: item.text || '',
      })),
  };
}
