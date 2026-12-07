import { marked, type Token } from 'marked';
import DOMPurify from 'dompurify';

type MarkdownBlock =
  | { id: string; kind: 'code'; lang: string; code: string }
  | { id: string; kind: 'html'; html: string };

marked.setOptions({
  gfm: true,
  breaks: true,
});

const HTML_CACHE_LIMIT = 256;
const htmlCache = new Map<string, string>();

function renderSanitizedHtml(token: Token, cacheable: boolean): string {
  const cached = cacheable ? htmlCache.get(token.raw) : undefined;
  if (cached !== undefined) return cached;

  const rendered = marked.parser([token]);
  const sanitized = DOMPurify.sanitize(rendered, {
    USE_PROFILES: { html: true },
    RETURN_DOM: true,
  });
  if (!sanitized) return '';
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
  if (cacheable) {
    if (htmlCache.size >= HTML_CACHE_LIMIT) htmlCache.delete(htmlCache.keys().next().value!);
    htmlCache.set(token.raw, html);
  }
  return html;
}

export function parseMarkdownBlocks(source: string, streaming = false): MarkdownBlock[] {
  if (!source) return [];
  const tokens = marked.lexer(source);
  const blocks: MarkdownBlock[] = [];
  const hasDefinitions = Object.keys(tokens.links).length > 0;
  let offset = 0;

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    const id = `${token.type}-${offset}`;
    offset += token.raw.length;
    if (token.type === 'space') continue;

    if (token.type === 'code') {
      blocks.push({
        id,
        kind: 'code',
        lang: (token.lang || '').trim().split(/\s+/)[0] || 'text',
        code: token.text,
      });
      continue;
    }

    // Reference links depend on definitions elsewhere in the same document.
    const cacheable = !(streaming && i === tokens.length - 1) && !(hasDefinitions && token.raw.includes('['));
    blocks.push({ id, kind: 'html', html: renderSanitizedHtml(token, cacheable) });
  }

  return blocks;
}
