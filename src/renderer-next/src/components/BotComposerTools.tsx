import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import '../../../renderer/modules/ui-form.js';
import {
  isExternalModelRecipient, listBotComposerModels, openComposerVoice,
  type BotExecutionConfig, type BotModelRecipient,
} from '../api/composerTools';
import type { useI18n } from '../i18n';
import { LegacyIcon } from './LegacyIcon';
import './bot-composer-tools.css';

export type { BotExecutionConfig } from '../api/composerTools';
type T = ReturnType<typeof useI18n>['t'];
type ModelChoice = Awaited<ReturnType<typeof listBotComposerModels>>[number];
type Option = { value: string; label: string };
const effortLevels = ['off', 'low', 'high'] as const;

const uiSelect = (globalThis as typeof globalThis & {
  uiSelect(opts: {
    id: string; native: true; ariaLabel: string; disabled: boolean; options: Option[];
  }): string;
}).uiSelect;

function ComposerSelect({ label, value, options, disabled, onChange }: {
  label: string; value: string; options: Option[]; disabled: boolean; onChange: (value: string) => void;
}) {
  const id = useId();
  const host = useRef<HTMLSpanElement>(null);
  const handleChange = useRef(onChange);
  const html = uiSelect({ id, native: true, ariaLabel: label, options, disabled });
  const markup = useMemo(() => ({ __html: html }), [html]);
  useLayoutEffect(() => { handleChange.current = onChange; }, [onChange]);
  useLayoutEffect(() => {
    const select = host.current?.querySelector('select');
    if (!select) return;
    const change = () => handleChange.current(select.value);
    select.addEventListener('change', change);
    return () => select.removeEventListener('change', change);
  }, [html]);
  useLayoutEffect(() => {
    const select = host.current?.querySelector('select');
    if (select) select.value = value;
  }, [html, value]);

  return <span className="bot-model-select" title={options.find(option => option.value === value)?.label}>
    <span ref={host} className="bot-model-field" dangerouslySetInnerHTML={markup} />
    <LegacyIcon name="chevron-down" />
  </span>;
}

function optionKey(model: BotExecutionConfig) {
  return JSON.stringify([model.provider ?? null, model.model]);
}

export function BotModelPicker({ t, recipient, disabled, value, onChange, accountGeneration }: {
  t: T;
  recipient: BotModelRecipient;
  disabled: boolean;
  value: BotExecutionConfig | null;
  onChange: (value: BotExecutionConfig | null) => void;
  accountGeneration?: { current: number };
}) {
  const { agent_id } = recipient;
  const { kind, cli, model_args } = recipient.runtime ?? {};
  const account = accountGeneration?.current;
  const source = JSON.stringify([account, agent_id, kind, cli, model_args]);
  const external = isExternalModelRecipient(recipient);
  const [loaded, setLoaded] = useState<{ source: string; options: ModelChoice[]; failed?: boolean }>();
  useEffect(() => {
    let alive = true;
    let request = 0;
    const reload = () => {
      const id = ++request;
      const isCurrent = () => alive && id === request && account === accountGeneration?.current;
      void listBotComposerModels({ agent_id, runtime: { kind, cli, model_args } }).then(options => {
        if (isCurrent()) setLoaded({ source, options });
      }, () => {
        if (isCurrent()) setLoaded({ source, options: [], failed: true });
      });
    };
    reload();
    window.addEventListener('cogseed:model-entries-changed', reload);
    return () => {
      alive = false;
      window.removeEventListener('cogseed:model-entries-changed', reload);
    };
  }, [account, accountGeneration, agent_id, cli, kind, model_args, source]);

  const catalog = loaded?.source === source ? loaded : undefined;
  const selectedKey = value ? optionKey(value) : '';
  const options = catalog?.options ?? [];
  const selected = options.find(option => optionKey(option) === selectedKey);
  const label = t('composer.model.title', '模型配置');
  const defaultLabel = !catalog ? t('model_chip.loading_models', '加载模型…')
    : catalog.failed ? t('cognition.source_status_failed', '读取失败')
      : external ? (cli ? t('composer.model.cli_current', 'CLI 当前配置') : t('composer.model.managed_by_agent', '由该 Agent 管理'))
        : options.length ? t('composer.model.follow_default', '跟随默认配置')
          : t('model_chip.empty_label', '未配置模型');
  const modelOptions = [
    { value: '', label: defaultLabel },
    ...options.map(option => ({ value: optionKey(option), label: option.label })),
    ...(value && !selected ? [{ value: selectedKey, label: value.model }] : []),
  ];
  const efforts = selected?.reasoning ? effortLevels.filter(level => (
    !selected.reasoningLevels?.length || selected.reasoningLevels.includes(level)
  )) : [];

  return <span className="bot-model-picker" data-bot-model-picker>
    <ComposerSelect label={label} options={modelOptions} value={selectedKey}
      disabled={disabled || (!options.length && !value)}
      onChange={key => {
        const next = options.find(option => optionKey(option) === key);
        if (!key) onChange(null);
        else if (next) onChange({ model: next.model, ...(next.provider ? { provider: next.provider } : {}) });
      }} />
    {value && efforts.length > 0 && (
      <ComposerSelect label={t('exec_config.section_effort', '思考强度')} disabled={disabled}
        value={value.effort ?? ''} options={[
          { value: '', label: t('model_effort.auto', '自动') },
          ...efforts.map(level => ({ value: level, label: t(`model_effort.${level}`, level) })),
        ]} onChange={key => {
          const effort = efforts.find(level => level === key);
          onChange({ model: value.model, ...(value.provider ? { provider: value.provider } : {}), ...(effort ? { effort } : {}) });
        }} />
    )}
  </span>;
}

type VoicePhase = 'idle' | 'starting' | 'active' | 'stopping';

function voiceError(cause: unknown, t: T): string {
  const name = cause instanceof Error ? cause.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    if (/^Win/i.test(navigator.platform)) return t('chat.stt.error_permission_windows');
    if (/^Mac/i.test(navigator.platform)) return t('chat.stt.error_permission_macos');
    return t('chat.stt.error_permission_generic', '无法访问麦克风。');
  }
  if (name === 'NotFoundError') return t('chat.stt.error_no_mic', '未检测到麦克风设备。');
  return t('chat.stt.error_generic', '语音输入失败');
}

export function useBotVoice({ t, scopeKey, disabled, onText }: {
  t: T;
  scopeKey: string;
  disabled: boolean;
  onText: (text: string) => void;
}) {
  const lease = useRef<ReturnType<typeof openComposerVoice> | null>(null);
  const callbacks = useRef({ onText, t });
  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [partial, setPartial] = useState('');
  const [error, setError] = useState('');

  useLayoutEffect(() => { callbacks.current = { onText, t }; }, [onText, t]);
  const cancelLease = useCallback(() => {
    const current = lease.current;
    lease.current = null;
    current?.cancel();
  }, []);
  const cancel = useCallback(() => {
    cancelLease();
    setPhase('idle');
    setPartial('');
    setError('');
  }, [cancelLease]);

  useLayoutEffect(() => {
    cancel();
    return cancelLease;
  }, [cancel, cancelLease, disabled, scopeKey]);

  const toggle = useCallback(() => {
    if (disabled || phase === 'starting' || phase === 'stopping') return;
    if (lease.current) {
      setPhase('stopping');
      void lease.current.stop();
      return;
    }
    setPartial('');
    setError('');
    setPhase('starting');
    const active = openComposerVoice({
      onPartial: text => { if (lease.current === active) setPartial(text); },
      onFinal: text => {
        if (lease.current !== active) return;
        lease.current = null;
        setPartial('');
        setPhase('idle');
        if (text.trim()) callbacks.current.onText(text);
      },
      onError: cause => {
        if (lease.current !== active) return;
        lease.current = null;
        setPartial('');
        setPhase('idle');
        setError(voiceError(cause, callbacks.current.t));
      },
    });
    lease.current = active;
    void active.ready.then(() => {
      if (lease.current === active) setPhase('active');
    });
  }, [disabled, phase]);

  return {
    toggle, cancel, partial, error,
    active: phase === 'active',
    busy: phase === 'starting' || phase === 'stopping',
  };
}
