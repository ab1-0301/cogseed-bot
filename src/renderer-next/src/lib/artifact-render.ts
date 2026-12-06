import DOMPurify from 'dompurify';
import type { PreviewArtifact } from '@/stores/shell-store';

export interface TableData {
  columns: string[];
  rows: string[][];
}

export interface MermaidNode {
  id: string;
  label: string;
  shape: 'rect' | 'round' | 'diamond';
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface MermaidEdge {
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
  const trimmed = content.trim();
  if (lower === 'html' || lower === 'htm') return 'html';
  if (lower === 'svg' || (lower === 'xml' && /^<svg[\s>]/i.test(trimmed))) return 'svg';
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

function splitDelimitedLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

export function parseTableData(content: string, lang?: string): TableData | null {
  const trimmed = content.trim();
  if (!trimmed) return null;
  const lower = (lang || '').toLowerCase();

  if (lower === 'json' || trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!Array.isArray(parsed) || parsed.length === 0) return null;
      const first = parsed[0];
      if (!first || typeof first !== 'object' || Array.isArray(first)) return null;
      const colSet = new Set<string>();
      for (const entry of parsed.slice(0, 200)) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
        for (const key of Object.keys(entry as Record<string, unknown>)) colSet.add(key);
      }
      const columns = Array.from(colSet);
      if (columns.length === 0) return null;
      const rows = parsed.slice(0, 200).map((entry) => {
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

  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return null;
  const delimiter = lower === 'tsv' || (lines[0]!.includes('\t') && !lines[0]!.includes(',')) ? '\t' : ',';
  const columns = splitDelimitedLine(lines[0]!, delimiter);
  if (columns.length < 2) return null;
  const rows = lines.slice(1, 201).map((line) => {
    const cells = splitDelimitedLine(line, delimiter);
    return columns.map((_, idx) => cells[idx] ?? '');
  });
  return { columns, rows };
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
  const direction: 'TD' | 'LR' = header[1]!.toUpperCase() === 'LR' || header[1]!.toUpperCase() === 'RL' ? 'LR' : 'TD';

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

  // Assign topological ranks via BFS
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const id of nodeMap.keys()) {
    inDegree.set(id, 0);
    adj.set(id, []);
  }
  for (const edge of edges) {
    adj.get(edge.from)?.push(edge.to);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }

  const rank = new Map<string, number>();
  const queue = Array.from(nodeMap.keys()).filter((id) => (inDegree.get(id) ?? 0) === 0);
  if (queue.length === 0) queue.push(Array.from(nodeMap.keys())[0]!);
  for (const id of queue) rank.set(id, 0);

  for (let head = 0; head < queue.length; head += 1) {
    const u = queue[head]!;
    const r = rank.get(u) ?? 0;
    for (const v of adj.get(u) ?? []) {
      const nextRank = r + 1;
      if ((rank.get(v) ?? -1) < nextRank && nextRank < nodeMap.size) {
        rank.set(v, nextRank);
        queue.push(v);
      }
    }
  }
  for (const id of nodeMap.keys()) {
    if (!rank.has(id)) rank.set(id, 0);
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
  const sortedRanks = Array.from(layers.keys()).sort((a, b) => a - b);
  const maxLane = Math.max(...Array.from(layers.values()).map((l) => l.length), 1);

  const nodes: MermaidNode[] = [];
  for (const r of sortedRanks) {
    const ids = layers.get(r)!;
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

  const width = Math.max(...nodes.map((n) => n.x + n.w)) + pad;
  const height = Math.max(...nodes.map((n) => n.y + n.h)) + pad;
  return { direction, width, height, nodes, edges };
}
