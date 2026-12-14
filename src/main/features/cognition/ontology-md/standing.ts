/**
 * Harness L1 context assembly from Markdown-first `ONTOLOGY.md` files.
 * Schedules rules automatically by applicability condition (no manual user standing switches):
 * - Unconditional rules (no specific trigger condition) -> loaded directly into L1 within budget.
 * - Conditional rules (e.g. `> 适用：制作对外演示 PPT 时`) -> emitted as a compact 1-line catalog
 *   (`title + condition + recordId`) so the model sees them immediately and expands full text
 *   via `cognition_ontology_query(recordId)` only when the turn matches.
 */
import * as fs from 'node:fs';
import { userOntologyDir } from '../../../paths';
import { ontologyMdTaskAssignmentMatches, type OntologyMdTaskScope } from './task-scope';
import { hasAnyOntologyMd, listOntologiesMd, readOntologyMd } from './store';
import type { OntologyMdMeta } from './model';
import { mdCitationMarker, safeMdReadRefId } from './ref-id';

export const ONTOLOGY_MD_MAX_STANDING_RECORDS = 24;
export const ONTOLOGY_MD_MAX_STANDING_ITEM_CHARS = 360;
export const ONTOLOGY_MD_MAX_STANDING_TOTAL_CHARS = 3_200;
export const ONTOLOGY_MD_MAX_CATALOG_ITEMS = 30;
export const ONTOLOGY_MD_MAX_CATALOG_TOTAL_CHARS = 1_800;

export interface OntologyMdCatalogEntry {
  recordId: string;
  moduleId: string;
  title: string;
  condition: string;
}

export interface StandingOntologyMdItem {
  recordId: string;
  moduleId: string;
  moduleName: string;
  kind: 'rule' | 'assertion';
  title: string;
  body: string;
  version: number;
  explicit: boolean;
  strength?: 'required' | 'default' | 'suggestion' | 'logic';
  updatedAt: string;
}

export interface StandingOntologyMdSelection {
  items: StandingOntologyMdItem[];
  catalog?: OntologyMdCatalogEntry[];
  promptBlock: string;
  truncated: boolean;
  totalEligible: number;
}

function cleanText(value: unknown, max: number): string {
  const normalized = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (normalized.length <= max) return normalized;
  return `${normalized.slice(0, Math.max(0, max - 1))}…`;
}

function renderHarnessL1Block(
  items: readonly StandingOntologyMdItem[],
  catalog: readonly OntologyMdCatalogEntry[],
): string {
  const blocks: string[] = [];
  if (items.length) {
    const lines = items.map((item) => `- ${item.title}: ${item.body} ${mdCitationMarker(item.moduleId, item.recordId, item.version)}`);
    blocks.push([
      '### Ontology general rules (always applicable in this scope)',
      'Follow these general rules directly unless the current user message explicitly overrides them. When one of them materially shapes your answer, copy its [[ontology:…]] marker exactly into the answer:',
      ...lines,
    ].join('\n'));
  }
  if (catalog.length) {
    const lines = catalog.map((entry) => (
      entry.condition
        ? `- ${entry.title}（适用：${entry.condition}） [recordId: ${entry.recordId}]`
        : `- ${entry.title} [recordId: ${entry.recordId}]`
    ));
    blocks.push([
      '### Ontology conditional rules catalog (read on demand)',
      'When the current turn matches any condition below, call `cognition_ontology_query` with its `recordId` before answering:',
      ...lines,
    ].join('\n'));
  }
  return blocks.join('\n\n');
}

export function ontologyMdVisibleToTask(meta: Pick<OntologyMdMeta, 'id' | 'status' | 'access' | 'scope' | 'scopeId'>, context: OntologyMdTaskScope = {}): boolean {
  if (meta.status !== 'active' || meta.access !== 'task' || !ontologyMdTaskAssignmentMatches(meta.id, context)) return false;
  if (meta.scope === 'personal') return true;
  if (meta.scope === 'project') {
    return Boolean(meta.scopeId && context.projectId && meta.scopeId === context.projectId);
  }
  if (meta.scope === 'workspace') {
    return Boolean(meta.scopeId && context.workspaceId && meta.scopeId === context.workspaceId);
  }
  return false;
}

/**
 * One-way authority switch: once any `ONTOLOGY.md` exists for the user, Markdown is the only
 * runtime source of truth. Legacy `cognition-store.json` is a read-only archive from then on;
 * unrelated legacy writes (skill pointers, candidates, space cleanup) must never flip reads back.
 */
export function shouldPreferOntologyMdForStanding(userId: string): boolean {
  return hasAnyOntologyMd(userId);
}

export function selectStandingOntologyMd(
  userId: string,
  context: OntologyMdTaskScope = {},
  options: { maxRecords?: number; maxTotalChars?: number } = {},
): StandingOntologyMdSelection {
  const maxRecords = Math.max(1, options.maxRecords ?? ONTOLOGY_MD_MAX_STANDING_RECORDS);
  const maxTotalChars = Math.max(200, options.maxTotalChars ?? ONTOLOGY_MD_MAX_STANDING_TOTAL_CHARS);
  const list = listOntologiesMd(userId, { includeArchived: false });

  const candidates: StandingOntologyMdItem[] = [];
  const catalogCandidates: OntologyMdCatalogEntry[] = [];
  for (const summary of list) {
    const doc = readOntologyMd(userId, summary.id);
    if (!doc) continue;
    const { parsed } = doc;
    if (!ontologyMdVisibleToTask(parsed.meta, context)) continue;

    for (const rule of parsed.rules) {
      const title = cleanText(rule.title, 80);
      if (!title) continue;
      const recordId = safeMdReadRefId('rule', doc.id, rule.title);
      if (!rule.unconditional) {
        catalogCandidates.push({
          recordId,
          moduleId: doc.id,
          title,
          condition: cleanText(rule.condition, 100),
        });
        continue;
      }
      const req = cleanText(rule.body, ONTOLOGY_MD_MAX_STANDING_ITEM_CHARS);
      const exc = cleanText(rule.exception, 100);
      const combined = exc ? `${req}（例外：${exc}）` : req;
      const body = cleanText(combined || title, ONTOLOGY_MD_MAX_STANDING_ITEM_CHARS);
      if (!body) continue;
      candidates.push({
        recordId,
        moduleId: doc.id,
        moduleName: cleanText(parsed.meta.title, 80) || doc.id,
        kind: 'rule',
        title,
        body,
        version: parsed.meta.version,
        explicit: true,
        strength: 'required',
        updatedAt: parsed.meta.updatedAt,
      });
    }
  }

  const items: StandingOntologyMdItem[] = [];
  let usedChars = 0;
  for (const item of candidates) {
    if (items.length >= maxRecords) break;
    const lineCost = item.title.length + item.body.length + item.recordId.length + item.moduleId.length + 32;
    if (items.length > 0 && usedChars + lineCost > maxTotalChars) break;
    items.push(item);
    usedChars += lineCost;
  }

  const catalog: OntologyMdCatalogEntry[] = [];
  let catalogChars = 0;
  for (const entry of catalogCandidates) {
    if (catalog.length >= ONTOLOGY_MD_MAX_CATALOG_ITEMS) break;
    const cost = entry.title.length + entry.condition.length + entry.recordId.length + 24;
    if (catalog.length > 0 && catalogChars + cost > ONTOLOGY_MD_MAX_CATALOG_TOTAL_CHARS) break;
    catalog.push(entry);
    catalogChars += cost;
  }

  return {
    items,
    catalog,
    promptBlock: renderHarnessL1Block(items, catalog),
    truncated: items.length < candidates.length || catalog.length < catalogCandidates.length,
    totalEligible: candidates.length,
  };
}

export function ontologyMdRootExists(userId: string): boolean {
  return fs.existsSync(userOntologyDir(userId));
}
