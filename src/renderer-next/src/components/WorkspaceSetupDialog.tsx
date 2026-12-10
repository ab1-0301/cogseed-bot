import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createWorkspace, getSpace, updateWorkspace, type SpaceItem } from '../api/spaces';
import type { useI18n } from '../i18n';
import { ContactsDialog } from './ContactsDialog';
import { readWorkspaceConfiguration, WorkspaceAction, WorkspaceConfiguration } from './WorkspaceConfiguration';
import './bot-workspace-dialog.css';

type T = ReturnType<typeof useI18n>['t'];

export function WorkspaceSetupDialog({ initial, fromTemplate, t, accountGeneration, onClose, onSaved }: {
  initial?: SpaceItem; fromTemplate: boolean; t: T; accountGeneration: { current: number };
  onClose: () => void; onSaved: (space: SpaceItem) => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  const mounted = useRef(false);
  const writing = useRef(false);
  const saved = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (writing.current) return;
    const account = accountGeneration.current;
    const current = () => mounted.current && accountGeneration.current === account;
    writing.current = true;
    setBusy(true);
    setError('');
    try {
      if (!saved.current) {
        const input = readWorkspaceConfiguration(event.currentTarget);
        if (fromTemplate && !input.primary_template_id) throw new Error(t('rendererNext.workspaceSetup.templateRequired'));
        const receipt = initial
          ? await updateWorkspace(initial.space_id, {
            ...(input.name !== initial.name ? { name: input.name } : {}),
            space_type: input.space_type,
            sustained_outcome: input.sustained_outcome ?? '',
            instructions: input.instructions ?? '',
            ...(input.primary_template_id !== (initial.primary_template_id || initial.template_id)
              ? { primary_template_id: input.primary_template_id ?? '' } : {}),
          })
          : await createWorkspace(input);
        saved.current = receipt.space_id;
      }
      if (!current()) return;
      const readback = await getSpace(saved.current);
      if (!current()) return;
      if (readback.space.space_id !== saved.current) throw new Error(t('rendererNext.spaces.detailFailed'));
      onSaved(readback.space);
    } catch (cause) {
      if (current()) setError(saved.current
        ? t('rendererNext.workspaceSetup.readbackFailed')
        : cause instanceof Error && cause.message === 'workspace_template_resources_unavailable'
          ? t('rendererNext.workspaceSetup.templateResourcesUnavailable')
          : cause instanceof Error ? cause.message : String(cause));
    } finally {
      writing.current = false;
      if (current()) setBusy(false);
    }
  }

  return <ContactsDialog title={t(initial ? 'rendererNext.workspaceSetup.edit' : fromTemplate ? 'ws.from_template' : 'ws.create_space')}
    initialFocus={fromTemplate ? '[data-workspace-role]' : '[data-bot-workspace-name]'}
    onClose={() => { if (!writing.current) onClose(); }}
    footer={<>
      <WorkspaceAction label={t('common.cancel')} disabled={busy} marker="cancel-setup" onClick={onClose} />
      <WorkspaceAction label={t(busy ? 'rendererNext.botWorkspace.saving' : saved.current ? 'rendererNext.retry'
        : initial ? 'common.save' : 'ws.create_space')} role="primary" marker="save-space" disabled={busy}
        onClick={() => form.current?.requestSubmit()} />
    </>}>
    <form className="bot-workspace-form" ref={form} onSubmit={event => void save(event)}>
      <fieldset className="workspace-setup-fields" disabled={busy || Boolean(saved.current)}>
        <WorkspaceConfiguration initial={initial} t={t} />
      </fieldset>
      {error && <p className="plugin-install-error" role="alert">{error}</p>}
    </form>
  </ContactsDialog>;
}
