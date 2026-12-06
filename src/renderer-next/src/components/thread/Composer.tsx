import React, { useEffect, useRef, useState } from 'react';
import { ArrowUp, AtSign, CornerUpRight, Mic, Paperclip, Quote, Slash, Square, Upload, X } from 'lucide-react';
import type { PersonalBotSummary } from '@/api/types';
import { useModelAuthorizations, useSpaces } from '@/api/queries';
import { useDraftAttachments } from '@/lib/draft-attachments';
import { useStt } from '@/lib/stt';
import { ModelSelector } from './ModelSelector';
import { useComposerMenu } from './useComposerMenu';
import { cn } from '@/lib/cn';
import { useI18n } from '@/lib/i18n';
import { shortcut } from '@/lib/shortcut';
import { useShellStore } from '@/stores/shell-store';
import { useStreamStore, type QueuedMessage } from '@/stores/stream-store';
import { Button } from '@/components/ui/Button';
import { Tooltip } from '@/components/ui/Tooltip';
import { toast } from '@/stores/toast-store';

const EMPTY_QUEUE: QueuedMessage[] = [];
const EMPTY_BACKEND_QUEUE: Array<{ id: string; content: string }> = [];

export function Composer({ bot }: { bot: PersonalBotSummary }) {
  const spaceId = useShellStore(s => s.spaceByBot[bot.agent_id] ?? null);
  const scopeKey = JSON.stringify([bot.agent_id, spaceId]);
  return <ScopedComposer key={scopeKey} bot={bot} spaceId={spaceId} scopeKey={scopeKey} />;
}

function ScopedComposer({ bot, spaceId, scopeKey }: { bot: PersonalBotSummary; spaceId: string | null; scopeKey: string }) {
  const { t } = useI18n();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const dragDepth = useRef(0);
  const [dragging, setDragging] = useState(false);
  const files = useDraftAttachments(scopeKey, { assistantId: bot.agent_id, spaceId });
  const voice = useStt();
  const dictating = voice.state !== 'idle';

  const draft = useShellStore((s) => s.draftByScope[scopeKey] ?? '');
  const setDraft = useShellStore((s) => s.setDraft);
  const quote = useShellStore((s) => s.quoteByBot[bot.agent_id] ?? null);
  const setQuote = useShellStore((s) => s.setQuote);
  const lastSent = useShellStore((s) => s.lastSentByBot[bot.agent_id]);
  const setLastSent = useShellStore((s) => s.setLastSent);
  const focusTick = useShellStore((s) => s.composerFocusTick);

  useEffect(() => {
    if (!focusTick) return;
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [focusTick]);

  const { data: spaces = [] } = useSpaces();
  const { data: models = [] } = useModelAuthorizations();
  const config = useShellStore(s => s.executionByBot[bot.agent_id]);
  const defaultExecution = useShellStore(s => s.defaultExecution);
  const sendWithModEnter = useShellStore(s => s.sendWithModEnter);
  const effectiveConfig = config ?? defaultExecution;
  const menu = useComposerMenu(textareaRef, value => setDraft(scopeKey, value), spaces);

  const activeStatus = useStreamStore((s) => s.activeByBot[bot.agent_id]?.status);
  const controlCid = useStreamStore(s => {
    const turn = s.activeByBot[bot.agent_id];
    return turn?.status === 'streaming' && turn.input.spaceId === spaceId ? turn.cid : undefined;
  });
  const backendQueue = useStreamStore(s => s.activeByBot[bot.agent_id]?.backendFollowUps ?? EMPTY_BACKEND_QUEUE);
  const lastSteered = useStreamStore(s => s.activeByBot[bot.agent_id]?.steeredNotes?.at(-1));
  const queued = useStreamStore((s) => s.queueByBot[bot.agent_id] ?? EMPTY_QUEUE);
  const sendMessage = useStreamStore((s) => s.sendMessage);
  const stopBotTurn = useStreamStore((s) => s.stopBotTurn);
  const removeQueued = useStreamStore((s) => s.removeQueued);

  const canSend = bot.enabled && !!draft.trim() && !files.draft.busy && !dictating;
  const direct = !!controlCid && !files.selection;
  const sendLabel = t(direct ? 'thread.follow_up' : activeStatus ? 'thread.queue_message' : 'thread.send');
  const handleSubmit = (steer = false) => {
    const trimmed = draft.trim();
    if (!canSend) return;
    const content = quote ? `> ${quote.excerpt}\n\n${trimmed}` : trimmed;
    menu.close();
    setLastSent(bot.agent_id, trimmed);
    setDraft(scopeKey, '');
    if (quote) setQuote(bot.agent_id, null);
    if (direct) {
      const { steerActiveTurn, followUpActiveTurn } = useStreamStore.getState();
      const submit = steer ? steerActiveTurn : followUpActiveTurn;
      void submit(bot.agent_id, content).catch((error: Error) => {
        useShellStore.getState().appendToDraft(scopeKey, content);
        toast.error(error.message);
      });
      return;
    }
    files.clear();
    void sendMessage({ botId: bot.agent_id, spaceId, content, draftAttachments: files.selection, executionConfig: effectiveConfig });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape' && dictating) { e.preventDefault(); voice.cancel(); return; }
    if (menu.handleKey(e)) return;
    if (e.key === 'ArrowUp' && !draft && lastSent && !dictating) {
      e.preventDefault();
      setDraft(scopeKey, lastSent);
      return;
    }
    const isSubmitKey = sendWithModEnter
      ? e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey
      : e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
    if (isSubmitKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const handleInput = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setDraft(scopeKey, e.currentTarget.value);
    menu.track(e.currentTarget, true);
  };

  function toggleVoice() {
    if (voice.state === 'recording') { void voice.stop(); return; }
    if (dictating) { voice.cancel(); return; }
    const input = textareaRef.current!;
    const prefix = draft.slice(0, input.selectionStart);
    const suffix = draft.slice(input.selectionEnd);
    void voice.start(text => setDraft(scopeKey, prefix + text + suffix));
  }

  return (
    <div className="shrink-0 px-6 pb-5 pt-1 sm:px-10">
      <div className="relative mx-auto w-full max-w-[780px]">
        {lastSteered && controlCid && <p role="status" className="mb-1 truncate text-xs text-[var(--text-muted)]">
          {t('thread.steered', { text: lastSteered })}
        </p>}
        {(queued.length > 0 || backendQueue.length > 0) && (
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            <span className="text-[11.5px] font-medium text-[var(--text-muted)]">
              {t('thread.queued', { n: queued.length + backendQueue.length })}
            </span>
            {backendQueue.map(q => <span key={q.id} title={q.content}
              className="max-w-56 truncate rounded-lg bg-[var(--accent-soft)] px-2 py-0.5 text-xs text-[var(--accent-text)]">
              {q.content}
            </span>)}
            {queued.map((q) => (
              <span
                key={q.id}
                className="inline-flex max-w-[220px] items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11.5px] text-[var(--text-secondary)]"
              >
                <span className="truncate">{q.content}</span>
                <button
                  type="button"
                  aria-label={t('files.remove', { name: q.content })}
                  onClick={() => removeQueued(bot.agent_id, q.id)}
                  className="text-[var(--text-faint)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}

        {menu.list}

        <div
          onDragEnter={(e) => {
            e.preventDefault();
            dragDepth.current += 1;
            if (bot.enabled) setDragging(true);
          }}
          onDragOver={(e) => e.preventDefault()}
          onDragLeave={() => {
            dragDepth.current = Math.max(0, dragDepth.current - 1);
            if (dragDepth.current === 0) setDragging(false);
          }}
          onDrop={e => {
            e.preventDefault();
            dragDepth.current = 0;
            setDragging(false);
            if (bot.enabled && e.dataTransfer.files.length) void files.add(Array.from(e.dataTransfer.files));
          }}
          className={cn(
            'relative rounded-[18px] border bg-[var(--bg-surface)] shadow-[var(--shadow-sm)] transition-colors duration-140 ease-out',
            dragging
              ? 'border-dashed border-[var(--accent)] ring-2 ring-[var(--accent-ring)]'
              : 'border-[var(--border-default)] focus-within:border-[var(--accent)]/45 focus-within:shadow-[var(--shadow-md)]',
          )}
        >
          {dragging && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 rounded-[17px] bg-[var(--bg-surface)]/92 backdrop-blur-xs text-[13px] font-medium text-[var(--accent-text)]">
              <Upload size={16} />
              <span>{t('thread.drop_files')}</span>
            </div>
          )}

          {quote && (
            <div className="mx-3 mt-2.5 flex items-start justify-between gap-2 rounded-[10px] border-l-2 border-[var(--accent)] bg-[var(--bg-code)] px-3 py-2 text-[12px]">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-[10.5px] font-semibold text-[var(--accent-text)]">
                  <Quote size={11} />
                  <span>{t('thread.quoting')} · {quote.author}</span>
                </div>
                <p className="mt-0.5 truncate text-[var(--text-secondary)]">{quote.excerpt}</p>
              </div>
              <button
                type="button"
                aria-label={t('thread.clear_quote')}
                onClick={() => setQuote(bot.agent_id, null)}
                className="rounded-md p-0.5 text-[var(--text-faint)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
              >
                <X size={13} />
              </button>
            </div>
          )}

          {files.draft.items.length > 0 && (
            <div className="flex flex-wrap gap-1.5 px-4 pt-3">
              {files.draft.items.map(file => (
                <span key={file.attachmentId} className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-inset)] py-0.5 pl-2.5 pr-1 text-[12px] text-[var(--text-secondary)]">
                  <Paperclip size={11} />
                  <span className="max-w-44 truncate">{file.name}</span>
                  <Button
                    size="xs"
                    variant="ghost"
                    className="h-5 w-5 p-0"
                    disabled={files.draft.busy}
                    aria-label={t('files.remove', { name: file.name })}
                    onClick={() => files.remove(file.attachmentId)}
                  >
                    <X size={11} />
                  </Button>
                </span>
              ))}
            </div>
          )}
          {files.draft.busy && <p role="status" className="px-4 pt-2.5 text-xs text-[var(--text-muted)]">{t('files.uploading')}</p>}
          {(files.draft.error || voice.error) && (
            <p role="alert" className="whitespace-pre-line px-4 pt-2.5 text-xs text-[var(--status-danger)]">
              {files.draft.error || voice.error}
            </p>
          )}

          <textarea
            ref={textareaRef}
            rows={2}
            disabled={!bot.enabled}
            readOnly={dictating}
            value={draft}
            onChange={handleInput}
            onSelect={e => menu.track(e.currentTarget)}
            onBlur={menu.close}
            onKeyDown={handleKeyDown}
            onPaste={e => {
              const pasted = e.clipboardData.files;
              if (!pasted.length || dictating) return;
              e.preventDefault();
              void files.add(Array.from(pasted));
            }}
            aria-autocomplete="list"
            aria-controls={menu.listId}
            aria-activedescendant={menu.activeId}
            aria-label={t('thread.composer_placeholder', { name: bot.name })}
            placeholder={t('thread.composer_placeholder', { name: bot.name })}
            className="block min-h-[52px] max-h-[200px] w-full field-sizing-content resize-none bg-transparent px-4 pt-3.5 pb-1.5 text-[13.5px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-faint)] focus:outline-none disabled:opacity-50"
          />

          <div className="flex flex-wrap items-center justify-between gap-1 px-2.5 pb-2.5 pt-1">
            <div className="flex items-center gap-0.5">
              <Tooltip label={t('files.attach')}>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t('files.attach')}
                  title={t('files.attach')}
                  disabled={!bot.enabled || files.draft.busy}
                  onClick={() => void files.add()}
                >
                  <Paperclip className="h-4 w-4" />
                </Button>
              </Tooltip>
              <Tooltip label={t('composer.skills')} kbd="/">
                <Button
                  variant="ghost"
                  size="icon"
                  disabled={!bot.enabled || dictating}
                  aria-label={t('composer.skills')}
                  title={t('composer.skills')}
                  aria-haspopup="listbox"
                  aria-expanded={menu.trigger === '/'}
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => menu.toggle('/')}
                >
                  <Slash className="h-3.5 w-3.5" />
                </Button>
              </Tooltip>
              <Tooltip label={t('composer.mentions')} kbd="@">
                <Button
                  variant="ghost"
                  size="icon"
                  disabled={!bot.enabled || dictating}
                  aria-label={t('composer.mentions')}
                  title={t('composer.mentions')}
                  aria-haspopup="listbox"
                  aria-expanded={menu.trigger === '@'}
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => menu.toggle('@')}
                >
                  <AtSign className="h-3.5 w-3.5" />
                </Button>
              </Tooltip>
              <Tooltip label={t(!voice.available ? 'voice.unavailable' : `voice.${voice.state}`)}>
                <Button
                  variant={dictating ? 'accent' : 'ghost'}
                  size="icon"
                  disabled={!bot.enabled || !voice.available || voice.state === 'stopping'}
                  aria-label={t(!voice.available ? 'voice.unavailable' : `voice.${voice.state}`)}
                  title={t(!voice.available ? 'voice.unavailable' : `voice.${voice.state}`)}
                  aria-pressed={dictating}
                  onClick={toggleVoice}
                >
                  <Mic size={15} />
                </Button>
              </Tooltip>
              <span className="mx-1 h-3.5 w-px bg-[var(--border-subtle)]" />
              <ModelSelector botId={bot.agent_id} models={models} config={config} />
            </div>

            <div className="flex items-center gap-2">
              {draft.length > 240 ? (
                <span className="tabular-nums text-[11px] text-[var(--text-faint)]">
                  {t('knowledge.words', { n: draft.length })}
                </span>
              ) : !activeStatus && !draft ? (
                <span className="hidden text-[11px] text-[var(--text-faint)] sm:inline">
                  {sendWithModEnter
                    ? t('thread.composer_hint_mod', { key: shortcut('↵') })
                    : t('thread.composer_hint')}
                </span>
              ) : null}
              {activeStatus === 'error' && (
                <Button
                  size="xs"
                  variant="secondary"
                  onClick={() => {
                    const turn = useStreamStore.getState().activeByBot[bot.agent_id];
                    if (turn) void sendMessage(turn.input, turn.requestId);
                  }}
                >
                  {t('common.retry')}
                </Button>
              )}
              {activeStatus && (
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => void stopBotTurn(bot.agent_id)}
                >
                  <Square className="h-3 w-3 fill-current" />
                  <span>{t(activeStatus === 'error' ? 'common.close' : 'thread.stop')}</span>
                </Button>
              )}
              {direct && canSend && <Tooltip label={t('thread.steer_hint')}>
                <Button variant="secondary" size="sm" title={t('thread.steer_hint')} onClick={() => handleSubmit(true)}>
                  <CornerUpRight size={14} />{t('thread.steer')}
                </Button>
              </Tooltip>}
              <Tooltip label={sendLabel}>
              <Button
                variant="primary" size="icon"
                disabled={!canSend}
                onClick={() => handleSubmit()}
                title={sendLabel}
                aria-label={sendLabel}
                className="h-8 w-8 rounded-full"
              >
                <ArrowUp className="h-4 w-4" strokeWidth={2.2} />
              </Button>
              </Tooltip>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
