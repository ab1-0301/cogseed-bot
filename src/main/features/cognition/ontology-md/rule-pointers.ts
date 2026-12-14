/**
 * L1.5 conditional rule pointers directly from Markdown-first `ONTOLOGY.md` files.
 * Scans conditional rules (`!rule.unconditional`) from active task-visible ontologies
 * (unconditional rules are already loaded directly in L1) and promotes high-signal pointers
 * resolvable via `cognition_ontology_query(recordId)`.
 */
import type { RulePointer, RulePointerSelection } from '../ontology/rule-pointers';
import { normalizeOntologySearchText, ontologySearchScore } from '../ontology/search-text';
import { ontologyMdVisibleToTask } from './standing';
import type { OntologyMdTaskScope } from './task-scope';
import { listOntologiesMd, readOntologyMd } from './store';
import { safeMdReadRefId } from './ref-id';

const DEFAULT_MAX_POINTERS = 3;
const MAX_SCAN_RULES = 500;
const MIN_TEXT_CHARS = 2;

const COMMON_FILE_EXT_RE = /\.(?:md|markdown|txt|csv|tsv|xlsx?|docx?|pptx?|pdf|json|jsonl|ya?ml|xml|html?|log|py|ts|tsx|js|jsx|mjs|cjs|sh|sql)$/i;

function stripFilesystemDirectoryPrefixes(raw: string): string {
  return String(raw || '').replace(
    /(^|[\s:："'([{（【])((?:[A-Za-z]:[\\/]|(?:~|\.\.?)[\\/]|[\\/])(?:[^\s"'`<>|\\/，。！？；：）】》]+[\\/])+([^\s"'`<>|\\/，。！？；：）】》]+)[\\/]?)/g,
    (full, prefix: string, pathToken: string, leaf: string) => {
      if (pathToken.startsWith('//')) return full;
      const stem = leaf.replace(COMMON_FILE_EXT_RE, '');
      return `${prefix}${stem || leaf}`;
    },
  );
}

function cleanText(value: unknown, max = 200): string {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function cjkBigramOverlapScore(haystack: string, turnText: string): number {
  const hay = haystack.toLowerCase();
  const query = turnText.toLowerCase();
  let score = 0;
  for (const seg of query.split(/[\s,，、；;。:：/\\|()（）\-_]+/)) {
    if (seg.length < 2) continue;
    if (hay.includes(seg)) {
      score += seg.length >= 3 ? 4 : 2;
      continue;
    }
    if (/[\u4e00-\u9fff]{3,}/.test(seg)) {
      for (let i = 0; i < seg.length - 1; i += 1) {
        const bg = seg.slice(i, i + 2);
        if (hay.includes(bg)) score += 1.5;
      }
    }
  }
  return score;
}

interface RankedMdPointer extends RulePointer {
  updatedAt: string;
}

export function selectOntologyMdRulePointers(
  userId: string,
  turnText: string | undefined,
  scope: OntologyMdTaskScope = {},
): RulePointerSelection {
  const cleanedTurn = stripFilesystemDirectoryPrefixes(String(turnText || ''));
  const normalizedTurn = normalizeOntologySearchText(cleanedTurn);
  if (normalizedTurn.length < MIN_TEXT_CHARS) {
    return { pointers: [], complete: true, scanned: 0, truncated: false };
  }

  const summaries = listOntologiesMd(userId, { includeArchived: false });
  const ranked: RankedMdPointer[] = [];
  const eligibleCountByModule = new Map<string, number>();
  let scanned = 0;
  let truncated = false;

  for (const summary of summaries) {
    if (truncated) break;
    const doc = readOntologyMd(userId, summary.id);
    if (!doc) continue;
    const { meta, rules, entities } = doc.parsed;
    if (!ontologyMdVisibleToTask(meta, scope)) continue;

    // Entities mentioned in this turn can surface rules that reference them via [[wikilinks]].
    const mentionedEntities = new Set<string>();
    for (const ent of entities) {
      if (ent.name.length >= 2 && cleanedTurn.toLowerCase().includes(ent.name.toLowerCase())) {
        mentionedEntities.add(ent.name.toLowerCase());
      }
    }

    for (const rule of rules) {
      if (rule.unconditional) continue;
      if (scanned >= MAX_SCAN_RULES) {
        truncated = true;
        break;
      }
      scanned += 1;
      eligibleCountByModule.set(doc.id, (eligibleCountByModule.get(doc.id) ?? 0) + 1);

      const title = cleanText(rule.title, 120);
      const cond = cleanText(rule.condition, 160);
      const body = cleanText(rule.body, 2_000);
      if (normalizeOntologySearchText(`${title} ${cond} ${body}`).length < MIN_TEXT_CHARS) continue;

      const fields = [doc.id, title, cond, body, cleanText(meta.title, 120), cleanText(meta.description, 300)];
      let score = ontologySearchScore(fields, normalizedTurn);
      if (score <= 0) {
        const bgScore = cjkBigramOverlapScore(`${title} ${cond} ${body}`, cleanedTurn);
        if (bgScore >= 3) score = bgScore;
      }
      let match: RulePointer['match'] = cond && ontologySearchScore([cond], normalizedTurn) > 0 ? 'condition' : 'content';
      for (const link of rule.links) {
        if (!link.includes(':') && mentionedEntities.has(link.toLowerCase())) {
          score += 5;
          match = 'condition';
        }
      }
      if (score <= 0) continue;

      ranked.push({
        recordId: safeMdReadRefId('rule', doc.id, rule.title),
        moduleId: doc.id,
        title: title || rule.title,
        strength: 'default',
        match,
        score,
        applicableWhen: cond ? [cond] : [],
        forbiddenWhen: rule.exception ? [cleanText(rule.exception, 120)] : [],
        updatedAt: meta.updatedAt || '',
      });
    }
  }

  ranked.sort((a, b) => b.score - a.score
    || b.updatedAt.localeCompare(a.updatedAt)
    || a.recordId.localeCompare(b.recordId));

  const selected = ranked.slice(0, DEFAULT_MAX_POINTERS);
  const shownByModule = new Map<string, number>();
  for (const pointer of selected) {
    shownByModule.set(pointer.moduleId, (shownByModule.get(pointer.moduleId) ?? 0) + 1);
  }

  return {
    pointers: selected.map((pointer) => {
      const more = (eligibleCountByModule.get(pointer.moduleId) ?? 0) - (shownByModule.get(pointer.moduleId) ?? 0);
      return {
        recordId: pointer.recordId,
        moduleId: pointer.moduleId,
        title: pointer.title,
        strength: pointer.strength,
        match: pointer.match,
        score: pointer.score,
        applicableWhen: pointer.applicableWhen,
        forbiddenWhen: pointer.forbiddenWhen,
        ...(more > 0 ? { moduleMoreCount: more } : {}),
      };
    }),
    complete: true,
    scanned,
    truncated,
  };
}
