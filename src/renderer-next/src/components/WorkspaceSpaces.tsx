import { useCallback, useEffect, useRef, useState } from 'react';
import { getSpace, listSpaceConversations, listSpaces, type SpaceConversation, type SpaceItem, type SpaceOrigin } from '../api/spaces';
import type { useI18n } from '../i18n';
import { LegacyIcon } from './LegacyIcon';
import { WorkspaceAction } from './WorkspaceConfiguration';
import { WorkspaceSetupDialog } from './WorkspaceSetupDialog';

type T = ReturnType<typeof useI18n>['t'];
type LoadState = 'loading' | 'ready' | 'error';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function spaceName(space: SpaceItem, t: T): string {
  return space.name || t('rendererNext.spaces.unnamed', '未命名空间');
}

function displayDate(value: string | undefined, lang: string): string {
  if (!value) return '';
  const at = Date.parse(value);
  if (!Number.isFinite(at)) return value;
  return new Date(at).toLocaleString(lang);
}

export function WorkspaceSpaces({ t, lang, accountGeneration, onChanged }: {
  t: T;
  lang: string;
  accountGeneration: { current: number };
  onChanged: () => void;
}) {
  const [spaces, setSpaces] = useState<SpaceItem[]>([]);
  const [state, setState] = useState<LoadState>('loading');
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ space: SpaceItem; origin?: SpaceOrigin } | null>(null);
  const [conversations, setConversations] = useState<SpaceConversation[]>([]);
  const [detailState, setDetailState] = useState<LoadState>('loading');
  const [detailError, setDetailError] = useState('');
  const [conversationsState, setConversationsState] = useState<LoadState>('loading');
  const [setup, setSetup] = useState<{ fromTemplate: boolean; initial?: SpaceItem }>();
  const listRequest = useRef(0);
  const detailRequest = useRef(0);
  const mounted = useRef(true);
  const list = useRef<HTMLElement>(null);
  const detailPanel = useRef<HTMLElement>(null);

  const loadList = useCallback(async () => {
    const request = ++listRequest.current;
    const account = accountGeneration.current;
    setState('loading');
    setError('');
    try {
      const next = await listSpaces();
      if (request !== listRequest.current || !mounted.current || account !== accountGeneration.current) return;
      setSpaces(next);
      setState('ready');
      setSelectedId((current) => current && next.some((space) => space.space_id === current) ? current : null);
    } catch (cause) {
      if (request !== listRequest.current || !mounted.current || account !== accountGeneration.current) return;
      setSpaces([]);
      setError(errorText(cause));
      setState('error');
    }
  }, [accountGeneration]);

  useEffect(() => {
    mounted.current = true;
    void loadList();
    return () => { mounted.current = false; listRequest.current += 1; detailRequest.current += 1; };
  }, [loadList]);

  const selectSpace = useCallback(async (spaceId: string) => {
    const request = ++detailRequest.current;
    const account = accountGeneration.current;
    setSelectedId(spaceId);
    setDetail(null);
    setConversations([]);
    setDetailState('loading');
    setConversationsState('loading');
    setDetailError('');
    if (matchMedia('(max-width: 800px)').matches) requestAnimationFrame(() => detailPanel.current?.focus());
    try {
      const [resource, conversationResult] = await Promise.all([
        getSpace(spaceId),
        listSpaceConversations(spaceId),
      ]);
      if (request !== detailRequest.current || !mounted.current || account !== accountGeneration.current) return;
      if (resource.space.space_id !== spaceId) throw new Error(t('rendererNext.spaces.detailFailed', '读取空间详情失败'));
      setDetail(resource);
      setDetailState('ready');
      setConversations(conversationResult.conversations);
      setConversationsState('ready');
    } catch (cause) {
      if (request !== detailRequest.current || !mounted.current || account !== accountGeneration.current) return;
      setDetail(null);
      setConversations([]);
      setDetailError(errorText(cause));
      setDetailState('error');
      setConversationsState('error');
    }
  }, [accountGeneration, t]);

  function returnToList() {
    const id = selectedId;
    detailRequest.current += 1;
    setSelectedId(null);
    if (id) requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-space-id="${CSS.escape(id)}"]`)?.focus());
  }

  const selected = selectedId ? spaces.find((space) => space.space_id === selectedId) : null;
  const projectLinked = Boolean(detail?.space.project_dir);
  const sourceLabel = detail?.origin?.template_name
    ? `${detail.origin.template_name}${detail.origin.version ? ` · ${detail.origin.version}` : ''}`
    : t('rendererNext.spaces.noOrigin', '无模板来源');

  return (
    <section className="workspace-spaces" data-spaces aria-labelledby="workspace-spaces-title">
      <header className="plugin-header">
        <div>
          <p className="eyebrow">{t('sidebar.workspace', '空间中心')}</p>
          <h2 id="workspace-spaces-title">{t('rendererNext.spaces.title', '我的空间')}</h2>
        </div>
        <div className="workspace-spaces-actions">
          <WorkspaceAction label={t('ws.from_template')} marker="from-template" onClick={() => setSetup({ fromTemplate: true })} />
          <WorkspaceAction label={t('ws.create_space')} role="primary" marker="new-space" onClick={() => setSetup({ fromTemplate: false })} />
          <button type="button" className="icon-button" data-spaces-refresh aria-label={t('rendererNext.refresh', '刷新')}
            title={t('rendererNext.refresh', '刷新')} onClick={() => void loadList()} disabled={state === 'loading'}>
            <LegacyIcon name="refresh" />
          </button>
        </div>
      </header>

      {state === 'loading' && <div className="state-row" role="status" data-spaces-status="loading"><LegacyIcon name="loader" />{t('rendererNext.spaces.loading', '正在读取空间…')}</div>}
      {state === 'error' && (
        <div className="state-card plugin-error" role="alert" data-spaces-status="error">
          <LegacyIcon name="x-circle" />
          <div><strong>{t('rendererNext.spaces.failed', '读取空间失败')}</strong><p>{error}</p></div>
          <button type="button" className="text-button" data-spaces-retry onClick={() => void loadList()}>{t('rendererNext.retry', '重试')}</button>
        </div>
      )}
      {state === 'ready' && !spaces.length && (
        <div className="empty-thread" data-spaces-status="empty">
          <LegacyIcon name="folder" />
          <h3>{t('rendererNext.spaces.empty', '还没有空间')}</h3>
        </div>
      )}
      {state === 'ready' && spaces.length > 0 && (
        <div className="workspace-spaces-layout" data-space-selected={Boolean(selectedId)}>
          <nav ref={list} className="workspace-space-list" aria-label={t('rendererNext.spaces.list', '空间列表')}>
            {spaces.map((space) => (
              <button key={space.space_id} type="button" className={`workspace-space-card${selectedId === space.space_id ? ' is-selected' : ''}`}
                data-space-id={space.space_id} aria-current={selectedId === space.space_id ? 'true' : undefined}
                onClick={() => void selectSpace(space.space_id)}>
                <span className="workspace-space-icon"><LegacyIcon name="folder" /></span>
                <span className="workspace-space-copy">
                  <strong>{spaceName(space, t)}</strong>
                  <span>{space.description || space.sustained_outcome || t('rendererNext.spaces.noDescription', '无摘要')}</span>
                  <span className="workspace-space-meta">
                    {typeof space.agent_count === 'number' && <span>{t('rendererNext.spaces.agents', '{count} 个智能体', { count: space.agent_count })}</span>}
                    {space.updated_at && <span>{displayDate(space.updated_at, lang)}</span>}
                  </span>
                </span>
              </button>
            ))}
          </nav>

          <section ref={detailPanel} tabIndex={-1} className="plugin-detail workspace-space-detail" data-space-detail
            aria-label={t('rendererNext.spaces.detail', '空间详情')}>
            {selectedId && <button type="button" className="text-button workspace-space-back" data-space-back onClick={returnToList}>
              <LegacyIcon name="chevron-left" />{t('rendererNext.nav.backToSpaces', '返回空间列表')}
            </button>}
            {!selectedId && <p className="section-empty">{t('rendererNext.spaces.select', '选择一个空间查看真实详情。')}</p>}
            {selectedId && detailState === 'loading' && <div className="state-row" role="status"><LegacyIcon name="loader" />{t('rendererNext.spaces.detailLoading', '正在读取空间详情…')}</div>}
            {selectedId && detailState === 'error' && (
              <div className="state-card plugin-error" role="alert" data-space-status="error">
                <LegacyIcon name="x-circle" />
                <div><strong>{t('rendererNext.spaces.detailFailed', '读取空间详情失败')}</strong><p>{detailError}</p></div>
                <button type="button" className="text-button" data-space-retry onClick={() => void selectSpace(selectedId)}>{t('rendererNext.retry', '重试')}</button>
              </div>
            )}
            {selectedId && detailState === 'ready' && detail && (
              <>
                <div className="plugin-detail-head">
                  <h3>{spaceName(detail.space, t)}</h3>
                  <span className="plugin-status">{detail.space.space_type
                    ? t(`ws.space_type.${detail.space.space_type}`, detail.space.space_type) : t('rendererNext.spaces.space', '空间')}</span>
                  <WorkspaceAction label={t('rendererNext.workspaceSetup.edit')} marker="edit-space"
                    onClick={() => setSetup({ fromTemplate: false, initial: detail.space })} />
                </div>
                <p className="section-empty">{detail.space.description || detail.space.sustained_outcome || t('rendererNext.spaces.noDescription', '无摘要')}</p>
                <dl className="plugin-facts">
                  <dt>{t('rendererNext.spaces.origin', '来源')}</dt><dd data-space-origin>{sourceLabel}</dd>
                  {detail.space.primary_template_id && <><dt>{t('rendererNext.workspaceSetup.role')}</dt>
                    <dd>{t(`ws.role_template.${detail.space.primary_template_id}.name`, detail.space.primary_template_id)}</dd></>}
                  {typeof (selected?.agent_count ?? selected?.extra_agents?.length) === 'number' &&
                    <><dt>{t('rendererNext.assistants')}</dt><dd>{selected?.agent_count ?? selected?.extra_agents?.length}</dd></>}
                  {typeof (selected?.skill_count ?? selected?.extra_skills?.length) === 'number' &&
                    <><dt>{t('connections.tab.skills')}</dt><dd>{selected?.skill_count ?? selected?.extra_skills?.length}</dd></>}
                  <dt>{t('rendererNext.spaces.project', '项目关联')}</dt><dd>{projectLinked ? t('rendererNext.spaces.projectLinked', '已绑定本地项目目录（路径不显示）') : t('rendererNext.spaces.projectLocal', '使用空间内部工作区')}</dd>
                  {detail.space.instructions && <><dt>{t('rendererNext.spaces.instructions', '说明摘要')}</dt><dd className="workspace-space-summary">{detail.space.instructions.slice(0, 300)}</dd></>}
                  <dt>{t('rendererNext.spaces.updated', '更新')}</dt><dd>{displayDate(detail.space.updated_at, lang)}</dd>
                </dl>
                <div className="workspace-space-conversations">
                  <div className="run-center-column-head">
                    <span>{t('rendererNext.spaces.conversations', '空间内会话')}</span>
                    <span className="count">{conversations.length}</span>
                  </div>
                  {conversationsState === 'loading' && <div className="state-row" role="status">{t('rendererNext.spaces.conversationsLoading', '正在读取会话…')}</div>}
                  {conversationsState === 'error' && <p className="plugin-install-error" role="alert">{t('rendererNext.spaces.conversationsFailed', '读取空间会话失败')}</p>}
                  {conversationsState === 'ready' && !conversations.length && <p className="section-empty">{t('rendererNext.spaces.conversationsEmpty', '该空间还没有会话。')}</p>}
                  {conversationsState === 'ready' && conversations.map((conversation) => (
                    <div className="workspace-conversation-row" key={conversation.conversation_id} data-space-conversation-id={conversation.conversation_id}>
                      <span>{conversation.title || t('rendererNext.spaces.untitledConversation', '未命名会话')}</span>
                      <span className="workspace-space-meta">
                        {conversation.processing && <span>{t('rendererNext.spaces.processing', '进行中')}</span>}
                        <span>{displayDate(conversation.updated_at || conversation.last_active_at || conversation.created_at, lang)}</span>
                      </span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </section>
        </div>
      )}
      {setup && <WorkspaceSetupDialog initial={setup.initial} fromTemplate={setup.fromTemplate}
        t={t} accountGeneration={accountGeneration} onClose={() => setSetup(undefined)} onSaved={space => {
          setSetup(undefined);
          setSpaces(current => current.some(row => row.space_id === space.space_id)
            ? current.map(row => row.space_id === space.space_id ? { ...row, ...space } : row) : [...current, space]);
          setState('ready');
          void selectSpace(space.space_id);
          onChanged();
        }} />}
    </section>
  );
}
