import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { createAutoRoutine, type AutoTask } from '../api/auto';
import type { Bot } from '../api/directory';
import type { useI18n } from '../i18n';
import { ContactsDialog } from './ContactsDialog';
import { LegacyIcon } from './LegacyIcon';
import './auto-task-templates.css';

type T = ReturnType<typeof useI18n>['t'];

export const autoTaskTemplates = [
  { id: 'tech_news', icon: 'globe', time: '08:30' },
  { id: 'meeting_prep', icon: 'presentation', time: '08:45' },
  { id: 'daily_wrapup', icon: 'clipboard-list', time: '18:00' },
] as const;

export type AutoTaskTemplate = typeof autoTaskTemplates[number];

export function AutoTaskRecommendations({ t, disabled, onSelect }: {
  t: T; disabled: boolean; onSelect: (template: AutoTaskTemplate) => void;
}) {
  return (
    <section className="auto-recommendations" aria-labelledby="auto-recommendations-title">
      <h3 id="auto-recommendations-title">{t('auto.templates_more', '从模板快速添加')}</h3>
      <ul>
        {autoTaskTemplates.map(template => (
          <li key={template.id}>
            <button type="button" className="auto-template-action" data-auto-template={template.id}
              disabled={disabled} onClick={() => onSelect(template)}>
              <span className="auto-template-icon"><LegacyIcon name={template.icon} /></span>
              <span className="auto-template-copy">
                <strong>{t(`auto.tpl.${template.id}.name`)}</strong>
                <span>{t(`auto.tpl.${template.id}.desc`)}</span>
                <small>{t('auto.summary_daily', '每天 {time}', { time: template.time })}</small>
              </span>
              <LegacyIcon name="chevron-right" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function AutoTaskTemplateDialog({ assistant, template, t, accountGeneration, onClose, onCreated }: {
  assistant: Bot; template: AutoTaskTemplate | null; t: T; accountGeneration: { current: number };
  onClose: () => void; onCreated: (task: AutoTask) => void;
}) {
  const formId = useId();
  const [title, setTitle] = useState(template ? t(`auto.tpl.${template.id}.title`) : '');
  const [content, setContent] = useState(template ? t(`auto.tpl.${template.id}.seed`) : '');
  const [time, setTime] = useState(template?.time ?? '09:00');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const writing = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (writing.current || !content.trim() || !time) return;
    const account = accountGeneration.current;
    const isCurrent = () => mounted.current && accountGeneration.current === account;
    const [hour, minute] = time.split(':').map(Number);
    writing.current = true;
    setSaving(true);
    setError('');
    try {
      const task = await createAutoRoutine({ assistant, title: title.trim(), content: content.trim(), hour, minute });
      if (!isCurrent()) return;
      if (task.personal_bot?.agentId !== assistant.agent_id || task.enabled) throw new Error(t('rendererNext.auto.templateReadback', '无法确认新任务的归属或状态。'));
      onCreated(task);
    } catch (cause) {
      if (isCurrent()) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      writing.current = false;
      if (isCurrent()) setSaving(false);
    }
  }

  return (
    <ContactsDialog title={t('auto.create_section_title', '新建自动化任务')}
      description={t('rendererNext.auto.templateOwner', '由「{name}」执行，保存后保持暂停。', { name: assistant.name })}
      onClose={() => { if (!writing.current) onClose(); }} initialFocus="[data-auto-template-title]"
      footer={<>
        <button type="button" className="secondary-button" disabled={saving} onClick={onClose}>{t('common.cancel', '取消')}</button>
        <button type="submit" form={formId} className="primary-button" data-auto-template-submit
          disabled={saving || !content.trim() || !time}>
          {saving ? t('rendererNext.auto.toggleBusy', '正在提交…') : t('auto.save_btn', '保存')}
        </button>
      </>}>
      <form id={formId} className="bot-workspace-form auto-template-form" data-auto-template-form onSubmit={event => void save(event)}>
        <label>{t('auto.title_label', '标题（可选）')}
          <input data-auto-template-title value={title} disabled={saving} onChange={event => setTitle(event.target.value)} />
        </label>
        <label>{t('auto.content_label', '任务内容')}
          <textarea rows={4} value={content} disabled={saving} required onChange={event => setContent(event.target.value)} />
        </label>
        <label>{t('auto.freq_daily', '每天')} · {t('auto.time_label', '时间')}
          <input data-auto-template-time type="time" value={time} disabled={saving} required onChange={event => setTime(event.target.value)} />
        </label>
        {error && <p className="plugin-install-error" role="alert">{t('auto.save_failed', '保存失败：{reason}', { reason: error })}</p>}
      </form>
    </ContactsDialog>
  );
}
