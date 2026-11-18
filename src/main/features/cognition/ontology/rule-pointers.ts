/** 普通回合的规则指针：只选「本轮明确适用」的本体规则，交给模型自行读正文。
 *  不读正文、不写回执；读取回执只能由 cognition_ontology_query 真实读取时产生。 */
import { createLogger } from '../../../logger';
import { logErrorRef, maskId } from '../../../util/log-redact';
import type { OntologyRule } from './model';
import { ontologyModuleVisibleToTask } from './query';
import { normalizeOntologySearchText, ontologySearchScore } from './search-text';
import { readOntologyDocument } from './service';

const log = createLogger('cognition.rule-pointers');

const DEFAULT_MAX_POINTERS = 3;
const MAX_POINTERS_LIMIT = 5;
const MAX_LINE_CHARS = 180;
const MAX_BLOCK_CHARS = 900;
const MAX_SCAN_RULES = 500;
const MAX_CONDITION_CHARS = 60;
const MAX_CONDITIONS_SHOWN = 2;
const MIN_TEXT_CHARS = 2;

const STRENGTH_ORDER: Record<OntologyRule['strength'], number> = {
  required: 0, default: 1, suggestion: 2, logic: 3,
};

export interface RulePointerScope {
  projectId?: string;
  workspaceId?: string;
}

export interface RulePointer {
  recordId: string;
  moduleId: string;
  title: string;
  strength: OntologyRule['strength'];
  match: 'condition' | 'content';
  score: number;
  applicableWhen: string[];
  forbiddenWhen: string[];
}

export interface RulePointerSelection {
  pointers: RulePointer[];
  /** false = 本体读失败；调用方不得据此断言「用户没有存过」 */
  complete: boolean;
  scanned: number;
  /** true = 达到扫描上限，可能还有未检查的规则；不能当作完整覆盖 */
  truncated: boolean;
}

interface RankedPointer extends RulePointer {
  updatedAt: string;
}

function cleanText(value: unknown, max = 200): string {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function usableConditions(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  return values
    .map((value) => cleanText(value, 1000))
    .filter((value) => normalizeOntologySearchText(value).length >= MIN_TEXT_CHARS);
}

function matchRule(
  rule: OntologyRule,
  applicableWhen: string[],
  turnText: string,
): Pick<RulePointer, 'match' | 'score'> | undefined {
  if (applicableWhen.length) {
    let best = 0;
    for (const condition of applicableWhen) {
      const score = ontologySearchScore([turnText], condition);
      if (score > best) best = score;
    }
    return best > 0 ? { match: 'condition', score: best } : undefined;
  }
  // 真实创建链路可能只把适用范围写进正文，没有单独的条件字段；此时用
  // 名称+正文做同口径匹配，避免规则在普通回合永远拿不到指针。
  const content = cleanText(`${rule.name}\n${rule.conversationGuidance?.trim() || rule.requirement || ''}`, 4_000);
  if (normalizeOntologySearchText(content).length < MIN_TEXT_CHARS) return undefined;
  const score = ontologySearchScore([content], turnText);
  return score > 0 ? { match: 'content', score } : undefined;
}

/** 纯同步选择：同步缓存读 + O(规则数) 字符串运算，不阻塞模型首派发。 */
export function selectApplicableRulePointers(
  userId: string,
  turnText: string | undefined,
  scope: RulePointerScope = {},
): RulePointerSelection {
  const text = normalizeOntologySearchText(String(turnText || ''));
  if (text.length < MIN_TEXT_CHARS) return { pointers: [], complete: true, scanned: 0, truncated: false };
  try {
    const doc = readOntologyDocument(userId);
    const rules = Object.values(doc.records)
      .filter((record): record is OntologyRule => record.kind === 'rule');
    const ranked: RankedPointer[] = [];
    let scanned = 0;
    let truncated = false;
    for (const rule of rules) {
      if (scanned >= MAX_SCAN_RULES) { truncated = true; break; }
      scanned += 1;
      if (rule.status !== 'active' || rule.access !== 'task' || rule.condition !== null) continue;
      const module = doc.records[rule.moduleId];
      if (!module || module.kind !== 'module' || module.status !== 'active'
        || !ontologyModuleVisibleToTask(module, scope)) continue;
      const applicableWhen = usableConditions(rule.applicableWhen);
      const forbiddenWhen = usableConditions(rule.forbiddenWhen);
      if (forbiddenWhen.some((condition) => text.includes(normalizeOntologySearchText(condition)))) continue;
      const decision = matchRule(rule, applicableWhen, text);
      if (!decision) continue;
      ranked.push({
        recordId: rule.id,
        moduleId: rule.moduleId,
        title: cleanText(rule.name, 120) || rule.id,
        strength: rule.strength,
        match: decision.match,
        score: decision.score,
        applicableWhen,
        forbiddenWhen,
        updatedAt: rule.updatedAt || '',
      });
    }
    ranked.sort((left, right) => right.score - left.score
      || STRENGTH_ORDER[left.strength] - STRENGTH_ORDER[right.strength]
      || right.updatedAt.localeCompare(left.updatedAt)
      || left.recordId.localeCompare(right.recordId));
    return {
      pointers: ranked.slice(0, DEFAULT_MAX_POINTERS).map((pointer) => ({
        recordId: pointer.recordId,
        moduleId: pointer.moduleId,
        title: pointer.title,
        strength: pointer.strength,
        match: pointer.match,
        score: pointer.score,
        applicableWhen: pointer.applicableWhen,
        forbiddenWhen: pointer.forbiddenWhen,
      })),
      complete: true,
      scanned,
      truncated,
    };
  } catch (error) {
    log.warn('rule pointer selection failed', { userId: maskId(userId), error: logErrorRef(error as Error) });
    return { pointers: [], complete: false, scanned: 0, truncated: false };
  }
}

export function renderRulePointerLines(
  selection: Pick<RulePointerSelection, 'pointers'>,
  options: { maxPointers?: number; maxChars?: number } = {},
): string {
  const maxPointers = Math.max(1, Math.min(options.maxPointers ?? DEFAULT_MAX_POINTERS, MAX_POINTERS_LIMIT));
  const maxChars = options.maxChars ?? MAX_BLOCK_CHARS;
  const lines: string[] = [];
  let used = 0;
  for (const pointer of selection.pointers.slice(0, maxPointers)) {
    const conditions = pointer.applicableWhen
      .slice(0, MAX_CONDITIONS_SHOWN)
      .map((condition) => cleanText(condition, MAX_CONDITION_CHARS))
      .join('; ');
    let line = `- ${pointer.title} (recordId: ${pointer.recordId}; module: ${pointer.moduleId}`
      + `${conditions ? `; applies_when: ${conditions}` : ''})`;
    if (line.length > MAX_LINE_CHARS) line = `${line.slice(0, MAX_LINE_CHARS - 1)}…`;
    const nextLength = used + (lines.length ? 1 : 0) + line.length;
    if (nextLength > maxChars) break;
    lines.push(line);
    used = nextLength;
  }
  return lines.join('\n');
}
