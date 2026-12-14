import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  createOntologyMd, listOntologyMd, readOntologyMd, readOntologyMdRelationships, readOntologyMdVersion, rollbackOntologyMd,
  saveOntologyMd, searchOntologyMd, setOntologyMdLifecycle,
  type OntologyMdDocument, type OntologyMdSummary,
} from '../api/cognitionOntology';
import { readOntologyRecords } from '../api/cognitionWorkspace';
import { listKnowledgeAssets } from '../api/kstar';
import type { useI18n } from '../i18n';
import { ContactsDialog } from './ContactsDialog';
import { KnowledgeAssets } from './KnowledgeAssets';
import { LegacyIcon } from './LegacyIcon';
import { OntologyMarkdown } from './OntologyMarkdown';
import { SharedButton, SharedField } from './SharedFormControls';
import './cognition-ontology.css';

type T = ReturnType<typeof useI18n>['t'];
type AccountGeneration = { current: number };
type ListState = 'loading' | 'ready' | 'error';
type DocState = 'idle' | 'loading' | 'ready' | 'error';
type View = 'read' | 'edit' | 'versions';
type Filter = 'all' | 'archived';
type Confirm =
  | { kind: 'discard'; nextId?: string; back?: boolean; create?: boolean }
  | { kind: 'rollback'; version: number }
  | { kind: 'archive' };

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function errorCode(cause: unknown): string {
  return String((cause as { code?: unknown } | undefined)?.code || '');
}

function scopeLabel(t: T, scope: OntologyMdSummary['scope']): string {
  if (scope === 'project') return t('cognition.ontmd_scope_project', '项目');
  if (scope === 'workspace') return t('cognition.ontmd_scope_workspace', '工作空间');
  return t('cognition.ontmd_scope_personal', '个人');
}

function actorLabel(t: T, actor: 'user' | 'system' | 'migration'): string {
  if (actor === 'migration') return t('cognition.ontmd_actor_migration', '旧版迁移');
  if (actor === 'system') return t('cognition.ontmd_actor_system', '系统');
  return t('cognition.ontmd_actor_user', '人工');
}

function formatDate(value: string): string {
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toLocaleString() : value;
}

/** Resolve the document id in a Markdown-first deep link without asking the
 * host to guess. `md-rule:<ontology>:<label>` and `md:<ontology>` both target
 * the same document; `mod-` is the legacy module prefix. */
function deepLink(raw: string | undefined): { id?: string; anchor?: string; concept?: boolean; markdown: boolean } {
  if (!raw) return { markdown: false };
  const typed = /^md-(rule|entity|concept):([^:]+):(.+)$/.exec(raw);
  if (typed) return { id: typed[2], anchor: typed[3], concept: typed[1] === 'concept', markdown: true };
  if (raw.startsWith('md:')) return { id: raw.slice(3), markdown: true };
  if (raw === 'mod-personal') return { id: 'personal', markdown: false };
  if (raw.startsWith('mod-')) return { id: raw.slice(4), markdown: false };
  return { id: raw, markdown: false };
}

function countsText(t: T, item: OntologyMdSummary): string {
  const parts = [
    item.counts.rules ? t('cognition.ontmd_stat_rules', '{n} 规则', { n: item.counts.rules }) : '',
    item.counts.entities ? t('cognition.ontmd_stat_entities', '{n} 实体', { n: item.counts.entities }) : '',
    item.counts.concepts ? t('cognition.ontmd_stat_concepts', '{n} 概念', { n: item.counts.concepts }) : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : t('cognition.ontmd_empty_meta', '空白模板');
}

function OntologyRelationships({ t, id }: { t: T; id: string }) {
  const [state, setState] = useState<{
    rows?: Awaited<ReturnType<typeof readOntologyMdRelationships>>;
    error?: string;
  }>();
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const load = () => {
    setState({});
    void readOntologyMdRelationships(id).then(
      rows => { if (mounted.current) setState({ rows }); },
      cause => { if (mounted.current) setState({ error: errorText(cause) }); },
    );
  };
  return <details className="cognition-ontology-relationships" data-ontology-md-relationships onToggle={event => {
    if (event.currentTarget.open && !state) load();
  }}>
    <summary>{t('ontologyWorkspace.graphContent', '图谱内容')}</summary>
    {state?.error && <p role="alert">{state.error}
      <SharedButton role="ghost" label={t('rendererNext.retry', '重试')} onClick={load} />
    </p>}
    {state && !state.rows && !state.error && <p role="status">{t('common.loading', '加载中…')}</p>}
    {state?.rows?.length === 0 && <p>{t('ontologyWorkspace.graphEmpty', '还没有可展示的关系。')}</p>}
    {!!state?.rows?.length && <ul className="cognition-ontology-relationship-list">
      {state.rows.map(({ key, source, target, label, status }) => <li key={key}>
        <strong>{source}</strong><span>{label} →</span><strong>{target}</strong>
        {status && <span>{status}</span>}
      </li>)}
    </ul>}
  </details>;
}

export function CognitionOntology({ t, accountGeneration, initialRecordId, initialVersion, onBack, onOpenSkill }: {
  t: T;
  accountGeneration: AccountGeneration;
  initialRecordId?: string;
  initialVersion?: number;
  onBack?: () => void;
  onOpenSkill?: (skillId: string) => void;
}) {
  const [items, setItems] = useState<OntologyMdSummary[]>([]);
  const [listState, setListState] = useState<ListState>('loading');
  const [listError, setListError] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [searchResult, setSearchResult] = useState<{ query: string; filter: Filter; ids: string[]; error?: string }>();
  const searchQuery = search.trim();
  const activeSearch = searchResult?.query === searchQuery && searchResult.filter === filter ? searchResult : undefined;
  const [legacy, setLegacy] = useState(false);
  const [legacyId, setLegacyId] = useState<string>();
  const [selectedId, setSelectedId] = useState('');
  const [doc, setDoc] = useState<OntologyMdDocument>();
  const [docState, setDocState] = useState<DocState>('idle');
  const [docError, setDocError] = useState('');
  const [view, setView] = useState<View>('read');
  const [draft, setDraft] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [focusAnchor, setFocusAnchor] = useState<string>();
  const [versionPreview, setVersionPreview] = useState<{ version: number; markdown: string }>();
  const [versionBusy, setVersionBusy] = useState<number>();
  const [confirm, setConfirm] = useState<Confirm>();
  const [createOpen, setCreateOpen] = useState(false);
  const [createTitle, setCreateTitle] = useState('');
  const [createDescription, setCreateDescription] = useState('');
  const [createAccess, setCreateAccess] = useState<OntologyMdSummary['access']>('owner_only');
  const [createError, setCreateError] = useState('');
  const mounted = useRef(false);
  const listToken = useRef(0);
  const docToken = useRef(0);
  const detailRef = useRef<HTMLDivElement>(null);
  const createForm = useRef<HTMLFormElement>(null);
  const backRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; listToken.current += 1; docToken.current += 1; };
  }, []);

  const applyDoc = useCallback((next: OntologyMdDocument, anchor?: string) => {
    setDoc(next);
    setSelectedId(next.id);
    setDraft(next.raw);
    setDirty(false);
    setDocState('ready');
    setDocError('');
    setView('read');
    setSaveError('');
    setFocusAnchor(anchor);
  }, []);

  const openDoc = useCallback(async (id: string, rawTarget?: string, citedVersion?: number) => {
    const token = ++docToken.current;
    const account = accountGeneration.current;
    const current = () => mounted.current && token === docToken.current && account === accountGeneration.current;
    const link = deepLink(rawTarget);
    setSelectedId(id);
    setDoc(undefined);
    setDocState('loading');
    setDocError('');
    setDraft('');
    setDirty(false);
    setView('read');
    setSaveError('');
    setError('');
    setVersionPreview(undefined);
    setVersionBusy(undefined);
    const anchor = link.concept ? t('cognition.ontmd_sec_concepts', '概念与边界') : link.anchor;
    setFocusAnchor(anchor);
    try {
      const next = await readOntologyMd(id);
      if (!current()) return;
      if (citedVersion !== undefined && citedVersion !== next.parsed.meta.version) {
        const markdown = await readOntologyMdVersion(id, citedVersion);
        if (!current()) return;
        if (!next.versions.some(entry => entry.version === citedVersion)) throw new Error('ontology version unavailable');
        applyDoc(next);
        setView('versions');
        setVersionPreview({ version: citedVersion, markdown });
        return;
      }
      applyDoc(next, anchor);
    } catch (cause) {
      if (!current()) return;
      setDoc(undefined);
      setDocState('error');
      setDocError(errorText(cause));
    }
  }, [accountGeneration, applyDoc, t]);

  const readLegacyPresence = async (): Promise<boolean> => {
    const [records, assets] = await Promise.allSettled([readOntologyRecords(), listKnowledgeAssets()]);
    return (records.status === 'fulfilled' && Object.keys(records.value).length > 0)
      || (assets.status === 'fulfilled' && assets.value.length > 0);
  };

  const loadList = useCallback(async (preferred?: string) => {
    const token = ++listToken.current;
    const account = accountGeneration.current;
    const current = () => mounted.current && token === listToken.current && account === accountGeneration.current;
    const wanted = preferred ?? initialRecordId;
    const link = deepLink(wanted);
    setListState('loading');
    setListError('');
    setError('');
    setNotice('');
    setLegacy(false);
    setLegacyId(undefined);
    try {
      const next = await listOntologyMd(true);
      if (!current()) return;
      setItems(next);
      setListState('ready');
      const hit = link.id ? next.find(item => item.id === link.id) : undefined;
      if (hit) {
        setFilter(hit.status === 'archived' ? 'archived' : 'all');
        await openDoc(hit.id, wanted, wanted === initialRecordId ? initialVersion : undefined);
        return;
      }
      if (wanted && !link.markdown) {
        // A legacy record id can still be opened by the compatibility view.
        setLegacyId(wanted);
        setLegacy(true);
        return;
      }
      if (wanted && link.markdown) {
        setNotice(t('cognition.ontmd_deeplink_missing', '没有找到这条深链对应的本体，已显示本体列表。'));
      }
      if (next.length) {
        const first = next.find(item => item.status === 'active') ?? next[0];
        if (first.status === 'archived') setFilter('archived');
        await openDoc(first.id);
      } else {
        const hasLegacy = await readLegacyPresence();
        if (!current()) return;
        if (hasLegacy) {
          setLegacyId(link.markdown ? undefined : wanted);
          setLegacy(true);
        }
      }
    } catch (cause) {
      if (!current()) return;
      const hasLegacy = await readLegacyPresence();
      if (!current()) return;
      setListError(errorText(cause));
      if (hasLegacy) {
        setItems([]);
        setLegacyId(link.markdown ? undefined : wanted);
        setLegacy(true);
        setListState('ready');
      } else {
        setListState('error');
      }
    }
  }, [accountGeneration, initialRecordId, initialVersion, openDoc, t]);

  useEffect(() => {
    void loadList(initialRecordId);
  }, [initialRecordId, loadList]);

  useEffect(() => {
    if (!selectedId) return;
    backRef.current?.querySelector('button')?.focus();
  }, [selectedId]);

  useEffect(() => {
    if (view !== 'read' || !doc || !focusAnchor) return;
    const timer = window.setTimeout(() => {
      const headings = Array.from(detailRef.current?.querySelectorAll<HTMLElement>('[data-ontmd-heading]') ?? []);
      const hit = headings.find(heading => heading.dataset.ontmdHeading === focusAnchor)
        ?? headings.find(heading => heading.dataset.ontmdHeading?.includes(focusAnchor));
      if (!hit) return;
      hit.scrollIntoView({ behavior: 'smooth', block: 'center' });
      hit.classList.add('is-flash');
      window.setTimeout(() => hit.classList.remove('is-flash'), 1_200);
    }, 80);
    return () => window.clearTimeout(timer);
  }, [doc, focusAnchor, view]);

  useEffect(() => {
    if (view !== 'versions' || versionPreview?.version === undefined || versionPreview.version !== initialVersion) return;
    detailRef.current?.querySelector('.cognition-ontology-version-preview')?.scrollIntoView({ block: 'nearest' });
  }, [initialVersion, versionPreview, view]);

  const refreshItems = useCallback(async () => {
    const account = accountGeneration.current;
    try {
      const next = await listOntologyMd(true);
      if (mounted.current && account === accountGeneration.current) setItems(next);
    } catch {
      // The current document stays readable; the next refresh retries.
    }
  }, [accountGeneration]);

  const refresh = () => {
    if (dirty || saving || busy) return;
    void loadList(selectedId || initialRecordId);
  };

  const requestSelect = (id: string) => {
    if (id === selectedId) return;
    setNotice('');
    if (dirty) {
      setConfirm({ kind: 'discard', nextId: id });
      return;
    }
    void openDoc(id);
  };

  const selectRelated = (id: string) => {
    if (items.some(item => item.id === id)) requestSelect(id);
    else if (dirty) setConfirm({ kind: 'discard', nextId: id });
    else void loadList(id);
  };

  const edit = () => {
    if (!doc || doc.parsed.meta.status === 'archived' || busy) return;
    setDraft(doc.raw);
    setDirty(false);
    setSaveError('');
    setView('edit');
  };

  const cancelEdit = () => {
    if (!doc) return;
    if (dirty) setConfirm({ kind: 'discard' });
    else { setDraft(doc.raw); setDirty(false); setSaveError(''); setView('read'); }
  };

  const save = async () => {
    if (!doc || saving || busy || !dirty) return;
    const account = accountGeneration.current;
    const markdown = draft;
    setSaving(true);
    setSaveError('');
    setError('');
    try {
      const next = await saveOntologyMd(doc, markdown);
      if (!mounted.current || account !== accountGeneration.current) return;
      applyDoc(next);
      setNotice(t('cognition.ontmd_saved_toast', '已保存并生成新版本。', { version: next.parsed.meta.version }));
      await refreshItems();
    } catch (cause) {
      if (!mounted.current || account !== accountGeneration.current) return;
      const code = errorCode(cause);
      setSaveError(code === 'version_conflict' || /version/i.test(errorText(cause))
        ? t('cognition.ontmd_save_conflict', '文档已被其他操作更新；当前草稿保留。请重新读取最新版本后再保存。')
        : (errorText(cause) || t('cognition.ontmd_save_failed', '保存失败，请重试。')));
    } finally {
      if (mounted.current && account === accountGeneration.current) setSaving(false);
    }
  };

  const reloadDoc = async () => {
    if (!doc) return;
    await openDoc(doc.id);
    await refreshItems();
  };

  const lifecycle = async (intent: 'archive' | 'restore') => {
    if (!doc || busy) return;
    const account = accountGeneration.current;
    setBusy(true);
    setError('');
    try {
      const next = await setOntologyMdLifecycle(doc, intent);
      if (!mounted.current || account !== accountGeneration.current) return;
      applyDoc(next);
      setFilter(intent === 'archive' ? 'archived' : 'all');
      setNotice(intent === 'archive'
        ? t('cognition.ontmd_archived_toast', '已停用本体。')
        : t('cognition.ontmd_restored_toast', '已恢复启用。'));
      await refreshItems();
    } catch (cause) {
      if (mounted.current && account === accountGeneration.current) setError(errorText(cause));
    } finally {
      if (mounted.current && account === accountGeneration.current) setBusy(false);
    }
  };

  const inspectVersion = async (version: number) => {
    if (!doc || versionBusy !== undefined) return;
    if (versionPreview?.version === version) { setVersionPreview(undefined); return; }
    const account = accountGeneration.current;
    const token = docToken.current;
    const current = () => mounted.current && account === accountGeneration.current && token === docToken.current;
    setVersionBusy(version);
    setError('');
    try {
      const markdown = await readOntologyMdVersion(doc.id, version);
      if (current()) setVersionPreview({ version, markdown });
    } catch (cause) {
      if (current()) setError(errorText(cause));
    } finally {
      if (current()) setVersionBusy(undefined);
    }
  };

  const rollback = async (version: number) => {
    if (!doc || busy) return;
    const account = accountGeneration.current;
    setBusy(true);
    setError('');
    try {
      const next = await rollbackOntologyMd(doc, version);
      if (!mounted.current || account !== accountGeneration.current) return;
      applyDoc(next);
      setNotice(t('cognition.ontmd_rollback_done', '已退回到 v{n}。', { n: version }));
      await refreshItems();
    } catch (cause) {
      if (mounted.current && account === accountGeneration.current) setError(errorText(cause));
    } finally {
      if (mounted.current && account === accountGeneration.current) setBusy(false);
    }
  };

  const openCreate = () => {
    if (dirty) { setConfirm({ kind: 'discard', create: true }); return; }
    resetCreate();
  };

  const resetCreate = () => {
    setCreateTitle('');
    setCreateDescription('');
    setCreateAccess('owner_only');
    setCreateError('');
    setCreateOpen(true);
  };

  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!createTitle.trim() || busy) return;
    const account = accountGeneration.current;
    setBusy(true);
    setCreateError('');
    try {
      const next = await createOntologyMd({
        title: createTitle.trim(),
        description: createDescription.trim(),
        scope: 'personal',
        access: createAccess,
      });
      if (!mounted.current || account !== accountGeneration.current) return;
      setCreateOpen(false);
      applyDoc(next);
      setNotice(t('cognition.ontmd_created_toast', '已创建本体。'));
      await refreshItems();
    } catch (cause) {
      if (mounted.current && account === accountGeneration.current) setCreateError(errorText(cause));
    } finally {
      if (mounted.current && account === accountGeneration.current) setBusy(false);
    }
  };

  const confirmAction = async () => {
    const action = confirm;
    if (!action) return;
    setConfirm(undefined);
    if (action.kind === 'discard') {
      setDirty(false);
      setSaveError('');
      setView('read');
      setNotice('');
      if (action.back) {
        closeDetail();
        return;
      }
      setDraft(doc?.raw ?? '');
      if (action.create) resetCreate();
      if (action.nextId) {
        if (items.some(item => item.id === action.nextId)) await openDoc(action.nextId);
        else await loadList(action.nextId);
      }
      return;
    }
    if (action.kind === 'rollback') { await rollback(action.version); return; }
    await lifecycle('archive');
  };

  useEffect(() => {
    if (!searchQuery || legacy) return;
    let current = true;
    const account = accountGeneration.current;
    const timer = window.setTimeout(() => {
      void searchOntologyMd(searchQuery, filter === 'archived').then(ids => {
        if (current && account === accountGeneration.current) setSearchResult({ query: searchQuery, filter, ids });
      }, cause => {
        if (current && account === accountGeneration.current) {
          setSearchResult({ query: searchQuery, filter, ids: [], error: errorText(cause) });
        }
      });
    }, 200);
    return () => { current = false; window.clearTimeout(timer); };
  }, [accountGeneration, filter, items, legacy, searchQuery]);

  const activeItems = items.filter(item => item.status === 'active');
  const archivedItems = items.filter(item => item.status === 'archived');
  const visibleItems = (filter === 'archived' ? archivedItems : activeItems)
    .filter(item => !searchQuery || activeSearch?.ids.includes(item.id) || [item.title, item.description, item.id, scopeLabel(t, item.scope)]
      .some(value => value.toLocaleLowerCase().includes(searchQuery.toLocaleLowerCase())));
  const closeDetail = () => {
    if (busy || saving) return;
    docToken.current += 1;
    setSelectedId('');
    setDoc(undefined);
    setDocState('idle');
    setView('read');
    setDraft('');
    setDirty(false);
    setSaveError('');
    setNotice('');
  };
  const backToList = () => {
    if (dirty) { setConfirm({ kind: 'discard', back: true }); return; }
    closeDetail();
  };
  const legacyHasDocs = items.length > 0;

  if (legacy) {
    return <section className="cognition-ontology cognition-ontology-legacy" data-cognition-ontology-md>
      <div className="cognition-ontology-banner" role="status" data-ontology-md-legacy>
        <div>
          <strong>{t('cognition.ontmd_legacy_title', '旧版本体兼容视图')}</strong>
          <p>{listError
            ? t('cognition.ontmd_legacy_channel', 'Markdown 本体通道暂不可用，已保留旧版本体读取。')
            : t('cognition.ontmd_legacy_desc', '尚未生成 ONTOLOGY.md 文档；已显示旧版本体数据，可重试读取以触发迁移。')}</p>
        </div>
        <SharedButton role="secondary" label={legacyHasDocs ? t('cognition.ontmd_open_markdown', '打开 Markdown 本体') : t('cognition.ontmd_retry_migration', '重试 Markdown 本体')} className="secondary-button"
          disabled={busy} onClick={() => {
            if (legacyHasDocs) {
              setLegacy(false);
              setLegacyId(undefined);
              const first = items.find(item => item.status === 'active') ?? items[0];
              if (first) void openDoc(first.id);
            } else void loadList(initialRecordId);
          }} attrs={{ "data-ontology-md-retry-legacy": '' }} />
      </div>
      <KnowledgeAssets t={t} accountGeneration={accountGeneration} onBack={onBack ?? (() => {})}
        initialRecordId={legacyId} />
    </section>;
  }

  return <section className="cognition-ontology" data-cognition-ontology-md>
    <header className="plugin-header cognition-ontology-header">
      <div>
        <p className="eyebrow">{t('sidebar.recall', '认知资产')}</p>
        <h2>{t('cognition.tab_ontology', '本体')}</h2>
      </div>
      <div className="plugin-header-actions">
        {onBack && <SharedButton role="ghost" label={t('rendererNext.kstar.title', 'KSTAR 任务复盘')} className="text-button"
          disabled={dirty || saving || busy} onClick={onBack} attrs={{ "data-ontology-md-back-kstar": '' }} />}
        <SharedButton role="secondary" label={t('cognition.ontmd_create_btn', '创建本体')} className="secondary-button"
          icon="plus" disabled={busy || saving} onClick={openCreate} attrs={{ "data-ontology-md-create": '' }} />
        <SharedButton iconOnly label={t('common.refresh', '刷新')} className="icon-button"
          icon="refresh" disabled={listState === 'loading' || dirty || saving || busy} onClick={refresh} attrs={{ "data-ontology-md-refresh": '' }} />
      </div>
    </header>

    {listState === 'loading' && <p className="state-row" role="status" data-ontology-md-list-status="loading">
      <LegacyIcon name="loader" />{t('common.loading', '加载中…')}</p>}
    {listState === 'error' && <div className="state-card plugin-error" role="alert" data-ontology-md-list-status="error">
      <LegacyIcon name="x-circle" /><div><strong>{t('cognition.ontmd_load_failed', '本体列表暂时无法读取。')}</strong><p>{listError}</p></div>
      <SharedButton role="ghost" label={t('rendererNext.retry', '重试')} className="text-button"
        onClick={() => void loadList(initialRecordId)} />
    </div>}
    {notice && <p className="cognition-ontology-notice" role="status" data-ontology-md-notice>{notice}</p>}
    {error && <p className="plugin-install-error" role="alert" data-ontology-md-error>{error}</p>}

    {listState === 'ready' && !items.length && <div className="empty-thread" data-ontology-md-list-status="empty">
      <LegacyIcon name="book-open" />
      <h3>{t('cognition.ontmd_empty_title', '还没有本体')}</h3>
      <p>{t('cognition.ontmd_empty_desc', '本体以真实 Markdown 文档存放，清晰表达概念边界、实体关系与规则；系统会按适用条件自动调度，无需手动维护常驻开关。')}</p>
      <SharedButton role="primary" label={t('cognition.ontmd_create_btn', '创建本体')} className="primary-button"
        icon="plus" onClick={openCreate} attrs={{ "data-ontology-md-create-empty": '' }} />
    </div>}

    {listState === 'ready' && items.length > 0 && <div className="recall-kstar-layout cognition-ontology-layout"
      data-kstar-has-selection={Boolean(selectedId)} data-ontology-md-has-selection={Boolean(selectedId)}>
      <nav className="recall-kstar-list cognition-ontology-list" aria-label={t('cognition.tab_ontology', '本体')}>
        <div className="cognition-ontology-list-tools">
          <SharedField id="ontology-md-search" type="search" className="cognition-workspace-search" value={search}
            attrs={{ 'aria-label': t('cognition.ontmd_search_ph', '搜索本体、概念、实体或规则…'),
              'data-ontology-md-search': '', maxlength: 200 }}
            placeholder={t('cognition.ontmd_search_ph', '搜索本体、概念、实体或规则…')}
            onChange={setSearch} />
          <div className="cognition-ontology-filters">
            <SharedButton role="ghost" label={`${t('cognition.ontmd_filter_all', '全部')} ${activeItems.length}`} className="text-button"
              onClick={() => setFilter('all')} attrs={{ "aria-pressed": String(filter === 'all'), "data-ontology-md-filter": "all" }} />
            <SharedButton role="ghost" label={`${t('cognition.ontmd_filter_archived', '已停用')} ${archivedItems.length}`} className="text-button"
              onClick={() => setFilter('archived')} attrs={{ "aria-pressed": String(filter === 'archived'), "data-ontology-md-filter": "archived" }} />
          </div>
        </div>
        {activeSearch?.error && <p role="alert" className="plugin-install-error">{activeSearch.error}</p>}
        {searchQuery && !activeSearch && <p role="status" className="section-empty">{t('common.loading', '加载中…')}</p>}
        {!visibleItems.length && (!searchQuery || activeSearch) && <p className="section-empty" data-ontology-md-list-empty>
          {search.trim() ? t('cognition.ontmd_search_empty', '没有找到匹配内容')
            : filter === 'archived' ? t('cognition.ontmd_archived_empty', '没有已停用的本体')
              : t('cognition.ontmd_list_empty', '还没有本体，点下方创建一个')}
        </p>}
        {visibleItems.map(item => <div key={item.id} className="cognition-ontology-card-row">
          <SharedButton className={`recall-kstar-card cognition-ontology-card${selectedId === item.id ? ' is-selected' : ''}`}
            role="ghost" label={item.title} attrs={{ 'data-ontology-md-id': item.id,
              'aria-current': selectedId === item.id ? 'true' : undefined, 'aria-describedby': `ontology-md-meta-${item.id}` }}
            disabled={busy || saving} onClick={() => requestSelect(item.id)} />
          <div className="cognition-ontology-card-meta" id={`ontology-md-meta-${item.id}`}>
            <span>{countsText(t, item)}</span>
            <span>{scopeLabel(t, item.scope)} · v{item.version}</span>
            {item.access === 'owner_only' && <span>{t('cognition.ontmd_private_short', '仅自己')}</span>}
            {item.status === 'archived' && <span>{t('cognition.ontmd_filter_archived', '已停用')}</span>}
          </div>
        </div>)}
      </nav>

      <div ref={detailRef} className="plugin-detail recall-kstar-detail cognition-ontology-detail" data-ontology-md-detail>
        {selectedId && <SharedButton role="ghost" label={t('cognition.ontmd_back_list', '返回本体列表')} className="text-button recall-kstar-back"
          icon="chevron-left" onClick={backToList} hostRef={backRef} attrs={{ "data-ontology-md-back-to-list": '' }} />}
        {docState === 'loading' && <p className="state-row" role="status"><LegacyIcon name="loader" />{t('common.loading', '加载中…')}</p>}
        {docState === 'error' && <div className="state-card plugin-error" role="alert" data-ontology-md-doc-status="error">
          <LegacyIcon name="x-circle" /><div><strong>{t('cognition.ontmd_read_failed', '本体文档暂时无法读取。')}</strong><p>{docError}</p></div>
          <SharedButton role="ghost" label={t('rendererNext.retry', '重试')} className="text-button"
            onClick={() => {
              const pinned = selectedId === deepLink(initialRecordId).id;
              void openDoc(selectedId, pinned ? initialRecordId : undefined, pinned ? initialVersion : undefined);
            }} />
        </div>}
        {docState === 'idle' && !selectedId && <p className="section-empty" data-ontology-md-select>
          {t('cognition.ontmd_select', '选择一个本体查看 Markdown 文档。')}
        </p>}
        {doc && docState === 'ready' && <>
          <div className="cognition-ontology-topbar">
            <div className="cognition-ontology-crumb">
              <span>{scopeLabel(t, doc.parsed.meta.scope)}</span>
              <span>·</span>
              <span>{doc.parsed.meta.access === 'owner_only' ? t('cognition.ontmd_access_private', '仅自己可见') : t('cognition.ontmd_access_task', '可在任务中使用')}</span>
              <span>·</span>
              <span>v{doc.parsed.meta.version}</span>
            </div>
            <div className="cognition-ontology-actions">
              {view === 'read' && doc.parsed.meta.status === 'active' && <>
                <SharedButton role="ghost" label={t('common.edit', '编辑')} className="text-button"
                  icon="edit-pencil" disabled={busy || saving} onClick={edit} attrs={{ "data-ontology-md-edit": '' }} />
              </>}
              {view === 'read' && <SharedButton role="ghost" label={t('cognition.ontmd_versions_title', '版本历史')} className="text-button"
                  icon="history" disabled={busy || saving} onClick={() => { setView('versions'); setVersionPreview(undefined); }} attrs={{ "data-ontology-md-versions": '' }} />}
              {view === 'edit' && <>
                {dirty && <span className="cognition-ontology-dirty">{t('cognition.ontmd_unsaved', '未保存')}</span>}
                <SharedButton role="ghost" label={t('common.cancel', '取消')} className="text-button"
                  disabled={saving} onClick={cancelEdit} attrs={{ "data-ontology-md-cancel": '' }} />
                <SharedButton role="primary" label={saving ? t('cognition.ontmd_saving', '保存中…') : t('cognition.ontmd_save_md', '保存 (⌘S)')} className="primary-button"
                  disabled={!dirty || saving} onClick={() => void save()} attrs={{ "data-ontology-md-save": '' }} />
              </>}
              {view === 'versions' && <SharedButton role="ghost" label={t('cognition.ontmd_back_to_read', '在文档中查看')} className="text-button"
                onClick={() => { setView('read'); setVersionPreview(undefined); }} attrs={{ "data-ontology-md-back-read": '' }} />}
            </div>
          </div>
          {doc.parsed.meta.status === 'archived' && <div className="cognition-ontology-banner" data-ontology-md-archived>
            <div><strong>{t('cognition.ontmd_archived_banner', '此本体已停用')}</strong>
              <p>{t('cognition.ontmd_archived_banner_desc', '停用后不再注入对话或被检索，所有历史快照仍保留，可随时恢复。')}</p></div>
            <SharedButton role="primary" label={t('cognition.ontmd_restore_btn', '恢复启用')} className="primary-button"
              disabled={busy} onClick={() => void lifecycle('restore')} attrs={{ "data-ontology-md-restore": '' }} />
          </div>}

          {view === 'read' && <article className="cognition-ontology-paper" data-ontology-md-paper>
            <header className="cognition-ontology-paper-head">
              <h3>{doc.parsed.meta.title}</h3>
              {doc.parsed.meta.description && <p>{doc.parsed.meta.description}</p>}
              <div className="cognition-ontology-paper-actions">
                {doc.parsed.meta.status === 'active' && <SharedButton role="ghost" label={t('cognition.ontmd_archive_btn', '停用本体')} className="text-button"
                  icon="archive" disabled={busy} onClick={() => setConfirm({ kind: 'archive' })} attrs={{ "data-ontology-md-archive": '' }} />}
              </div>
            </header>
            {doc.parsed.body.trim()
              ? <OntologyMarkdown markdown={doc.parsed.body} title={doc.parsed.meta.title}
                onOpenOntology={selectRelated} onOpenSkill={onOpenSkill} />
              : <div className="cognition-ontology-inner-empty">
                <h3>{t('cognition.ontmd_doc_empty_title', '这份本体还是空白的')}</h3>
                <p>{t('cognition.ontmd_doc_empty_desc', '点击右上角「编辑」即可像写 Markdown 笔记一样记录概念、实体关系与规则，也可以直接在对话里让 AI 帮你整理写入。')}</p>
                {doc.parsed.meta.status === 'active' && <SharedButton role="primary" label={t('common.edit', '编辑')} className="primary-button"
                  icon="edit-pencil" onClick={edit} />}
              </div>}
            <OntologyRelationships key={`${doc.id}:${doc.parsed.meta.version}`} t={t} id={doc.id} />
          </article>}

          {view === 'edit' && <div className="cognition-ontology-editor" data-ontology-md-editor>
            <SharedField id="ontology-md-source-editor" kind="textarea" value={draft} disabled={saving}
              attrs={{ rows: 24, spellcheck: 'false', 'data-ontology-md-editor-input': '',
                'aria-label': t('cognition.ontmd_editor_label', '编辑 ONTOLOGY.md 原文') }}
              onChange={value => { setDraft(value); setDirty(value !== doc.raw); }}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
                  event.preventDefault();
                  void save();
                }
              }} />
            <div className="cognition-ontology-editor-foot">
              <code>ontology/{doc.id}/ONTOLOGY.md</code>
              <span>{t('cognition.ontmd_editor_hint', '支持标准 Markdown、[[实体]] / [[skill:技能]] 双链、> 适用：条件 与 > 例外：说明；按 ⌘S 保存并自动保留历史快照。')}</span>
            </div>
            {saveError && <p className="plugin-install-error" role="alert" data-ontology-md-save-error>
              {saveError}
              <SharedButton role="ghost" label={t('cognition.ontmd_reload', '读取最新版本')} className="text-button"
                disabled={saving} onClick={() => void reloadDoc()} attrs={{ "data-ontology-md-reload": '' }} />
            </p>}
          </div>}

          {view === 'versions' && <section className="cognition-ontology-versions" data-ontology-md-versions>
            <h3>{t('cognition.ontmd_versions_title', '版本历史')}</h3>
            <p className="cognition-workspace-note">{t('cognition.ontmd_versions_lead', '每次保存与结构变更都会保留完整 ONTOLOGY.md 快照；回退会生成新版本，不覆盖历史。')}</p>
            {!doc.versions.length && <p className="section-empty">{t('cognition.ontmd_ver_empty', '还没有历史快照记录。')}</p>}
            <ul className="cognition-workspace-list">
              {doc.versions.map(entry => <li key={entry.version} data-ontology-md-version={entry.version}>
                <div className="cognition-workspace-row-copy">
                  <strong>v{entry.version}{entry.version === doc.parsed.meta.version
                    ? ` · ${t('cognition.ontmd_ver_current', '当前生效')}` : ''}</strong>
                  <p>{actorLabel(t, entry.actor)} · {formatDate(entry.at)}</p>
                  {entry.summary && <p>{entry.summary}</p>}
                  {versionPreview?.version === entry.version && <pre className="cognition-ontology-version-preview">{versionPreview.markdown}</pre>}
                </div>
                <div className="cognition-ontology-version-actions">
                  <SharedButton role="ghost" label={versionPreview?.version === entry.version
                      ? t('cognition.ontmd_ver_hide', '收起') : t('cognition.ontmd_ver_inspect', '查看快照')} className="text-button"
                    disabled={versionBusy !== undefined} onClick={() => void inspectVersion(entry.version)} attrs={{ "data-ontology-md-inspect": entry.version }} />
                  {entry.version !== doc.parsed.meta.version && <SharedButton role="secondary" label={t('cognition.ontmd_ver_rollback', '退回此版')} className="secondary-button"
                    disabled={busy} onClick={() => setConfirm({ kind: 'rollback', version: entry.version })} attrs={{ "data-ontology-md-rollback": entry.version }} />}
                </div>
              </li>)}
            </ul>
          </section>}
        </>}
      </div>
    </div>}

    {createOpen && <ContactsDialog title={t('cognition.ontmd_create_title', '创建本体')}
      description={t('cognition.ontmd_desc_ph', '这份本体记录哪一类长期知识、概念边界和协作约束？')}
      initialFocus="#ontology-md-create-title"
      onClose={() => { if (!busy) setCreateOpen(false); }}
      footer={<>
        <SharedButton role="secondary" label={t('common.cancel', '取消')} className="secondary-button"
          disabled={busy} onClick={() => setCreateOpen(false)} />
        <SharedButton role="primary" label={t('cognition.ontmd_create_confirm', '创建')} className="primary-button"
          disabled={busy || !createTitle.trim()} onClick={() => createForm.current?.requestSubmit()} attrs={{ "data-ontology-md-create-submit": '' }} />
      </>}>
      <form ref={createForm} id="ontology-md-create-form" className="cognition-ontology-form" onSubmit={(event) => void create(event)}>
        <label htmlFor="ontology-md-create-title">{t('cognition.ontmd_field_title', '本体名称')}
          <SharedField id="ontology-md-create-title" value={createTitle} required disabled={busy}
            attrs={{ maxlength: 200, 'data-ontology-md-create-title': '' }} onChange={setCreateTitle} />
        </label>
        <label htmlFor="ontology-md-create-desc">{t('cognition.ontmd_field_desc', '定位说明')}
          <SharedField id="ontology-md-create-desc" kind="textarea" value={createDescription} disabled={busy}
            attrs={{ maxlength: 1000, rows: 3 }} onChange={setCreateDescription} />
        </label>
        <label htmlFor="ontology-md-create-access">{t('cognition.ontmd_field_access', '任务可见性')}
          <SharedField id="ontology-md-create-access" kind="select" value={createAccess} disabled={busy}
            ariaLabel={t('cognition.ontmd_field_access', '任务可见性')}
            onChange={value => setCreateAccess(value === 'task' ? 'task' : 'owner_only')}
            options={[
              { value: 'owner_only', label: t('cognition.ontmd_access_private', '仅自己可见') },
              { value: 'task', label: t('cognition.ontmd_access_task', '可在任务中使用') },
            ]} />
        </label>
        {createError && <p className="plugin-install-error" role="alert">{createError}</p>}
      </form>
    </ContactsDialog>}

    {confirm && <ContactsDialog title={confirm.kind === 'discard'
      ? t('cognition.ontmd_discard_confirm', '当前 Markdown 有未保存的修改，放弃修改并切换？')
      : confirm.kind === 'rollback' ? t('cognition.ontmd_rollback_title', '回退版本')
        : t('cognition.ontmd_archive_btn', '停用本体')}
      description={confirm.kind === 'rollback'
        ? t('cognition.ontmd_rollback_confirm', '确认退回到 v{n}？当前版本会保留在历史记录中。', { n: confirm.version })
        : confirm.kind === 'archive'
          ? t('cognition.ontmd_archive_confirm', '停用本体「{title}」？停用后不再带入对话，可随时恢复。', { title: doc?.parsed.meta.title ?? '' })
          : undefined}
      initialFocus="[data-ontology-md-confirm-action]"
      onClose={() => setConfirm(undefined)}
      footer={<>
        <SharedButton role="secondary" label={t('common.cancel', '取消')} className="secondary-button"
          onClick={() => setConfirm(undefined)} attrs={{ "data-ontology-md-confirm-cancel": '' }} />
        <SharedButton role="primary" label={confirm.kind === 'discard' ? t('cognition.ontmd_discard_confirm_action', '放弃修改')
            : confirm.kind === 'rollback' ? t('cognition.ontmd_rollback_action', '确认回退')
              : t('cognition.ontmd_archive_action', '确认停用')} className="primary-button"
          disabled={busy} onClick={() => void confirmAction()} attrs={{ "data-ontology-md-confirm-action": '' }} />
      </>}>
      {confirm.kind === 'discard' && <p>{t('cognition.ontmd_discard_confirm', '当前 Markdown 有未保存的修改，放弃修改并切换？')}</p>}
    </ContactsDialog>}
  </section>;
}
