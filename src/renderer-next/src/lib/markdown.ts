import { marked, type Token } from 'marked';
import DOMPurify from 'dompurify';

export interface MarkdownBlock {
  id: string;
  kind: 'code' | 'html';
  raw: string;
  lang?: string;
  code?: string;
  html?: string;
}

marked.setOptions({
  gfm: true,
  breaks: true,
});

const HTML_CACHE_LIMIT = 256;
const htmlCache = new Map<string, string>();

function renderSanitizedHtml(token: Token): string | null {
  const cached = htmlCache.get(token.raw);
  if (cached !== undefined) {
    htmlCache.delete(token.raw);
    htmlCache.set(token.raw, cached);
    return cached;
  }

  const rendered = marked.parser([token]);
  const sanitized = DOMPurify.sanitize(rendered, {
    USE_PROFILES: { html: true },
    RETURN_DOM: true,
  });
  if (!sanitized) return null;

  for (const link of sanitized.querySelectorAll('a[href]')) {
    link.setAttribute('target', '_blank');
    link.setAttribute('rel', 'noopener noreferrer');
  }
  for (const table of sanitized.querySelectorAll('table')) {
    const wrapper = document.createElement('div');
    wrapper.className = 'markdown-table-scroll';
    table.replaceWith(wrapper);
    wrapper.append(table);
  }

  const html = sanitized.innerHTML;
  if (htmlCache.size >= HTML_CACHE_LIMIT) {
    const oldest = htmlCache.keys().next().value;
    if (oldest !== undefined) htmlCache.delete(oldest);
  }
  htmlCache.set(token.raw, html);
  return html;
}

/**
 * Split Markdown into top-level structural blocks using `marked.lexer`.
 * Completed blocks hit the bounded LRU HTML cache in O(1), avoiding O(n^2)
 * marked + DOMPurify reparsing during token-by-token streaming.
 */
export function parseMarkdownBlocks(source: string): MarkdownBlock[] {
  if (!source) return [];
  const tokens = marked.lexer(source);
  const blocks: MarkdownBlock[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] as Token;
    if (token.type === 'space') continue;

    if (token.type === 'code') {
      blocks.push({
        id: `code-${i}-${token.raw.length}`,
        kind: 'code',
        raw: token.raw,
        lang: (token.lang || '').trim().split(/\s+/)[0] || 'text',
        code: token.text,
      });
      continue;
    }

    const html = renderSanitizedHtml(token);
    if (html === null) continue;
    blocks.push({
      id: `blk-${i}-${token.type}-${token.raw.length}`,
      kind: 'html',
      raw: token.raw,
      html,
    });
  }

  return blocks;
}
