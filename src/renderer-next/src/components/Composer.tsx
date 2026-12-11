import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { readBotWorkspaceSkills } from '../api/botWorkspaces';
import type { Bot } from '../api/directory';
import type { SpaceItem } from '../api/spaces';
import type { AgentSummary } from '../api/agents';
import type { PersonalBotCollaborationAvailabilityResult } from '../../../shared/personal-bot-directory-contract';
import {
  createComposerDraft, pinComposerSubmission, pickComposerDraft, readComposerStatus,
  sendComposerStream, type ComposerIntent, type DraftEntry,
} from '../api/composer';
import type { useI18n } from '../i18n';
import { LegacyIcon } from './LegacyIcon';
import { SharedField } from './SharedFormControls';
import { BotModelPicker, useBotVoice, type BotExecutionConfig } from './BotComposerTools';
import { clearComposerShellOutput, rememberComposerShellOutput, useComposerShellOutput } from './useComposerShellOutput';
import composerPerch from '../../../resources/icons/cogseed-squirrel-perch.png';

type T = ReturnType<typeof useI18n>['t'];
type State = 'idle' | 'pinning' | 'sending' | 'accepted' | 'unconfirmed' | 'error';

interface PendingSubmission {
  requestId: string;
  cid?: string;
  assistantId: string;
  spaceId: string | null;
  content: string;
}

interface DraftHandle {
  draftCid: string;
  bindingToken: string;
  assistantId: string;
  spaceId: string | null;
}

interface ComposerDraft {
  content: string;
  handle: DraftHandle | null;
  selected: DraftEntry[];
  collaboratorId: string;
  skillId: string;
  models: Record<string, BotExecutionConfig | null>;
}

// Draft content and receipts stay in the account-scoped workbench memory.
const pendingByScope = new Map<string, PendingSubmission>();
const draftsByScope = new Map<string, ComposerDraft>();

function newRequestId(): string {
  return `req-${crypto.randomUUID()}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function clearComposerPending(): void {
  pendingByScope.clear();
  draftsByScope.clear();
  clearComposerShellOutput();
}

export function Composer({ assistant, spaces, spaceId, workspaceSelection, onSpaceChange, onManageCollaborators,
  available, visible, collaborators, agents, t, onAccepted, accountGeneration, branchCid, workspaceRevision }: {
  assistant: Bot;
  spaces: SpaceItem[];
  spaceId: string | null;
  workspaceSelection: string;
  workspaceRevision: number;
  onSpaceChange: (value: string) => void;
  onManageCollaborators?: () => void;
  available: boolean;
  visible: boolean;
  collaborators: PersonalBotCollaborationAvailabilityResult['candidates'];
  agents: ReadonlyMap<string, AgentSummary>;
  t: T;
  onAccepted: (cid?: string) => void;
  accountGeneration: { current: number };
  branchCid?: string;
}) {
  const scopeKey = branchCid ? JSON.stringify([assistant.agent_id, spaceId, branchCid]) : JSON.stringify([assistant.agent_id, spaceId]);
  const savedDraft = draftsByScope.get(scopeKey);
  const [content, setContent] = useState(savedDraft?.content ?? '');
  const [collaboratorId, setCollaboratorId] = useState(savedDraft?.collaboratorId ?? '');
  const [skillId, setSkillId] = useState(savedDraft?.skillId ?? '');
  const [workspaceSkills, setWorkspaceSkills] = useState<{
    revision: number; rows: Awaited<ReturnType<typeof readBotWorkspaceSkills>>;
  }>();
  const [models, setModels] = useState(savedDraft?.models ?? {});
  const [state, setState] = useState<State>('idle');
  const [error, setError] = useState('');
  const [pending, setPending] = useState<PendingSubmission | null>(null);
  const [notice, setNotice] = useState('');
  const [draftHandle, setDraftHandle] = useState<DraftHandle | null>(savedDraft?.handle ?? null);
  const [selected, setSelected] = useState<DraftEntry[]>(savedDraft?.selected ?? []);
  const [attachState, setAttachState] = useState<'idle' | 'picking'>('idle');
  const [attachError, setAttachError] = useState('');
  const toolOutput = useComposerShellOutput(scopeKey, visible, accountGeneration);
  const busy = state === 'pinning' || state === 'sending' || attachState === 'picking';
  const generation = accountGeneration;
  const mountAccount = generation.current;
  const submitLock = useRef(false);
  const activePicker = useRef<symbol | null>(null);
  const composing = useRef(false);
  const acceptedRef = useRef(false);
  const mounted = useRef(true);
  const refreshRef = useRef(onAccepted);
  const draftRef = useRef<DraftHandle | null>(null);
  const selectedRef = useRef<DraftEntry[]>([]);
  const attachmentMenu = useRef<HTMLDetailsElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const recipientMenu = useRef<HTMLDivElement>(null);
  const recipientTrigger = useRef<HTMLButtonElement>(null);
  const recipientMenuId = useId();
  const workspaceSkillId = useId();
  const [mention, setMention] = useState<{ start: number; end: number; query: string } | null>(null);
  const [recipientOpen, setRecipientOpen] = useState(false);
  const selectedCollaborator = collaborators.find(candidate => candidate.agentId === collaboratorId);
  const activeSkills = workspaceSkills?.revision === workspaceRevision ? workspaceSkills.rows : [];
  const selectedSkill = !collaboratorId ? activeSkills.find(skill => skill.id === skillId) : undefined;
  const unavailableSkill = Boolean(!collaboratorId && skillId && !selectedSkill);
  const selectedAgentId = selectedCollaborator?.selectable ? selectedCollaborator.agentId : assistant.agent_id;
  const modelRecipient = agents.get(selectedAgentId) ?? { agent_id: selectedAgentId };
  const locked = busy || Boolean(pending) || !available || assistant.enabled === false;
  const appendDictation = useCallback((text: string) => {
    setContent(current => current ? `${current.trimEnd()} ${text}` : text);
  }, []);
  const voice = useBotVoice({ t, scopeKey: JSON.stringify([mountAccount, scopeKey, selectedAgentId]),
    disabled: locked || !visible, onText: appendDictation });
  useLayoutEffect(() => {
    refreshRef.current = onAccepted;
    draftRef.current = draftHandle;
    selectedRef.current = selected;
    if (mountAccount === generation.current) {
      draftsByScope.set(scopeKey, { content, handle: draftHandle, selected, collaboratorId, skillId, models });
    }
  }, [scopeKey, mountAccount, generation, onAccepted, content, draftHandle, selected, collaboratorId, skillId, models]);

  useLayoutEffect(() => {
    if (!spaceId || !available || !visible || branchCid) return;
    let current = true;
    void readBotWorkspaceSkills(assistant.agent_id, spaceId).then(rows => {
      if (!current || mountAccount !== accountGeneration.current) return;
      setWorkspaceSkills({ revision: workspaceRevision, rows });
    }, () => {
      if (current && mountAccount === accountGeneration.current) setWorkspaceSkills(undefined);
    });
    return () => { current = false; };
  }, [accountGeneration, assistant.agent_id, available, branchCid, mountAccount, spaceId, visible, workspaceRevision]);

  useLayoutEffect(() => {
    mounted.current = true;
    acceptedRef.current = false;
    const saved = pendingByScope.get(scopeKey);
    if (saved) {
      setPending(saved);
      setContent(saved.content);
      setState('unconfirmed');
      setNotice(t('composer.pending_notice', '上次发送尚未确认；可查询回执，不会重复派发。'));
    }
    return () => {
      mounted.current = false;
      activePicker.current = null;
    };
  }, [scopeKey]); // The workbench remounts this editor on a scope change.

  const accept = useCallback((submitted: PendingSubmission) => {
    if (acceptedRef.current) return;
    acceptedRef.current = true;
    pendingByScope.delete(scopeKey);
    const draft = draftsByScope.get(scopeKey);
    if (draft?.content.trim() === submitted.content) {
      draftsByScope.set(scopeKey, { ...draft, content: '', handle: null, selected: [], skillId: '' });
    }
    if (!mounted.current) return;
    setPending(null);
    setContent((current) => current.trim() === submitted.content ? '' : current);
    setDraftHandle(null);
    setSelected([]);
    setSkillId('');
    setState('accepted');
    setError('');
    setNotice(t('composer.accepted', '已接受，时间线和任务正在刷新。'));
    refreshRef.current(submitted.cid);
  }, [scopeKey, t]);

  const queryPending = useCallback(async () => {
    if (!pending || busy || submitLock.current) return;
    const account = generation.current;
    submitLock.current = true;
    setState('sending');
    setError('');
    try {
      const status = await readComposerStatus(pending.requestId);
      if (!mounted.current || account !== generation.current) return;
      if (status?.requestId === pending.requestId
        && (!pending.cid || status.cid === pending.cid) && status.claim?.state === 'accepted') {
        accept({ ...pending, cid: status.cid });
        return;
      }
      setState('unconfirmed');
      setError(t('composer.unconfirmed', '尚未收到接受回执；不会重复派发。'));
    } catch (cause) {
      if (!mounted.current || account !== generation.current) return;
      setState('unconfirmed');
      setError(errorText(cause));
    } finally {
      if (mounted.current && account === generation.current) submitLock.current = false;
    }
  }, [accept, busy, pending, t]);

  const ensureDraft = useCallback(async (): Promise<DraftHandle> => {
    const existing = draftRef.current;
    if (existing?.assistantId === assistant.agent_id && existing.spaceId === spaceId) return existing;
    const created = await createComposerDraft(assistant.agent_id, spaceId);
    return { ...created, assistantId: assistant.agent_id, spaceId };
  }, [assistant.agent_id, spaceId]);

  const pickAttachments = useCallback(async (kind: 'file' | 'directory') => {
    if (locked || submitLock.current || activePicker.current) return;
    const account = generation.current;
    const token = Symbol();
    activePicker.current = token;
    const isCurrent = () => mounted.current && account === generation.current
      && activePicker.current === token;
    setAttachState('picking');
    setAttachError('');
    try {
      const handle = await ensureDraft();
      if (!isCurrent()) return;
      setDraftHandle(handle);
      const result = await pickComposerDraft(handle, kind);
      if (!isCurrent()) return;
      setSelected((current) => {
        const byId = new Map(current.map((item) => [item.attachmentId, item]));
        for (const item of result.items) {
          if (typeof item.attachmentId === 'string' && item.attachmentId
            && typeof item.revision === 'string' && /^[a-f0-9]{64}$/.test(item.revision)) {
            byId.set(item.attachmentId, { name: item.name, attachmentId: item.attachmentId, revision: item.revision });
          }
        }
        return [...byId.values()];
      });
      if (result.errors.length) {
        setAttachError(result.errors.map((item) => `${item.name}: ${item.error}`).join(' · '));
      }
    } catch (cause) {
      if (isCurrent()) setAttachError(errorText(cause));
    } finally {
      if (isCurrent()) {
        activePicker.current = null;
        setAttachState('idle');
      }
    }
  }, [locked, ensureDraft, generation]);

  const submit = useCallback(async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (!visible || composing.current || submitLock.current || locked || voice.active || voice.busy || activePicker.current
      || pendingByScope.has(scopeKey) || unavailableSkill || (collaboratorId && !selectedCollaborator?.selectable)) return;
    const text = content.trim();
    if (!text) return;
    const account = generation.current;
    const submitted: PendingSubmission = {
      requestId: newRequestId(),
      assistantId: assistant.agent_id,
      spaceId,
      content: text,
    };
    const draft = draftRef.current;
    const draftAttachments = draft?.assistantId === submitted.assistantId && draft.spaceId === submitted.spaceId && selectedRef.current.length
      ? { draftCid: draft.draftCid, bindingToken: draft.bindingToken, selected: selectedRef.current }
      : undefined;
    submitLock.current = true;
    acceptedRef.current = false;
    rememberComposerShellOutput(scopeKey);
    setState('pinning');
    setError('');
    setNotice('');
    setPending(submitted);
    pendingByScope.set(scopeKey, submitted);
    const intent: ComposerIntent = {
      ...(selectedCollaborator?.selectable ? { collaboratorId: selectedCollaborator.agentId } : {}),
      ...(selectedSkill ? { skill: selectedSkill } : {}),
      executionConfig: models[selectedAgentId] ?? undefined,
    };
    try {
      const receipt = await pinComposerSubmission(submitted.requestId, text, {
        assistantId: submitted.assistantId,
        spaceId: submitted.spaceId,
        branchCid,
      }, draftAttachments, intent);
      if (account !== generation.current) return;
      if (!receipt || receipt.requestId !== submitted.requestId || !receipt.cid || !Array.isArray(receipt.attachments)) {
        throw new Error(String((receipt as { error?: unknown } | null)?.error || t('composer.unconfirmed', '尚未收到接受回执；不会重复派发。')));
      }
      submitted.cid = receipt.cid;
      rememberComposerShellOutput(scopeKey, {
        requestId: submitted.requestId, assistantId: submitted.assistantId, spaceId: submitted.spaceId, cid: receipt.cid,
      });
      pendingByScope.set(scopeKey, submitted);
      if (mounted.current) setPending(submitted);
      if (receipt.claim?.state === 'accepted') {
        accept(submitted);
        return;
      }
      if (mounted.current) setState('sending');
      let acceptedByEvent = false;
      const handle = sendComposerStream(receipt.cid, text, submitted.requestId, receipt.attachments, (event) => {
        if (account === generation.current && event?.type === 'accepted'
          && event.accepted === true
          && String(event.cid || '') === String(receipt.cid)
          && String(event.submit_request_id || '') === submitted.requestId) {
          acceptedByEvent = true;
          accept(submitted);
        }
      }, intent);
      try { await handle.promise; } catch { /* settle through receipt query */ }
      if (account !== generation.current || acceptedRef.current || acceptedByEvent) return;
      const status = await readComposerStatus(submitted.requestId);
      if (account !== generation.current) return;
      if (status?.requestId === submitted.requestId && status.cid === submitted.cid && status.claim?.state === 'accepted') {
        accept(submitted);
        return;
      }
      if (mounted.current) {
        setState('unconfirmed');
        setError(t('composer.unconfirmed', '尚未收到接受回执；不会重复派发。'));
      }
    } catch (cause) {
      if (account !== generation.current) return;
      if (!submitted.cid) pendingByScope.delete(scopeKey);
      if (!mounted.current) return;
      if (submitted.cid) {
        setState('unconfirmed');
      } else {
        setPending(null);
        setState('error');
      }
      setError(errorText(cause));
    } finally {
      submitLock.current = false;
    }
  }, [accept, assistant.agent_id, collaboratorId, content, generation, locked, models, scopeKey, selectedAgentId,
    selectedCollaborator, selectedSkill, spaceId, t, unavailableSkill, visible, voice.active, voice.busy]);

  const missingTarget = spaceId !== null && !spaces.some(space => space.space_id === spaceId);
  const visibleCollaborators = collaborators.filter(candidate => candidate.agentId !== assistant.agent_id
    && !candidate.reasons.includes('outside_space'));
  const matchingCollaborators = mention
    ? visibleCollaborators.filter(candidate => candidate.name.toLocaleLowerCase().includes(mention.query))
    : visibleCollaborators;
  const disabled = locked || voice.active || voice.busy;
  const sendLabel = t('composer.send', '发送');
  const attachLabel = t('rendererNext.workspaces.attach', '添加附件');
  const voiceLabel = voice.active ? t('rendererNext.workspaces.stopVoice', '停止录音') : t('chat.stt.title', '语音输入');
  const workspaceLabel = t('sidebar.workspace', '工作空间');
  const defaultSpaceLabel = t('composer.default_space', '默认空间');
  const workspaceName = spaces.find(space => space.space_id === spaceId)?.name
    ?? (missingTarget ? t('rendererNext.spacesLoading', '正在读取空间列表…') : defaultSpaceLabel);
  const recipientLabel = t('rendererNext.workspaces.recipient', '选择协作助手');
  const recipientName = collaboratorId
    ? selectedCollaborator?.name ?? t('rendererNext.workspaces.recipientUnavailable', '原协作者不可用')
    : assistant.name;

  function closeRecipientMenu() {
    const menu = recipientMenu.current;
    if (menu?.matches(':popover-open')) menu.hidePopover();
    setMention(null);
  }

  function updateMention(field: HTMLTextAreaElement) {
    const end = field.selectionStart;
    const token = field.value.slice(0, end).match(/(?:^|\s)[@＠]([^\s@＠]*)$/u);
    if (disabled || end !== field.selectionEnd || !token) {
      if (mention) closeRecipientMenu();
      return;
    }
    setMention({ start: end - token[1].length - 1, end, query: token[1].toLocaleLowerCase() });
    if (!recipientMenu.current?.matches(':popover-open')) recipientMenu.current?.showPopover();
  }

  function chooseRecipient(id: string) {
    const caret = mention?.start;
    if (mention) setContent(current => current.slice(0, mention.start) + current.slice(mention.end));
    setCollaboratorId(id);
    closeRecipientMenu();
    requestAnimationFrame(() => {
      input.current?.focus();
      if (caret !== undefined) input.current?.setSelectionRange(caret, caret);
    });
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || composing.current) return;
    if (mention && recipientMenu.current?.matches(':popover-open')) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        recipientMenu.current.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
        return;
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        const first = matchingCollaborators.find(candidate => candidate.selectable);
        if (first) chooseRecipient(first.agentId);
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void submit();
    }
  }

  return (
    <form id="react-composer-form" className="composer" hidden={!visible} onSubmit={(event) => void submit(event)}>
      <div className="composer-card">
        <img src={composerPerch} className="composer-perch" alt="" draggable={false} />
        {(attachError || selected.length > 0) && <div className="composer-attachments">
          {attachError && <p className="plugin-install-error" role="alert" data-composer-attachment-error>{attachError}</p>}
          {selected.length > 0 && (
            <ul className="composer-attachment-list">
              {selected.map((item) => (
                <li key={item.attachmentId} data-composer-attachment-id={item.attachmentId}>
                  <span>{item.name}</span>
                  <span className="composer-attachment-state">{t('composer.attachment_selected', '已选择')}</span>
                  <button type="button" className="text-button" data-composer-attachment-remove
                    disabled={disabled} onClick={() => setSelected((current) => current.filter((row) => row.attachmentId !== item.attachmentId))}>
                    {t('composer.remove_attachment', '移除')}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>}
        <label className="sr-only" htmlFor="react-composer-input">{t('composer.placeholder', '输入消息')}</label>
        <textarea id="react-composer-input" ref={input} data-composer-input value={content}
          onChange={event => {
            setContent(event.target.value);
            if (!composing.current) updateMention(event.target);
          }}
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={event => { composing.current = false; updateMention(event.currentTarget); }}
          onKeyDown={onKeyDown}
          placeholder={t('rendererNext.workspaces.inputPlaceholder', '输入消息…')}
          rows={2} disabled={locked} />
        {!collaboratorId && (activeSkills.length > 0 || skillId) && <div className="composer-workspace-skill">
          <label htmlFor={workspaceSkillId}>{t('rendererNext.workspaces.skill')}</label>
          <SharedField kind="select" id={workspaceSkillId} value={skillId} disabled={locked}
            ariaLabel={t('rendererNext.workspaces.skill')} attrs={{ 'data-composer-workspace-skill': true }} onChange={setSkillId}
            options={[
              { value: '', label: t('rendererNext.workspaces.noSkillSelected') },
              ...(unavailableSkill ? [{ value: skillId, label: t('rendererNext.workspaces.skillUnavailable') }] : []),
              ...activeSkills.map(skill => ({ value: skill.id, label: skill.name })),
            ]} />
        </div>}
        <div className="composer-tool-row">
          <div className="composer-tool-group">
            <details ref={attachmentMenu} className="composer-file-menu" onBlur={event => {
              if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
            }} onKeyDown={event => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing && event.currentTarget.open) {
                event.stopPropagation();
                event.currentTarget.open = false;
                event.currentTarget.querySelector('summary')?.focus();
              }
            }}>
              <summary className="composer-tool-button" title={attachLabel} aria-label={attachLabel}
                onClick={event => { if (disabled) event.preventDefault(); }} aria-disabled={disabled}>
                <LegacyIcon name="plus" />
              </summary>
              <div className="composer-popover composer-file-menu-panel">
                <button type="button" className="text-button" data-composer-attach-file disabled={disabled}
                  onClick={() => { if (attachmentMenu.current) attachmentMenu.current.open = false; void pickAttachments('file'); }}>
                  <LegacyIcon name="file-text" />{t('composer.attach_files', '添加文件')}
                </button>
                <button type="button" className="text-button" data-composer-attach-directory disabled={disabled}
                  onClick={() => { if (attachmentMenu.current) attachmentMenu.current.open = false; void pickAttachments('directory'); }}>
                  <LegacyIcon name="folder" />{t('composer.attach_folder', '添加文件夹')}
                </button>
              </div>
            </details>
            <span className="composer-divider" aria-hidden="true" />
            <button ref={recipientTrigger} type="button" className="composer-chip composer-recipient"
              data-composer-recipient disabled={disabled} popoverTarget={recipientMenuId}
              aria-label={recipientLabel + ' · ' + recipientName} title={recipientName} aria-expanded={recipientOpen}
              aria-controls={recipientMenuId} onClick={() => setMention(null)}>
              <span className="composer-mention-mark" aria-hidden="true">@</span>
              <span className="composer-chip-name">{recipientName}</span>
            </button>
            <label className="composer-chip composer-space-chip">
              <LegacyIcon name="layout-grid" />
              <span className="composer-space-name" aria-hidden="true">{workspaceName}</span>
              <LegacyIcon name="chevron-down" />
              <select id="react-composer-target-space" data-composer-target-space value={workspaceSelection}
                aria-label={workspaceLabel} disabled={Boolean(branchCid) || busy || voice.active || voice.busy || Boolean(pending)}
                title={workspaceSelection === 'all'
                  ? t('rendererNext.workspaces.defaultWithAllHistory', '默认空间 · 全部历史') : workspaceName}
                onChange={event => onSpaceChange(event.target.value)}>
                <option value="all">{t('rendererNext.workspaces.defaultWithAllHistory', '默认空间 · 全部历史')}</option>
                <option value="default">{defaultSpaceLabel}</option>
                {missingTarget && <option disabled value={spaceId!}>{t('rendererNext.spacesLoading', '正在读取空间列表…')}</option>}
                {spaces.map(space => <option key={space.space_id} value={space.space_id}>{space.name}</option>)}
              </select>
            </label>
          </div>
          <div className="composer-tool-group">
            <BotModelPicker t={t} recipient={modelRecipient} disabled={disabled}
              value={models[selectedAgentId] ?? null} accountGeneration={accountGeneration}
              onChange={value => setModels(current => ({ ...current, [selectedAgentId]: value }))} />
            <button type="button" className="composer-tool-button" aria-label={voiceLabel} title={voiceLabel}
              aria-pressed={voice.active} data-composer-voice disabled={locked} onClick={voice.toggle}>
              <LegacyIcon name={voice.active ? 'stop' : 'mic'} />
            </button>
            <button type="submit" className="composer-tool-button composer-send" aria-label={sendLabel} title={sendLabel}
              data-composer-send disabled={disabled || !content.trim() || unavailableSkill || Boolean(collaboratorId && !selectedCollaborator?.selectable)}>
              <LegacyIcon name="send" />
            </button>
          </div>
        </div>
        <div ref={recipientMenu} id={recipientMenuId} className="composer-popover composer-recipient-menu"
          popover="auto" role="group" aria-label={recipientLabel} data-composer-recipient-menu
          onToggle={event => {
            const open = event.currentTarget.matches(':popover-open');
            setRecipientOpen(open);
            if (!open) setMention(null);
          }}
          onKeyDown={event => {
            if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              (mention ? input.current : recipientTrigger.current)?.focus();
              closeRecipientMenu();
            }
          }}>
          <div className="composer-recipient-list">
            {!mention && <button type="button" className="text-button" disabled={disabled}
              aria-pressed={!collaboratorId} onClick={() => chooseRecipient('')}>
              <span>{assistant.name}</span>{!collaboratorId && <LegacyIcon name="check" />}
            </button>}
            {matchingCollaborators.map(candidate => <button key={candidate.agentId} type="button" className="text-button"
              data-composer-recipient-option={candidate.agentId} aria-pressed={collaboratorId === candidate.agentId}
              disabled={disabled || !candidate.selectable} onClick={() => chooseRecipient(candidate.agentId)}>
              <span>{candidate.name}</span>
              {collaboratorId === candidate.agentId && <LegacyIcon name="check" />}
              {!candidate.selectable && <small>{candidate.kind === 'external' && spaceId
                ? t('rendererNext.botWorkspace.externalDispatchLimit', '此空间不可直接派发')
                : t('rendererNext.workspaces.unavailable', '当前不可用')}</small>}
            </button>)}
            {!matchingCollaborators.length && <p data-composer-recipient-empty>{mention?.query
              ? t('rendererNext.workspaces.noMatchingCollaborators', '没有匹配的协作助手')
              : t('rendererNext.workspaces.noCollaborators', '当前空间暂无协作助手')}</p>}
          </div>
          {onManageCollaborators && <button type="button" className="text-button composer-manage-team"
            data-bot-team-open disabled={disabled} onClick={() => {
              closeRecipientMenu();
              recipientTrigger.current?.focus();
              onManageCollaborators();
            }}><LegacyIcon name="users" />{t('rendererNext.workspaces.manageCollaborators', '管理空间成员')}</button>}
        </div>
      </div>
      {visible && (toolOutput.stdout || toolOutput.stderr || toolOutput.gap || toolOutput.truncated) && (
        <figure className="composer-tool-output" data-composer-tool-output>
          <figcaption>{t('composer.shell_output', 'Shell 输出预览')}</figcaption>
          {toolOutput.gap && <p>{t('composer.shell_output_gap', '部分 Shell 输出已过期或被覆盖。')}</p>}
          {toolOutput.truncated && <p>{t('composer.shell_output_truncated', 'Shell 输出超过预览上限。')}</p>}
          {toolOutput.stdout && <pre aria-label="stdout">{toolOutput.stdout}</pre>}
          {toolOutput.stderr && <pre aria-label="stderr">{toolOutput.stderr}</pre>}
        </figure>
      )}
      <div className="composer-status" aria-live="polite">
        {attachState === 'picking' && <span role="status" data-composer-attachment-status>{t('composer.attaching', '正在选择附件…')}</span>}
        {voice.active && <span role="status">{voice.partial || t('chat.stt.listening', '正在聆听…')}</span>}
        {voice.error && <span role="alert">{voice.error}</span>}
        {state === 'accepted' && <span role="status" data-composer-status="accepted">{notice}</span>}
        {state === 'unconfirmed' && (
          <span role="alert" data-composer-status="unconfirmed">
            {error || notice}
            {pending && <button type="button" className="text-button" data-composer-query onClick={() => void queryPending()}>{t('composer.query', '查询发送状态')}</button>}
          </span>
        )}
        {state === 'error' && <span role="alert" data-composer-status="error">{error}</span>}
        {state === 'pinning' && <span role="status">{t('composer.pinning', '正在绑定发送目标…')}</span>}
        {state === 'sending' && <span role="status">{t('composer.sending', '发送中…')}</span>}
      </div>
    </form>
  );
}
