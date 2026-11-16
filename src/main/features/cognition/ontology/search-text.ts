/**
 * Ontology search text normalization.
 *
 * The legacy search compared the whole query string with `includes`, so a
 * natural-language query such as "公开演示PPT 设计感" could never match
 * "公开演示PPT须有高设计感". Keep matching local and deterministic: NFKC,
 * lower-case, split punctuation, then ASCII words + CJK bigrams.
 */

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'in', 'is',
  'of', 'on', 'or', 'that', 'the', 'to', 'with', '的', '了', '和', '与', '及',
]);

function normalized(value: string): string {
  return String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, ' ')
    .trim();
}

export function normalizeOntologySearchText(value: string): string {
  return normalized(value);
}

function tokensFor(query: string): string[] {
  const text = normalized(query);
  if (!text) return [];
  const tokens = new Set<string>();
  for (const chunk of text.split(' ').filter(Boolean)) {
    if (/^[a-z0-9]+$/.test(chunk)) {
      if (chunk.length >= 2 && !STOPWORDS.has(chunk)) tokens.add(chunk);
      continue;
    }
    for (const word of chunk.match(/[a-z0-9]+/g) || []) {
      if (word.length >= 2 && !STOPWORDS.has(word)) tokens.add(word);
    }
    const cjk = chunk.replace(/[a-z0-9]+/g, '');
    for (let index = 0; index < cjk.length - 1; index += 1) tokens.add(cjk.slice(index, index + 2));
    if (cjk.length === 1) tokens.add(cjk);
  }
  return [...tokens];
}

export function ontologySearchTokens(query: string): string[] {
  return tokensFor(query);
}

/** Returns 0..1. Exact normalized containment wins; otherwise token coverage. */
export function ontologySearchScore(values: Array<string | number | undefined>, query: string): number {
  const q = normalized(query);
  if (!q) return 0;
  const haystacks = values
    .filter((value): value is string | number => value !== undefined && value !== null)
    .map((value) => normalized(String(value)))
    .filter(Boolean);
  if (!haystacks.length) return 0;
  if (haystacks.some((value) => value.includes(q))) return 1;

  const tokens = tokensFor(query);
  if (!tokens.length) return 0;
  const joined = haystacks.join('\u0000');
  const matched = tokens.filter((token) => joined.includes(token));
  if (!matched.length) return 0;
  const coverage = matched.length / tokens.length;
  const asciiMatched = matched.some((token) => /^[a-z0-9]+$/.test(token));
  const cjkMatched = matched.filter((token) => !/^[a-z0-9]+$/.test(token)).length;
  // Single-token fallback is still a fuzzy match; keep it below exact
  // containment so an exact alias/name is never outranked by a shared word.
  if (tokens.length === 1) return 0.5;
  if (coverage < 0.34 || (!asciiMatched && cjkMatched < 2)) return 0;
  return 0.5 + coverage * 0.49;
}

export function matchesOntologySearch(values: Array<string | number | undefined>, query: string): boolean {
  return ontologySearchScore(values, query) > 0;
}
