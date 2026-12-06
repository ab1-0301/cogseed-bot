import React, { useEffect, useId, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  BookmarkPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Folder,
  PanelRightOpen,
  Paperclip,
  Quote,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { cogseedApi } from '@/api/client';
import { useCopyFeedback } from '@/lib/clipboard';
import { cn } from '@/lib/cn';
import { useI18n } from '@/lib/i18n';
import { StreamingMarkdown } from '@/components/markdown/StreamingMarkdown';
import { BotAvatar } from '@/components/ui/Avatar';
import { useShellStore } from '@/stores/shell-store';
import { toast } from '@/stores/toast-store';
import type { ActiveTurnStep } from '@/stores/stream-store';
import { Button } from '@/components/ui/Button';

export interface DisplayMessageProps {
  botId: string;
  role: 'user' | 'assistant';
  authorName: string;
  authorSeed: string;
  authorColor?: string;
  authorIcon?: string;
  content: string;
  files?: string[];
  thinking?: string;
  timestamp?: string | null;
  spaceName?: string | null;
  streaming?: boolean;
  steps?: ActiveTurnStep[];
}

function ToolConsole({ step }: { step: ActiveTurnStep }) {
  const { t } = useI18n();
  const id = useId();
  const [override, setOverride] = useState<boolean>();
  const expanded = override ?? step.status === 'running';
  const log = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [expanded, step.output]);
  return <div>
    <Button size="xs" variant="ghost" aria-controls={id} aria-expanded={expanded} onClick={() => setOverride(!expanded)}>
      {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}{t('thread.tool_output')}
    </Button>
    {expanded && <pre id={id} ref={log} tabIndex={0}
      className="max-h-32 overflow-auto rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 font-mono text-[11px]">{step.output}</pre>}
  </div>;
}

function formatTime(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function extractTitle(content: string, fallback: string): string {
  const heading = content.match(/^#{1,3}\s+(.+)$/m)?.[1]?.trim();
  if (heading) return heading.slice(0, 48);
  const firstLine = content.split('\n').map(l => l.trim()).find(Boolean);
  return firstLine ? firstLine.replace(/[*_`#]/g, '').slice(0, 36) : fallback;
}

export const MessageItem = React.memo(function MessageItem({
  botId,
  role,
  authorName,
  authorSeed,
  authorColor,
  authorIcon,
  content,
  files,
  thinking,
  timestamp,
  spaceName,
  streaming = false,
  steps,
}: DisplayMessageProps) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const openArtifactPreview = useShellStore((s) => s.openArtifactPreview);
  const setQuote = useShellStore((s) => s.setQuote);
  const focusComposer = useShellStore((s) => s.focusComposer);
  const [thinkingOpen, setThinkingOpen] = useState(streaming);
  const { copied, copy } = useCopyFeedback();

  const saveKnowledge = useMutation({
    mutationFn: () =>
      cogseedApi.upsertKnowledge({
        id: `kn-${Date.now().toString(36)}`,
        kind: 'note',
        title: extractTitle(content, authorName),
        body: content,
        spaceId: null,
      }),
    onSuccess: () => {
      toast.success(t('knowledge.saved_toast'));
      void qc.invalidateQueries({ queryKey: ['knowledge'] });
    },
  });

  const handleCopy = () => copy(content);

  const handleQuote = () => {
    const excerpt = content.replace(/\s+/g, ' ').trim().slice(0, 140);
    if (!excerpt) return;
    setQuote(botId, { author: role === 'assistant' ? authorName : 'You', excerpt });
    focusComposer();
  };

  if (role === 'user') {
    return (
      <div className="group flex flex-col items-end gap-1.5">
        <div className="flex items-center gap-2 text-[11px] text-[var(--text-faint)]">
          {content && (
            <button
              type="button"
              onClick={handleQuote}
              className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-opacity"
            >
              <Quote className="h-2.5 w-2.5" />
              <span>{t('thread.quote')}</span>
            </button>
          )}
          {spaceName && (
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-inset)] px-2 py-0.5 text-[10.5px] text-[var(--text-muted)]">
              <Folder className="h-2.5 w-2.5" />
              {spaceName}
            </span>
          )}
          <span className="tabular-nums">{formatTime(timestamp)}</span>
        </div>
        <div className="max-w-[78%] rounded-[16px] rounded-tr-[5px] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-4 py-2.5 text-[13.5px] leading-relaxed text-[var(--text-primary)] shadow-[var(--shadow-xs)] whitespace-pre-wrap break-words">
          {content}
        </div>
        {files?.length ? (
          <div className="flex flex-wrap justify-end gap-1.5">
            {files.map(name => (
              <span key={name} className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11.5px] text-[var(--text-secondary)]">
                <Paperclip size={11} />
                {name}
              </span>
            ))}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="group space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[12px]">
          <BotAvatar name={authorName} seed={authorSeed} color={authorColor} icon={authorIcon} size="sm" />
          <span className="font-semibold tracking-tight text-[var(--text-primary)]">{authorName}</span>
          {spaceName && (
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-inset)] px-2 py-0.5 text-[10.5px] text-[var(--text-muted)]">
              <Folder className="h-2.5 w-2.5" />
              {spaceName}
            </span>
          )}
          <span className="tabular-nums text-[11px] text-[var(--text-faint)]">
            {formatTime(timestamp)}
          </span>
        </div>

        {!streaming && content && (
          <div className="opacity-0 group-hover:opacity-100 focus-within:opacity-100 inline-flex items-center gap-0.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 p-0.5 shadow-[var(--shadow-xs)] transition-opacity">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors"
            >
              {copied ? <Check className="h-3 w-3 text-[var(--status-success)]" /> : <Copy className="h-3 w-3" />}
              <span>{copied ? t('thread.copied') : t('thread.copy')}</span>
            </button>
            <button
              type="button"
              onClick={handleQuote}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors"
            >
              <Quote className="h-3 w-3" />
              <span className="hidden sm:inline">{t('thread.quote')}</span>
            </button>
            <button
              type="button"
              onClick={() =>
                openArtifactPreview({
                  id: `msg-${authorSeed}-${timestamp ?? 'live'}`,
                  title: extractTitle(content, authorName),
                  subtitle: authorName,
                  kind: 'markdown',
                  content,
                })
              }
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors"
            >
              <PanelRightOpen className="h-3 w-3" />
              <span className="hidden sm:inline">{t('thread.preview_canvas')}</span>
            </button>
            <button
              type="button"
              disabled={saveKnowledge.isPending}
              onClick={() => saveKnowledge.mutate()}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors disabled:opacity-50"
            >
              <BookmarkPlus className="h-3 w-3" />
              <span className="hidden md:inline">{t('thread.save_knowledge')}</span>
            </button>
          </div>
        )}
      </div>

      <div className="min-w-0">
        {(thinking || (steps && steps.length > 0)) && (
          <div className="mb-3 inline-block max-w-full rounded-[11px] border border-[var(--border-subtle)] bg-[var(--bg-code)] shadow-[var(--shadow-xs)] overflow-hidden">
            <button
              type="button"
              onClick={() => setThinkingOpen((v) => !v)}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-[11.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
            >
              <Sparkles className="h-3 w-3 shrink-0 text-[var(--accent)]" />
              <span className={cn(streaming && 'shimmer-text font-semibold')}>{t('thread.thinking')}</span>
              {steps && steps.length > 0 && (
                <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 text-[10px] tabular-nums">
                  {steps.length}
                </span>
              )}
              <span className="ml-1 opacity-70">
                {thinkingOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
              </span>
            </button>
            {thinkingOpen && (
              <div className="border-t border-[var(--border-subtle)] px-3.5 py-2.5 text-[12px] text-[var(--text-secondary)] space-y-2.5">
                {thinking && <p className="whitespace-pre-wrap leading-relaxed">{thinking}</p>}
                {steps && steps.length > 0 && (
                  <ol className="relative ml-1.5 space-y-2 border-l border-[var(--border-default)] pl-3.5">
                    {steps.map((st) => (
                      <li key={st.id} className="relative min-w-0 text-[11.5px]">
                        <span className="absolute -left-[20px] top-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[var(--bg-code)]">
                          {st.status === 'done' ? (
                            <CheckCircle2 className="h-3 w-3 text-[var(--status-success)]" />
                          ) : st.status === 'error' ? (
                            <XCircle className="h-3 w-3 text-[var(--status-danger)]" />
                          ) : (
                            <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
                          )}
                        </span>
                        <span className={cn(st.status === 'running' ? 'shimmer-text font-medium' : 'text-[var(--text-secondary)]')}>
                          {st.label}
                        </span>
                        {st.output && <ToolConsole step={st} />}
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            )}
          </div>
        )}

        <div data-selectable-prose data-prose-author={authorName} data-prose-bot={botId}>
          <StreamingMarkdown content={content} streaming={streaming} />
        </div>
      </div>
    </div>
  );
});
