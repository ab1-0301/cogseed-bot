import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { cogseedApi } from '@/api/client';
import { queryKeys, useAgentsDirectory, useBots } from '@/api/queries';
import type { BotRuntimeKind } from '@/api/types';
import { BOT_RUNTIMES, BotIdentityPicker, resolveBotTint } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { Switch } from '@/components/ui/Switch';
import { useI18n } from '@/lib/i18n';
import { useShellStore } from '@/stores/shell-store';

export function BotEditorModal() {
  const editingBotId = useShellStore(s => s.editingBotId);
  if (!editingBotId) return null;
  return <BotEditorDialog key={editingBotId} editingBotId={editingBotId} />;
}

function BotEditorDialog({ editingBotId }: { editingBotId: string }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const setEditingBotId = useShellStore(s => s.setEditingBotId);
  const { data: botsRes } = useBots();
  const { data: agents = [] } = useAgentsDirectory();

  const bot = botsRes?.bots.find(b => b.agent_id === editingBotId);
  const agent = agents.find(a => a.agent_id === editingBotId);

  const initialRuntime = agent?.runtime?.kind;
  const [name, setName] = useState(bot?.name ?? agent?.name ?? '');
  const [description, setDescription] = useState(bot?.description ?? agent?.description_zh ?? agent?.description ?? '');
  const [prompt, setPrompt] = useState('');
  const [color, setColor] = useState(resolveBotTint(bot?.color ?? agent?.color));
  const [icon, setIcon] = useState(bot?.icon ?? agent?.icon ?? 'compass');
  const [runtime, setRuntime] = useState<BotRuntimeKind>(
    (initialRuntime && BOT_RUNTIMES.includes(initialRuntime as BotRuntimeKind) ? initialRuntime : 'native') as BotRuntimeKind,
  );
  const [enabled, setEnabled] = useState(bot?.enabled ?? agent?.enabled ?? true);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Hydrate once if agent metadata arrives asynchronously after opening, without overwriting user edits
  const hydratedAgent = useRef(Boolean(agent));
  useEffect(() => {
    if (hydratedAgent.current || !agent) return;
    hydratedAgent.current = true;
    if (!bot) {
      setName(agent.name ?? '');
      setDescription(agent.description_zh ?? agent.description ?? '');
      setColor(resolveBotTint(agent.color));
      setIcon(agent.icon ?? 'compass');
      setEnabled(agent.enabled ?? true);
    }
    const rk = agent.runtime?.kind;
    if (rk && BOT_RUNTIMES.includes(rk as BotRuntimeKind)) setRuntime(rk as BotRuntimeKind);
  }, [agent, bot]);

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: queryKeys.bots });
    void qc.invalidateQueries({ queryKey: queryKeys.agents });
  };

  const save = useMutation({
    mutationFn: () =>
      cogseedApi.updateBot(editingBotId, {
        name: name.trim(),
        description: description.trim(),
        description_zh: description.trim(),
        description_en: description.trim(),
        ...(prompt.trim() && { system_prompt: prompt.trim() }),
        color,
        icon,
        runtime: { kind: runtime },
        enabled,
      }),
    onSuccess: () => {
      invalidate();
      setEditingBotId(null);
    },
  });

  const remove = useMutation({
    mutationFn: () => cogseedApi.deleteBot(editingBotId),
    onSuccess: () => {
      invalidate();
      setEditingBotId(null);
    },
  });

  const canDelete = !bot?.is_default && editingBotId !== 'commander';

  return (
    <Modal
      open
      onClose={() => setEditingBotId(null)}
      title={t('bot_editor.title')}
      description={editingBotId}
    >
      <form
        className="space-y-4"
        onSubmit={e => {
          e.preventDefault();
          if (name.trim()) save.mutate();
        }}
      >
        <BotIdentityPicker
          name={name}
          seed={editingBotId}
          color={color}
          icon={icon}
          onColorChange={setColor}
          onIconChange={setIcon}
        />

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="field-label">{t('create_bot.name')}</span>
            <input required value={name} onChange={e => setName(e.target.value)} className="field w-full" />
          </label>
          <div>
            <span className="field-label">{t('bot_editor.runtime')}</span>
            <Select
              ariaLabel={t('bot_editor.runtime')}
              value={runtime}
              options={BOT_RUNTIMES.map(r => ({ value: r, label: t(`runtime.${r}`) }))}
              onChange={setRuntime}
            />
          </div>
        </div>

        <label className="block">
          <span className="field-label">{t('create_bot.role')}</span>
          <input value={description} onChange={e => setDescription(e.target.value)} className="field w-full" />
        </label>

        <label className="block">
          <span className="field-label">{t('create_bot.prompt')}</span>
          <textarea
            rows={3}
            value={prompt}
            onChange={e => setPrompt(e.target.value)}
            placeholder={t('bot_editor.prompt_override')}
            className="field w-full resize-none"
          />
        </label>

        <div className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5">
          <span className="text-[12.5px] font-medium text-[var(--text-primary)]">{t('bot_editor.enabled')}</span>
          <Switch checked={enabled} onChange={setEnabled} ariaLabel={t('bot_editor.enabled')} />
        </div>

        {(save.error || remove.error) && (
          <p role="alert" className="text-xs">{(save.error ?? remove.error)?.message}</p>
        )}

        <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
          <div>
            {canDelete && (
              confirmDelete ? (
                <div className="flex items-center gap-1.5">
                  <Button variant="danger" size="xs" disabled={remove.isPending} onClick={() => remove.mutate()}>
                    {t('bot_editor.confirm_delete')}
                  </Button>
                  <Button variant="ghost" size="xs" onClick={() => setConfirmDelete(false)}>
                    {t('common.cancel')}
                  </Button>
                </div>
              ) : (
                <Button variant="ghost" size="xs" className="text-[var(--status-danger)]" onClick={() => setConfirmDelete(true)}>
                  <Trash2 size={13} />
                  {t('common.delete')}
                </Button>
              )
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={() => setEditingBotId(null)}>{t('common.cancel')}</Button>
            <Button type="submit" variant="primary" disabled={!name.trim() || save.isPending}>
              {t('common.save')}
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
