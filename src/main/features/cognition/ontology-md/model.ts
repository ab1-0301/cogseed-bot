/**
 * Markdown-first Ontology model, deterministic parser, serializer, and safe structural mutators.
 *
 * Disk format: `<userCloudRoot>/ontology/<id>/ONTOLOGY.md`
 * Single source of truth for human reading, direct Markdown editing, graph derivation,
 * standing prompt injection, and KSTAR/approval diffs.
 */

export type OntologyMdScope = 'personal' | 'project' | 'workspace';
export type OntologyMdAccess = 'task' | 'owner_only';
export type OntologyMdStatus = 'active' | 'archived';

export interface OntologyMdLink {
  target: string;
  relation: string;
}

export interface OntologyMdMeta {
  id: string;
  title: string;
  description: string;
  scope: OntologyMdScope;
  scopeId?: string;
  access: OntologyMdAccess;
  status: OntologyMdStatus;
  version: number;
  createdAt: string;
  updatedAt: string;
  links: OntologyMdLink[];
}

export interface OntologyMdConcept {
  name: string;
  description: string;
  boundary: string;
}

export interface OntologyMdRelation {
  predicate: string;
  target: string;
  targetKind: 'entity' | 'ontology' | 'skill';
  status?: string;
  note?: string;
  sources: string[];
}

export interface OntologyMdFact {
  key: string;
  value: string;
  status?: string;
  sources: string[];
}

export interface OntologyMdEntity {
  name: string;
  entityType: string;
  summary: string;
  relations: OntologyMdRelation[];
  facts: OntologyMdFact[];
  sources: string[];
}

export interface OntologyMdRule {
  title: string;
  body: string;
  /** Natural-language applicability condition (e.g. "制作对外演示 PPT 时"); empty/global means unconditional. */
  condition: string;
  exception: string;
  /** Derived automatically from `condition` (never a manual user toggle). */
  unconditional: boolean;
  links: string[];
  sources: string[];
}

export interface OntologyMdIssue {
  text: string;
  resolved: boolean;
  sources: string[];
}

export interface OntologyMdSource {
  tag: string;
  label: string;
}

export interface OntologyMdEdge {
  source: string;
  sourceKind: 'ontology' | 'entity' | 'rule';
  predicate: string;
  target: string;
  targetKind: 'entity' | 'ontology' | 'skill';
  status?: string;
}

export interface ParsedOntologyMd {
  meta: OntologyMdMeta;
  concepts: OntologyMdConcept[];
  entities: OntologyMdEntity[];
  rules: OntologyMdRule[];
  openIssues: OntologyMdIssue[];
  sources: OntologyMdSource[];
  edges: OntologyMdEdge[];
  body: string;
}

export interface OntologyMdVersionEntry {
  version: number;
  at: string;
  actor: 'user' | 'system' | 'migration';
  summary: string;
  sourceRef?: string;
  commandId?: string;
}

export interface OntologyMdDocument {
  id: string;
  raw: string;
  parsed: ParsedOntologyMd;
  versions: OntologyMdVersionEntry[];
}

export interface OntologyMdSummary {
  id: string;
  title: string;
  description: string;
  scope: OntologyMdScope;
  scopeId?: string;
  access: OntologyMdAccess;
  status: OntologyMdStatus;
  version: number;
  createdAt: string;
  updatedAt: string;
  counts: {
    concepts: number;
    entities: number;
    relations: number;
    facts: number;
    rules: number;
    openIssues: number;
    sources: number;
  };
}

type SectionKey =
  | 'concepts'
  | 'entities'
  | 'rules'
  | 'legacy_standing'
  | 'legacy_ondemand'
  | 'issues'
  | 'sources';

const SECTION_HEADINGS: Record<SectionKey, string> = {
  concepts: '概念与边界',
  entities: '实体与关系',
  rules: '规则',
  legacy_standing: '规则',
  legacy_ondemand: '规则',
  issues: '待核对与冲突',
  sources: '来源登记',
};

function classifySectionHeading(rawHeading: string): SectionKey | null {
  const clean = rawHeading
    .replace(/（[^）]*）|\([^)]*\)/g, '')
    .trim()
    .toLowerCase();
  if (/^(概念与边界|概念|t-?box|concepts?(?:\s+and\s+boundaries)?|vocabulary)$/.test(clean)) {
    return 'concepts';
  }
  if (/^(实体与关系|实体与事实|已知事实|a-?box|entities?(?:\s+and\s+relations?)?|facts?)$/.test(clean)) {
    return 'entities';
  }
  if (/^(规则|规则与约束|规则与偏好|r-?box|rules?(?:\s+and\s+constraints?)?)$/.test(clean)) {
    return 'rules';
  }
  if (/^(常驻规则|常驻约束|standing\s+rules?)$/.test(clean)) {
    return 'legacy_standing';
  }
  if (/^(按需规则|on-?demand\s+rules?)$/.test(clean)) {
    return 'legacy_ondemand';
  }
  if (/^(待核对与冲突|待核对|冲突与未决|open\s+issues?|conflicts?)$/.test(clean)) {
    return 'issues';
  }
  if (/^(来源登记|来源|sources?)$/.test(clean)) {
    return 'sources';
  }
  return null;
}

const UNCONDITIONAL_CONDITION_RE = /^(?:全局|始终|始终适用|通用|一直|每次|所有对话|所有任务|所有场景|不限|无条件|all(?:\s+(?:turns?|tasks?|conversations?))?|always|global|general|unconditional)$/i;

export function isUnconditionalRuleCondition(condition: string): boolean {
  const clean = String(condition || '').trim();
  if (!clean) return true;
  return UNCONDITIONAL_CONDITION_RE.test(clean);
}

export function classifyWikiTarget(rawTarget: string): { target: string; targetKind: 'entity' | 'ontology' | 'skill' } {
  const trimmed = rawTarget.trim();
  if (/^skill:/i.test(trimmed)) {
    return { target: trimmed.slice(6).trim(), targetKind: 'skill' };
  }
  if (/^ontology:/i.test(trimmed)) {
    return { target: trimmed.slice(9).trim(), targetKind: 'ontology' };
  }
  return { target: trimmed, targetKind: 'entity' };
}

export function extractSourceTags(text: string): string[] {
  const tags: string[] = [];
  const seen = new Set<string>();
  const re = /\[(S\d+)\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (!seen.has(m[1])) {
      seen.add(m[1]);
      tags.push(m[1]);
    }
  }
  return tags;
}

export function extractWikiLinks(text: string): string[] {
  const links: string[] = [];
  const seen = new Set<string>();
  const re = /\[\[([^\]]+)\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const target = m[1].trim();
    if (target && !seen.has(target)) {
      seen.add(target);
      links.push(target);
    }
  }
  return links;
}

function stripSourceTags(text: string): string {
  return text.replace(/\s*\[S\d+\]/g, '').trim();
}

function unquoteYaml(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2)
    || (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    const inner = trimmed.slice(1, -1);
    return trimmed.startsWith('"')
      ? inner.replace(/\\"/g, '"').replace(/\\n/g, '\n').replace(/\\\\/g, '\\')
      : inner.replace(/''/g, "'");
  }
  return trimmed;
}

function quoteYaml(value: string): string {
  const clean = String(value ?? '').replace(/\r?\n/g, ' ').trim();
  if (!clean) return '""';
  if (/[:#[\]{}&*!|>'"%@`]|^\s|\s$|^(true|false|null|~|\d+(\.\d+)?)$/i.test(clean)) {
    return `"${clean.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }
  return clean;
}

export function splitFrontmatter(markdown: string): { frontmatter: string; body: string; hasFrontmatter: boolean } {
  const normalized = String(markdown ?? '').replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n') && normalized !== '---') {
    return { frontmatter: '', body: normalized, hasFrontmatter: false };
  }
  const endIdx = normalized.indexOf('\n---', 3);
  if (endIdx < 0) {
    return { frontmatter: '', body: normalized, hasFrontmatter: false };
  }
  const afterFence = endIdx + 4;
  const rest = normalized.slice(afterFence).replace(/^\n+/, '');
  return {
    frontmatter: normalized.slice(4, endIdx),
    body: rest,
    hasFrontmatter: true,
  };
}

export function parseFrontmatter(frontmatter: string, fallbackId = 'personal'): OntologyMdMeta {
  const now = new Date().toISOString();
  const meta: OntologyMdMeta = {
    id: fallbackId,
    title: fallbackId === 'personal' ? '个人本体' : fallbackId,
    description: '',
    scope: 'personal',
    access: 'task',
    status: 'active',
    version: 1,
    createdAt: now,
    updatedAt: now,
    links: [],
  };
  if (!frontmatter.trim()) return meta;

  const lines = frontmatter.split('\n');
  let inLinks = false;
  let currentLink: Partial<OntologyMdLink> | null = null;
  const flushLink = () => {
    if (currentLink?.target) {
      meta.links.push({
        target: currentLink.target,
        relation: currentLink.relation || '关联',
      });
    }
    currentLink = null;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (inLinks && /^\s+-\s+/.test(rawLine)) {
      flushLink();
      const rest = rawLine.replace(/^\s+-\s+/, '').trim();
      const colonIdx = rest.indexOf(':');
      if (colonIdx > 0) {
        const k = rest.slice(0, colonIdx).trim();
        const v = unquoteYaml(rest.slice(colonIdx + 1));
        currentLink = { [k]: v };
      } else if (rest) {
        currentLink = { target: unquoteYaml(rest) };
      }
      continue;
    }
    if (inLinks && /^\s{2,}[a-zA-Z_][\w-]*\s*:/.test(rawLine) && currentLink) {
      const colonIdx = trimmed.indexOf(':');
      const k = trimmed.slice(0, colonIdx).trim();
      const v = unquoteYaml(trimmed.slice(colonIdx + 1));
      if (k === 'target') currentLink.target = v;
      else if (k === 'relation') currentLink.relation = v;
      continue;
    }

    if (!/^\s/.test(rawLine)) {
      flushLink();
      inLinks = false;
      const colonIdx = trimmed.indexOf(':');
      if (colonIdx < 0) continue;
      const key = trimmed.slice(0, colonIdx).trim();
      const val = trimmed.slice(colonIdx + 1).trim();
      if (key === 'links') {
        inLinks = true;
        continue;
      }
      const unquoted = unquoteYaml(val);
      if (key === 'id' && unquoted) meta.id = unquoted;
      else if (key === 'title' && unquoted) meta.title = unquoted;
      else if (key === 'description') meta.description = unquoted;
      else if (key === 'scope' && (unquoted === 'personal' || unquoted === 'project' || unquoted === 'workspace')) {
        meta.scope = unquoted;
      } else if (key === 'scope_id' || key === 'scopeId') {
        if (unquoted) meta.scopeId = unquoted;
      } else if (key === 'access' && (unquoted === 'task' || unquoted === 'owner_only')) {
        meta.access = unquoted;
      } else if (key === 'status' && (unquoted === 'active' || unquoted === 'archived')) {
        meta.status = unquoted;
      } else if (key === 'version') {
        const num = Number(unquoted);
        if (Number.isInteger(num) && num >= 1) meta.version = num;
      } else if (key === 'created_at' || key === 'createdAt') {
        if (unquoted) meta.createdAt = unquoted;
      } else if (key === 'updated_at' || key === 'updatedAt') {
        if (unquoted) meta.updatedAt = unquoted;
      }
    }
  }
  flushLink();
  return meta;
}

export function serializeFrontmatter(meta: OntologyMdMeta): string {
  const lines = [
    '---',
    `id: ${quoteYaml(meta.id)}`,
    `title: ${quoteYaml(meta.title)}`,
    `description: ${quoteYaml(meta.description)}`,
    `scope: ${meta.scope}`,
  ];
  if (meta.scopeId) lines.push(`scope_id: ${quoteYaml(meta.scopeId)}`);
  lines.push(
    `access: ${meta.access}`,
    `status: ${meta.status}`,
    `version: ${Math.max(1, Math.floor(meta.version || 1))}`,
    `created_at: ${quoteYaml(meta.createdAt)}`,
    `updated_at: ${quoteYaml(meta.updatedAt)}`,
  );
  if (meta.links.length) {
    lines.push('links:');
    for (const link of meta.links) {
      lines.push(`  - target: ${quoteYaml(link.target)}`);
      lines.push(`    relation: ${quoteYaml(link.relation || '关联')}`);
    }
  }
  lines.push('---');
  return lines.join('\n');
}

interface TopSectionSlice {
  heading: string;
  key: SectionKey | null;
  startLine: number;
  endLine: number; // exclusive
  lines: string[];
}

function sliceTopSections(body: string): { preambleLines: string[]; sections: TopSectionSlice[] } {
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const sections: TopSectionSlice[] = [];
  let inCode = false;
  let preambleEnd = lines.length;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    const h2 = /^##\s+(.+?)\s*$/.exec(line);
    if (h2) {
      if (!sections.length) preambleEnd = i;
      else sections[sections.length - 1].endLine = i;
      sections.push({
        heading: h2[1].trim(),
        key: classifySectionHeading(h2[1]),
        startLine: i,
        endLine: lines.length,
        lines: [],
      });
    }
  }
  for (const sec of sections) {
    sec.lines = lines.slice(sec.startLine + 1, sec.endLine);
  }
  return {
    preambleLines: lines.slice(0, preambleEnd),
    sections,
  };
}

function parseConceptsSection(lines: string[]): OntologyMdConcept[] {
  const concepts: OntologyMdConcept[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('>')) continue;
    if (line.startsWith('|')) {
      const cells = line.split('|').slice(1, -1).map((c) => c.trim());
      if (cells.length < 2) continue;
      if (cells.every((c) => /^[-:\s]+$/.test(c))) continue;
      if (/^(概念|名称|concept|name)$/i.test(cells[0])) continue;
      if (!cells[0]) continue;
      concepts.push({
        name: cells[0],
        description: cells[1] || '',
        boundary: cells[2] || '',
      });
      continue;
    }
    const bullet = /^[-*]\s+\*\*(.+?)\*\*\s*[：:]\s*(.+)$/.exec(line);
    if (bullet) {
      concepts.push({
        name: bullet[1].trim(),
        description: bullet[2].trim(),
        boundary: '',
      });
    }
  }
  return concepts;
}

function parseStatusSuffix(text: string): { clean: string; status?: string } {
  const m = /\s*·\s*(?:状态|status)\s*[：:]\s*([^\s·[\]]+)\s*$/i.exec(text);
  if (!m) return { clean: text.trim() };
  return {
    clean: text.slice(0, m.index).trim(),
    status: m[1].trim(),
  };
}

function parseEntitiesSection(lines: string[]): OntologyMdEntity[] {
  const entities: OntologyMdEntity[] = [];
  let current: OntologyMdEntity | null = null;
  const summaryLines: string[] = [];

  const flush = () => {
    if (!current) return;
    current.summary = summaryLines.join('\n').trim();
    entities.push(current);
    current = null;
    summaryLines.length = 0;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    const h3 = /^###\s+(.+?)\s*$/.exec(line);
    if (h3) {
      flush();
      const heading = h3[1].trim();
      const sources = extractSourceTags(heading);
      const withoutSources = stripSourceTags(heading);
      const typeMatch = /`([^`]+)`\s*$/.exec(withoutSources);
      const entityType = typeMatch ? typeMatch[1].trim() : '';
      const nameRaw = (typeMatch ? withoutSources.slice(0, typeMatch.index) : withoutSources).trim();
      const wikiMatch = /^\[\[([^\]]+)\]\]$/.exec(nameRaw);
      const name = (wikiMatch ? wikiMatch[1] : nameRaw).trim();
      if (!name) continue;
      current = {
        name,
        entityType,
        summary: '',
        relations: [],
        facts: [],
        sources,
      };
      continue;
    }

    if (!current) {
      // Also support flat bullet facts without a `###` entity heading:
      // `- **Subject** · Predicate：Value`
      const flatFact = /^[-*]\s+\*\*(.+?)\*\*\s*·\s*(.+?)\s*[：:]\s*(.+)$/.exec(line);
      if (flatFact) {
        const subjectName = flatFact[1].replace(/^\[\[|\]\]$/g, '').trim();
        let targetEntity = entities.find((e) => e.name === subjectName);
        if (!targetEntity) {
          targetEntity = { name: subjectName, entityType: '', summary: '', relations: [], facts: [], sources: [] };
          entities.push(targetEntity);
        }
        const sources = extractSourceTags(flatFact[3]);
        const { clean, status } = parseStatusSuffix(stripSourceTags(flatFact[3]));
        targetEntity.facts.push({ key: flatFact[2].trim(), value: clean, ...(status ? { status } : {}), sources });
      }
      continue;
    }

    if (!line || line.startsWith('>')) continue;

    // Relation bullet: `- **predicate** → [[Target]] · 状态：当前 [S1]`
    const relMatch = /^[-*]\s+\*\*(.+?)\*\*\s*(?:→|->)\s*\[\[([^\]]+)\]\](.*)$/.exec(line);
    if (relMatch) {
      const predicate = relMatch[1].trim();
      const { target, targetKind } = classifyWikiTarget(relMatch[2]);
      const rest = relMatch[3] || '';
      const sources = extractSourceTags(rest);
      const { clean, status } = parseStatusSuffix(stripSourceTags(rest));
      const note = clean.replace(/^·\s*/, '').trim();
      current.relations.push({
        predicate,
        target,
        targetKind,
        ...(status ? { status } : {}),
        ...(note ? { note } : {}),
        sources,
      });
      continue;
    }

    // Fact bullet: `- **key** · value · 状态：当前 [S1]` or `- **key**：value [S1]`
    const factMatch = /^[-*]\s+\*\*(.+?)\*\*\s*(?:·|[：:])\s*(.+)$/.exec(line);
    if (factMatch) {
      const key = factMatch[1].trim();
      const rawVal = factMatch[2].trim();
      const sources = extractSourceTags(rawVal);
      const { clean, status } = parseStatusSuffix(stripSourceTags(rawVal));
      current.facts.push({
        key,
        value: clean,
        ...(status ? { status } : {}),
        sources,
      });
      continue;
    }

    if (!line.startsWith('-') && !line.startsWith('*')) {
      summaryLines.push(line);
    }
  }
  flush();
  return entities;
}

function parseRulesSection(
  lines: string[],
  origin: 'rules' | 'legacy_standing' | 'legacy_ondemand',
): OntologyMdRule[] {
  const rules: OntologyMdRule[] = [];
  let currentTitle = '';
  let bodyLines: string[] = [];
  let conditionLines: string[] = [];
  let exceptionLines: string[] = [];

  const flush = () => {
    if (!currentTitle) return;
    const rawBody = bodyLines.join('\n').trim();
    const rawCondition = conditionLines.join(' ').trim();
    const rawException = exceptionLines.join(' ').trim();
    const cleanCondition = stripSourceTags(rawCondition);
    const combinedText = `${currentTitle}\n${rawCondition}\n${rawBody}\n${rawException}`;
    const unconditional = cleanCondition
      ? isUnconditionalRuleCondition(cleanCondition)
      : origin !== 'legacy_ondemand';
    rules.push({
      title: stripSourceTags(currentTitle),
      body: stripSourceTags(rawBody),
      condition: cleanCondition,
      exception: stripSourceTags(rawException),
      unconditional,
      links: extractWikiLinks(combinedText),
      sources: extractSourceTags(combinedText),
    });
    currentTitle = '';
    bodyLines = [];
    conditionLines = [];
    exceptionLines = [];
  };

  for (const rawLine of lines) {
    const h3 = /^###\s+(.+?)\s*$/.exec(rawLine.trim());
    if (h3) {
      flush();
      currentTitle = h3[1].trim();
      continue;
    }
    if (!currentTitle) continue;
    const cond = /^>\s*(?:适用条件|适用范围|适用场景|适用|condition|when|applies\s+when)\s*[：:]\s*(.+)$/i.exec(rawLine.trim());
    if (cond) {
      conditionLines.push(cond[1].trim());
      continue;
    }
    const exc = /^>\s*(?:例外|exception)\s*[：:]\s*(.+)$/i.exec(rawLine.trim());
    if (exc) {
      exceptionLines.push(exc[1].trim());
      continue;
    }
    bodyLines.push(rawLine);
  }
  flush();
  return rules;
}

function parseIssuesSection(lines: string[]): OntologyMdIssue[] {
  const issues: OntologyMdIssue[] = [];
  for (const rawLine of lines) {
    const m = /^[-*]\s+\[([ xX])\]\s+(.+)$/.exec(rawLine.trim());
    if (!m) continue;
    const sources = extractSourceTags(m[2]);
    issues.push({
      resolved: m[1].toLowerCase() === 'x',
      text: stripSourceTags(m[2]),
      sources,
    });
  }
  return issues;
}

function parseSourcesSection(lines: string[]): OntologyMdSource[] {
  const sources: OntologyMdSource[] = [];
  for (const rawLine of lines) {
    const m = /^[-*]\s+\*\*\[(S\d+)\]\*\*\s*(.+)$/.exec(rawLine.trim())
      || /^[-*]\s+\[(S\d+)\]\s*(.+)$/.exec(rawLine.trim());
    if (!m) continue;
    sources.push({
      tag: m[1],
      label: m[2].trim(),
    });
  }
  return sources;
}

export function parseOntologyMd(markdown: string, fallbackId = 'personal'): ParsedOntologyMd {
  const { frontmatter, body } = splitFrontmatter(markdown);
  const meta = parseFrontmatter(frontmatter, fallbackId);
  const { sections } = sliceTopSections(body);

  let concepts: OntologyMdConcept[] = [];
  let entities: OntologyMdEntity[] = [];
  let rules: OntologyMdRule[] = [];
  let openIssues: OntologyMdIssue[] = [];
  let sources: OntologyMdSource[] = [];

  for (const sec of sections) {
    if (sec.key === 'concepts') concepts = concepts.concat(parseConceptsSection(sec.lines));
    else if (sec.key === 'entities') entities = entities.concat(parseEntitiesSection(sec.lines));
    else if (sec.key === 'rules' || sec.key === 'legacy_standing' || sec.key === 'legacy_ondemand') {
      rules = rules.concat(parseRulesSection(sec.lines, sec.key));
    } else if (sec.key === 'issues') openIssues = openIssues.concat(parseIssuesSection(sec.lines));
    else if (sec.key === 'sources') sources = sources.concat(parseSourcesSection(sec.lines));
  }

  // Unified graph edges from frontmatter links, entity relations, and wikilinks in rules.
  const edges: OntologyMdEdge[] = [];
  const edgeKeys = new Set<string>();
  const pushEdge = (edge: OntologyMdEdge) => {
    const key = `${edge.sourceKind}:${edge.source}|${edge.predicate}|${edge.targetKind}:${edge.target}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push(edge);
  };

  for (const link of meta.links) {
    const { target, targetKind } = classifyWikiTarget(link.target);
    pushEdge({
      source: meta.title || meta.id,
      sourceKind: 'ontology',
      predicate: link.relation || '关联',
      target,
      targetKind,
    });
  }
  for (const entity of entities) {
    for (const rel of entity.relations) {
      pushEdge({
        source: entity.name,
        sourceKind: 'entity',
        predicate: rel.predicate,
        target: rel.target,
        targetKind: rel.targetKind,
        ...(rel.status ? { status: rel.status } : {}),
      });
    }
  }
  for (const rule of rules) {
    for (const rawLink of rule.links) {
      const { target, targetKind } = classifyWikiTarget(rawLink);
      pushEdge({
        source: rule.title,
        sourceKind: 'rule',
        predicate: targetKind === 'skill' ? '关联技能' : '约束/涉及',
        target,
        targetKind,
      });
    }
  }

  return {
    meta,
    concepts,
    entities,
    rules,
    openIssues,
    sources,
    edges,
    body,
  };
}

export function summarizeOntologyMd(parsed: ParsedOntologyMd): OntologyMdSummary {
  const relationCount = parsed.entities.reduce((n, e) => n + e.relations.length, 0);
  const factCount = parsed.entities.reduce((n, e) => n + e.facts.length, 0);
  return {
    id: parsed.meta.id,
    title: parsed.meta.title,
    description: parsed.meta.description,
    scope: parsed.meta.scope,
    ...(parsed.meta.scopeId ? { scopeId: parsed.meta.scopeId } : {}),
    access: parsed.meta.access,
    status: parsed.meta.status,
    version: parsed.meta.version,
    createdAt: parsed.meta.createdAt,
    updatedAt: parsed.meta.updatedAt,
    counts: {
      concepts: parsed.concepts.length,
      entities: parsed.entities.length,
      relations: relationCount,
      facts: factCount,
      rules: parsed.rules.length,
      openIssues: parsed.openIssues.filter((i) => !i.resolved).length,
      sources: parsed.sources.length,
    },
  };
}

export function formatRuleMarkdown(rule: {
  title: string;
  body: string;
  condition?: string;
  exception?: string;
  sources?: string[];
}): string {
  const sourceSuffix = rule.sources?.length ? ` ${rule.sources.map((s) => `[${s}]`).join(' ')}` : '';
  const lines = [`### ${rule.title.trim()}`];
  const cond = String(rule.condition || '').trim();
  if (cond) lines.push(`> 适用：${cond}`);
  const body = String(rule.body || '').trim();
  if (body) lines.push(`${body}${sourceSuffix}`);
  else if (sourceSuffix) lines.push(sourceSuffix.trim());
  const exc = String(rule.exception || '').trim();
  if (exc) lines.push(`> 例外：${exc}`);
  return lines.join('\n');
}

export function formatEntityMarkdown(entity: {
  name: string;
  entityType?: string;
  summary?: string;
  relations?: Array<{ predicate: string; target: string; targetKind?: 'entity' | 'ontology' | 'skill'; status?: string; note?: string; sources?: string[] }>;
  facts?: Array<{ key: string; value: string; status?: string; sources?: string[] }>;
}): string {
  const typeTag = entity.entityType?.trim() ? ` \`${entity.entityType.trim()}\`` : '';
  const lines = [`### [[${entity.name.trim()}]]${typeTag}`];
  if (entity.summary?.trim()) lines.push(entity.summary.trim());
  for (const rel of entity.relations || []) {
    const prefix = rel.targetKind === 'skill' ? 'skill:' : rel.targetKind === 'ontology' ? 'ontology:' : '';
    const parts = [`- **${rel.predicate.trim()}** → [[${prefix}${rel.target.trim()}]]`];
    if (rel.note?.trim()) parts.push(`· ${rel.note.trim()}`);
    if (rel.status?.trim()) parts.push(`· 状态：${rel.status.trim()}`);
    if (rel.sources?.length) parts.push(rel.sources.map((s) => `[${s}]`).join(' '));
    lines.push(parts.join(' '));
  }
  for (const fact of entity.facts || []) {
    const parts = [`- **${fact.key.trim()}** · ${fact.value.trim()}`];
    if (fact.status?.trim()) parts.push(`· 状态：${fact.status.trim()}`);
    if (fact.sources?.length) parts.push(fact.sources.map((s) => `[${s}]`).join(' '));
    lines.push(parts.join(' '));
  }
  return lines.join('\n');
}

export function serializeOntologyMd(input: {
  meta: OntologyMdMeta;
  concepts?: OntologyMdConcept[];
  entities?: OntologyMdEntity[];
  rules?: Array<{ title: string; body: string; condition?: string; exception?: string; sources?: string[] }>;
  openIssues?: OntologyMdIssue[];
  sources?: OntologyMdSource[];
}): string {
  const out: string[] = [serializeFrontmatter(input.meta), ''];

  if (input.concepts?.length) {
    out.push(`## ${SECTION_HEADINGS.concepts}`, '');
    out.push('| 概念 | 说明 | 边界提醒 |');
    out.push('|---|---|---|');
    for (const c of input.concepts) {
      const escCell = (s: string) => String(s || '').replace(/\|/g, '｜').replace(/\r?\n/g, ' ').trim();
      out.push(`| ${escCell(c.name)} | ${escCell(c.description)} | ${escCell(c.boundary)} |`);
    }
    out.push('');
  }

  if (input.entities?.length) {
    out.push(`## ${SECTION_HEADINGS.entities}`, '');
    for (const entity of input.entities) {
      out.push(formatEntityMarkdown(entity), '');
    }
  }

  if (input.rules?.length) {
    out.push(`## ${SECTION_HEADINGS.rules}`, '');
    for (const rule of input.rules) {
      out.push(formatRuleMarkdown(rule), '');
    }
  }

  if (input.openIssues?.length) {
    out.push(`## ${SECTION_HEADINGS.issues}`, '');
    for (const issue of input.openIssues) {
      const mark = issue.resolved ? 'x' : ' ';
      const src = issue.sources?.length ? ` ${issue.sources.map((s) => `[${s}]`).join(' ')}` : '';
      out.push(`- [${mark}] ${issue.text.trim()}${src}`);
    }
    out.push('');
  }

  if (input.sources?.length) {
    out.push(`## ${SECTION_HEADINGS.sources}`, '');
    for (const src of input.sources) {
      out.push(`- **[${src.tag}]** ${src.label.trim()}`);
    }
    out.push('');
  }

  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

export function createDefaultOntologyMdTemplate(meta: OntologyMdMeta): string {
  return serializeOntologyMd({
    meta,
    concepts: [
      { name: '对象 / 实体', description: '这个领域里的核心人、项目或事物', boundary: '角色与状态会变化，但主体身份保持稳定' },
      { name: '规则 / 约束', description: '希望 AI 稳定遵守的判断口径与边界', boundary: '具体多步执行流程留在 SKILL，本体只管原则' },
    ],
    entities: [],
    rules: [],
    openIssues: [],
    sources: [],
  });
}

/* ────────────────── Round-trip-safe Markdown Mutators ────────────────── */

export function updateMetaInMarkdown(markdown: string, patch: Partial<OntologyMdMeta>, fallbackId = 'personal'): string {
  const { frontmatter, body } = splitFrontmatter(markdown);
  const current = parseFrontmatter(frontmatter, fallbackId);
  const next: OntologyMdMeta = {
    ...current,
    ...patch,
    id: current.id,
    links: patch.links ?? current.links,
  };
  const cleanBody = body.replace(/^\n+/, '');
  return `${serializeFrontmatter(next)}\n\n${cleanBody}${cleanBody.endsWith('\n') ? '' : '\n'}`;
}

function normalizeH3LookupName(raw: string): string {
  return stripSourceTags(raw)
    .replace(/`[^`]+`\s*$/, '')
    .trim()
    .replace(/^\[\[|\]\]$/g, '')
    .trim();
}

function findH3BlockBounds(lines: string[], start: number, end: number, targetTitle: string): { from: number; to: number } | null {
  const needle = normalizeH3LookupName(targetTitle);
  const needleExact = stripSourceTags(targetTitle).trim();
  for (let i = start; i < end; i++) {
    const m = /^###\s+(.+?)\s*$/.exec(lines[i].trim());
    if (!m) continue;
    const headingClean = normalizeH3LookupName(m[1]);
    const headingExact = stripSourceTags(m[1]).trim();
    if (headingClean === needle || headingExact === needleExact) {
      let to = end;
      for (let j = i + 1; j < end; j++) {
        if (/^###\s+/.test(lines[j].trim())) {
          to = j;
          break;
        }
      }
      return { from: i, to };
    }
  }
  return null;
}

function ensureSectionAndInsertBlock(body: string, sectionKey: SectionKey, blockText: string): string {
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const { sections } = sliceTopSections(body);
  const existing = sections.find((s) => s.key === sectionKey);
  if (existing) {
    let insertAt = existing.endLine;
    while (insertAt > existing.startLine + 1 && !lines[insertAt - 1].trim()) insertAt--;
    lines.splice(insertAt, 0, '', ...blockText.split('\n'));
    return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
  }
  const heading = `## ${SECTION_HEADINGS[sectionKey]}`;
  const trimmed = body.trimEnd();
  return `${trimmed ? `${trimmed}\n\n` : ''}${heading}\n\n${blockText}\n`;
}

function isRuleSectionKey(key: SectionKey): boolean {
  return key === 'rules' || key === 'legacy_standing' || key === 'legacy_ondemand';
}

export function removeRuleInMarkdown(markdown: string, ruleTitle: string, fallbackId = 'personal'): { markdown: string; removedBlock: string | null } {
  const { frontmatter, body } = splitFrontmatter(markdown);
  const meta = parseFrontmatter(frontmatter, fallbackId);
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const { sections } = sliceTopSections(body);

  for (const sec of sections) {
    if (!isRuleSectionKey(sec.key)) continue;
    const bounds = findH3BlockBounds(lines, sec.startLine + 1, sec.endLine, ruleTitle);
    if (!bounds) continue;
    const removedLines = lines.slice(bounds.from, bounds.to);
    lines.splice(bounds.from, bounds.to - bounds.from);
    const nextBody = `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
    return {
      markdown: `${serializeFrontmatter(meta)}\n\n${nextBody.replace(/^\n+/, '')}`,
      removedBlock: removedLines.join('\n').trim(),
    };
  }
  return { markdown, removedBlock: null };
}

export function upsertRuleInMarkdown(
  markdown: string,
  input: { title: string; body: string; condition?: string; exception?: string; previousTitle?: string; sources?: string[] },
  fallbackId = 'personal',
): string {
  const block = formatRuleMarkdown(input);
  const lookupTitle = (input.previousTitle || input.title).trim();
  const { frontmatter, body } = splitFrontmatter(markdown);
  const meta = parseFrontmatter(frontmatter, fallbackId);
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const { sections } = sliceTopSections(body);

  // Replace in-place when updating an existing rule to preserve reading order.
  for (const sec of sections) {
    if (!isRuleSectionKey(sec.key)) continue;
    const bounds = findH3BlockBounds(lines, sec.startLine + 1, sec.endLine, lookupTitle);
    if (!bounds) continue;
    lines.splice(bounds.from, bounds.to - bounds.from, ...block.split('\n'), '');
    const nextBody = `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
    return `${serializeFrontmatter(meta)}\n\n${nextBody.replace(/^\n+/, '')}`;
  }

  const nextBody = ensureSectionAndInsertBlock(body, 'rules', block);
  return `${serializeFrontmatter(meta)}\n\n${nextBody.replace(/^\n+/, '')}`;
}

export function upsertEntityInMarkdown(
  markdown: string,
  input: {
    name: string;
    entityType?: string;
    summary?: string;
    relations?: Array<{ predicate: string; target: string; targetKind?: 'entity' | 'ontology' | 'skill'; status?: string; note?: string; sources?: string[] }>;
    facts?: Array<{ key: string; value: string; status?: string; sources?: string[] }>;
    previousName?: string;
  },
  fallbackId = 'personal',
): string {
  const block = formatEntityMarkdown(input);
  const { frontmatter, body } = splitFrontmatter(markdown);
  const meta = parseFrontmatter(frontmatter, fallbackId);
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const { sections } = sliceTopSections(body);
  const lookupName = (input.previousName || input.name).trim();

  for (const sec of sections) {
    if (sec.key !== 'entities') continue;
    const bounds = findH3BlockBounds(lines, sec.startLine + 1, sec.endLine, lookupName);
    if (bounds) {
      lines.splice(bounds.from, bounds.to - bounds.from, ...block.split('\n'), '');
      const nextBody = `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
      return `${serializeFrontmatter(meta)}\n\n${nextBody.replace(/^\n+/, '')}`;
    }
  }

  const nextBody = ensureSectionAndInsertBlock(body, 'entities', block);
  return `${serializeFrontmatter(meta)}\n\n${nextBody.replace(/^\n+/, '')}`;
}

export function upsertConceptInMarkdown(
  markdown: string,
  input: { name: string; description: string; boundary?: string },
  fallbackId = 'personal',
): string {
  const escCell = (s: string) => String(s || '').replace(/\|/g, '｜').replace(/\r?\n/g, ' ').trim();
  const row = `| ${escCell(input.name)} | ${escCell(input.description)} | ${escCell(input.boundary || '')} |`;
  const { frontmatter, body } = splitFrontmatter(markdown);
  const meta = parseFrontmatter(frontmatter, fallbackId);
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const { sections } = sliceTopSections(body);
  const existing = sections.find((s) => s.key === 'concepts');

  if (existing) {
    let lastTableRow = -1;
    for (let i = existing.startLine + 1; i < existing.endLine; i++) {
      const trimmed = lines[i].trim();
      if (trimmed.startsWith('|')) {
        lastTableRow = i;
        const cells = trimmed.split('|').slice(1, -1).map((c) => c.trim());
        if (cells[0] && cells[0] === input.name.trim()) {
          lines[i] = row;
          const nextBody = `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
          return `${serializeFrontmatter(meta)}\n\n${nextBody.replace(/^\n+/, '')}`;
        }
      }
    }
    if (lastTableRow >= 0) {
      lines.splice(lastTableRow + 1, 0, row);
      const nextBody = `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
      return `${serializeFrontmatter(meta)}\n\n${nextBody.replace(/^\n+/, '')}`;
    }
  }

  const tableBlock = `| 概念 | 说明 | 边界提醒 |\n|---|---|---|\n${row}`;
  const nextBody = ensureSectionAndInsertBlock(body, 'concepts', tableBlock);
  return `${serializeFrontmatter(meta)}\n\n${nextBody.replace(/^\n+/, '')}`;
}

export function toggleIssueInMarkdown(markdown: string, issueText: string, resolved: boolean, fallbackId = 'personal'): string {
  const { frontmatter, body } = splitFrontmatter(markdown);
  const meta = parseFrontmatter(frontmatter, fallbackId);
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const needle = stripSourceTags(issueText).trim();
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*[-*]\s+\[)([ xX])(\]\s+)(.+)$/.exec(lines[i]);
    if (!m) continue;
    if (stripSourceTags(m[4]).trim() === needle) {
      lines[i] = `${m[1]}${resolved ? 'x' : ' '}${m[3]}${m[4]}`;
      break;
    }
  }
  const nextBody = `${lines.join('\n').trimEnd()}\n`;
  return `${serializeFrontmatter(meta)}\n\n${nextBody.replace(/^\n+/, '')}`;
}
