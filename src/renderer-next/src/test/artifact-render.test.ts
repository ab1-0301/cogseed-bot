import { describe, expect, it } from 'vitest';
import {
  buildSandboxedHtml,
  detectArtifactKind,
  parseMermaidGraph,
  parseTableData,
  sanitizeSvg,
} from '@/lib/artifact-render';

describe('artifact-render', () => {
  it('detects live-previewable artifact kinds accurately', () => {
    expect(detectArtifactKind('html', '<div>Hello</div>')).toBe('html');
    expect(detectArtifactKind('svg', '<svg><circle r="10"/></svg>')).toBe('svg');
    expect(detectArtifactKind('mermaid', 'flowchart TD\nA-->B')).toBe('mermaid');
    expect(detectArtifactKind('csv', 'Name,Score\nAlpha,98')).toBe('table');
    expect(detectArtifactKind('json', '[{"bot":"Ops","ok":true}]')).toBe('table');
    expect(detectArtifactKind('json', '{"scalar":1}')).toBe('code');
    expect(detectArtifactKind('ts', 'const a = 1;')).toBe('code');
  });

  it('parses CSV with quoted commas and JSON arrays into tabular rows', () => {
    const csv = parseTableData('Name,Note\n"CogSeed, Inc.",Top\nOps,Fast', 'csv');
    expect(csv).toEqual({
      columns: ['Name', 'Note'],
      rows: [
        ['CogSeed, Inc.', 'Top'],
        ['Ops', 'Fast'],
      ],
    });

    const json = parseTableData('[{"id":1,"name":"A"},{"id":2,"name":"B","extra":true}]', 'json');
    expect(json?.columns).toEqual(['id', 'name', 'extra']);
    expect(json?.rows[0]).toEqual(['1', 'A', '']);
    expect(json?.rows[1]).toEqual(['2', 'B', 'true']);
    expect(parseTableData('[Id],Notes\r\n1,"line one\r\nline ""two"""', 'csv')?.rows)
      .toEqual([['1', 'line one\r\nline "two"']]);
    expect(parseTableData('Id,Notes\n1,"unfinished', 'csv')).toBeNull();
  });

  it('parses flowchart mermaid graphs into positioned nodes and edges', () => {
    const graph = parseMermaidGraph([
      'flowchart LR',
      'A[User Prompt] --> B{Router}',
      'B -->|Research| C((Analyst))',
      'B -.-> D[Ops]',
    ].join('\n'));
    expect(graph).not.toBeNull();
    expect(graph!.direction).toBe('LR');
    expect(graph!.nodes).toHaveLength(4);
    expect(graph!.edges).toHaveLength(3);
    expect(graph!.edges[1]?.label).toBe('Research');
    expect(graph!.edges[2]?.dashed).toBe(true);
    expect(parseMermaidGraph('pie title Pets\n"Dogs": 50')).toBeNull();
    for (const [dir, axis] of [['RL', 'x'], ['BT', 'y']] as const) {
      const reversed = parseMermaidGraph(`flowchart ${dir}\nA --> B\nB --> A`)!;
      const [a, b] = reversed.nodes;
      expect(a![axis]).toBeGreaterThan(b![axis]);
    }
  });

  it('sanitizes unsafe SVG scripts and builds color-scheme-aware sandboxed HTML', () => {
    const svg = sanitizeSvg('<svg><script>alert(1)</script><rect width="10" height="10"/></svg>');
    expect(svg).not.toContain('<script>');
    expect(svg).toContain('<rect');
    expect(buildSandboxedHtml('<h1>Hi</h1>', true)).toContain('color-scheme:dark');
    expect(buildSandboxedHtml('<html><body>Hi</body></html>', true)).toMatch(/<html><head>.*color-scheme:dark.*<\/head><body>/s);
  });
});
