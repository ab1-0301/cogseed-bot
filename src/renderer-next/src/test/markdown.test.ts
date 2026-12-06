import { describe, expect, it } from 'vitest';
import { parseMarkdownBlocks } from '@/lib/markdown';

describe('parseMarkdownBlocks', () => {
  it('splits paragraphs, code fences, and sanitizes unsafe scripts', () => {
    const src = [
      '### Title',
      '',
      'Hello <script>alert(1)</script> **world**.',
      '',
      '```ts',
      'const x = 42;',
      '```',
    ].join('\n');

    const blocks = parseMarkdownBlocks(src);
    expect(blocks.length).toBe(3);
    expect(blocks[0]?.kind).toBe('html');
    expect(blocks[1]?.html).not.toContain('<script>');
    expect(blocks[1]?.html).toContain('<strong>world</strong>');
    expect(blocks[2]?.kind).toBe('code');
    expect(blocks[2]?.lang).toBe('ts');
    expect(blocks[2]?.code).toBe('const x = 42;');
  });

  it('keeps leading block ids stable when appending to tail during streaming', () => {
    const first = parseMarkdownBlocks('First paragraph.\n\nSecond ');
    const next = parseMarkdownBlocks('First paragraph.\n\nSecond paragraph grows');
    expect(first[0]?.id).toBe(next[0]?.id);
    expect(first[1]?.id).not.toBe(next[1]?.id);
  });

  it('contains wide tables and opens sanitized Markdown and HTML links in an isolated tab', () => {
    const blocks = parseMarkdownBlocks([
      '| Source | Note |', '| --- | --- |', '| [Docs](https://example.org) | Reference |', '',
      '<a href="https://example.org/next" target="_self" rel="opener">Next</a>',
    ].join('\n'));
    const doc = new DOMParser().parseFromString(blocks.map(block => block.html).join(''), 'text/html');
    expect(doc.querySelector('.markdown-table-scroll > table')?.textContent).toContain('Reference');
    const links = [...doc.querySelectorAll('a[href]')];
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    }
  });
});
