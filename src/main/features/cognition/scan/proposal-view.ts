/** Renderer-safe projection for one cognition scan proposal.
 *
 * The approval surface needs enough detail to make a decision, but the
 * proposal record itself carries internal ids, locators and staged
 * directories. This view keeps display titles/versions, user-authored scalar
 * fields, skill diff text and evidence counts; actions still go through the
 * inventory owner (`cognition.inbox.resolve`).
 */
import type { CognitionProposal } from './types';
import type { ScanProposalView } from './inbox-view';

export interface CognitionScanProposalInboxView {
  action: CognitionProposal['action'];
  target?: { kind: string; title: string; version?: number };
  mergeInto?: { kind: string; title: string; version?: number };
  patch?: Array<{ key: string; value: string; structured?: boolean; before?: string }>;
  skillPatch?: { file: string; find?: string; replace?: string; content?: string };
  createRecord?: {
    kind?: string;
    name?: string;
    description?: string;
    requirement?: string;
    value?: string;
  };
  evidenceCounts: { conversations: number; reviews: number; usage: number; structural: number };
  evidenceLabels?: string[];
}

const text = (value: unknown, limit: number): string => (
  typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value).replace(/\s+/g, ' ').trim().slice(0, limit)
    : ''
);

/** Only authored text is safe to show. Ids, enums and structured conditions
 * are represented as an opaque "structured" change instead of their values. */
const PATCH_TEXT_KEYS = new Set([
  'name', 'description', 'requirement', 'conversationGuidance', 'exception',
  'aliases', 'value', 'body', 'summary',
]);

export function projectCognitionScanProposal(proposal: CognitionProposal, markdown?: ScanProposalView): CognitionScanProposalInboxView {
  const patch = markdown ? [...markdown.changes.map(change => ({ key: change.key, value: text(change.after, 600),
    structured: false, before: text(change.before, 600) })), ...markdown.createFields.map(field => ({
    key: field.key, value: text(field.value, 600), structured: false,
  }))].slice(0, 32) : proposal.patch
    ? Object.entries(proposal.patch).slice(0, 32).map(([key, value]) => {
      const authored = PATCH_TEXT_KEYS.has(key);
      const joined = authored && Array.isArray(value)
        ? value.map(item => text(item, 300)).filter(Boolean).join('；')
        : '';
      return {
        key,
        value: authored && !Array.isArray(value) ? text(value, 300) : joined,
        structured: !authored || (typeof value === 'object' && value !== null),
      };
    })
    : [];
  const record = proposal.createRecord || {};
  const createRecord = proposal.createRecord ? {
    kind: text(record.kind, 40),
    name: text(record.name, 200),
    description: text(record.description, 500),
    requirement: text(record.requirement, 1_000),
    value: text(record.value, 500),
  } : null;
  return {
    action: proposal.action,
    ...(markdown ? {
      target: { kind: 'ontology' as const, title: text(markdown.targetTitle || markdown.moduleTitle, 200),
        ...(markdown.targetVersion ? { version: markdown.targetVersion } : {}) },
    } : proposal.target ? {
      target: {
        kind: proposal.target.kind,
        title: proposal.target.title,
        version: proposal.targetVersion ?? proposal.target.version,
      },
    } : {}),
    ...(proposal.mergeInto ? {
      mergeInto: {
        kind: proposal.mergeInto.kind,
        title: proposal.mergeInto.title,
        version: proposal.mergeIntoVersion ?? proposal.mergeInto.version,
      },
    } : {}),
    ...(patch.length ? { patch } : {}),
    ...(proposal.skillPatch ? {
      skillPatch: {
        file: proposal.skillPatch.file,
        find: text(proposal.skillPatch.find, 500),
        replace: text(proposal.skillPatch.replace, 1_000),
        content: text(proposal.skillPatch.content, 1_000),
      },
    } : {}),
    ...(createRecord ? { createRecord } : {}),
    evidenceCounts: {
      conversations: proposal.evidence.conversationIds.length,
      reviews: proposal.evidence.reviewIds.length,
      usage: proposal.evidence.usageReceiptIds.length,
      structural: proposal.evidence.structuralIssueKeys.length,
    },
    ...(proposal.evidenceLabels?.length ? { evidenceLabels: proposal.evidenceLabels.slice(0, 20) } : {}),
  };
}
