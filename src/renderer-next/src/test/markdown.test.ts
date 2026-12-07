import { describe, expect, it } from 'vitest';
import { parseMarkdownBlocks } from '@/lib/markdown';
import { tokenizeCode } from '@/lib/syntax';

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
    expect(blocks[1]).toMatchObject({ kind: 'html', html: expect.not.stringContaining('<script>') });
    expect(blocks[1]).toMatchObject({ html: expect.stringContaining('<strong>world</strong>') });
    expect(blocks[2]).toMatchObject({ kind: 'code', lang: 'ts', code: 'const x = 42;' });
  });

  it('keeps block identities as the streaming tail grows', () => {
    const first = parseMarkdownBlocks('First paragraph.\n\nSecond ');
    const next = parseMarkdownBlocks('First paragraph.\n\nSecond paragraph grows');
    expect(first[0]?.id).toBe(next[0]?.id);
    expect(first[1]?.id).toBe(next[1]?.id);
    expect(first[1]).not.toEqual(next[1]);
  });

  it('resolves reference links in the current document even when the paragraph was cached', () => {
    const text = 'See [manual][ref].';
    parseMarkdownBlocks(text);
    for (const url of ['https://one.example/', 'https://two.example/']) {
      const [block] = parseMarkdownBlocks(text + '\n\n[ref]: ' + url);
      expect(block).toMatchObject({ html: expect.stringContaining('href="' + url + '"') });
    }
  });

  it('contains wide tables and opens sanitized Markdown and HTML links in an isolated tab', () => {
    const blocks = parseMarkdownBlocks([
      '| Source | Note |', '| --- | --- |', '| [Docs](https://example.org) | Reference |', '',
      '<a href="https://example.org/next" target="_self" rel="opener">Next</a>',
    ].join('\n'));
    const doc = new DOMParser().parseFromString(blocks.map(block => block.kind === 'html' ? block.html : '').join(''), 'text/html');
    expect(doc.querySelector('.markdown-table-scroll > table')?.textContent).toContain('Reference');
    const links = [...doc.querySelectorAll('a[href]')];
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    }
  });
});

it('highlights private methods and spaced calls without treating them as hash comments', () => {
  const code = 'this.#run       (42); return value';
  const segments = tokenizeCode(code, 'ts');
  expect(segments.map(s => s.text).join('')).toBe(code);
  expect(segments).toContainEqual({ text: 'run', cls: 'syn-fn' });
  expect(segments).toContainEqual({ text: 'return', cls: 'syn-kw' });
  expect(tokenizeCode('x = 1 # comment', 'python')).toContainEqual({ text: '# comment', cls: 'syn-cmt' });
});
