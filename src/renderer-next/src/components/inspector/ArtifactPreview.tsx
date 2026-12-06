import { useId, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Monitor,
  Smartphone,
} from 'lucide-react';
import { StreamingMarkdown } from '@/components/markdown/StreamingMarkdown';
import { Button } from '@/components/ui/Button';
import {
  buildSandboxedHtml,
  isLivePreviewable,
  parseMermaidGraph,
  parseTableData,
  sanitizeSvg,
  type MermaidGraph,
  type TableData,
} from '@/lib/artifact-render';
import { useCopyFeedback } from '@/lib/clipboard';
import { cn } from '@/lib/cn';
import { useI18n } from '@/lib/i18n';
import { tokenizeCode } from '@/lib/syntax';
import { resolveTheme } from '@/lib/theme';
import { useShellStore, type PreviewArtifact } from '@/stores/shell-store';

export function ArtifactPreview({
  artifact,
  onBack,
  onOpenDesktop,
}: {
  artifact: PreviewArtifact;
  onBack: () => void;
  onOpenDesktop?: () => void;
}) {
  const { t } = useI18n();
  const canRender = isLivePreviewable(artifact.kind);
  const [mode, setMode] = useState<'rendered' | 'source'>(canRender ? 'rendered' : 'source');
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop');
  const dark = resolveTheme(useShellStore((s) => s.theme)) === 'dark';
  const { copied, copy } = useCopyFeedback();

  const mermaidGraph = useMemo(
    () => (artifact.kind === 'mermaid' ? parseMermaidGraph(artifact.content) : null),
    [artifact.content, artifact.kind],
  );

  const tableData = useMemo(
    () => (artifact.kind === 'table' ? parseTableData(artifact.content, artifact.language) : null),
    [artifact.content, artifact.kind, artifact.language],
  );

  const cleanSvg = useMemo(
    () => (artifact.kind === 'svg' ? sanitizeSvg(artifact.content) : ''),
    [artifact.content, artifact.kind],
  );

  const htmlDoc = useMemo(
    () => (artifact.kind === 'html' ? buildSandboxedHtml(artifact.content, dark) : ''),
    [artifact.content, artifact.kind, dark],
  );

  const effectiveMode =
    mode === 'rendered' &&
    ((artifact.kind === 'mermaid' && !mermaidGraph) || (artifact.kind === 'table' && !tableData))
      ? 'source'
      : mode;

  const tokens = useMemo(
    () => (effectiveMode === 'source' ? tokenizeCode(artifact.content, artifact.language || 'markdown') : []),
    [artifact.content, artifact.language, effectiveMode],
  );

  const handleDownload = () => {
    const extMap: Record<PreviewArtifact['kind'], string> = {
      markdown: 'md',
      html: 'html',
      svg: 'svg',
      mermaid: 'mmd',
      table: artifact.language || 'csv',
      code: artifact.language || 'txt',
    };
    const ext = extMap[artifact.kind];
    const filename = artifact.title.includes('.') ? artifact.title : `${artifact.title}.${ext}`;
    const blob = new Blob([artifact.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const showViewportToggle = effectiveMode === 'rendered' && (artifact.kind === 'html' || artifact.kind === 'svg');

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Studio Sub-Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-code)]/55 px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Button variant="ghost" size="icon" className="h-6.5 w-6.5" onClick={onBack} title={t('artifact.back')}>
            <ArrowLeft size={13.5} />
          </Button>
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[var(--accent-soft)] text-[var(--accent)]">
            <FileText size={13} />
          </span>
          <div className="min-w-0">
            <div className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">{artifact.title}</div>
            {artifact.subtitle && (
              <div className="truncate text-[10.5px] text-[var(--text-muted)]">{artifact.subtitle}</div>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {showViewportToggle && (
            <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-0.5">
              <button
                type="button"
                aria-label={t('artifact.viewport_desktop')}
                title={t('artifact.viewport_desktop')}
                onClick={() => setViewport('desktop')}
                className={cn(
                  'rounded-md p-1 transition-colors',
                  viewport === 'desktop'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                )}
              >
                <Monitor size={12} />
              </button>
              <button
                type="button"
                aria-label={t('artifact.viewport_mobile')}
                title={t('artifact.viewport_mobile')}
                onClick={() => setViewport('mobile')}
                className={cn(
                  'rounded-md p-1 transition-colors',
                  viewport === 'mobile'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                )}
              >
                <Smartphone size={12} />
              </button>
            </div>
          )}

          {canRender && (
            <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-0.5">
              <button
                type="button"
                onClick={() => setMode('rendered')}
                className={cn(
                  'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors',
                  effectiveMode === 'rendered'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                )}
              >
                <Eye size={11} />
                <span>{t('artifact.rendered')}</span>
              </button>
              <button
                type="button"
                onClick={() => setMode('source')}
                className={cn(
                  'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors',
                  effectiveMode === 'source'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                )}
              >
                <Code2 size={11} />
                <span>{t('artifact.source')}</span>
              </button>
            </div>
          )}

          <Button variant="ghost" size="icon" className="h-6.5 w-6.5" onClick={() => copy(artifact.content)} title={t('thread.copy')}>
            {copied ? <Check size={13} className="text-[var(--status-success)]" /> : <Copy size={13} />}
          </Button>
          <Button variant="ghost" size="icon" className="h-6.5 w-6.5" onClick={handleDownload} title={t('artifact.download')}>
            <Download size={13} />
          </Button>
          {onOpenDesktop && (
            <Button variant="ghost" size="icon" className="h-6.5 w-6.5" onClick={onOpenDesktop} title={t('artifact.open_desktop')}>
              <ExternalLink size={13} />
            </Button>
          )}
        </div>
      </div>

      {/* Live Canvas or Syntax-Highlighted Source */}
      <div className="flex flex-1 min-h-0 flex-col overflow-y-auto px-4 py-4">
        {effectiveMode === 'rendered' ? (
          artifact.kind === 'html' ? (
            <div className="flex flex-1 min-h-[380px] justify-center">
              <iframe
                title={artifact.title}
                sandbox="allow-scripts"
                srcDoc={htmlDoc}
                className={cn(
                  'h-full min-h-[380px] rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-xs)] transition-all duration-150',
                  viewport === 'mobile' ? 'w-[375px] max-w-full' : 'w-full',
                )}
              />
            </div>
          ) : artifact.kind === 'svg' ? (
            <div className="flex flex-1 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-code)] p-5">
              <div
                className={cn(
                  'max-w-full overflow-auto [&_svg]:mx-auto [&_svg]:max-h-[420px] [&_svg]:max-w-full',
                  viewport === 'mobile' ? 'w-[340px]' : 'w-full',
                )}
                dangerouslySetInnerHTML={{ __html: cleanSvg }}
              />
            </div>
          ) : artifact.kind === 'mermaid' && mermaidGraph ? (
            <div className="overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-code)] p-4">
              <MermaidDiagram graph={mermaidGraph} />
            </div>
          ) : artifact.kind === 'table' && tableData ? (
            <SortableTableView data={tableData} />
          ) : (
            <div className="px-1">
              <StreamingMarkdown content={artifact.content} />
            </div>
          )
        ) : (
          <div className="space-y-2">
            {artifact.kind === 'mermaid' && !mermaidGraph && (
              <p className="text-[11.5px] text-[var(--text-muted)]">{t('artifact.mermaid_fallback')}</p>
            )}
            <pre className="m-0 overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-code)] p-4 font-mono text-[12px] leading-[1.65] text-[var(--text-primary)]">
              <code>
                {tokens.map((seg, i) => (seg.cls ? <span key={i} className={seg.cls}>{seg.text}</span> : seg.text))}
              </code>
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}

function SortableTableView({ data }: { data: TableData }) {
  const { t } = useI18n();
  const [sort, setSort] = useState<{ col: number; dir: 'asc' | 'desc' } | null>(null);

  const sortedRows = useMemo(() => {
    if (!sort) return data.rows;
    const { col, dir } = sort;
    return [...data.rows].sort((a, b) => {
      const av = a[col] ?? '';
      const bv = b[col] ?? '';
      const an = Number(av);
      const bn = Number(bv);
      const cmp = !Number.isNaN(an) && !Number.isNaN(bn) && av !== '' && bv !== ''
        ? an - bn
        : av.localeCompare(bv);
      return dir === 'asc' ? cmp : -cmp;
    });
  }, [data.rows, sort]);

  const toggleSort = (col: number) => {
    setSort((cur) => {
      if (!cur || cur.col !== col) return { col, dir: 'asc' };
      if (cur.dir === 'asc') return { col, dir: 'desc' };
      return null;
    });
  };

  return (
    <div className="space-y-2.5">
      <div className="text-[11px] font-medium tabular-nums text-[var(--text-muted)]">
        {t('artifact.rows_cols', { rows: data.rows.length, cols: data.columns.length })}
      </div>
      <div className="overflow-x-auto rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-xs)]">
        <table className="w-full border-collapse text-left text-[12px] tabular-nums">
          <thead>
            <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-inset)]">
              {data.columns.map((col, idx) => (
                <th key={`${col}-${idx}`} className="px-3 py-2 font-medium text-[var(--text-muted)]">
                  <button
                    type="button"
                    onClick={() => toggleSort(idx)}
                    className="inline-flex items-center gap-1 whitespace-nowrap hover:text-[var(--text-primary)] transition-colors"
                  >
                    <span>{col}</span>
                    {sort?.col === idx && (sort.dir === 'asc' ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-subtle)]">
            {sortedRows.map((row, rIdx) => (
              <tr key={rIdx} className="hover:bg-[var(--bg-surface-hover)]">
                {row.map((cell, cIdx) => (
                  <td
                    key={cIdx}
                    className={cn(
                      'px-3 py-2 text-[var(--text-secondary)]',
                      cIdx === 0 && 'whitespace-nowrap font-medium text-[var(--text-primary)]',
                    )}
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function MermaidDiagram({ graph }: { graph: MermaidGraph }) {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const markerId = `cs-arrow-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  return (
    <svg
      viewBox={`0 0 ${graph.width} ${graph.height}`}
      className="mx-auto h-auto max-w-full"
      role="img"
      aria-label="Diagram"
    >
      <defs>
        <marker id={markerId} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 1 1 L 9 5 L 1 9 z" fill="var(--accent)" />
        </marker>
      </defs>

      {graph.edges.map((edge, idx) => {
        const a = byId.get(edge.from);
        const b = byId.get(edge.to);
        if (!a || !b) return null;
        const x1 = graph.direction === 'TD' ? a.x + a.w / 2 : a.x + a.w;
        const y1 = graph.direction === 'TD' ? a.y + a.h : a.y + a.h / 2;
        const x2 = graph.direction === 'TD' ? b.x + b.w / 2 : b.x;
        const y2 = graph.direction === 'TD' ? b.y : b.y + b.h / 2;
        const mx = (x1 + x2) / 2;
        const my = (y1 + y2) / 2;
        const d = graph.direction === 'TD'
          ? `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`
          : `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
        return (
          <g key={`${edge.from}-${edge.to}-${idx}`}>
            <path
              d={d}
              fill="none"
              stroke="var(--border-strong)"
              strokeWidth="1.5"
              strokeDasharray={edge.dashed ? '4 4' : undefined}
              markerEnd={`url(#${markerId})`}
            />
            {edge.label && (
              <text
                x={mx}
                y={my - 5}
                textAnchor="middle"
                fontSize="10.5"
                fill="var(--text-muted)"
              >
                {edge.label}
              </text>
            )}
          </g>
        );
      })}

      {graph.nodes.map((node) => (
        <g key={node.id}>
          {node.shape === 'diamond' ? (
            <polygon
              points={`${node.x + node.w / 2},${node.y} ${node.x + node.w},${node.y + node.h / 2} ${node.x + node.w / 2},${node.y + node.h} ${node.x},${node.y + node.h / 2}`}
              fill="var(--bg-surface)"
              stroke="var(--accent)"
              strokeWidth="1.4"
            />
          ) : (
            <rect
              x={node.x}
              y={node.y}
              width={node.w}
              height={node.h}
              rx={node.shape === 'round' ? 22 : 10}
              fill="var(--bg-surface)"
              stroke="var(--border-default)"
              strokeWidth="1.2"
            />
          )}
          <text
            x={node.x + node.w / 2}
            y={node.y + node.h / 2 + 4}
            textAnchor="middle"
            fontSize="12"
            fontWeight="500"
            fill="var(--text-primary)"
          >
            {node.label.length > 18 ? `${node.label.slice(0, 17)}…` : node.label}
          </text>
        </g>
      ))}
    </svg>
  );
}
