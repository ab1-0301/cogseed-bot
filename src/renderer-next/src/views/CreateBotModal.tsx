import React, { useState } from 'react';
import { useCreateBotMutation } from '@/api/queries';
import type { BotRuntimeKind } from '@/api/types';
import { useI18n } from '@/lib/i18n';
import { useShellStore } from '@/stores/shell-store';
import { BOT_RUNTIMES, BotIdentityPicker } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';

export function CreateBotModal() {
  const open = useShellStore((s) => s.createBotModalOpen);
  if (!open) return null;
  return <CreateBotDialog />;
}

function CreateBotDialog() {
  const { t } = useI18n();
  const setOpen = useShellStore((s) => s.setCreateBotModalOpen);
  const selectBot = useShellStore((s) => s.selectBot);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [color, setColor] = useState<string>('jade');
  const [icon, setIcon] = useState<string>('compass');
  const [runtime, setRuntime] = useState<BotRuntimeKind>('native');
  const createBot = useCreateBotMutation();

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    createBot.mutate(
      {
        name: name.trim(),
        description: description.trim(),
        systemPrompt: systemPrompt.trim(),
        color,
        icon,
        runtime: { kind: runtime },
      },
      {
        onSuccess: (bot) => {
          setOpen(false);
          selectBot(bot.agent_id);
        },
      },
    );
  };

  return (
    <Modal
      open
      onClose={() => setOpen(false)}
      title={t('nav.new_bot')}
      description={t('create_bot.intro')}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <BotIdentityPicker
          name={name}
          seed={name || 'new'}
          color={color}
          icon={icon}
          onColorChange={setColor}
          onIconChange={setIcon}
        />

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="bot-name" className="field-label">{t('create_bot.name')}</label>
            <input
              id="bot-name"
              autoFocus
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('create_bot.name_hint')}
              className="field w-full"
            />
          </div>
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

        <div>
          <label htmlFor="bot-description" className="field-label">{t('create_bot.role')}</label>
          <input
            id="bot-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t('create_bot.role_hint')}
            className="field w-full"
          />
        </div>

        <div>
          <label htmlFor="bot-prompt" className="field-label">{t('create_bot.prompt')}</label>
          <textarea
            id="bot-prompt"
            rows={3}
            value={systemPrompt}
            onChange={(e) => setSystemPrompt(e.target.value)}
            placeholder={t('create_bot.prompt_hint')}
            className="field w-full resize-none"
          />
        </div>

        {createBot.isError && (
          <p role="alert" className="text-xs">{(createBot.error as Error)?.message}</p>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={() => setOpen(false)}>{t('common.cancel')}</Button>
          <Button type="submit" variant="primary" disabled={!name.trim() || createBot.isPending}>
            {t('common.create')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
