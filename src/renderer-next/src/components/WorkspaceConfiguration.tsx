import { useEffect, useId, useMemo, useRef, useState, type MouseEvent } from 'react';
import '../../../renderer/modules/ui-form.js';
import '../../../renderer/modules/ui-button.js';
import { listWorkspaceResources, listWorkspaceTemplates, pickWorkspaceDirectory, type SpaceItem } from '../api/spaces';
import { workspaceCreationSchema } from '../../../shared/workspace-creation-contract';
import type { useI18n } from '../i18n';
import { SettingsConfirm } from './DesktopSettingsControls';

type T = ReturnType<typeof useI18n>['t'];
type Options = Record<string, unknown>;
const controls = globalThis as typeof globalThis & Record<'uiInput' | 'uiTextarea' | 'uiSelect' | 'uiCheckbox' | 'uiButton', (opts: Options) => string>;
const types = workspaceCreationSchema.shape.space_type.unwrap().options;

export function readWorkspaceConfiguration(form: HTMLFormElement, assistantId?: string) {
  const fields = new FormData(form);
  const value = (name: string) => String(fields.get(name) ?? '').trim() || undefined;
  return workspaceCreationSchema.parse({
    assistantId, name: value('name'), space_type: value('space_type'),
    sustained_outcome: value('sustained_outcome'), instructions: value('instructions'),
    primary_template_id: value('primary_template_id'), projectDir: value('projectDir'),
    extra_agents: fields.getAll('extra_agents'), extra_skills: fields.getAll('extra_skills'),
  });
}

export function WorkspaceAction({ label, onClick, marker, role = 'secondary', disabled = false }: {
  label: string; onClick: () => void; marker: string; role?: 'primary' | 'secondary'; disabled?: boolean;
}) {
  const html = useMemo(() => controls.uiButton({ label, role, size: 'sm', disabled,
    attrs: { 'data-workspace-action': marker } }), [disabled, label, marker, role]);
  const click = (event: MouseEvent<HTMLElement>) => {
    if ((event.target as Element).closest('button:not(:disabled)')) onClick();
  };
  return <span onClick={click} dangerouslySetInnerHTML={{ __html: html }} />;
}

export function WorkspaceConfiguration({ initial, ownerId, t }: { initial?: SpaceItem; ownerId?: string; t: T }) {
  const id = useId();
  const [templates, setTemplates] = useState<Awaited<ReturnType<typeof listWorkspaceTemplates>>>([]);
  const [resources, setResources] = useState<Awaited<ReturnType<typeof listWorkspaceResources>>>();
  const [catalogError, setCatalogError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [directory, setDirectory] = useState('');
  const [pendingDirectory, setPendingDirectory] = useState<string>();
  const [picking, setPicking] = useState(false);
  const [directoryError, setDirectoryError] = useState(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    let current = true;
    setCatalogError(false);
    void listWorkspaceTemplates().then(result => { if (current) setTemplates(result); }, () => {
      if (current) setCatalogError(true);
    });
    if (!initial) void listWorkspaceResources().then(result => { if (current) setResources(result); }, () => {
      if (current) setCatalogError(true);
    });
    return () => { current = false; mounted.current = false; };
  }, [initial, revision]);

  async function chooseDirectory() {
    if (picking) return;
    setPicking(true);
    setDirectoryError(false);
    try {
      const path = await pickWorkspaceDirectory(t('ws.project_dir_pick'));
      if (path && mounted.current) setPendingDirectory(path);
    } catch {
      if (mounted.current) setDirectoryError(true);
    } finally {
      if (mounted.current) setPicking(false);
    }
  }

  const fields = useMemo(() => {
    const name = controls.uiInput({ id: id + '-name', required: true, value: initial?.name,
      attrs: { name: 'name', maxlength: 48, 'data-bot-workspace-name': '' } });
    const kind = controls.uiSelect({ id: id + '-kind', native: true, ariaLabel: t('rendererNext.workspaceSetup.type'),
      value: initial?.space_type || types[0], options: types.map(key => ({ value: key, label: t('ws.space_type.' + key) })),
      attrs: { name: 'space_type', 'data-workspace-type': '' } });
    const goal = controls.uiInput({ id: id + '-goal', value: initial?.sustained_outcome,
      attrs: { name: 'sustained_outcome', maxlength: 200, 'data-workspace-outcome': '' } });
    const instructions = controls.uiTextarea({ id: id + '-instructions', value: initial?.instructions,
      attrs: { name: 'instructions', rows: 3, maxlength: 4000, 'data-workspace-instructions': '' } });
    return { name, kind, goal, instructions };
  }, [id, initial, t]);
  const role = useMemo(() => {
    const currentRole = initial?.primary_template_id || initial?.template_id;
    const options = templates.map(template => ({
      value: template.templateId, label: t(template.nameKey ?? '', template.name),
    }));
    if (currentRole && !options.some(option => option.value === currentRole)) {
      options.unshift({ value: currentRole, label: currentRole });
    }
    return controls.uiSelect({
      id: id + '-role', native: true, ariaLabel: t('rendererNext.workspaceSetup.role'),
      value: currentRole, options: [{ value: '', label: t('rendererNext.workspaceSetup.noRole') }, ...options],
      attrs: { name: 'primary_template_id', 'data-workspace-role': '' },
    });
  }, [id, initial, t, templates]);
  const list = (rows: { id: string; name: string }[], name: 'extra_agents' | 'extra_skills') => (
    rows.length ? <div className="workspace-setup-resources">{rows.map(({ id: resourceId, name: label }) => (
      <label key={resourceId}>
        <span dangerouslySetInnerHTML={{ __html: controls.uiCheckbox({
          id: id + '-' + name + '-' + resourceId, label, name, value: resourceId,
        }) }} /><span>{label}</span>
      </label>
    ))}</div> : <p className="section-empty">{t('rendererNext.workspaceSetup.emptyResources')}</p>
  );

  return <>
    <label htmlFor={id + '-name'}>{t('rendererNext.botWorkspace.spaceName')}
      <span dangerouslySetInnerHTML={{ __html: fields.name }} />
    </label>
    <label htmlFor={id + '-kind'}>{t('rendererNext.workspaceSetup.type')}
      <span dangerouslySetInnerHTML={{ __html: fields.kind }} />
    </label>
    <label htmlFor={id + '-goal'}>{t('rendererNext.workspaceSetup.goal')}
      <span dangerouslySetInnerHTML={{ __html: fields.goal }} />
    </label>
    <label htmlFor={id + '-instructions'}>{t('rendererNext.workspaceSetup.instructions')}
      <span dangerouslySetInnerHTML={{ __html: fields.instructions }} />
    </label>
    <label htmlFor={id + '-role'}>{t('rendererNext.workspaceSetup.role')}
      <span dangerouslySetInnerHTML={{ __html: role }} />
    </label>
    {!initial && <details>
      <summary>{t('ws.ability_config')}</summary>
      {resources && <>
        <h3>{t('rendererNext.assistants')}</h3>
        {list(resources.agents.filter(agent => agent.agent_id !== ownerId && agent.agent_id !== 'commander'
          && agent.enabled !== false && !agent.hub_disabled).map(agent => ({ id: agent.agent_id, name: agent.name })), 'extra_agents')}
        <h3>{t('connections.tab.skills')}</h3>
        {list(resources.skills.filter(skill => skill.enabled !== false), 'extra_skills')}
      </>}
      {!resources && !catalogError && <p role="status">{t('common.loading')}</p>}
    </details>}
    {!initial && <div className="workspace-setup-directory">
      <strong>{t('ws.project_dir_label')}</strong>
      <span>{directory.split(/[\\/]+/).filter(Boolean).at(-1) || t('ws.project_dir_none')}</span>
      {directory && <input type="hidden" name="projectDir" value={directory} />}
      <WorkspaceAction label={t(directory ? 'ws.project_dir_change' : 'ws.project_dir_pick_short')}
        marker="pick-directory" disabled={picking} onClick={() => void chooseDirectory()} />
      {directory && <WorkspaceAction label={t('ws.project_dir_clear')} marker="clear-directory" onClick={() => setDirectory('')} />}
      {directoryError && <p role="alert">{t('rendererNext.workspaceSetup.directoryFailed')}</p>}
    </div>}
    {catalogError && <div role="alert">{t('rendererNext.workspaceSetup.catalogFailed')}
      <WorkspaceAction label={t('rendererNext.retry')} marker="retry-catalog" onClick={() => setRevision(current => current + 1)} />
    </div>}
    {pendingDirectory && <SettingsConfirm t={t} title={t('ws.project_dir_trust_title')}
      description={t('ws.project_dir_trust_message')} action={t('ws.project_dir_trust_ok')}
      onClose={() => setPendingDirectory(undefined)}
      onConfirm={() => { setDirectory(pendingDirectory); setPendingDirectory(undefined); }} />}
  </>;
}
