import DOMPurify from 'dompurify';
import type { PreviewArtifact } from '@/stores/shell-store';

export interface TableData {
  columns: string[];
  rows: string[][];
}

interface MermaidNode {
  id: string;
  label: string;
  shape: 'rect' | 'round' | 'diamond';
  x: number;
  y: number;
  w: number;
  h: number;
}

interface MermaidEdge {
  from: string;
  to: string;
  label?: string;
  dashed?: boolean;
}

export interface MermaidGraph {
  direction: 'TD' | 'LR';
  width: number;
  height: number;
  nodes: MermaidNode[];
  edges: MermaidEdge[];
}

export function detectArtifactKind(lang: string, content: string): PreviewArtifact['kind'] {
  const lower = lang.trim().toLowerCase();
  if (lower === 'html' || lower === 'htm') return 'html';
  if (lower === 'svg' || (lower === 'xml' && /^\s*<svg[\s>]/i.test(content))) return 'svg';
  if (lower === 'mermaid') return 'mermaid';
  if (lower === 'md' || lower === 'markdown') return 'markdown';
  if ((lower === 'csv' || lower === 'tsv') && parseTableData(content, lower)) return 'table';
  if (lower === 'json' && parseTableData(content, 'json')) return 'table';
  return 'code';
}

export function isLivePreviewable(kind: PreviewArtifact['kind']): boolean {
  return kind !== 'code';
}

export function buildSandboxedHtml(source: string, dark: boolean): string {
  const scheme = dark ? 'dark' : 'light';
  const baseStyle = `<meta name="color-scheme" content="${scheme}"><style>:root{color-scheme:${scheme};font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC",sans-serif;}body{margin:16px;background:Canvas;color:CanvasText;line-height:1.6;}</style>`;
  if (/<html[\s>]/i.test(source)) {
    if (/<head[\s>]/i.test(source)) return source.replace(/<head([^>]*)>/i, `<head$1>${baseStyle}`);
    return source.replace(/(<html[^>]*>)/i, `$1<head>${baseStyle}</head>`);
  }
  return `<!doctype html><html><head><meta charset="utf-8">${baseStyle}</head><body>${source}</body></html>`;
}

export function sanitizeSvg(source: string): string {
  return DOMPurify.sanitize(source, { USE_PROFILES: { svg: true, svgFilters: true } });
}

function delimitedTable(source: string, delimiter: string): TableData | null {
  const records: string[][] = [];
  let cells: string[] = [];
  let field = '';
  let inQuotes = false;
  let start = 0;
  for (let i = 0; i <= source.length && records.length < 201; i++) {
    const ch = source[i];
    if (ch === '"') {
      if (inQuotes && source[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes && ch === delimiter) {
      cells.push(field.trim());
      field = '';
    } else if (ch === undefined || (!inQuotes && (ch === '\n' || ch === '\r'))) {
      if (inQuotes) return null;
      if (cells.length || source.slice(start, i).trim()) {
        cells.push(field.trim());
        records.push(cells);
      }
      if (ch === '\r' && source[i + 1] === '\n') i++;
      cells = [];
      field = '';
      start = i + 1;
    } else {
      field += ch;
    }
  }
  const [columns, ...values] = records;
  if (!columns || columns.length < 2 || !values.length) return null;
  return { columns, rows: values.map(cells => columns.map((_, i) => cells[i] ?? '')) };
}

export function parseTableData(content: string, lang?: string): TableData | null {
  const trimmed = content.trim();
  if (!trimmed) return null;
  const lower = (lang || '').toLowerCase();

  if (lower === 'json' || (!lower && trimmed.startsWith('['))) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) return null;
      const entries = parsed.slice(0, 200);
      const colSet = new Set<string>();
      for (const entry of entries) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
        for (const key of Object.keys(entry as Record<string, unknown>)) colSet.add(key);
      }
      const columns = Array.from(colSet);
      if (columns.length === 0) return null;
      const rows = entries.map((entry) => {
        const rec = entry as Record<string, unknown>;
        return columns.map((col) => {
          const val = rec[col];
          if (val === null || val === undefined) return '';
          return typeof val === 'object' ? JSON.stringify(val) : String(val);
        });
      });
      return { columns, rows };
    } catch {
      return null;
    }
  }

  const tabSeparated = lower === 'tsv' || (lower !== 'csv' && /^[^,\r\n]*\t[^,\r\n]*(?:\r|\n|$)/.test(trimmed));
  return delimitedTable(trimmed, tabSeparated ? '\t' : ',');
}

function parseNodeToken(raw: string): { id: string; label: string; shape: MermaidNode['shape'] } | null {
  const token = raw.trim();
  if (!token) return null;
  const match = /^([A-Za-z0-9_-]+)\s*(?:\(\(([^)]+)\)\)|\[([^\]]+)\]|\(([^)]+)\)|\{([^}]+)\})?$/.exec(token);
  if (!match) return null;
  const id = match[1]!;
  if (match[2]) return { id, label: match[2].replace(/^"|"$/g, '').trim(), shape: 'round' };
  if (match[3]) return { id, label: match[3].replace(/^"|"$/g, '').trim(), shape: 'rect' };
  if (match[4]) return { id, label: match[4].replace(/^"|"$/g, '').trim(), shape: 'round' };
  if (match[5]) return { id, label: match[5].replace(/^"|"$/g, '').trim(), shape: 'diamond' };
  return { id, label: id, shape: 'rect' };
}

export function parseMermaidGraph(source: string): MermaidGraph | null {
  const lines = source
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('%%'));
  if (lines.length < 2) return null;

  const header = /^(?:flowchart|graph)\s+(TD|TB|LR|RL|BT)\b/i.exec(lines[0]!);
  if (!header) return null;
  const orientation = header[1]!.toUpperCase();
  const direction = orientation === 'LR' || orientation === 'RL' ? 'LR' : 'TD';
  const reverse = orientation === 'RL' || orientation === 'BT';

  const nodeMap = new Map<string, { id: string; label: string; shape: MermaidNode['shape'] }>();
  const edges: MermaidEdge[] = [];
  const register = (info: { id: string; label: string; shape: MermaidNode['shape'] }) => {
    const existing = nodeMap.get(info.id);
    if (!existing || (existing.label === existing.id && info.label !== info.id)) {
      nodeMap.set(info.id, info);
    }
  };

  for (const line of lines.slice(1)) {
    if (/^(?:subgraph|end|style|classDef|class|click)\b/i.test(line)) continue;
    const edgeMatch = /^(.+?)\s*(-->|-\.-+>|==>|--\s+([^>-]+?)\s+-->)\s*(?:\|([^|]+)\|)?\s*(.+)$/.exec(line);
    if (edgeMatch) {
      const from = parseNodeToken(edgeMatch[1]!);
      const to = parseNodeToken(edgeMatch[5]!);
      if (from && to) {
        register(from);
        register(to);
        edges.push({
          from: from.id,
          to: to.id,
          label: (edgeMatch[4] ?? edgeMatch[3])?.trim(),
          dashed: edgeMatch[2]!.includes('.'),
        });
      }
      continue;
    }
    const solo = parseNodeToken(line);
    if (solo) register(solo);
  }

  if (nodeMap.size === 0) return null;

  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const id of nodeMap.keys()) {
    inDegree.set(id, 0);
    adj.set(id, []);
  }
  for (const edge of edges) {
    adj.get(edge.from)!.push(edge.to);
    inDegree.set(edge.to, inDegree.get(edge.to)! + 1);
  }

  const rank = new Map<string, number>();
  const remaining = new Set(nodeMap.keys());
  const queue = Array.from(remaining).filter(id => inDegree.get(id) === 0);
  for (let head = 0; remaining.size; head++) {
    // A component containing a cycle may have no zero-indegree node.
    if (head === queue.length) queue.push(remaining.values().next().value!);
    const u = queue[head]!;
    const r = rank.get(u) ?? 0;
    remaining.delete(u);
    rank.set(u, r);
    for (const v of adj.get(u)!) {
      if (!remaining.has(v)) continue;
      rank.set(v, Math.max(rank.get(v) ?? 0, r + 1));
      const degree = inDegree.get(v)! - 1;
      inDegree.set(v, degree);
      if (!degree) queue.push(v);
    }
  }

  const layers = new Map<number, string[]>();
  for (const [id, r] of rank.entries()) {
    const list = layers.get(r) ?? [];
    list.push(id);
    layers.set(r, list);
  }

  const pad = 28;
  const nodeW = 148;
  const nodeH = 44;
  const gapX = 52;
  const gapY = 58;
  let maxRank = 0, maxLane = 0;
  for (const [r, ids] of layers) {
    maxRank = Math.max(maxRank, r);
    maxLane = Math.max(maxLane, ids.length);
  }

  const nodes: MermaidNode[] = [];
  for (const [rank, ids] of layers) {
    const r = reverse ? maxRank - rank : rank;
    ids.forEach((id, laneIdx) => {
      const info = nodeMap.get(id)!;
      const offset = ((maxLane - ids.length) / 2);
      const x = direction === 'TD'
        ? pad + (laneIdx + offset) * (nodeW + gapX)
        : pad + r * (nodeW + gapX);
      const y = direction === 'TD'
        ? pad + r * (nodeH + gapY)
        : pad + (laneIdx + offset) * (nodeH + gapY);
      nodes.push({ ...info, x, y, w: nodeW, h: nodeH });
    });
  }

  const width = 2 * pad + nodeW + (direction === 'TD' ? maxLane - 1 : maxRank) * (nodeW + gapX);
  const height = 2 * pad + nodeH + (direction === 'TD' ? maxRank : maxLane - 1) * (nodeH + gapY);
  return { direction, width, height, nodes, edges };
}
