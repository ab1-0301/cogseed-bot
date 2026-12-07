import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Check, Edit3, FileText, Maximize2, MessageSquareShare, Plus, Search, Sparkles, Trash2, Upload, X } from 'lucide-react';
import { cogseedApi } from '@/api/client';
import { queryKeys, useBots, useKnowledge, useKnowledgeCandidates, useLibraryFiles } from '@/api/queries';
import type { KnowledgeItem, KnowledgeKind } from '@/api/types';
import { ViewHeader } from '@/components/layout/ViewHeader';
import { StreamingMarkdown } from '@/components/markdown/StreamingMarkdown';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { cn } from '@/lib/cn';
import { useI18n } from '@/lib/i18n';
import { useShellStore } from '@/stores/shell-store';
import { toast } from '@/stores/toast-store';

const KINDS: KnowledgeKind[] = ['fact', 'rule', 'entity', 'profile', 'note'];

const KNOWLEDGE_TEMPLATES: Array<{ key: 'rule' | 'research' | 'profile'; kind: KnowledgeKind; title: string; body: string }> = [
  {
    key: 'rule',
    kind: 'rule',
    title: '输出质量与验证规则',
    body: '## 触发条件\n当执行关键交付任务时：\n\n1. 先给出结论摘要\n2. 附带可验证的数据来源或命令结果\n3. 避免冗余铺垫',
  },
  {
    key: 'research',
    kind: 'note',
    title: '专题调研纪要',
    body: '### 核心结论\n- 关键发现 1\n- 关键发现 2\n\n### 待验证问题\n- ',
  },
  {
    key: 'profile',
    kind: 'profile',
    title: '个人沟通与风格偏好',
    body: '结论先行、简洁精准；代码保持极简，不写多余防御性样板。',
  },
];

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function KnowledgeView() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);

  const { data: botsRes } = useBots();
  const selectedBotId = useShellStore((s) => s.selectedBotId);
  const selectBot = useShellStore((s) => s.selectBot);
  const setQuote = useShellStore((s) => s.setQuote);
  const focusComposer = useShellStore((s) => s.focusComposer);
  const knowledgeFocus = useShellStore((s) => s.knowledgeFocus);
  const clearKnowledgeFocus = useShellStore((s) => s.clearKnowledgeFocus);
  const zenMode = useShellStore((s) => s.zenMode);
  const toggleZenMode = useShellStore((s) => s.toggleZenMode);

  const [tab, setTab] = useState<'knowledge' | 'library'>(() => knowledgeFocus?.tab ?? 'knowledge');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(query.trim()), 180);
    return () => window.clearTimeout(timer);
  }, [query]);
  const [kindFilter, setKindFilter] = useState<KnowledgeKind | 'all'>('all');
  const [selectedKnowledgeId, setSelectedKnowledgeId] = useState<string | null>(() =>
    knowledgeFocus?.tab === 'knowledge' ? knowledgeFocus.id : null,
  );
  const [selectedFileId, setSelectedFileId] = useState<string | null>(() =>
    knowledgeFocus?.tab === 'library' ? knowledgeFocus.id : null,
  );
  const progressBar = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<KnowledgeItem | null>(null);
  const [editPreview, setEditPreview] = useState(false);

  useEffect(() => {
    if (!knowledgeFocus) return;
    setQuery('');
    setSearch('');
    setTab(knowledgeFocus.tab);
    if (knowledgeFocus.tab === 'knowledge') {
      setKindFilter('all');
      setSelectedKnowledgeId(knowledgeFocus.id);
    } else {
      setSelectedFileId(knowledgeFocus.id);
    }
    setEditing(null);
    setEditPreview(false);
    clearKnowledgeFocus();
  }, [knowledgeFocus, clearKnowledgeFocus]);

  const [modalOpen, setModalOpen] = useState(false);
  const [kind, setKind] = useState<KnowledgeKind>('note');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');

  const { data: items = [] } = useKnowledge(tab === 'knowledge' ? search : '');
  const { data: candidates = [] } = useKnowledgeCandidates();
  const { data: files = [] } = useLibraryFiles(tab === 'library' ? search : '');

  const visibleItems = useMemo(
    () => (kindFilter === 'all' ? items : items.filter((item) => item.kind === kindFilter)),
    [items, kindFilter],
  );

  const activeItem = useMemo(
    () => visibleItems.find((i) => i.id === selectedKnowledgeId) ?? visibleItems[0] ?? null,
    [visibleItems, selectedKnowledgeId],
  );

  const activeFile = useMemo(
    () => files.find((f) => f.id === selectedFileId) ?? files[0] ?? null,
    [files, selectedFileId],
  );

  const citeInChat = (docTitle: string, excerpt: string) => {
    const targetBotId = selectedBotId ?? botsRes?.bots[0]?.agent_id;
    if (!targetBotId) return;
    setQuote(targetBotId, {
      author: docTitle,
      excerpt: excerpt.replace(/\s+/g, ' ').trim().slice(0, 160),
    });
    selectBot(targetBotId);
    focusComposer();
    toast.success(t('knowledge.sent_to_chat_toast'));
  };

  const upsert = useMutation({
    mutationFn: cogseedApi.upsertKnowledge,
    onSuccess: (_res, vars) => {
      setTitle('');
      setBody('');
      setModalOpen(false);
      setEditing(null);
      setEditPreview(false);
      setSelectedKnowledgeId(vars.id);
      toast.success(t('knowledge.saved_toast'));
      void qc.invalidateQueries({ queryKey: ['knowledge'] });
    },
  });

  const removeKnowledge = useMutation({
    mutationFn: cogseedApi.deleteKnowledge,
    onSuccess: () => {
      setEditing(null);
      void qc.invalidateQueries({ queryKey: ['knowledge'] });
    },
  });

  const resolveCandidate = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: 'accept' | 'reject' }) =>
      cogseedApi.resolveKnowledgeCandidate(id, decision),
    onSuccess: (_res, vars) => {
      if (vars.decision === 'accept') toast.success(t('knowledge.saved_toast'));
      void qc.invalidateQueries({ queryKey: queryKeys.knowledgeCandidates });
      void qc.invalidateQueries({ queryKey: ['knowledge'] });
    },
  });

  const importFiles = useMutation({
    mutationFn: cogseedApi.importLibraryFiles,
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['library'] }),
  });

  const removeFile = useMutation({
    mutationFn: cogseedApi.deleteLibraryFile,
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['library'] }),
  });

  return (
    <main
      className="flex flex-1 min-w-0 p-2 pl-1.5"
      onDragOver={e => { if (tab === 'library') e.preventDefault(); }}
      onDrop={e => {
        if (tab !== 'library') return;
        e.preventDefault();
        const dropped = Array.from(e.dataTransfer.files);
        if (dropped.length) importFiles.mutate(dropped);
      }}
    >
      <section className="floating-canvas flex flex-1 min-w-0 flex-col overflow-hidden">
        <ViewHeader
          actions={
            <div className="flex items-center gap-1.5">
              {!zenMode && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t('zen.enter')}
                  title={t('zen.enter')}
                  onClick={() => toggleZenMode(true)}
                >
                  <Maximize2 size={13.5} />
                </Button>
              )}
              {tab === 'knowledge' ? (
                <Button variant="primary" size="sm" onClick={() => setModalOpen(true)}>
                  <Plus size={14} />
                  {t('knowledge.new')}
                </Button>
              ) : (
                <>
                  <input
                    ref={fileRef}
                    type="file"
                    multiple
                    className="hidden"
                    onChange={e => {
                      const picked = Array.from(e.target.files ?? []);
                      if (picked.length) importFiles.mutate(picked);
                      e.target.value = '';
                    }}
                  />
                  <Button variant="primary" size="sm" disabled={importFiles.isPending} onClick={() => fileRef.current?.click()}>
                    <Upload size={13} />
                    {t('library.import')}
                  </Button>
                </>
              )}
            </div>
          }
        >
          <BookOpen className="h-4 w-4 shrink-0 text-[var(--accent)]" />
          <h1 className="truncate text-[14px] font-semibold tracking-[-0.015em]">{t('nav.knowledge')}</h1>
          <span className="text-[var(--text-faint)]">/</span>
          <span className="truncate text-[13px] text-[var(--text-muted)]">{t(`knowledge.tab_${tab}`)}</span>
        </ViewHeader>

        {/* Inner Master-Detail Split inside the Floating Paper Canvas */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {!zenMode && (
            <div className="flex w-[292px] shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-code)]/35">
              <div className="p-3.5 space-y-3 border-b border-[var(--border-subtle)]/70">
                <div className="grid grid-cols-2 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-0.5">
                  {(['knowledge', 'library'] as const).map(id => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={tab === id}
                      onClick={() => {
                        setTab(id);
                        setEditing(null);
                      }}
                      className={cn(
                        'rounded-[7px] py-1 text-[11.5px] font-medium transition-colors',
                        tab === id
                          ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
                      )}
                    >
                      {t(`knowledge.tab_${id}`)}
                      <span className="ml-1 tabular-nums opacity-65">
                        {id === 'knowledge' ? items.length : files.length}
                      </span>
                    </button>
                  ))}
                </div>

                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 z-10 -translate-y-1/2 h-3.5 w-3.5 text-[var(--text-faint)]" />
                  <input
                    type="search"
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                    placeholder={t('knowledge.search_hint')}
                    className="field h-8 w-full pl-8 pr-2.5 text-[12.5px]"
                  />
                </div>

                {tab === 'knowledge' && (
                  <div className="flex flex-wrap gap-1">
                    {(['all', ...KINDS] as const).map((k) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setKindFilter(k)}
                        className={cn(
                          'rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors',
                          kindFilter === k
                            ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                            : 'text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                        )}
                      >
                        {k === 'all' ? t('knowledge.filter_all') : t(`knowledge.kind_${k}`)}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
                {tab === 'knowledge' && candidates.length > 0 && (
                  <div className="rounded-xl border border-[var(--accent)]/25 bg-[var(--accent-soft)]/50 p-2.5 space-y-2">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--accent-text)]">
                      <Sparkles size={12} />
                      <span>{t('knowledge.candidates', { n: candidates.length })}</span>
                    </div>
                    {candidates.map(cand => (
                      <div key={cand.id} className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 space-y-2">
                        <p className="text-[11.5px] leading-relaxed text-[var(--text-primary)]">{cand.proposal}</p>
                        <div className="flex items-center gap-1.5">
                          <Button
                            variant="accent"
                            size="xs"
                            disabled={resolveCandidate.isPending}
                            onClick={() => resolveCandidate.mutate({ id: cand.id, decision: 'accept' })}
                          >
                            <Check size={11} />
                            {t('knowledge.accept')}
                          </Button>
                          <Button
                            variant="ghost"
                            size="xs"
                            disabled={resolveCandidate.isPending}
                            onClick={() => resolveCandidate.mutate({ id: cand.id, decision: 'reject' })}
                          >
                            <X size={11} />
                            {t('knowledge.reject')}
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {tab === 'knowledge' ? (
                  visibleItems.length === 0 ? (
                    <div className="px-3 py-10 text-center text-[12px] text-[var(--text-muted)]">
                      {t('knowledge.empty')}
                    </div>
                  ) : (
                    <div className="space-y-1">
                      {visibleItems.map(item => {
                        const selected = activeItem?.id === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                              setSelectedKnowledgeId(item.id);
                              setEditing(null);
                              setEditPreview(false);
                            }}
                            className={cn(
                              'flex w-full flex-col gap-1 rounded-[10px] px-2.5 py-2 text-left transition-colors',
                              selected
                                ? 'bg-[var(--bg-surface)] shadow-[var(--shadow-xs)] ring-1 ring-[var(--border-subtle)]'
                                : 'hover:bg-[var(--bg-surface-hover)]',
                            )}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className={cn(
                                'truncate text-[12.5px]',
                                selected ? 'font-semibold text-[var(--text-primary)]' : 'font-medium text-[var(--text-secondary)]',
                              )}>
                                {item.title}
                              </span>
                              <Badge tone={item.kind === 'rule' ? 'accent' : 'neutral'} className="shrink-0 px-1.5 text-[10px]">
                                {t(`knowledge.kind_${item.kind}`)}
                              </Badge>
                            </div>
                            <p className="line-clamp-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
                              {item.body.replace(/[#*`>|_-]+/g, ' ').replace(/\s+/g, ' ').trim()}
                            </p>
                          </button>
                        );
                      })}
                    </div>
                  )
                ) : files.length === 0 ? (
                  <div className="px-3 py-10 text-center text-[12px] text-[var(--text-muted)]">
                    {t('library.empty')}
                  </div>
                ) : (
                  <div className="space-y-1">
                    {files.map(file => {
                      const selected = activeFile?.id === file.id;
                      return (
                        <button
                          key={file.id}
                          type="button"
                          onClick={() => setSelectedFileId(file.id)}
                          className={cn(
                            'flex w-full items-start gap-2.5 rounded-[10px] px-2.5 py-2 text-left transition-colors',
                            selected
                              ? 'bg-[var(--bg-surface)] shadow-[var(--shadow-xs)] ring-1 ring-[var(--border-subtle)]'
                              : 'hover:bg-[var(--bg-surface-hover)]',
                          )}
                        >
                          <FileText size={14} className={cn('mt-0.5 shrink-0', selected ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]')} />
                          <div className="min-w-0 flex-1">
                            <div className={cn(
                              'truncate text-[12.5px]',
                              selected ? 'font-semibold text-[var(--text-primary)]' : 'font-medium text-[var(--text-secondary)]',
                            )}>
                              {file.name}
                            </div>
                            <div className="mt-0.5 font-mono text-[10.5px] text-[var(--text-faint)]">
                              {formatSize(file.size)}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Reading / Editing Surface */}
          <div className="relative flex min-h-0 flex-1 flex-col">
            <div
              ref={progressBar}
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-0 z-[var(--z-raised)] h-[1.5px] origin-left bg-[var(--accent)]/65 opacity-0 transition-opacity duration-180"
            />
            <div
              onScroll={(e) => {
                const el = e.currentTarget;
                const bar = progressBar.current;
                if (!bar) return;
                const max = el.scrollHeight - el.clientHeight;
                if (max > 120 && el.scrollTop > 8) {
                  bar.style.opacity = '1';
                  bar.style.transform = `scaleX(${Math.min(1, Math.max(0.02, el.scrollTop / max))})`;
                } else {
                  bar.style.opacity = '0';
                }
              }}
              className="flex-1 overflow-y-auto px-8 py-9 sm:px-12"
            >
              {tab === 'knowledge' ? (
                activeItem ? (
                  <article className="mx-auto max-w-[700px]">
                    <div className="mb-6 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Badge tone={activeItem.kind === 'rule' ? 'accent' : 'neutral'}>
                          {t(`knowledge.kind_${activeItem.kind}`)}
                        </Badge>
                        <span className="text-[11.5px] text-[var(--text-faint)]">
                          {t('knowledge.updated')}
                        </span>
                        <span className="tabular-nums text-[11.5px] text-[var(--text-faint)]">
                          · {t('knowledge.words', { n: (editing ? editing.body : activeItem.body).length })}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        {editing ? (
                          <>
                            <div className="mr-1 inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-0.5">
                              <button
                                type="button"
                                onClick={() => setEditPreview(false)}
                                className={cn(
                                  'rounded-md px-2 py-0.5 text-[11.5px] font-medium',
                                  !editPreview ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]' : 'text-[var(--text-muted)]',
                                )}
                              >
                                {t('skills.write')}
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditPreview(true)}
                                className={cn(
                                  'rounded-md px-2 py-0.5 text-[11.5px] font-medium',
                                  editPreview ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]' : 'text-[var(--text-muted)]',
                                )}
                              >
                                {t('skills.preview')}
                              </button>
                            </div>
                            <Button variant="ghost" size="xs" onClick={() => { setEditing(null); setEditPreview(false); }}>
                              {t('common.cancel')}
                            </Button>
                            <Button
                              variant="primary"
                              size="xs"
                              disabled={!editing.title.trim() || !editing.body.trim() || upsert.isPending}
                              onClick={() => upsert.mutate({
                                id: editing.id,
                                kind: editing.kind,
                                title: editing.title.trim(),
                                body: editing.body.trim(),
                                spaceId: editing.spaceId ?? null,
                              })}
                            >
                              {t('common.save')}
                            </Button>
                          </>
                        ) : (
                          <>
                            <Button
                              variant="secondary"
                              size="xs"
                              onClick={() => citeInChat(activeItem.title, activeItem.body)}
                            >
                              <MessageSquareShare size={12} className="text-[var(--accent)]" />
                              {t('knowledge.send_to_chat')}
                            </Button>
                            <Button variant="secondary" size="xs" onClick={() => setEditing(activeItem)}>
                              <Edit3 size={12} />
                              {t('common.edit')}
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-[var(--text-muted)] hover:text-[var(--status-danger)]"
                              aria-label={t('common.delete')}
                              disabled={removeKnowledge.isPending}
                              onClick={() => removeKnowledge.mutate(activeItem.id)}
                            >
                              <Trash2 size={13} />
                            </Button>
                          </>
                        )}
                      </div>
                    </div>

                    {editing ? (
                      <div className="space-y-4">
                        <div className="grid grid-cols-3 gap-3">
                          <input
                            value={editing.title}
                            onChange={e => setEditing({ ...editing, title: e.target.value })}
                            className="field col-span-2 text-[16px] font-semibold"
                          />
                          <Select
                            ariaLabel={t('knowledge.field_kind')}
                            value={editing.kind}
                            options={KINDS.map(k => ({ value: k, label: t(`knowledge.kind_${k}`) }))}
                            onChange={k => setEditing({ ...editing, kind: k })}
                          />
                        </div>
                        {editPreview ? (
                          <div className="min-h-[260px] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-code)] p-5">
                            <StreamingMarkdown content={editing.body} />
                          </div>
                        ) : (
                          <textarea
                            rows={12}
                            value={editing.body}
                            onChange={e => setEditing({ ...editing, body: e.target.value })}
                            className="field w-full resize-y font-sans text-[14px] leading-relaxed"
                          />
                        )}
                      </div>
                    ) : (
                      <>
                        <h2 className="mb-5 text-[24px] font-semibold leading-tight tracking-[-0.03em] text-[var(--text-primary)]">
                          {activeItem.title}
                        </h2>
                        <div data-selectable-prose data-prose-author={activeItem.title}>
                          <StreamingMarkdown content={activeItem.body} />
                        </div>
                      </>
                    )}
                  </article>
                ) : (
                  <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
                    <p className="text-[13px] text-[var(--text-muted)]">{t('knowledge.select_hint')}</p>
                    <Button variant="secondary" size="sm" onClick={() => setModalOpen(true)}>
                      <Plus size={14} />
                      {t('knowledge.new')}
                    </Button>
                  </div>
                )
              ) : activeFile ? (
                <article className="mx-auto max-w-[700px]">
                  <div className="mb-6 flex items-start justify-between gap-4 border-b border-[var(--border-subtle)] pb-5">
                    <div className="flex min-w-0 items-start gap-3">
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                        <FileText size={18} />
                      </span>
                      <div className="min-w-0">
                        <h2 className="truncate text-[19px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
                          {activeFile.name}
                        </h2>
                        <div className="mt-1 font-mono text-[11.5px] text-[var(--text-muted)]">
                          {activeFile.path} · {formatSize(activeFile.size)}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {activeFile.excerpt && (
                        <Button
                          variant="secondary"
                          size="xs"
                          onClick={() => citeInChat(activeFile.name, activeFile.excerpt!)}
                        >
                          <MessageSquareShare size={12} className="text-[var(--accent)]" />
                          {t('knowledge.send_to_chat')}
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-[var(--text-muted)] hover:text-[var(--status-danger)]"
                        aria-label={t('common.delete')}
                        disabled={removeFile.isPending}
                        onClick={() => removeFile.mutate(activeFile.id)}
                      >
                        <Trash2 size={14} />
                      </Button>
                    </div>
                  </div>

                  {activeFile.excerpt ? (
                    <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-code)] p-6">
                      <StreamingMarkdown content={activeFile.excerpt} />
                    </div>
                  ) : (
                    <p className="text-[13px] text-[var(--text-muted)]">{t('knowledge.select_hint')}</p>
                  )}
                </article>
              ) : (
                <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
                  <p className="text-[13px] text-[var(--text-muted)]">{t('library.empty')}</p>
                  <Button variant="secondary" size="sm" onClick={() => fileRef.current?.click()}>
                    <Upload size={13} />
                    {t('library.import')}
                  </Button>
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={t('knowledge.new')} description={t('knowledge.new_desc')}>
        <form
          className="space-y-3.5"
          onSubmit={e => {
            e.preventDefault();
            if (upsert.isPending || !title.trim() || !body.trim()) return;
            upsert.mutate({
              id: `kn-${crypto.randomUUID()}`,
              kind,
              title: title.trim(),
              body: body.trim(),
              spaceId: null,
            });
          }}
        >
          <div className="space-y-1.5">
            <span className="field-label">{t('knowledge.templates')}</span>
            <div className="flex flex-wrap gap-1.5">
              {KNOWLEDGE_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.key}
                  type="button"
                  onClick={() => {
                    setKind(tpl.kind);
                    setTitle(tpl.title);
                    setBody(tpl.body);
                  }}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)]/45 hover:bg-[var(--accent-soft)] hover:text-[var(--accent-text)] transition-colors"
                >
                  {t(`knowledge.tpl_${tpl.key}`)}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <label className="col-span-2 block">
              <span className="field-label">{t('knowledge.field_title')}</span>
              <input required value={title} onChange={e => setTitle(e.target.value)} className="field w-full" />
            </label>
            <div>
              <span className="field-label">{t('knowledge.field_kind')}</span>
              <Select
                ariaLabel={t('knowledge.field_kind')}
                value={kind}
                options={KINDS.map(k => ({ value: k, label: t(`knowledge.kind_${k}`) }))}
                onChange={setKind}
              />
            </div>
          </div>
          <label className="block">
            <span className="field-label">{t('knowledge.field_body')}</span>
            <textarea required rows={5} value={body} onChange={e => setBody(e.target.value)} className="field w-full resize-none" />
          </label>
          {upsert.error && <p role="alert" className="text-xs">{upsert.error.message}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setModalOpen(false)}>{t('common.cancel')}</Button>
            <Button type="submit" variant="primary" disabled={!title.trim() || !body.trim() || upsert.isPending}>
              {t('common.save')}
            </Button>
          </div>
        </form>
      </Modal>
    </main>
  );
}
