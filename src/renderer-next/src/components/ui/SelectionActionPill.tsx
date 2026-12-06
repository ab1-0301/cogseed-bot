import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BookmarkPlus, Copy, MessageSquareQuote } from 'lucide-react';
import { cogseedApi } from '@/api/client';
import { useBots } from '@/api/queries';
import { useCopyFeedback } from '@/lib/clipboard';
import { useI18n } from '@/lib/i18n';
import { useShellStore } from '@/stores/shell-store';
import { toast } from '@/stores/toast-store';

interface SelectionState {
  text: string;
  author: string;
  botId?: string;
  left: number;
  top: number;
  below: boolean;
}

function findSelectableHost(node: Node | null): HTMLElement | null {
  let el: HTMLElement | null = node instanceof HTMLElement ? node : node?.parentElement ?? null;
  while (el) {
    if (el.hasAttribute('data-selectable-prose')) return el;
    el = el.parentElement;
  }
  return null;
}

export function SelectionActionPill() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { data: botsRes } = useBots();
  const { copy } = useCopyFeedback();
  const [sel, setSel] = useState<SelectionState | null>(null);

  const saveInsight = useMutation({
    mutationFn: (payload: { text: string; author: string }) =>
      cogseedApi.upsertKnowledge({
        id: `kn-${Date.now().toString(36)}`,
        kind: 'note',
        title: payload.text.replace(/\s+/g, ' ').trim().slice(0, 42),
        body: payload.text,
        spaceId: null,
      }),
    onSuccess: () => {
      toast.success(t('knowledge.saved_toast'));
      void qc.invalidateQueries({ queryKey: ['knowledge'] });
    },
  });

  useEffect(() => {
    const readSelection = () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
        setSel(null);
        return;
      }
      const text = selection.toString().trim();
      if (text.length < 2 || text.length > 2400) {
        setSel(null);
        return;
      }
      const host = findSelectableHost(selection.anchorNode);
      if (!host || host !== findSelectableHost(selection.focusNode)) {
        setSel(null);
        return;
      }
      const rect = selection.getRangeAt(0).getBoundingClientRect();
      if (!rect.width && !rect.height) {
        setSel(null);
        return;
      }
      const halfWidth = 132;
      const center = rect.left + rect.width / 2;
      const left = Math.max(halfWidth + 12, Math.min(window.innerWidth - halfWidth - 12, center));
      const below = rect.top < 64;
      const top = below ? rect.bottom + 8 : rect.top - 8;
      setSel({
        text,
        author: host.getAttribute('data-prose-author') || 'CogSeed',
        botId: host.getAttribute('data-prose-bot') || undefined,
        left,
        top,
        below,
      });
    };

    const clearOnScroll = () => setSel(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSel(null);
    };
    const onSelectionChange = () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) setSel(null);
    };

    document.addEventListener('mouseup', readSelection);
    document.addEventListener('keyup', readSelection);
    document.addEventListener('selectionchange', onSelectionChange);
    document.addEventListener('scroll', clearOnScroll, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mouseup', readSelection);
      document.removeEventListener('keyup', readSelection);
      document.removeEventListener('selectionchange', onSelectionChange);
      document.removeEventListener('scroll', clearOnScroll, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  if (!sel) return null;

  const clearSelection = () => {
    window.getSelection()?.removeAllRanges();
    setSel(null);
  };

  const handleAsk = () => {
    const shell = useShellStore.getState();
    const targetBotId = sel.botId || shell.selectedBotId || botsRes?.bots[0]?.agent_id;
    if (!targetBotId) return;
    shell.setQuote(targetBotId, {
      author: sel.author,
      excerpt: sel.text.replace(/\s+/g, ' ').slice(0, 180),
    });
    if (shell.activeView !== 'thread') shell.selectBot(targetBotId);
    shell.focusComposer();
    clearSelection();
  };

  const handleSave = () => {
    saveInsight.mutate({ text: sel.text, author: sel.author });
    clearSelection();
  };

  const handleCopy = () => {
    copy(sel.text);
    clearSelection();
  };

  return (
    <div
      role="toolbar"
      aria-label={t('selection.ask')}
      onMouseDown={(e) => e.preventDefault()}
      style={{
        left: sel.left,
        top: sel.top,
        transform: sel.below ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
      }}
      className="animate-appear fixed z-[var(--z-tooltip)] inline-flex items-center gap-0.5 rounded-full border border-[var(--border-default)] bg-[var(--ink-cta)] p-1 text-[11.5px] font-medium text-[var(--ink-cta-text)] shadow-[var(--shadow-md)]"
    >
      <button
        type="button"
        onClick={handleAsk}
        className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 hover:bg-white/14 dark:hover:bg-black/14 transition-colors"
      >
        <MessageSquareQuote size={12.5} className="text-[var(--accent)]" />
        <span>{t('selection.ask')}</span>
      </button>
      <span className="h-3.5 w-px bg-white/15 dark:bg-black/15" aria-hidden="true" />
      <button
        type="button"
        disabled={saveInsight.isPending}
        onClick={handleSave}
        className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 hover:bg-white/14 dark:hover:bg-black/14 transition-colors disabled:opacity-50"
      >
        <BookmarkPlus size={12.5} />
        <span>{t('selection.save')}</span>
      </button>
      <span className="h-3.5 w-px bg-white/15 dark:bg-black/15" aria-hidden="true" />
      <button
        type="button"
        onClick={handleCopy}
        className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 hover:bg-white/14 dark:hover:bg-black/14 transition-colors"
      >
        <Copy size={12} />
        <span>{t('selection.copy')}</span>
      </button>
    </div>
  );
}
