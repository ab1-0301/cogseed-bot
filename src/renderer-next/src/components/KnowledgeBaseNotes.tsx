import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import '../../../renderer/vendor/dompurify/purify.min.js';
import '../../../renderer/modules/dashboard.js';
import '../../../renderer/modules/utils.js';
import { archiveNote, createNote, deleteNote, draftNote, readNote, readNotes, revealNoteAttachment, saveNote, type NoteDestination } from '../api/kbNotes';
import { pickAndImportKbFiles, type KbNode } from '../api/kb';
import type { SpaceItem } from '../api/spaces';
import type { useI18n } from '../i18n';
import { ContactsDialog } from './ContactsDialog';
import { SharedButton, SharedField } from './SharedFormControls';
import { SharedEmptyState, SharedSegments } from './SharedPageParts';

type T = ReturnType<typeof useI18n>['t'];
type Destination = { value: string; label: string; target: NoteDestination };
type Dialog =
  | { kind: 'create' | 'delete' | 'archive' | 'link' }
  | { kind: 'discard'; next: KbNode | 'create' };
type Note = { entry: KbNode } & (
  { state: 'loading' } | { state: 'ready'; content: string } | { state: 'error'; error: string }
);

const renderer = window as typeof window & {
  renderMarkdown(markdown: string): string;
  DOMPurify: { sanitize(html: string, options: Record<string, unknown>): DocumentFragment };
};
const imageData = /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/i;
const attachmentPath = /^notes\/attachments\/[^/\\]+$/;
const noteTitle = (name: string) => name.replace(/\.(?:md|txt|markdown)$/i, '');
const errorText = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);

function noteMarkup(content: string): string {
  const html = /<[a-z][\s\S]*>/i.test(content) ? content : renderer.renderMarkdown(content);
  const clean = renderer.DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: [
      'a', 'b', 'blockquote', 'br', 'code', 'div', 'em', 'font', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr',
      'i', 'img', 'li', 'ol', 'p', 'pre', 's', 'span', 'strike', 'strong', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'u', 'ul',
    ],
    ALLOWED_ATTR: ['align', 'alt', 'color', 'colspan', 'data-attach-path', 'href', 'rowspan', 'size', 'src', 'style'],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });
  for (const image of clean.querySelectorAll('img')) {
    if (!imageData.test(image.getAttribute('src') ?? '')) image.remove();
  }
  for (const styled of clean.querySelectorAll<HTMLElement>('[style]')) {
    const { backgroundColor, color, fontSize, textAlign, fontWeight, fontStyle, textDecoration } = styled.style;
    styled.removeAttribute('style');
    Object.assign(styled.style, { backgroundColor, color, fontSize, textAlign, fontWeight, fontStyle, textDecoration });
    if (!styled.style.length) styled.removeAttribute('style');
  }
  for (const attachment of clean.querySelectorAll<HTMLElement>('[data-attach-path]')) {
    const path = attachment.dataset.attachPath;
    if (!path || !attachmentPath.test(path)) {
      attachment.removeAttribute('data-attach-path');
      continue;
    }
    const link = document.createElement('a');
    link.href = '#';
    link.dataset.attachPath = path;
    link.textContent = attachment.textContent?.trim() || path.split('/').at(-1) || '';
    attachment.replaceWith(link);
  }
  const wrapper = document.createElement('div');
  wrapper.append(clean);
  return wrapper.innerHTML || '<p><br></p>';
}

export function KnowledgeBaseNotes({ t, accountGeneration, spaces }: {
  t: T;
  accountGeneration: { current: number };
  spaces: SpaceItem[];
}) {
  const [notes, setNotes] = useState<KbNode[]>([]);
  const [directories, setDirectories] = useState<KbNode[]>([]);
  const [listState, setListState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [listError, setListError] = useState('');
  const [filter, setFilter] = useState<'all' | '30d'>('all');
  const [note, setNote] = useState<Note | null>(null);
  const [dirty, setDirty] = useState(false);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [dialogError, setDialogError] = useState('');
  const [field, setField] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [formatRevision, setFormatRevision] = useState(0);
  const mounted = useRef(false);
  const listRequest = useRef(0);
  const noteRequest = useRef(0);
  const editor = useRef<HTMLDivElement>(null);
  const selection = useRef<Range | null>(null);
  const working = useRef(false);
  const stream = useRef<ReturnType<typeof draftNote> | null>(null);
  const streamRevision = useRef(0);
  const initialEditor = useRef(true);

  const loadList = useCallback(async (background = false) => {
    const request = ++listRequest.current;
    const generation = accountGeneration.current;
    const current = () => mounted.current && generation === accountGeneration.current && listRequest.current === request;
    if (!background) setListState('loading');
    try {
      const result = await readNotes();
      if (!current()) return;
      setNotes(result.notes);
      setDirectories(result.directories);
      setListState('ready');
    } catch (cause) {
      if (!current()) return;
      setListState('error');
      setListError(errorText(cause));
    }
  }, [accountGeneration]);

  useEffect(() => {
    mounted.current = true;
    void loadList();
    return () => {
      mounted.current = false;
      listRequest.current += 1;
      noteRequest.current += 1;
      stream.current?.cancel();
      stream.current = null;
    };
  }, [loadList]);

  const openNote = async (entry: KbNode) => {
    const request = ++noteRequest.current;
    const generation = accountGeneration.current;
    const current = () => mounted.current && generation === accountGeneration.current && noteRequest.current === request;
    setDirty(false);
    setNotice('');
    setError('');
    selection.current = null;
    initialEditor.current = true;
    setNote({ entry, state: 'loading' });
    try {
      const content = await readNote(entry.path);
      if (current()) setNote({ entry, state: 'ready', content });
    } catch (cause) {
      if (current()) setNote({ entry, state: 'error', error: errorText(cause) });
    }
  };

  useLayoutEffect(() => {
    if (note?.state !== 'ready' || !editor.current || !initialEditor.current) return;
    editor.current.innerHTML = noteMarkup(note.content);
    initialEditor.current = false;
    if (editor.current.getClientRects().length) editor.current.focus();
  }, [note]);

  const openDialog = (value: Dialog) => {
    setDialogError('');
    setField('');
    setDialog(value);
  };

  const chooseNote = (next: KbNode | 'create') => {
    if (working.current || generating || (typeof next !== 'string' && next.path === note?.entry.path)) return;
    if (dirty) openDialog({ kind: 'discard', next });
    else if (next === 'create') openDialog({ kind: 'create' });
    else void openNote(next);
  };

  const write = async (action: (current: () => boolean) => Promise<void>, failure: (cause: unknown) => void) => {
    if (working.current || generating) return;
    const generation = accountGeneration.current;
    const current = () => mounted.current && generation === accountGeneration.current;
    working.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    setDialogError('');
    try { await action(current); }
    catch (cause) { if (current()) failure(cause); }
    finally {
      working.current = false;
      if (current()) setBusy(false);
    }
  };

  const save = () => {
    const body = editor.current?.innerHTML;
    if (!note || body === undefined) return;
    void write(async current => {
      await saveNote(note.entry.path, noteMarkup(body));
      if (!current()) return;
      setDirty(false);
      setNotice(t('kb.notes.saved', '已保存'));
      void loadList(true);
    }, cause => setError(t('kb.notes.save_failed', '保存失败：') + errorText(cause)));
  };

  const rememberSelection = () => {
    const range = window.getSelection();
    if (range?.rangeCount && editor.current?.contains(range.getRangeAt(0).commonAncestorContainer)) {
      selection.current = range.getRangeAt(0).cloneRange();
    }
  };

  const format = (command: string, value?: string) => {
    const element = editor.current;
    if (!element) return;
    element.focus();
    const current = window.getSelection();
    if (current && selection.current && element.contains(selection.current.commonAncestorContainer)) {
      current.removeAllRanges();
      current.addRange(selection.current);
    }
    if (document.execCommand(command, false, value)) setDirty(true);
    rememberSelection();
  };

  const startDraft = () => {
    const element = editor.current;
    if (!element || !note || working.current || stream.current) return;
    const account = accountGeneration.current;
    const revision = ++streamRevision.current;
    const current = () => mounted.current && accountGeneration.current === account
      && editor.current === element && revision === streamRevision.current;
    const prompt = t('kb.notes.ai_prompt', '请基于当前知识库的内容，为笔记「{name}」写一段草稿，只输出正文。', { name: noteTitle(note.entry.name) });
    const paragraph = document.createElement('p');
    setError('');
    setNotice('');
    setGenerating(true);
    try {
      const handle = draftNote(prompt, event => {
        if (!current()) return;
        if (event.type === 'delta' && typeof event.text === 'string') {
          if (!paragraph.isConnected) element.append(paragraph);
          paragraph.append(document.createTextNode(event.text));
          setDirty(true);
        }
        if (event.type === 'error') setError(t('kb.notes.generated_failed', '生成失败'));
      });
      stream.current = handle;
      void handle.promise.catch(() => {
        if (current() && stream.current === handle) setError(t('kb.notes.generated_failed', '生成失败'));
      }).finally(() => {
        if (stream.current !== handle) return;
        stream.current = null;
        if (current()) setGenerating(false);
      });
    } catch {
      setError(t('kb.notes.qa_unavailable', '问答服务不可用'));
      setGenerating(false);
    }
  };

  const insertImage = () => {
    const element = editor.current;
    const account = accountGeneration.current;
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.accept = 'image/png,image/jpeg,image/gif,image/webp';
    picker.addEventListener('change', () => {
      const file = picker.files?.[0];
      if (!file) return;
      const current = () => mounted.current && editor.current === element && accountGeneration.current === account;
      if (file.size > 2 * 1024 * 1024) {
        if (current()) setError(t('kb.notes.image_too_large', '图片不能超过 2MB。'));
        return;
      }
      const reader = new FileReader();
      reader.addEventListener('load', () => {
        const source = String(reader.result ?? '');
        if (!current() || !imageData.test(source)) return;
        const image = document.createElement('img');
        image.src = source;
        image.alt = file.name;
        format('insertHTML', image.outerHTML);
      });
      reader.addEventListener('error', () => {
        if (current()) setError(t('kb.notes.attach_upload_failed', '上传失败：') + (reader.error?.message ?? ''));
      });
      reader.readAsDataURL(file);
    });
    picker.click();
  };

  const selectFormat = (command: string, value: string) => {
    if (value) format(command, value);
    setFormatRevision(revision => revision + 1);
  };

  const addAttachments = () => {
    rememberSelection();
    void write(async current => {
      const result = await pickAndImportKbFiles('notes/attachments');
      if (!current()) return;
      const wrapper = document.createElement('div');
      for (const item of result.files ?? []) {
        if (!item.ok || !item.target || !attachmentPath.test(item.target)) continue;
        const link = document.createElement('a');
        link.href = '#';
        link.dataset.attachPath = item.target;
        link.textContent = item.name ?? item.target.split('/').at(-1) ?? '';
        const paragraph = document.createElement('p');
        paragraph.append(link);
        wrapper.append(paragraph);
      }
      if (wrapper.childElementCount && editor.current) {
        editor.current.append(...wrapper.children);
        setDirty(true);
        setNotice(t('kb.notes.attach_uploaded', '附件已上传'));
      }
      const failed = (result.files ?? []).filter(item => !item.ok);
      if (failed.length) setError(t('kb.notes.attach_upload_failed', '上传失败：') + failed.map(item => item.error || item.reason || item.name).filter(Boolean).join(' · '));
    }, cause => setError(t('kb.notes.attach_upload_failed', '上传失败：') + errorText(cause)));
  };

  const destinations: Destination[] = [
    ...directories.map(item => ({ value: `personal:${item.path}`, label: item.name, target: { scope: 'global' as const, dir: item.path } })),
    ...spaces.map(item => ({ value: `space:${item.space_id}`, label: item.name, target: { scope: 'space' as const, spaceId: item.space_id } })),
  ];
  const selectedDestination = destinations.find(item => item.value === field);
  const confirm = () => {
    if (!dialog) return;
    if (dialog.kind === 'discard') {
      const next = dialog.next;
      if (next === 'create') openDialog({ kind: 'create' });
      else { setDialog(null); void openNote(next); }
    } else if (dialog.kind === 'create') {
      const title = field.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\.+$/, '').trim();
      if (!title || title.startsWith('.')) {
        setDialogError(t('rendererNext.kb.nameRequired', '请输入名称。'));
        return;
      }
      const name = `${title}.md`;
      const path = `notes/${name}`;
      void write(async current => {
        await createNote(path, `# ${title}\n`);
        if (!current()) return;
        setDialog(null);
        setFilter('all');
        void loadList(true);
        await openNote({ name, path, type: 'file' });
      }, cause => setDialogError((cause as { code?: string })?.code === 'target_exists'
        ? t('kb.workbench.rename_err_exists', '同名条目已存在，请使用其他标题。')
        : t('kb.notes.new_failed', '新建失败：') + errorText(cause)));
    } else if (dialog.kind === 'link') {
      try {
        const url = new URL(linkUrl.trim());
        if (!['http:', 'https:'].includes(url.protocol)) return;
        const link = document.createElement('a');
        link.href = url.href;
        link.textContent = field.trim() || url.href;
        setDialog(null);
        requestAnimationFrame(() => format('insertHTML', link.outerHTML));
      } catch {
        setDialogError(t('kb.notes.link_url_placeholder', '请输入或粘贴链接'));
      }
    } else if (note) {
      const path = note.entry.path;
      const body = editor.current?.innerHTML;
      if (dialog.kind === 'archive' && (!selectedDestination || body === undefined)) return;
      void write(async current => {
        if (dialog.kind === 'delete') await deleteNote(path);
        else if (selectedDestination && body !== undefined) {
          if (dirty) await saveNote(path, noteMarkup(body));
          if (!current()) return;
          setDirty(false);
          await archiveNote(path, selectedDestination.target);
        }
        if (!current()) return;
        setNote(null);
        setDirty(false);
        setDialog(null);
        setNotice(dialog.kind === 'delete' ? t('kb.notes.deleted', '已删除')
          : selectedDestination?.target.scope === 'space' ? t('kb.notes.added_shared', '已添加到共享知识库（原笔记已归档）')
            : t('kb.notes.added_personal', '已添加到个人知识库「{id}」（原笔记已归档）', { id: selectedDestination?.label ?? '' }));
        void loadList(true);
      }, cause => setDialogError(errorText(cause) === 'target_exists'
        ? t('contexts.transfer.error_target_exists', '目标已存在同名条目')
        : (dialog.kind === 'delete' ? t('kb.notes.delete_failed', '删除失败：') : t('kb.notes.add_failed', '添加失败：')) + errorText(cause)));
    }
  };

  const activeName = noteTitle(note?.entry.name ?? '');
  const visible = filter === 'all' ? notes : notes.filter(item => (item.mtime ?? 0) * 1_000 >= Date.now() - 30 * 86_400_000);
  const disabled = busy || generating;
  const enabled = note?.state === 'ready' && !disabled;
  const archiveLabel = t('kb.notes.to_lib_label', '添加到知识库');
  const dialogTitle = dialog?.kind === 'create' ? t('kb.notes.create', '新建笔记')
    : dialog?.kind === 'delete' ? t('kb.notes.more_del', '删除笔记')
      : dialog?.kind === 'archive' ? t('kb.notes.pick_library_title', '选择要添加的知识库')
        : dialog?.kind === 'link' ? t('kb.notes.link_title', '插入链接')
          : t('chat.md_drawer.close_confirm', '放弃未保存的修改？');
  const formatEntries = [
    ['undo', t('kb.notes.undo', '撤回')], ['redo', t('kb.notes.redo', '重做')],
    ['bold', t('kb.notes.bold', '加粗')], ['italic', t('kb.notes.italic', '斜体')],
    ['underline', t('kb.notes.underline', '下划线')], ['strikeThrough', t('kb.notes.strike', '删除线')],
    ['insertUnorderedList', t('kb.notes.list', '列表')], ['removeFormat', t('kb.notes.more_clear', '清除格式')],
  ];

  return <section className="kb-notes" data-kb-notes>
    <div className="kb-notes-toolbar">
      <SharedButton role="primary" icon="plus" label={t('kb.notes.create', '新建笔记')} attrs={{ 'data-kb-note-create': true }}
        disabled={disabled} onClick={() => chooseNote('create')} />
      <SharedSegments label={t('kb.notes.title', '笔记')} value={filter} onChange={setFilter}
        items={[
          { value: 'all', label: t('kb.notes.filter_all', '全部') },
          { value: '30d', label: t('kb.notes.filter_30d', '过去30天') },
        ]} />
      {note?.state === 'ready' && <>
        <SharedButton role="secondary" label={t('kb.notes.save', '保存')} attrs={{ 'data-kb-note-save': true }}
          disabled={!enabled || !dirty} onClick={save} />
        <SharedButton role="secondary" icon="book-open" label={archiveLabel} attrs={{ 'data-kb-note-archive': true }}
          disabled={!enabled} onClick={() => openDialog({ kind: 'archive' })} />
        <SharedButton role="secondary" icon="sparkles" label={t('kb.notes.ai_label', 'AI帮写')} attrs={{ 'data-kb-note-ai': true }}
          disabled={!enabled} onClick={startDraft} />
        <SharedButton role="ghost" label={t('kb.notes.more_del', '删除笔记')} attrs={{ 'data-kb-note-delete': true }}
          disabled={!enabled} onClick={() => openDialog({ kind: 'delete' })} />
      </>}
    </div>
    {notice && <p role="status" className="kb-action-notice">{notice}</p>}
    {error && <p role="alert" className="plugin-install-error">{error}</p>}
    {busy && <p role="status" className="state-row">{t('rendererNext.kb.working', '处理中…')}</p>}
    {generating && <p role="status" className="state-row">{t('chat.stream.current_generating', '正在生成…')}
      <SharedButton role="ghost" label={t('common.cancel', '取消')} onClick={() => {
        streamRevision.current += 1;
        stream.current?.cancel();
        stream.current = null;
        setGenerating(false);
      }} />
    </p>}

    <div className="kb-notes-grid">
      <section aria-label={t('kb.notes.title', '笔记')}>
        {listState === 'loading' && <p role="status" className="state-row">{t('common.loading', '加载中…')}</p>}
        {listState === 'error' && <div role="alert" className="state-card plugin-error">
          <p>{listError}</p>
          <SharedButton role="ghost" label={t('rendererNext.retry', '重试')} onClick={() => void loadList()} />
        </div>}
        {listState === 'ready' && !visible.length && <SharedEmptyState title={filter === '30d'
          ? t('kb.notes.empty_30d', '过去 30 天没有笔记') : t('kb.notes.empty', '暂无笔记，点击 ＋ 新建')} />}
        {!!visible.length && <ul className="kb-notes-list">
          {visible.map(item => <li key={item.path}>
            <SharedButton role="ghost" label={noteTitle(item.name)} attrs={{
              'data-kb-note': item.path, 'aria-current': item.path === note?.entry.path ? 'true' : undefined,
              title: item.mtime ? new Date(item.mtime * 1_000).toLocaleString() : undefined,
            }} disabled={disabled} onClick={() => chooseNote(item)} />
          </li>)}
        </ul>}
      </section>

      <section>
        {!note && <SharedEmptyState icon="file-text" title={t('kb.notes.placeholder', '选择左侧笔记，或点击 ＋ 新建。')} />}
        {note?.state === 'loading' && <p role="status" className="state-row">{t('common.loading', '加载中…')}</p>}
        {note?.state === 'error' && <div role="alert" className="state-card plugin-error">
          <p>{t('kb.notes.open_failed', '打开失败：')}{note.error}</p>
          <SharedButton role="ghost" label={t('rendererNext.retry', '重试')} onClick={() => void openNote(note.entry)} />
        </div>}
        {note?.state === 'ready' && <>
          <h2 className="kb-notes-heading" id="kb-note-heading">{activeName}</h2>
          {dirty && <p className="section-empty">{t('kb.workbench.mm_unsaved', '未保存')}</p>}
          <div className="kb-notes-format" onPointerDown={rememberSelection}>
            {formatEntries.map(([command, label]) => <SharedButton key={command} role="ghost" label={label}
              disabled={!enabled} onClick={() => format(command)} />)}
            <SharedField id="kb-note-style" kind="select" value="" disabled={!enabled}
              ariaLabel={t('kb.notes.style', '样式')} onChange={value => selectFormat('formatBlock', value)}
              key={`style-${formatRevision}`} options={[
                { value: '', label: t('kb.notes.style', '样式') },
                { value: 'h1', label: t('kb.notes.style_h1', '标题') },
                { value: 'h2', label: t('kb.notes.style_h2', '标题 1') },
                { value: 'h3', label: t('kb.notes.style_h3', '标题 2') },
                { value: 'p', label: t('kb.notes.style_p', '正文') },
              ]} />
            <SharedField id="kb-note-align" kind="select" value="" disabled={!enabled}
              ariaLabel={t('kb.notes.align', '对齐')} key={`align-${formatRevision}`}
              onChange={value => {
                if (value) format(value);
                setFormatRevision(revision => revision + 1);
              }}
              options={[
                { value: '', label: t('kb.notes.align', '对齐') },
                { value: 'justifyLeft', label: t('kb.notes.align_left', '左对齐') },
                { value: 'justifyCenter', label: t('kb.notes.align_center', '居中') },
                { value: 'justifyRight', label: t('kb.notes.align_right', '右对齐') },
                { value: 'justifyFull', label: t('kb.notes.align_justify', '两端对齐') },
              ]} />
            <SharedButton role="ghost" icon="link" label={t('kb.notes.insert_link', '链接')} disabled={!enabled}
              onClick={() => {
                openDialog({ kind: 'link' });
                setField(selection.current?.toString() ?? '');
                setLinkUrl('https://');
              }} />
            <SharedButton role="ghost" label={t('kb.notes.insert_hr', '分割线')} disabled={!enabled} onClick={() => format('insertHorizontalRule')} />
            <SharedButton role="ghost" label={t('kb.notes.insert_quote', '引用')} disabled={!enabled} onClick={() => format('formatBlock', 'blockquote')} />
            <SharedField id="kb-note-table-size" kind="select" value="" disabled={!enabled}
              ariaLabel={t('kb.notes.insert_table_title', '插入表格')} key={`table-${formatRevision}`}
              onChange={value => {
                const size = Number(value);
                if (!size) return;
                const row = '<tr>' + '<td><br></td>'.repeat(size) + '</tr>';
                selectFormat('insertHTML', `<table><tbody>${row.repeat(size)}</tbody></table><p><br></p>`);
              }}
              options={[{ value: '', label: t('kb.notes.insert_table_title', '插入表格') },
                ...[2, 3, 4, 5].map(size => ({ value: String(size), label: `${size} × ${size}` }))]} />
            <SharedButton role="ghost" icon="image" label={t('kb.notes.insert_image', '图片')} disabled={!enabled} onClick={insertImage} />
            <SharedButton role="ghost" icon="paperclip" label={t('kb.notes.insert_attach_file', '上传附件')} disabled={!enabled} onClick={addAttachments} />
          </div>
          <div className="kb-notes-editor markdown-body" ref={editor} role="textbox" aria-multiline="true" aria-labelledby="kb-note-heading"
            data-kb-note-editor contentEditable={enabled} suppressContentEditableWarning tabIndex={0}
            onInput={() => { setDirty(true); rememberSelection(); }} onKeyUp={rememberSelection} onMouseUp={rememberSelection}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
                event.preventDefault();
                if (enabled && dirty) save();
              }
            }}
            onPaste={event => {
              event.preventDefault();
              rememberSelection();
              format('insertText', event.clipboardData.getData('text/plain'));
            }}
            onDrop={event => event.preventDefault()}
            onClick={event => {
              const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a') : null;
              if (!link) return;
              event.preventDefault();
              const path = link.dataset.attachPath;
              if (!path || !attachmentPath.test(path)) return;
              void revealNoteAttachment(path).then(() => setNotice(t('kb.notes.attach_revealed', '已在文件管理器中定位附件')))
                .catch(cause => setError(errorText(cause)));
            }} />
        </>}
      </section>
    </div>

    {dialog && <ContactsDialog key={dialog.kind} title={dialogTitle} alert={dialog.kind === 'delete' || dialog.kind === 'discard'}
      description={dialog.kind === 'delete' ? t('kb.notes.delete_confirm', '删除笔记「{name}」？', { name: activeName }) : undefined}
      initialFocus={dialog.kind === 'create' || dialog.kind === 'link' ? '#kb-note-title'
        : dialog.kind === 'archive' && destinations.length ? '#kb-note-destination' : '[data-kb-note-cancel]'}
      onClose={() => { if (!busy) setDialog(null); }}
      footer={<>
        <SharedButton role="secondary" label={t('common.cancel', '取消')} attrs={{ 'data-kb-note-cancel': true }}
          disabled={busy} onClick={() => setDialog(null)} />
        <SharedButton role="primary" label={dialog.kind === 'archive' ? archiveLabel : t('common.confirm', '确定')}
          attrs={{ 'data-kb-note-confirm': true }} disabled={busy || (dialog.kind === 'archive' && !selectedDestination)} onClick={confirm} />
      </>}>
      {(dialog.kind === 'create' || dialog.kind === 'link') && <SharedField id="kb-note-title"
        ariaLabel={dialog.kind === 'create' ? t('kb.notes.new_prompt', '笔记标题') : t('kb.notes.link_text', '文本')}
        placeholder={dialog.kind === 'create' ? t('kb.notes.new_prompt', '笔记标题') : t('kb.notes.link_text_placeholder', '请输入文本')}
        attrs={{ 'data-kb-note-title': true, maxlength: 120 }} value={field} disabled={busy} onChange={setField}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) confirm();
        }} />}
      {dialog.kind === 'link' && <SharedField id="kb-note-link" ariaLabel={t('kb.notes.link_url', '链接')}
        value={linkUrl} onChange={setLinkUrl} />}
      {dialog.kind === 'archive' && (destinations.length ? <SharedField id="kb-note-destination" kind="select"
        ariaLabel={t('contexts.transfer.destination_library', '目标知识库')} attrs={{ 'data-kb-note-destination': true }}
        options={[{ value: '', label: t('kb.notes.pick_library_title', '选择要添加的知识库') }, ...destinations]}
        disabled={busy} value={field} onChange={setField} /> : <p>{t('kb.notes.no_library', '暂无可添加的知识库')}</p>)}
      {dialogError && <p role="alert" className="plugin-install-error">{dialogError}</p>}
    </ContactsDialog>}
  </section>;
}
