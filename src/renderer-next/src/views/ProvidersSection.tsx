import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Cpu, Eye, EyeOff, Plus, Sparkles, Trash2, Zap } from 'lucide-react';
import { cogseedApi } from '@/api/client';
import { queryKeys, useModelAuthorizations, useProviders } from '@/api/queries';
import type { Effort } from '@/api/thread-types';
import type { ProviderConfig } from '@/api/types';
import { useI18n } from '@/lib/i18n';
import { useShellStore } from '@/stores/shell-store';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Select, type SelectOption } from '@/components/ui/Select';
import { toast } from '@/stores/toast-store';

const PROVIDER_PRESETS = [
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', models: 'gpt-5.4, o3' },
  { id: 'anthropic', label: 'Anthropic', baseUrl: 'https://api.anthropic.com', models: 'claude-sonnet-4.6, claude-opus-4.6' },
  { id: 'google', label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', models: 'gemini-2.5-pro' },
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', models: 'deepseek-chat, deepseek-reasoner' },
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', models: 'anthropic/claude-sonnet-4.6' },
  { id: 'ollama', label: 'Ollama (Local)', baseUrl: 'http://127.0.0.1:11434/v1', models: 'qwen2.5-coder:32b' },
] as const;

export function ProvidersSection() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { data: providers = [] } = useProviders();
  const { data: auths = [] } = useModelAuthorizations();
  const defaultExecution = useShellStore((s) => s.defaultExecution);
  const setDefaultExecution = useShellStore((s) => s.setDefaultExecution);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [providerId, setProviderId] = useState('');
  const [label, setLabel] = useState('');
  const [baseUrl, setBaseUrl] = useState('https://api.openai.com/v1');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [modelsText, setModelsText] = useState('');
  const [probeByKey, setProbeByKey] = useState<Record<string, { ms?: number; error?: string; model?: string }>>({});

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: queryKeys.providers });
    void qc.invalidateQueries({ queryKey: queryKeys.models });
  };

  const save = useMutation({
    mutationFn: cogseedApi.saveProvider,
    onSuccess: () => {
      invalidate();
      setModalOpen(false);
      toast.success(t('providers.saved_toast'));
    },
  });

  const remove = useMutation({
    mutationFn: cogseedApi.deleteProvider,
    onSuccess: invalidate,
  });

  const test = useMutation({
    mutationFn: ({ id, model }: { id: string; model: string }) => cogseedApi.testModel(id, model),
    onSuccess: (res, vars) =>
      setProbeByKey((s) => ({ ...s, [vars.id]: { ms: res.latencyMs, model: vars.model } })),
    onError: (err, vars) =>
      setProbeByKey((s) => ({ ...s, [vars.id]: { error: (err as Error).message, model: vars.model } })),
  });

  const modelOptions = useMemo<Array<SelectOption<string>>>(() => {
    const fromAuth = auths.filter((a) => !a.oauthExpired);
    const source = fromAuth.length
      ? fromAuth.flatMap((auth) =>
          auth.enabledModels.map((model) => ({
            value: JSON.stringify([auth.providerId, model]),
            label: model,
            group: auth.label,
          })),
        )
      : providers.flatMap((p) =>
          p.models.map((model) => ({
            value: JSON.stringify([p.providerId, model]),
            label: model,
            group: p.label,
          })),
        );
    return [{ value: '', label: t('providers.auto_select') }, ...source];
  }, [auths, providers, t]);

  const effortOptions: Array<SelectOption<string>> = [
    { value: '', label: t('model.default') },
    ...(['off', 'low', 'high'] as const).map((e) => ({ value: e, label: t(`effort.${e}`) })),
  ];

  const defaultModelValue = defaultExecution?.model
    ? JSON.stringify([defaultExecution.provider, defaultExecution.model])
    : '';

  function openNew() {
    setEditingId(null);
    setProviderId('');
    setLabel('');
    setBaseUrl('https://api.openai.com/v1');
    setApiKey('');
    setShowKey(false);
    setModelsText('gpt-5.4');
    setModalOpen(true);
  }

  function openEdit(p: ProviderConfig) {
    setEditingId(p.providerId);
    setProviderId(p.providerId);
    setLabel(p.label);
    setBaseUrl(p.baseUrl);
    setApiKey('');
    setShowKey(false);
    setModelsText(p.models.join(', '));
    setModalOpen(true);
  }

  function applyPreset(preset: (typeof PROVIDER_PRESETS)[number]) {
    setProviderId(preset.id);
    setLabel(preset.label);
    setBaseUrl(preset.baseUrl);
    setModelsText(preset.models);
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const id = (editingId ?? providerId).trim();
    const models = modelsText.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);
    if (!id || !label.trim() || !baseUrl.trim()) return;
    save.mutate({
      providerId: id,
      label: label.trim(),
      baseUrl: baseUrl.trim(),
      models,
      ...(apiKey.trim() && { apiKey: apiKey.trim() }),
    });
  }

  return (
    <div className="space-y-6">
      {/* Global Default Model Card */}
      <div className="settings-card p-5 space-y-4">
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[11px] bg-[var(--accent-soft)] text-[var(--accent)]">
            <Sparkles size={16} />
          </span>
          <div className="min-w-0">
            <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">{t('providers.default_title')}</h3>
            <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">{t('providers.default_desc')}</p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
          <div>
            <span className="field-label">{t('model.name')}</span>
            <Select
              ariaLabel={t('providers.default_title')}
              value={defaultModelValue}
              options={modelOptions}
              onChange={(next) => {
                const [provider, model] = next ? (JSON.parse(next) as [string, string]) : [];
                setDefaultExecution({ provider, model, effort: defaultExecution?.effort });
              }}
            />
          </div>
          <div>
            <span className="field-label">{t('model.effort')}</span>
            <Select
              ariaLabel={t('model.effort')}
              value={defaultExecution?.effort ?? ''}
              options={effortOptions}
              onChange={(next) =>
                setDefaultExecution({
                  ...defaultExecution,
                  effort: (next || undefined) as Effort | undefined,
                })
              }
            />
          </div>
        </div>
      </div>

      {/* Configured Providers Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div>
          <h2 className="text-[15.5px] font-semibold tracking-tight text-[var(--text-primary)]">{t('settings.models')}</h2>
          <p className="mt-0.5 text-[12.5px] text-[var(--text-muted)]">{t('providers.subtitle')}</p>
        </div>
        <Button variant="primary" size="sm" onClick={openNew}>
          <Plus size={14} />
          {t('providers.add')}
        </Button>
      </div>

      {providers.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--border-default)] px-6 py-14 text-center space-y-3">
          <p className="text-[13px] text-[var(--text-muted)]">{t('settings.no_models')}</p>
          <Button variant="secondary" size="sm" onClick={openNew}>
            <Plus size={14} />
            {t('providers.add')}
          </Button>
        </div>
      ) : (
        <div className="space-y-3.5">
          {providers.map((p) => {
            const probe = probeByKey[p.providerId];
            const firstModel = p.models[0];
            const isTesting = test.isPending && test.variables?.id === p.providerId;
            return (
              <div
                key={p.providerId}
                className="rounded-[15px] border border-[var(--border-subtle)] bg-[var(--bg-code)]/55 p-5 transition-colors hover:border-[var(--border-default)] hover:bg-[var(--bg-surface)] hover:shadow-[var(--shadow-xs)]"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex min-w-0 flex-1 items-start gap-3.5">
                    <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-[11px] bg-[var(--accent-soft)] text-[var(--accent)]">
                      <Cpu size={16} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[14px] font-semibold text-[var(--text-primary)]">{p.label}</span>
                        <span className="rounded-md bg-[var(--bg-inset)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                          {p.providerId}
                        </span>
                        {probe?.ms !== undefined && (
                          <Badge tone="success">
                            <CheckCircle2 size={11} />
                            {probe.ms} ms
                          </Badge>
                        )}
                      </div>
                      <div className="mt-1 truncate font-mono text-[11.5px] text-[var(--text-muted)]">{p.baseUrl}</div>

                      {p.models.length > 0 && (
                        <div className="mt-3 flex flex-wrap gap-1.5">
                          {p.models.map((model) => {
                            const tested = probe?.model === model && probe.ms !== undefined;
                            return (
                              <button
                                key={model}
                                type="button"
                                disabled={isTesting}
                                title={t('providers.click_to_test')}
                                onClick={() => test.mutate({ id: p.providerId, model })}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 font-mono text-[11px] text-[var(--text-secondary)] hover:border-[var(--accent)]/45 hover:text-[var(--text-primary)] transition-colors disabled:opacity-55"
                              >
                                <span
                                  className={
                                    tested
                                      ? 'h-1.5 w-1.5 rounded-full bg-[var(--status-success)]'
                                      : 'h-1.5 w-1.5 rounded-full bg-[var(--text-faint)]/60'
                                  }
                                />
                                <span>{model}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                      {probe?.error && <p role="alert" className="mt-2 text-[11.5px]">{probe.error}</p>}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {firstModel && (
                      <Button
                        variant="secondary"
                        size="xs"
                        disabled={isTesting}
                        onClick={() => test.mutate({ id: p.providerId, model: firstModel })}
                      >
                        <Zap size={12} className="text-[var(--accent)]" />
                        {t('providers.test')}
                      </Button>
                    )}
                    <Button variant="ghost" size="xs" onClick={() => openEdit(p)}>
                      {t('common.edit')}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-[var(--text-muted)] hover:text-[var(--status-danger)]"
                      aria-label={t('common.delete')}
                      disabled={remove.isPending}
                      onClick={() => remove.mutate(p.providerId)}
                    >
                      <Trash2 size={13} />
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={t(editingId ? 'providers.edit_title' : 'providers.add_title')}
        description={t('providers.subtitle')}
      >
        <form onSubmit={submit} className="space-y-4">
          {!editingId && (
            <div className="space-y-1.5">
              <span className="field-label">{t('providers.presets')}</span>
              <div className="flex flex-wrap gap-1.5">
                {PROVIDER_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => applyPreset(preset)}
                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)]/45 hover:bg-[var(--accent-soft)] hover:text-[var(--accent-text)] transition-colors"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="field-label">{t('providers.id')}</span>
              <input
                required
                disabled={Boolean(editingId)}
                value={providerId}
                onChange={(e) => setProviderId(e.target.value)}
                placeholder="openai"
                className="field w-full font-mono disabled:opacity-55"
              />
            </label>
            <label className="block">
              <span className="field-label">{t('providers.label')}</span>
              <input
                required
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="OpenAI / Codex"
                className="field w-full"
              />
            </label>
          </div>

          <label className="block">
            <span className="field-label">{t('providers.base_url')}</span>
            <input
              required
              type="url"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://api.openai.com/v1"
              className="field w-full font-mono"
            />
          </label>

          <label className="block">
            <span className="field-label">{t('providers.api_key')}</span>
            <div className="relative">
              <input
                type={showKey ? 'text' : 'password'}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={editingId ? t('providers.key_keep') : 'sk-...'}
                className="field w-full pr-9 font-mono"
              />
              <button
                type="button"
                aria-label={t('providers.toggle_key')}
                onClick={() => setShowKey((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            </div>
          </label>

          <label className="block">
            <span className="field-label">{t('providers.models')}</span>
            <textarea
              rows={2}
              value={modelsText}
              onChange={(e) => setModelsText(e.target.value)}
              placeholder="gpt-5.4, o3"
              className="field w-full resize-none font-mono"
            />
          </label>

          {save.error && <p role="alert" className="text-xs">{save.error.message}</p>}

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setModalOpen(false)}>{t('common.cancel')}</Button>
            <Button type="submit" variant="primary" disabled={save.isPending}>{t('common.save')}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
