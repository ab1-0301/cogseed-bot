import { SlidersHorizontal } from 'lucide-react';
import type { Effort, ExecutionConfig } from '@/api/thread-types';
import type { ModelAuthItem } from '@/api/types';
import { Button } from '@/components/ui/Button';
import { Select, type SelectOption } from '@/components/ui/Select';
import { usePopover } from '@/components/ui/usePopover';
import { useI18n } from '@/lib/i18n';
import { useShellStore } from '@/stores/shell-store';

export function ModelSelector({ botId, models, config }: {
  botId: string; models: ModelAuthItem[]; config?: ExecutionConfig;
}) {
  const { t } = useI18n();
  const { open, setOpen, container, trigger } = usePopover();
  const setExecution = useShellStore(s => s.setExecution);
  const defaultExecution = useShellStore(s => s.defaultExecution);
  const value = config?.model ? JSON.stringify([config.provider, config.model]) : '';
  const available = models.filter(auth => !auth.oauthExpired);
  const update = (next: ExecutionConfig) => setExecution(botId, next.model || next.effort ? next : undefined);
  const activeModelLabel = config?.model ?? defaultExecution?.model ?? t('model.default');
  const activeEffort = config?.effort ?? defaultExecution?.effort;

  const modelOptions: Array<SelectOption<string>> = [
    {
      value: '',
      label: defaultExecution?.model ? `${t('model.default')} (${defaultExecution.model})` : t('model.default'),
    },
    ...available.flatMap(auth =>
      auth.enabledModels.map(model => ({
        value: JSON.stringify([auth.providerId, model]),
        label: model,
        group: auth.label,
      })),
    ),
  ];

  const effortOptions: Array<SelectOption<string>> = [
    {
      value: '',
      label: defaultExecution?.effort ? `${t('model.default')} (${t(`effort.${defaultExecution.effort}`)})` : t('model.default'),
    },
    ...(['off', 'low', 'high'] as const).map(e => ({ value: e, label: t(`effort.${e}`) })),
  ];

  return (
    <div ref={container} className="relative min-w-0">
      <Button
        ref={trigger}
        variant="ghost"
        size="xs"
        title={t('model.settings')}
        aria-label={t('model.settings')}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="max-w-full text-[var(--text-muted)] hover:text-[var(--text-primary)]"
      >
        <SlidersHorizontal size={13} />
        <span className="hidden max-w-40 truncate md:inline">
          {[activeModelLabel, activeEffort && t(`effort.${activeEffort}`)].filter(Boolean).join(' · ')}
        </span>
      </Button>
      {open && (
        <div className="popover bottom-full left-0 mb-2 w-64 p-3 space-y-3" role="group" aria-label={t('model.settings')}>
          <div>
            <span className="field-label">{t('model.name')}</span>
            <Select
              ariaLabel={t('model.name')}
              value={value}
              options={modelOptions}
              placement="top"
              onChange={next => {
                const [provider, model] = next ? JSON.parse(next) as [string, string] : [];
                update({ provider, model, effort: config?.effort });
              }}
            />
          </div>
          <div>
            <span className="field-label">{t('model.effort')}</span>
            <Select
              ariaLabel={t('model.effort')}
              value={config?.effort ?? ''}
              options={effortOptions}
              placement="top"
              onChange={next => update({ ...config, effort: (next || undefined) as Effort | undefined })}
            />
          </div>
        </div>
      )}
    </div>
  );
}
