import { useEffect, useRef } from 'react';
import '../../../renderer/modules/ui-modal.js';
import { createPersonalAssistant } from '../api/agents';
import { addBotToShelf, type Bot } from '../api/directory';
import type { useI18n } from '../i18n';
import { SharedButton } from './SharedFormControls';

type T = ReturnType<typeof useI18n>['t'];
type Field = {
  id: string; label: string; hint?: string; required?: boolean; showRequirement: false;
  control: { kind: 'input' | 'textarea'; value?: string; placeholder?: string; attrs?: Record<string, string | number> };
};
type Modal = PromiseLike<unknown> & {
  close(value: unknown, reason: string): void;
  setBusy(busy: boolean): void;
  setFeedback(message: string): void;
  update(options: { submitLabel: string }): void;
};

const shared = window as typeof window & {
  uiField(options: Field): string;
  uiForm(options: { ariaLabel: string; fields: string[] }): string;
  uiFormModal(options: {
    title: string; description?: string; closeLabel: string; cancelLabel: string; submitLabel: string; busyLabel: string;
    initialFocus: string; bodyHtml: string; submitAttrs: Record<string, string>; feedbackAttrs: Record<string, string>;
    onSubmit(event: SubmitEvent): void;
  }): Modal;
};

const fieldErrors: Record<string, string> = {
  E_AGENT_NAME_INVALID: 'personal_bot.create_name_invalid',
  E_AGENT_NAME_TAKEN: 'agents.name_taken',
  E_AGENT_NAME_RESERVED: 'agents.name_reserved',
  E_AGENT_NAME_TOO_LONG: 'agents.name_too_long',
  E_ASSISTANT_INSTRUCTIONS_INVALID: 'personal_bot.create_instructions_invalid',
};

export function botCreationError(t: T, error: unknown) {
  const code = (error as { code?: string })?.code;
  return t((code && fieldErrors[code]) || 'personal_bot.create_failed');
}

export function openBotCreationForm(t: T, options: {
  title: string; prefix: string; description?: string; initialName?: string; submitMarker: string;
  feedbackMarker?: string; onSubmit: (event: SubmitEvent) => void;
}) {
  const { title, prefix, initialName, submitMarker, feedbackMarker, description, onSubmit } = options;
  return shared.uiFormModal({
    title, description, onSubmit,
    closeLabel: t('common.close', '关闭'),
    cancelLabel: t('common.cancel', '取消'),
    submitLabel: title,
    busyLabel: t('personal_bot.create_busy'),
    initialFocus: `#${prefix}-name`,
    bodyHtml: shared.uiForm({ ariaLabel: title, fields: [
      shared.uiField({ id: `${prefix}-name`, label: t('personal_bot.create_name'), required: true, showRequirement: false,
        control: { kind: 'input', value: initialName, placeholder: t('personal_bot.template_materials_name'),
          attrs: { autocomplete: 'off', name: 'name' } } }),
      shared.uiField({ id: `${prefix}-intro`, label: t('personal_bot.create_introduction'), showRequirement: false,
        control: { kind: 'input', placeholder: t('personal_bot.create_intro_placeholder'), attrs: { maxlength: 200, name: 'description' } } }),
      shared.uiField({ id: `${prefix}-instructions`, label: t('personal_bot.create_instructions'), showRequirement: false,
        hint: t('personal_bot.create_instructions_hint'), control: { kind: 'textarea',
          placeholder: t('personal_bot.create_instructions_placeholder'), attrs: { rows: 4, maxlength: 8000, name: 'instructions' } } }),
    ] }),
    submitAttrs: { [submitMarker]: '' },
    feedbackAttrs: feedbackMarker ? { [feedbackMarker]: '' } : {},
  });
}

export function BotCreator({ t, accountGeneration, onCreated }: {
  t: T; accountGeneration: { current: number }; onCreated: (bot: Bot, open: boolean) => void;
}) {
  const openModal = useRef<Modal | null>(null);
  const writing = useRef(false);
  useEffect(() => () => openModal.current?.close(undefined, 'unmount'), []);

  function open() {
    if (openModal.current || writing.current) return;
    const account = accountGeneration.current;
    const sameAccount = () => accountGeneration.current === account;
    const title = t('rendererNext.createBot', '新建 BOT');
    let savedId: string | undefined;
    const modal = openBotCreationForm(t, {
      title, prefix: 'new-bot', submitMarker: 'data-bot-create-submit', feedbackMarker: 'data-bot-create-feedback',
      onSubmit: async (event) => {
        if (writing.current || !sameAccount()) return;
        const form = event.currentTarget as HTMLFormElement;
        const name = form.querySelector<HTMLInputElement>('#new-bot-name')!;
        if (!savedId && !name.value.trim()) {
          modal.setFeedback(t('personal_bot.create_name_missing'));
          name.focus();
          return;
        }
        const description = form.querySelector<HTMLInputElement>('#new-bot-intro')!;
        const instructions = form.querySelector<HTMLTextAreaElement>('#new-bot-instructions')!;
        writing.current = true;
        modal.setFeedback('');
        modal.setBusy(true);
        try {
          if (!savedId) {
            const agent = await createPersonalAssistant({
              name: name.value.trim(),
              description: description.value.trim() || t('personal_bot.template_general_description'),
              instructions: instructions.value.trim(),
            });
            if (!sameAccount()) return;
            savedId = agent.agent_id;
          }
          const bot = await addBotToShelf(savedId);
          if (!sameAccount()) return;
          const openConversation = openModal.current === modal;
          modal.close(bot.agent_id, 'saved');
          onCreated(bot, openConversation);
        } catch (error) {
          if (!sameAccount()) return;
          if (savedId) {
            name.readOnly = description.readOnly = instructions.readOnly = true;
            modal.update({ submitLabel: t('personal_bot.create_continue') });
            modal.setFeedback(t('personal_bot.create_open_failed'));
          } else {
            modal.setFeedback(botCreationError(t, error));
          }
        } finally {
          writing.current = false;
          modal.setBusy(false);
        }
      },
    });
    openModal.current = modal;
    void modal.then(() => { if (openModal.current === modal) openModal.current = null; });
  }

  return <SharedButton label={t('rendererNext.createBot', '新建 BOT')} icon="plus" role="primary"
    attrs={{ 'data-bot-create-open': '' }} onClick={open} />;
}
