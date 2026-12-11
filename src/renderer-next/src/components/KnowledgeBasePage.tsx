import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  createKbDirectory, deleteKbEntry, importKbDuplicate, openKbFile, pickAndImportKbDirectory, pickAndImportKbFiles,
  readKbStatus, readKbTree, renameKbEntry, subscribeKbEvents,
  type KbLiveEvent, type KbNode, type KbOpenResult, type KbStatusFile,
} from '../api/kb';
import { listSpaces, type SpaceItem } from '../api/spaces';
import { ContactsDialog } from './ContactsDialog';
import type { useI18n } from '../i18n';
import { LegacyIcon } from './LegacyIcon';
import { KnowledgeBaseNotes } from './KnowledgeBaseNotes';
import { SharedButton, SharedField } from './SharedFormControls';
import { SharedPageTitle, SharedTabs } from './SharedPageParts';
import './knowledge-base.css';

type T = ReturnType<typeof useI18n>['t'];
type LoadState = 'loading' | 'ready' | 'error';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function dirsOf(nodes: KbNode[]): KbNode[] {
  return nodes.filter(node => node.type === 'dir' && node.path !== 'external');
}

function applyIndexEvent(rows: Map<string, KbStatusFile>, path: string, event: KbLiveEvent): void {
  if (event.status === 'deleted') { rows.delete(path); return; }
  const prior = rows.get(path);
  rows.set(path, { ...prior, ...event, path, error: event.error });
}

function findNode(nodes: KbNode[], path: string): KbNode | null {
  for (const node of nodes) {
    if (node.path === path) return node;
    const nested = node.children ? findNode(node.children, path) : null;
    if (nested) return nested;
  }
  return null;
}

function pathParts(path: string): string[] {
  return String(path || '').split('/').filter(Boolean);
}

function parentPath(path: string): string {
  const parts = pathParts(path);
  parts.pop();
  return parts.join('/');
}

function statusLabel(file: KbStatusFile | undefined, t: T): { label: string; tone: string } {
  if (!file) return { label: t('rendererNext.kb.unrecorded', '未记录'), tone: 'none' };
  if (file.status === 'ready') return { label: t('kb.workbench.file_indexed', '已索引'), tone: 'ready' };
  if (file.status === 'processing') return { label: t('kb.workbench.file_indexing', '索引中…'), tone: 'run' };
  if (file.status === 'pending') return { label: t('kb.workbench.file_queued', '排队中'), tone: 'run' };
  if (file.status === 'failed') return { label: t('kb.workbench.file_failed', '失败'), tone: 'failed' };
  return { label: t('rendererNext.kb.unknownStatus', '索引状态未知'), tone: 'unknown' };
}

type KnowledgeBaseProps = { t: T; accountGeneration: { current: number } };

export function KnowledgeBasePage({ t, accountGeneration, visible }: KnowledgeBaseProps & { visible: boolean }) {
  const [spaces, setSpaces] = useState<SpaceItem[]>([]);
  const [spaceId, setSpaceId] = useState('');
  const [tab, setTab] = useState<'library' | 'notes'>('library');
  const [notesVisited, setNotesVisited] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const space = spaces.find(item => item.space_id === spaceId);
  useEffect(() => {
    if (!visible) return;
    let current = true;
    const generation = accountGeneration.current;
    setError('');
    void listSpaces().then(result => {
      if (current && accountGeneration.current === generation) setSpaces(result);
    }).catch(cause => {
      if (current && accountGeneration.current === generation) setError(errorText(cause));
    });
    return () => { current = false; };
  }, [accountGeneration, reload, visible]);

  const title = t('rendererNext.kb.title', '知识库');
  const scopeLabel = t('rendererNext.kb.chooseLibrary', '选择知识库');
  const personal = t('rendererNext.kb.personal', '个人库');

  return <section className="kb-page" data-kb hidden={!visible}>
    <SharedPageTitle title={title} className="kb-heading" />
    <SharedTabs label={title} value={tab} onChange={next => {
      setTab(next);
      if (next === 'notes') setNotesVisited(true);
    }} className="kb-tabs" items={[
      { value: 'library', label: t('kb.eco.nav_kb', '知识库'),
        attrs: { id: 'kb-tab-library', 'data-kb-tab': 'library', 'aria-controls': 'kb-panel-library' } },
      { value: 'notes', label: t('kb.eco.nav_notes', '笔记'),
        attrs: { id: 'kb-tab-notes', 'data-kb-tab': 'notes', 'aria-controls': 'kb-panel-notes' } },
    ]} />
    <div id="kb-panel-library" role="tabpanel" aria-labelledby="kb-tab-library" hidden={tab !== 'library'}>
      {visible && tab === 'library' && <KnowledgeBaseLibrary key={space?.space_id || 'personal'} t={t} accountGeneration={accountGeneration} space={space}
        scopeControl={<>
          {spaces.length > 0 && <SharedField id="kb-library-scope" kind="select" ariaLabel={scopeLabel}
            attrs={{ 'data-kb-scope': true }} value={space?.space_id || ''} onChange={setSpaceId}
            options={[{ value: '', label: personal }, ...spaces.map(item => ({ value: item.space_id, label: item.name }))]} />}
          {error && <SharedButton role="ghost" label={t('rendererNext.kb.retrySpaces', '重新读取空间')}
            onClick={() => setReload(value => value + 1)} />}
        </>} />}
    </div>
    <div id="kb-panel-notes" role="tabpanel" aria-labelledby="kb-tab-notes" hidden={tab !== 'notes'}>
      {notesVisited && <KnowledgeBaseNotes t={t} accountGeneration={accountGeneration} spaces={spaces} />}
    </div>
  </section>;
}

function KnowledgeBaseLibrary({ t, accountGeneration, space, scopeControl }: KnowledgeBaseProps & {
  space?: SpaceItem;
  scopeControl: ReactNode;
}) {
  const spaceId = space?.space_id;
  const libraryName = space?.name || t('rendererNext.kb.personal', '个人库');
  const [tree, setTree] = useState<KbNode[]>([]);
  const [treeState, setTreeState] = useState<LoadState>('loading');
  const [treeError, setTreeError] = useState('');
  const [status, setStatus] = useState<Map<string, KbStatusFile>>(new Map());
  const [summary, setSummary] = useState<{ total: number; ready: number; processing: number; pending: number; failed: number } | null>(null);
  const [statusState, setStatusState] = useState<LoadState>('loading');
  const [statusError, setStatusError] = useState('');
  const [liveUnavailable, setLiveUnavailable] = useState(false);
  const [currentPath, setCurrentPath] = useState('');
  const [viewer, setViewer] = useState<{ path: string; result: KbOpenResult; state: LoadState; error?: string } | null>(null);
  const [action, setAction] = useState<{ kind: 'mkdir' | 'rename' | 'delete'; node?: KbNode; value: string } | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [actionNotice, setActionNotice] = useState('');
  const [importBusy, setImportBusy] = useState(false);
  const [duplicateBatch, setDuplicateBatch] = useState<{ directory: string; rows: Array<{ token: string; name: string; existingPath: string }> } | null>(null);
  const actionRequest = useRef(0);
  const actionLock = useRef(false);
  const importLock = useRef(false);
  const treeRequest = useRef(0);
  const statusRequest = useRef(0);
  const viewerRequest = useRef(0);
  const treeRef = useRef<KbNode[]>([]);
  const treeRefresh = useRef<ReturnType<typeof setTimeout> | null>(null);
  const eventsDuringStatusRead = useRef<Map<string, KbLiveEvent> | null>(null);
  const stream = useRef<{ promise: Promise<void>; cancel(): void } | null>(null);
  const streamGeneration = useRef(0);
  const mounted = useRef(true);
  const currentPathRef = useRef('');
  const navigate = useCallback((path: string) => {
    currentPathRef.current = path;
    viewerRequest.current += 1;
    setViewer(null);
    setDuplicateBatch(null);
    setCurrentPath(path);
  }, []);

  const loadStatus = useCallback(async () => {
    const request = ++statusRequest.current;
    const account = accountGeneration.current;
    eventsDuringStatusRead.current = new Map();
    setStatusState('loading');
    setStatusError('');
    try {
      const snapshot = await readKbStatus(spaceId);
      if (!mounted.current || request !== statusRequest.current || account !== accountGeneration.current) return;
      const rows = new Map(snapshot.files.filter(file => file.path).map(file => [file.path, file]));
      if (eventsDuringStatusRead.current) {
        for (const [path, event] of eventsDuringStatusRead.current) applyIndexEvent(rows, path, event);
      }
      eventsDuringStatusRead.current = null;
      setStatus(rows);
      setSummary(snapshot.summary);
      setStatusState('ready');
    } catch (cause) {
      if (!mounted.current || request !== statusRequest.current || account !== accountGeneration.current) return;
      eventsDuringStatusRead.current = null;
      setStatus(new Map());
      setSummary(null);
      setStatusError(errorText(cause));
      setStatusState('error');
    }
  }, [accountGeneration, spaceId]);

  const loadTree = useCallback(async (background = false): Promise<KbNode[] | null> => {
    const request = ++treeRequest.current;
    const account = accountGeneration.current;
    if (!background) setTreeState('loading');
    setTreeError('');
    try {
      const next = await readKbTree(spaceId);
      if (!mounted.current || request !== treeRequest.current || account !== accountGeneration.current) return null;
      treeRef.current = next;
      setTree(next);
      setTreeState('ready');
      const path = currentPathRef.current;
      if (path && findNode(next, path)?.type !== 'dir') navigate('');
      return next;
    } catch (cause) {
      if (!mounted.current || request !== treeRequest.current || account !== accountGeneration.current) return null;
      setTree([]);
      setTreeError(errorText(cause));
      setTreeState('error');
      return null;
    }
  }, [accountGeneration, navigate, spaceId]);

  const startStream = useCallback(() => {
    stream.current?.cancel();
    const generation = ++streamGeneration.current;
    const account = accountGeneration.current;
    setLiveUnavailable(false);
    const active = () => mounted.current && generation === streamGeneration.current && account === accountGeneration.current;
    const handle = subscribeKbEvents(
      (event: KbLiveEvent) => {
        const path = event.relPath;
        if (!active() || !path) return;
        const known = findNode(treeRef.current, path);
        if ((!known || event.status === 'deleted') && !treeRefresh.current) {
          treeRefresh.current = setTimeout(() => {
            treeRefresh.current = null;
            if (active()) void loadTree(true);
          }, 100);
        }
        eventsDuringStatusRead.current?.set(path, event);
        setStatus(current => {
          const next = new Map(current);
          applyIndexEvent(next, path, event);
          return next;
        });
      },
      () => { if (active()) setLiveUnavailable(true); },
      spaceId,
    );
    if (handle) {
      stream.current = handle;
      void handle.promise.then(() => { if (active()) setLiveUnavailable(true); }, () => { if (active()) setLiveUnavailable(true); });
    } else if (active()) setLiveUnavailable(true);
  }, [accountGeneration, loadTree, spaceId]);

  useEffect(() => {
    mounted.current = true;
    void loadTree();
    void loadStatus();
    return () => {
      mounted.current = false;
      treeRequest.current += 1;
      statusRequest.current += 1;
      viewerRequest.current += 1;
      streamGeneration.current += 1;
      if (treeRefresh.current) clearTimeout(treeRefresh.current);
      treeRefresh.current = null;
      try { stream.current?.cancel(); } catch { /* ignore */ }
      stream.current = null;
    };
  }, [loadStatus, loadTree]);

  useEffect(() => { startStream(); }, [startStream]);

  const currentNode = currentPath ? findNode(tree, currentPath) : null;
  const children = currentNode?.children || (currentPath ? [] : tree);
  const directories = dirsOf(children);
  const files = children.filter(node => node.type === 'file');
  const roots = dirsOf(tree);
  const breadcrumb = pathParts(currentPath);
  const focusAfterBack = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (focusAfterBack.current) {
      const path = focusAfterBack.current;
      focusAfterBack.current = null;
      Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-kb-dir-path]'))
        .find(button => button.dataset.kbDirPath === path && button.getClientRects().length > 0)?.focus();
    }
  }, [currentPath]);

  const openFile = useCallback(async (node: KbNode) => {
    const account = accountGeneration.current;
    const request = ++viewerRequest.current;
    const isCurrent = () => mounted.current && account === accountGeneration.current && request === viewerRequest.current;
    setViewer({ path: node.path, result: { ok: false, error: '' }, state: 'loading' });
    try {
      const result = await openKbFile(node.path, spaceId);
      if (result.ok && result.spaceId !== spaceId) throw new Error('Unexpected library scope in the file receipt');
      if (!isCurrent()) return;
      if (!result.ok) {
        setViewer({ path: node.path, result, state: 'error', error: result.error });
        return;
      }
      setViewer({ path: node.path, result, state: 'ready' });
    } catch (cause) {
      if (isCurrent()) {
        setViewer({ path: node.path, result: { ok: false, error: errorText(cause) }, state: 'error', error: errorText(cause) });
      }
    }
  }, [accountGeneration, spaceId]);

  const readTreeUntil = useCallback(async (predicate: (next: KbNode[]) => boolean, isCurrent: () => boolean): Promise<KbNode[] | null> => {
    for (let attempt = 0; attempt < 8 && isCurrent(); attempt += 1) {
      const next = await loadTree(true);
      if (next && predicate(next)) return next;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    return null;
  }, [loadTree]);

  const closeAction = useCallback(() => {
    if (actionBusy) return;
    actionRequest.current += 1;
    setAction(null);
    setActionError('');
  }, [actionBusy]);

  const runAction = useCallback(async () => {
    const next = action;
    if (!next || actionLock.current || actionBusy) return;
    const value = next.value.trim();
    if (next.kind !== 'delete' && (!value || /^[.]{1,2}$/.test(value) || /[/\\]/.test(value))) {
      setActionError(t('rendererNext.kb.nameRequired', '请输入名称。'));
      return;
    }
    const account = accountGeneration.current;
    const request = ++actionRequest.current;
    const isCurrent = () => mounted.current && request === actionRequest.current && account === accountGeneration.current;
    actionLock.current = true;
    setActionBusy(true);
    setActionError('');
    setActionNotice('');
    try {
      if (next.kind === 'mkdir') {
        const target = currentPath ? `${currentPath}/${value}` : value;
        const result = await createKbDirectory(target, spaceId);
        if (!mounted.current || request !== actionRequest.current || account !== accountGeneration.current) return;
        if (result.ok !== true) { setActionError(result.error); return; }
        const treeAfter = await readTreeUntil(tree => Boolean(findNode(tree, target)), isCurrent);
        if (!mounted.current || request !== actionRequest.current || account !== accountGeneration.current) return;
        if (!treeAfter) {
          setActionError(t('rendererNext.kb.notReadBack', '宿主未读回这次目录变更，未显示成功。'));
          return;
        }
        setAction(null);
        setActionNotice(t('kb.workbench.folder_created', '文件夹已创建'));
        navigate(target);
      } else if (next.kind === 'rename' && next.node) {
        const parent = parentPath(next.node.path);
        const target = parent ? `${parent}/${value}` : value;
        if (target === next.node.path) { setAction(null); return; }
        const result = await renameKbEntry(next.node.path, target, spaceId);
        if (!mounted.current || request !== actionRequest.current || account !== accountGeneration.current) return;
        if (result.ok !== true) { setActionError(result.error); return; }
        const treeAfter = await readTreeUntil(tree => Boolean(findNode(tree, target)), isCurrent);
        if (!mounted.current || request !== actionRequest.current || account !== accountGeneration.current) return;
        if (!treeAfter) {
          setActionError(t('rendererNext.kb.notReadBack', '宿主未读回这次目录变更，未显示成功。'));
          return;
        }
        if (currentPath === next.node.path || currentPath.startsWith(`${next.node.path}/`)) {
          const suffix = currentPath.slice(next.node.path.length);
          navigate(`${target}${suffix}`);
        }
        setAction(null);
        setActionNotice(t('kb.workbench.renamed', '已重命名'));
      } else if (next.kind === 'delete' && next.node) {
        const deletedPath = next.node.path;
        const result = await deleteKbEntry(deletedPath, spaceId);
        if (!mounted.current || request !== actionRequest.current || account !== accountGeneration.current) return;
        if (result.ok !== true) {
          setActionError(result.error === 'space_file_recycle_failed'
            ? t('rendererNext.kb.recycleFailed', '无法创建回收记录，原文件已保留。') : result.error);
          return;
        }
        const treeAfter = await readTreeUntil(tree => !findNode(tree, deletedPath), isCurrent);
        if (!mounted.current || request !== actionRequest.current || account !== accountGeneration.current) return;
        if (!treeAfter) {
          setActionError(t('rendererNext.kb.notReadBack', '宿主未读回这次目录变更，未显示成功。'));
          return;
        }
        if (currentPath === deletedPath || currentPath.startsWith(`${deletedPath}/`)) navigate(parentPath(deletedPath));
        setAction(null);
        setActionNotice('recycled' in result && !result.recycled
          ? t('kb.workbench.deleted', '已删除')
          : t('kb.workbench.delete_done', '已删除到回收站（设置 → 回收站可恢复）'));
      }
      await loadStatus();
    } catch (cause) {
      if (mounted.current && account === accountGeneration.current) setActionError(errorText(cause));
    } finally {
      actionLock.current = false;
      if (mounted.current && account === accountGeneration.current) setActionBusy(false);
    }
  }, [accountGeneration, action, actionBusy, currentPath, loadStatus, readTreeUntil, navigate, spaceId, t]);

  const importEntries = useCallback(async (kind: 'file' | 'directory') => {
    if (importLock.current || actionLock.current) return;
    importLock.current = true;
    const account = accountGeneration.current;
    const belongsToAccount = () => mounted.current && account === accountGeneration.current;
    const isCurrent = () => belongsToAccount() && currentPathRef.current === currentPath;
    setImportBusy(true);
    setActionError('');
    setActionNotice('');
    try {
      const result = await (kind === 'file' ? pickAndImportKbFiles : pickAndImportKbDirectory)(currentPath, spaceId);
      if (!isCurrent() || ('canceled' in result && result.canceled)) return;
      const items = result.files ?? [];
      if (!items.length) {
        if (kind === 'directory') setActionError(t('rendererNext.kb.noImportable', '所选文件夹没有可导入的文件'));
        return;
      }
      const accepted = items.flatMap(item => item.ok === true && item.target ? [item.target] : []);
      const duplicates = items.flatMap(item => item.code === 'duplicate_content' && item.duplicateToken && item.existingPath
        ? [{ token: item.duplicateToken, name: item.name || item.target || '', existingPath: item.existingPath }]
        : []);
      const represented = new Set(duplicates.map(item => item.token));
      const errors = items.filter(item => item.ok !== true && !represented.has(item.duplicateToken || '')).map(item =>
        [item.name || item.target, item.error || item.reason || t('rendererNext.kb.importFailed', '未导入')].filter(Boolean).join(' · '));
      if (accepted.length) {
        const treeAfter = await readTreeUntil(tree => accepted.every(target => findNode(tree, target)?.type === 'file'), isCurrent);
        if (!isCurrent()) return;
        if (treeAfter) {
          setActionNotice(t('rendererNext.kb.imported', '已导入 {count} 个文件', { count: accepted.length }));
          void loadStatus();
        } else {
          errors.push(t('rendererNext.kb.notReadBack', '宿主未读回这次目录变更，未显示成功。'));
        }
      }
      if (errors.length) setActionError(errors.join(' · '));
      if (duplicates.length) setDuplicateBatch({ directory: currentPath, rows: duplicates });
    } catch (cause) {
      if (isCurrent()) setActionError(errorText(cause));
    } finally {
      importLock.current = false;
      if (belongsToAccount()) setImportBusy(false);
    }
  }, [accountGeneration, currentPath, loadStatus, readTreeUntil, spaceId, t]);

  const confirmDuplicates = async () => {
    const batch = duplicateBatch;
    if (!batch || importLock.current || actionLock.current || currentPathRef.current !== batch.directory) return;
    const account = accountGeneration.current;
    const belongsToAccount = () => mounted.current && accountGeneration.current === account;
    const isCurrent = () => belongsToAccount() && currentPathRef.current === batch.directory;
    importLock.current = true;
    setImportBusy(true);
    setActionError('');
    setActionNotice('');
    const paths: string[] = [];
    const failed: string[] = [];
    try {
      for (const row of batch.rows) {
        if (!isCurrent()) return;
        try {
          paths.push((await importKbDuplicate(row.token)).path);
        } catch (error) {
          failed.push([row.name, errorText(error)].filter(Boolean).join(' · '));
        }
      }
      if (!isCurrent()) return;
      if (paths.length) {
        const after = await readTreeUntil(tree => paths.every(path => findNode(tree, path)?.type === 'file'), isCurrent);
        if (!isCurrent()) return;
        if (after) {
          setActionNotice(t('contexts.upload_duplicate_done', '已在本库导入 {count} 个副本', { count: paths.length }));
          void loadStatus();
        } else {
          failed.push(t('rendererNext.kb.notReadBack', '未读到本次变更，请刷新目录'));
        }
      }
      setDuplicateBatch(null);
      if (failed.length) setActionError(failed.join(' · '));
    } finally {
      importLock.current = false;
      if (belongsToAccount()) setImportBusy(false);
    }
  };


  return (
    <section data-kb-space={spaceId}>
      <div className="kb-toolbar">
        {scopeControl}
        <SharedButton role="secondary" icon="folder-plus" label={t('rendererNext.kb.newFolder', '新建文件夹')}
          attrs={{ 'data-kb-mkdir': true }} disabled={importBusy || actionBusy}
          onClick={() => { setActionError(''); setActionNotice(''); setAction({ kind: 'mkdir', value: '' }); }} />
        <SharedButton role="secondary" icon="upload" attrs={{ 'data-kb-import-files': true }} disabled={importBusy || actionBusy}
          label={importBusy ? t('rendererNext.kb.importing', '正在导入…') : t('rendererNext.kb.importFiles', '导入文件')}
          onClick={() => void importEntries('file')} />
        <SharedButton role="secondary" icon="folder" label={t('rendererNext.kb.importFolder', '导入文件夹')}
          attrs={{ 'data-kb-import-folder': true }} disabled={importBusy || actionBusy} onClick={() => void importEntries('directory')} />
        <SharedButton iconOnly icon="refresh" label={t('rendererNext.refresh', '刷新')} attrs={{ 'data-kb-refresh': true }}
          onClick={() => { void loadTree(); void loadStatus(); if (liveUnavailable) startStream(); }} />
      </div>

      {actionNotice && <p className="kb-action-notice" role="status" data-kb-action-status="success">{actionNotice}</p>}
      {actionError && !action && <p className="plugin-install-error" role="alert" data-kb-action-status="error">{actionError}</p>}

      {treeState === 'loading' && <div className="state-row" role="status" data-kb-tree-status="loading"><LegacyIcon name="loader" />{t('rendererNext.kb.loading', '正在读取目录…')}</div>}
      {treeState === 'error' && (
        <div className="state-card plugin-error" role="alert" data-kb-tree-status="error">
          <LegacyIcon name="x-circle" /><div><strong>{t('rendererNext.kb.treeFailed', '读取目录失败')}</strong><p>{treeError}</p></div>
          <button type="button" className="text-button" data-kb-retry onClick={() => void loadTree()}>{t('rendererNext.retry', '重试')}</button>
        </div>
      )}
      {treeState === 'ready' && !tree.length && (
        <div className="empty-thread" data-kb-tree-status="empty"><LegacyIcon name="book-open" /><h3>{t('rendererNext.kb.empty', '暂无资料')}</h3></div>
      )}
      {treeState === 'ready' && tree.length > 0 && (
        <div className="kb-layout">
          <nav className="kb-tree" data-kb-tree aria-label={t('rendererNext.kb.tree', '个人库目录')}>
            <div className="kb-tree-head"><span>{libraryName}</span><span className="count">{roots.length}</span></div>
            {roots.length ? roots.map(root => (
              <KbTreeBranch key={root.path} node={root} current={currentPath} t={t} onSelect={navigate} />
            )) : <p className="section-empty">{t('rendererNext.kb.noDir', '没有可读目录')}</p>}
          </nav>
          <section className="kb-files" aria-label={t('rendererNext.kb.files', '目录文件')}>
            <div className="kb-breadcrumb" data-kb-breadcrumb>
              {currentPath && <button type="button" className="text-button kb-back" data-kb-back onClick={() => {
                focusAfterBack.current = currentPath;
                navigate(parentPath(currentPath));
              }}><LegacyIcon name="chevron-left" />{t('contacts.back', '返回')}</button>}
              <button type="button" className="text-button" data-kb-root onClick={() => navigate('')}>{libraryName}</button>
              {breadcrumb.map((segment, index) => {
                const path = breadcrumb.slice(0, index + 1).join('/');
                return <span key={path}><span>/</span><button type="button" className="text-button" data-kb-crumb={path} onClick={() => navigate(path)}>{segment}</button></span>;
              })}
            </div>
            <div className="kb-current-head">
              <h3 data-kb-dir-path={currentPath || undefined}>{currentPath || libraryName}</h3>
              {statusState === 'loading' && <span role="status">{t('rendererNext.kb.statusLoading', '正在读取索引状态…')}</span>}
              {statusState === 'ready' && summary && <span data-kb-summary>{t('rendererNext.kb.summary', '索引 {ready}/{total} · 失败 {failed}', { ready: summary.ready, total: summary.total, failed: summary.failed })}</span>}
              {statusState === 'error' && <span className="plugin-install-error" role="alert" data-kb-status="error">{t('rendererNext.kb.statusFailed', '索引状态不可用')} {statusError} <button type="button" className="text-button" data-kb-status-retry onClick={() => void loadStatus()}>{t('rendererNext.retry', '重试')}</button></span>}
              {liveUnavailable && <span role="status">{t('rendererNext.kb.liveFailed', '实时索引状态不可用；可重试刷新。')}</span>}
            </div>
            {directories.length === 0 && files.length === 0 && <div className="empty-thread" data-kb-files-status="empty"><LegacyIcon name="folder" /><h3>{t('rendererNext.kb.dirEmpty', '这个目录没有文件')}</h3></div>}
            <div className="kb-file-list">
              {directories.map(node => (
                <div key={node.path} className="kb-row is-dir">
                  <button type="button" className="kb-row-open" data-kb-dir-path={node.path} onClick={() => navigate(node.path)}>
                    <LegacyIcon name="folder" /><span>{node.name}</span>
                  </button>
                  <span className="kb-row-actions">
                              <button type="button" className="text-button" data-kb-rename={node.path} disabled={importBusy || actionBusy}
                      onClick={() => { setActionError(''); setActionNotice(''); setAction({ kind: 'rename', node, value: node.name }); }}>{t('rendererNext.kb.rename', '重命名')}</button>
                    <button type="button" className="text-button danger-text" data-kb-delete={node.path} disabled={importBusy || actionBusy}
                      onClick={() => { setActionError(''); setActionNotice(''); setAction({ kind: 'delete', node, value: '' }); }}>{t('rendererNext.kb.delete', '删除')}</button>
                  </span>
                </div>
              ))}
              {files.map(node => {
                const state = status.get(node.path);
                const label = statusLabel(statusState === 'error' ? undefined : state, t);
                return (
                  <div key={node.path} className="kb-row is-file">
                    <button type="button" className="kb-row-open" data-kb-file-path={node.path} onClick={() => void openFile(node)}>
                      <LegacyIcon name="file-text" />
                      <span className="kb-file-name">{node.name}</span>
                      <span className={`kb-file-status is-${statusState === 'error' ? 'unknown' : label.tone}`} data-kb-file-status={node.path}>
                        {statusState !== 'ready' ? t('rendererNext.kb.unknownStatus', '索引状态未知') : label.label}
                      </span>
                      {state?.chunks !== undefined && state.status === 'ready' && <span className="kb-file-chunks">{state.chunks}</span>}
                    </button>
                    <span className="kb-row-actions">
                                  <button type="button" className="text-button" data-kb-rename={node.path} disabled={importBusy || actionBusy}
                        onClick={() => { setActionError(''); setActionNotice(''); setAction({ kind: 'rename', node, value: node.name }); }}>{t('rendererNext.kb.rename', '重命名')}</button>
                      <button type="button" className="text-button danger-text" data-kb-delete={node.path} disabled={importBusy || actionBusy}
                        onClick={() => { setActionError(''); setActionNotice(''); setAction({ kind: 'delete', node, value: '' }); }}>{t('rendererNext.kb.delete', '删除')}</button>
                    </span>
                  </div>
                );
              })}
            </div>
            {viewer && (
              <section className="kb-viewer" data-kb-viewer data-kb-viewer-path={viewer.path} aria-live="polite">
                <div className="kb-viewer-head"><h3>{viewer.result.ok ? viewer.result.name : viewer.path.split('/').pop()}</h3>
                  <button type="button" className="text-button" data-kb-viewer-close onClick={() => { viewerRequest.current += 1; setViewer(null); }}>{t('action_approval.close', '关闭')}</button></div>
                {viewer.state === 'loading' && <div className="state-row" role="status"><LegacyIcon name="loader" />{t('rendererNext.kb.opening', '正在读取原文…')}</div>}
                {viewer.state === 'error' && <p className="plugin-install-error" role="alert" data-kb-viewer-status="error">{viewer.error || (viewer.result.ok ? '' : viewer.result.error)}</p>}
                {viewer.state === 'ready' && viewer.result.ok && (viewer.result.content !== undefined ? <pre className="kb-viewer-content" data-kb-viewer-content>{viewer.result.content}</pre> : <p className="section-empty" data-kb-viewer-status="unsupported">{t('rendererNext.kb.unsupportedPreview', '此文件类型尚未接入预览。')}</p>)}
              </section>
            )}
          </section>
        </div>
      )}

      {duplicateBatch && (
        <ContactsDialog
          title={t('rendererNext.kb.duplicatesTitle', '文件已存在')}
          description={t('rendererNext.kb.targetDir', '目标目录：{path}', { path: duplicateBatch.directory || t('rendererNext.kb.personal', '个人库') })}
          initialFocus="[data-kb-duplicate-cancel]"
          onClose={() => { if (!importBusy) setDuplicateBatch(null); }}
          footer={<>
            <button type="button" className="secondary-button" data-kb-duplicate-cancel disabled={importBusy}
              onClick={() => setDuplicateBatch(null)}>{t('contexts.upload_duplicate_keep', '跳过重复文件')}</button>
            <button type="button" className="primary-button" data-kb-duplicate-confirm disabled={importBusy}
              onClick={() => void confirmDuplicates()}>{importBusy ? t('rendererNext.kb.importing', '正在导入…') : t('contexts.upload_duplicate_override', '仍要导入一份')}</button>
          </>}>
          <ul data-kb-duplicate-list>
            {duplicateBatch.rows.map(row => <li key={row.token}><strong>{row.name}</strong> · {row.existingPath}</li>)}
          </ul>
        </ContactsDialog>
      )}
      {action && (
        <ContactsDialog
          alert={action.kind === 'delete'}
          title={action.kind === 'mkdir' ? t('rendererNext.kb.newFolder', '新建文件夹')
            : action.kind === 'rename' ? t('rendererNext.kb.rename', '重命名')
              : t('rendererNext.kb.delete', '删除')}
          description={action.kind === 'delete'
            ? t('rendererNext.kb.deleteConfirm', '确认删除「{name}」？删除后可在回收站恢复。', { name: action.node?.name || '' })
            : t('rendererNext.kb.targetDir', '目标目录：{path}', { path: currentPath || t('rendererNext.kb.personal', '个人库') })}
          onClose={closeAction}
          initialFocus={action.kind === 'delete' ? '[data-kb-action-cancel]' : '[data-kb-action-input]'}
          footer={<>
            <button type="button" className="secondary-button" data-kb-action-cancel disabled={actionBusy} onClick={closeAction}>{t('common.cancel', '取消')}</button>
            <button type="button" className="primary-button" data-kb-action-confirm disabled={actionBusy || (action.kind !== 'delete' && !action.value.trim())}
              onClick={() => void runAction()}>
              {actionBusy ? t('rendererNext.kb.working', '正在处理…') : action.kind === 'delete' ? t('rendererNext.kb.delete', '删除') : action.kind === 'rename' ? t('rendererNext.kb.rename', '重命名') : t('rendererNext.kb.create', '创建')}
            </button>
          </>}>
          <span data-kb-action-dialog={action.kind}>
            {action.kind === 'delete' ? <p>{action.node?.path}</p> : (
              <>
                <label htmlFor="kb-action-name">{t('rendererNext.kb.name', '名称')}</label>
                <input id="kb-action-name" data-kb-action-input value={action.value}
                  onChange={(event) => setAction(current => current ? { ...current, value: event.target.value } : current)} />
              </>
            )}
            {actionError && <p className="plugin-install-error" role="alert" data-kb-action-error>{actionError}</p>}
          </span>
        </ContactsDialog>
      )}
    </section>
  );
}

function KbTreeBranch({ node, current, t, onSelect }: { node: KbNode; current: string; t: T; onSelect: (path: string) => void }) {
  const [open, setOpen] = useState(true);
  const dirs = dirsOf(node.children || []);
  return (
    <div className="kb-tree-branch">
      <div className="kb-tree-row">
        <button type="button" className="kb-tree-toggle" aria-label={open ? t('rendererNext.kb.collapse', '收起') : t('rendererNext.kb.expand', '展开')} onClick={() => setOpen(value => !value)}>
          <LegacyIcon name={open ? 'chevron-down' : 'chevron-right'} />
        </button>
        <button type="button" className={`kb-tree-button${current === node.path ? ' is-active' : ''}`} data-kb-dir-path={node.path} onClick={() => onSelect(node.path)}>
          <LegacyIcon name="folder" />{node.name}
        </button>
      </div>
      {open && dirs.length > 0 && <div className="kb-tree-children">{dirs.map(child => <KbTreeBranch key={child.path} node={child} current={current} t={t} onSelect={onSelect} />)}</div>}
    </div>
  );
}
