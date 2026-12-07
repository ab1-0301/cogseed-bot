import React, { useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Copy, Eye, PanelRightOpen } from 'lucide-react';
import { detectArtifactKind, isLivePreviewable } from '@/lib/artifact-render';
import { useCopyFeedback } from '@/lib/clipboard';
import { parseMarkdownBlocks } from '@/lib/markdown';
import { tokenizeCode } from '@/lib/syntax';
import { useI18n } from '@/lib/i18n';
import { useShellStore } from '@/stores/shell-store';

const COLLAPSE_THRESHOLD = 24;
const PREVIEW_LINES = 16;

function countLines(text: string): number {
  if (!text) return 0;
  let count = 1;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) count += 1;
  return count;
}

function takeFirstLines(text: string, maxLines: number): string {
  let idx = -1;
  for (let seen = 0; seen < maxLines; seen += 1) {
    idx = text.indexOf('\n', idx + 1);
    if (idx === -1) return text;
  }
  return text.slice(0, idx);
}

const CodeBlock = React.memo(function CodeBlock({ lang, code, streaming }: { lang: string; code: string; streaming: boolean }) {
  const { t } = useI18n();
  const openArtifactPreview = useShellStore((s) => s.openArtifactPreview);
  const { copied, copy } = useCopyFeedback(1600);
  const lineCount = useMemo(() => countLines(code), [code]);
  const isLong = lineCount > COLLAPSE_THRESHOLD;
  const [collapseOverride, setCollapsed] = useState<boolean>();
  const collapsed = isLong && (collapseOverride ?? true);
  const displayCode = useMemo(
    () => (collapsed ? takeFirstLines(code, PREVIEW_LINES) : code),
    [code, collapsed],
  );
  const tokens = useMemo(() => tokenizeCode(displayCode, lang, !streaming), [displayCode, lang, streaming]);

  const artifactKind = useMemo(() => detectArtifactKind(lang, code), [lang, code]);
  const livePreviewable = isLivePreviewable(artifactKind);

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-code)] shadow-[var(--shadow-xs)]">
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3.5 py-2 text-[11px] text-[var(--text-muted)]">
        <div className="flex items-center gap-2">
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" aria-hidden="true" />
          <span className="font-mono font-medium uppercase tracking-wider">{lang}</span>
          {lineCount > 1 && (
            <span className="tabular-nums text-[10.5px] text-[var(--text-faint)]">
              · {t('code.lines', { n: lineCount })}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {isLong && (
            <button
              type="button"
              onClick={() => setCollapsed(!collapsed)}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors"
            >
              {collapsed ? <ChevronDown className="h-3 w-3" /> : <ChevronUp className="h-3 w-3" />}
              <span>{collapsed ? t('code.expand', { n: lineCount }) : t('code.collapse')}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              openArtifactPreview({
                id: `${artifactKind}-${lang}-${code.length}`,
                title: `snippet.${lang}`,
                kind: artifactKind,
                language: lang,
                content: code,
              })
            }
            className={
              livePreviewable
                ? 'inline-flex items-center gap-1 rounded-md bg-[var(--accent-soft)] px-2 py-0.5 font-medium text-[var(--accent-text)] hover:opacity-90 transition-opacity'
                : 'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors'
            }
            title={t(livePreviewable ? 'artifact.live_preview' : 'thread.preview_canvas')}
          >
            {livePreviewable ? (
              <>
                <Eye className="h-3 w-3" />
                <span>{t('artifact.live_preview')}</span>
              </>
            ) : (
              <PanelRightOpen className="h-3 w-3" />
            )}
          </button>
          <button
            type="button"
            onClick={() => copy(code)}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors"
          >
            {copied ? <Check className="h-3 w-3 text-[var(--status-success)]" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? t('thread.copied') : t('thread.copy')}</span>
          </button>
        </div>
      </div>
      <div className="relative">
        <pre className="m-0 overflow-x-auto px-4 py-3.5 font-mono text-[12.5px] leading-[1.65] text-[var(--text-primary)]">
          <code>
            {tokens.map((seg, i) => (seg.cls ? <span key={i} className={seg.cls}>{seg.text}</span> : seg.text))}
          </code>
        </pre>
        {collapsed && (
          <div className="flex items-center justify-center border-t border-[var(--border-subtle)] bg-[var(--bg-code)] py-1.5">
            <button
              type="button"
              onClick={() => setCollapsed(false)}
              className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--accent-text)] hover:underline"
            >
              <ChevronDown className="h-3.5 w-3.5" />
              <span>{t('code.expand', { n: lineCount })}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
});

const HtmlBlock = React.memo(function HtmlBlock({ html }: { html: string }) {
  return <div dangerouslySetInnerHTML={{ __html: html }} />;
});

export const StreamingMarkdown = React.memo(function StreamingMarkdown({
  content,
  streaming = false,
}: {
  content: string;
  streaming?: boolean;
}) {
  const blocks = useMemo(() => parseMarkdownBlocks(content, streaming), [content, streaming]);

  return (
    <div className="cogseed-prose">
      {blocks.map((block, index) =>
        block.kind === 'code' ? (
          <CodeBlock key={block.id} lang={block.lang} code={block.code} streaming={streaming && index === blocks.length - 1} />
        ) : (
          <HtmlBlock key={block.id} html={block.html} />
        ),
      )}
      {streaming && (
        <span
          className="ml-1 inline-block h-3.5 w-1.5 align-middle rounded-xs bg-[var(--accent)] animate-pulse"
          aria-hidden="true"
        />
      )}
    </div>
  );
});
