import { useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, Plus, Shield, ShieldAlert, ShieldCheck, Trash2, User } from 'lucide-react';
import { cogseedApi, ipcOnPush } from '@/api/client';
import {
  localExecModes,
  type DownloadState,
  type LocalExecMode,
  type PermissionRuleItem,
  type UpdateState,
} from '@/api/settings';
import { queryKeys, useAppEnv, useSpaces, useUserProfile } from '@/api/queries';
import { cn } from '@/lib/cn';
import { useI18n } from '@/lib/i18n';
import { toast } from '@/stores/toast-store';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Select } from '@/components/ui/Select';

const POLICY_META: Record<LocalExecMode, { tone: 'success' | 'neutral' | 'warn'; icon: typeof ShieldCheck }> = {
  workspace_approval: { tone: 'success', icon: ShieldCheck },
  all_files_approval: { tone: 'neutral', icon: Shield },
  all_files_auto: { tone: 'warn', icon: ShieldAlert },
};

export function LocalExecutionControl() {
  const { t } = useI18n();
  const client = useQueryClient();
  const queryKey = ['local-exec'];
  const current = useQuery({ queryKey, queryFn: cogseedApi.getLocalExec });
  const save = useMutation({
    mutationFn: cogseedApi.setLocalExecMode,
    onSuccess: (state) => {
      client.setQueryData(queryKey, state);
      toast.success(t('settings.saved_toast'));
    },
  });

  const activeMode = current.data?.mode;

  return (
    <div className="settings-card p-5 space-y-4">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div className="min-w-0">
          <div className="text-[14px] font-semibold text-[var(--text-primary)]">{t('settings.exec_mode')}</div>
          <div className="mt-0.5 text-[12px] text-[var(--text-muted)]">{t('settings.exec_mode_desc')}</div>
        </div>
        <Select
          className="w-full shrink-0 sm:w-64"
          ariaLabel={t('settings.exec_mode')}
          value={activeMode ?? ''}
          placeholder={t('common.loading')}
          disabled={!current.data || save.isPending}
          options={localExecModes.map((mode) => ({ value: mode, label: t(`exec.${mode}`) }))}
          onChange={(mode) => save.mutate(mode as LocalExecMode)}
          align="right"
        />
      </div>

      {/* 3 Visual Policy Cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {localExecModes.map((mode) => {
          const selected = activeMode === mode;
          const { tone, icon: Icon } = POLICY_META[mode];
          return (
            <button
              key={mode}
              type="button"
              disabled={!current.data || save.isPending}
              onClick={() => save.mutate(mode)}
              className={cn(
                'flex flex-col items-start gap-2 rounded-xl border p-3.5 text-left transition-colors disabled:opacity-55',
                selected
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50 ring-1 ring-[var(--accent-ring)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-code)]/55 hover:border-[var(--border-default)] hover:bg-[var(--bg-surface)]',
              )}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span className={cn(
                  'flex h-7 w-7 items-center justify-center rounded-lg',
                  selected ? 'bg-[var(--accent)] text-white' : 'bg-[var(--bg-inset)] text-[var(--text-muted)]',
                )}>
                  <Icon size={14} />
                </span>
                <Badge tone={tone}>{t(`exec.${mode}_tag`)}</Badge>
              </div>
              <div className="text-[12.5px] font-semibold leading-snug text-[var(--text-primary)]">
                {t(`exec.${mode}`)}
              </div>
              <p className="text-[11.5px] leading-relaxed text-[var(--text-muted)]">
                {t(`exec.${mode}_desc`)}
              </p>
            </button>
          );
        })}
      </div>

      {(current.error || save.error) && (
        <p role="alert" className="text-xs">{(current.error ?? save.error)?.message}</p>
      )}
    </div>
  );
}

export function PermissionRulesSection() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const queryKey = ['permission-rules'];
  const query = useQuery({ queryKey, queryFn: () => cogseedApi.listPermissionRules() });
  const spaces = useSpaces();
  const [spaceId, setSpaceId] = useState('');

  const [tool, setTool] = useState<PermissionRuleItem['tool']>('bash');
  const [pattern, setPattern] = useState('');
  const [effect, setEffect] = useState<PermissionRuleItem['effect']>('allow');

  const add = useMutation({
    mutationFn: () => cogseedApi.upsertPermissionRule({ tool, pattern: pattern.trim(), effect,
      ...(spaceId ? { scope: 'space', scopeId: spaceId } : { scope: 'global' }) }),
    onSuccess: () => {
      setPattern('');
      toast.success(t('settings.saved_toast'));
      void qc.invalidateQueries({ queryKey });
    },
  });

  const remove = useMutation({
    mutationFn: cogseedApi.deletePermissionRule,
    onSuccess: () => void qc.invalidateQueries({ queryKey }),
  });

  return (
    <div className="settings-card p-5 space-y-4">
      <div>
        <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">{t('security.rules_title')}</h3>
        <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">{t('security.rules_desc')}</p>
      </div>

      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (pattern.trim()) add.mutate();
        }}
      >
        <Select<PermissionRuleItem['tool']>
          className="w-32"
          ariaLabel={t('security.rule_tool')}
          value={tool}
          options={(['bash', 'file', 'delete_file', 'bridge', 'skill'] as const)
            .map(value => ({ value, label: t(`security.tool_${value}`) }))}
          onChange={setTool}
        />
        <input
          value={pattern}
          onChange={(e) => setPattern(e.target.value)}
          placeholder={t('security.pattern_hint')}
          aria-label={t('security.pattern')}
          className="field h-8 min-w-28 flex-1 font-mono text-[12.5px]"
        />
        <Select<PermissionRuleItem['effect']>
          className="w-full sm:w-28 shrink-0"
          ariaLabel={t('security.rule_effect')}
          value={effect}
          options={(['allow', 'ask', 'deny'] as const).map(value => ({ value, label: t(`security.effect_${value}`) }))}
          onChange={setEffect}
          align="right"
        />
        <Select value={spaceId} onChange={setSpaceId} ariaLabel={t('security.rule_scope')} className="w-36"
          options={[{ value: '', label: t('security.scope_global') }, ...(spaces.data ?? []).map(s => ({ value: s.space_id, label: s.name }))]} />
        <Button type="submit" variant="secondary" size="sm" className="h-8" disabled={!pattern.trim() || add.isPending}>
          <Plus size={13.5} />
          {t('security.add_rule')}
        </Button>
      </form>

      {query.isLoading && <p role="status">{t('common.loading')}</p>}
      {[query.error, spaces.error, add.error, remove.error].map((error, i) => error &&
        <p key={i} role="alert" className="text-xs text-[var(--status-danger)]">{error.message}</p>)}
      {query.data?.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--border-default)] py-7 text-center text-[12px] text-[var(--text-muted)]">
          {t('security.rules_empty')}
        </div>
      ) : (
        <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-code)]/55">
          {query.data?.map((rule) => (
            <div key={rule.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Badge tone={({ allow: 'success', ask: 'warn', deny: 'danger' } as const)[rule.effect]}>
                  {t(`security.effect_${rule.effect}`)}
                </Badge>
                <Badge>{rule.scope === 'global' ? t('security.scope_global') : t(`security.scope_${rule.scope}`, {
                  name: (rule.scope === 'space' && spaces.data?.find(s => s.space_id === rule.scopeId)?.name) || rule.scopeId || '—',
                })}</Badge>
                <span className="rounded bg-[var(--bg-inset)] px-1.5 py-0.5 font-mono text-[10.5px] uppercase text-[var(--text-muted)]">
                  {rule.tool}
                </span>
                <span className="truncate font-mono text-[12px] text-[var(--text-primary)]">{rule.pattern}</span>
              </div>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 text-[var(--text-muted)] hover:text-[var(--status-danger)]"
                aria-label={t('common.delete')}
                disabled={remove.isPending}
                onClick={() => remove.mutate(rule.id)}
              >
                <Trash2 size={13} />
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function ProfileControl() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { data: user, error: readError } = useUserProfile();
  const [draft, setDraft] = useState<string>();
  const name = draft ?? user?.name ?? '';

  const save = useMutation({
    mutationFn: cogseedApi.saveUserName,
    onSuccess: () => {
      toast.success(t('settings.saved_toast'));
      return qc.invalidateQueries({ queryKey: queryKeys.user });
    },
  });

  const dirty = name.trim() !== (user?.name ?? '').trim();

  return (
    <div className="settings-card p-5 space-y-3.5">
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-inset)] text-[var(--text-secondary)]">
          <User size={16} />
        </span>
        <div className="min-w-0">
          <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">{t('settings.profile_title')}</h3>
          <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">{t('settings.profile_desc')}</p>
        </div>
      </div>

      <form
        className="flex flex-col gap-2.5 sm:flex-row sm:items-center"
        onSubmit={(e) => {
          e.preventDefault();
          if (dirty && !save.isPending) save.mutate(name.trim(), { onSuccess: () => setDraft(undefined) });
        }}
      >
        <input
          value={name}
          disabled={save.isPending}
          aria-label={t('settings.profile_title')}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={t('roster.local_workspace')}
          className="field h-8 flex-1"
        />
        <Button type="submit" variant={dirty ? 'primary' : 'secondary'} size="sm" className="h-8" disabled={!dirty || save.isPending}>
          <Check size={13.5} />
          {t('common.save')}
        </Button>
      </form>
      {(readError || save.error) && <p role="alert" className="text-xs">{(readError ?? save.error)?.message}</p>}
    </div>
  );
}

const updatesKey = ['app-updates'];
const autoKey = ['auto-updates'];

export function UpdateControls() {
  const { t, lang } = useI18n();
  const client = useQueryClient();
  const { data: env } = useAppEnv();
  const state = useQuery({ queryKey: updatesKey, queryFn: cogseedApi.getUpdateState, staleTime: 0 });
  const auto = useQuery({ queryKey: autoKey, queryFn: cogseedApi.getAutoStatus, staleTime: 0 });
  const action = useMutation({
    mutationFn: cogseedApi.runUpdate,
    onSettled: () => client.invalidateQueries({ queryKey: updatesKey }),
  });

  useEffect(() => {
    const refresh = () => { void client.invalidateQueries({ queryKey: updatesKey }); };
    const updateDownload = (patch: Partial<DownloadState>) => {
      client.setQueryData<UpdateState>(updatesKey, previous => previous && ({
        ...previous, download: { ...previous.download, ...patch },
      }));
    };
    const off = [
      ipcOnPush('updates:available', refresh),
      ipcOnPush('updates:progress', progress => {
        updateDownload({ ...progress, phase: 'downloading' });
      }),
      ipcOnPush('updates:download', download => {
        updateDownload(download);
        if (download.phase === 'idle') refresh();
      }),
      ipcOnPush('updates:auto', status => { client.setQueryData(autoKey, status); }),
    ];
    return () => off.forEach(unsubscribe => unsubscribe());
  }, [client]);

  if (!state.data) return <p className="settings-card p-5 text-xs text-[var(--text-muted)]" role={state.error ? 'alert' : 'status'}>{state.error?.message ?? t('common.loading')}</p>;
  const data = state.data;
  const automatic = auto.data?.state;
  const downloading = automatic === 'downloading' || data.download.phase === 'downloading';
  const verifying = data.download.phase === 'verifying';
  const automaticBusy = automatic === 'checking' || automatic === 'downloading' || automatic === 'downloaded';
  const percent = automatic === 'downloading' ? auto.data?.percent : data.download.total ? data.download.percent : undefined;
  const busy = action.isPending || downloading || verifying || automatic === 'checking';
  const install = automatic === 'downloaded' ? 'autoInstall' : (env?.platform === 'win32' || env?.platform === 'windows') ? 'install' : 'open';
  const error = action.error?.message ?? state.error?.message ?? auto.data?.message ?? data.download.error;
  const version = automatic === 'downloaded' ? auto.data?.version : data.state.latest_info?.latest_version;

  return (
    <div className="settings-card p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
            {t('updates.current', { version: data.current_version })}
          </span>
          {(data.has_update || automatic === 'downloaded') && version && (
            <Badge tone="accent">{t('updates.available', { version })}</Badge>
          )}
          {!!data.state.last_check_at && !data.has_update && !automaticBusy && (
            <span role="status"><Badge tone="success">{t('updates.current_release')}</Badge></span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Button size="xs" variant="secondary" disabled={busy || automatic === 'downloaded'} onClick={() => action.mutate('check')}>
            {t('updates.check')}
          </Button>
          {data.has_update && !data.install_ready && !automaticBusy && (
            <Button size="xs" variant="secondary" disabled={busy} onClick={() => action.mutate(data.download.phase === 'paused' ? 'resumeDownload' : 'download')}>
              {t('updates.download')}
            </Button>
          )}
          {(data.install_ready || automatic === 'downloaded') && !downloading && (
            <Button size="xs" variant="primary" disabled={busy || data.boot_guard?.unstable} onClick={() => action.mutate(install)}>
              {t(install === 'open' ? 'updates.open' : 'updates.install')}
            </Button>
          )}
        </div>
      </div>

      {busy && (
        <div role="status" className="space-y-1.5 text-xs text-[var(--text-secondary)]">
          <div className="flex items-center justify-between">
            <span>{t(downloading ? 'updates.downloading' : verifying ? 'updates.verifying' : 'common.loading')}</span>
            {downloading && percent !== undefined && <span className="tabular-nums">{(percent / 100).toLocaleString(lang, { style: 'percent' })}</span>}
          </div>
          {downloading && <progress aria-label={t('updates.downloading')} max={100} value={percent} className="block h-1.5 w-full accent-[var(--accent)]" />}
        </div>
      )}
      {error && <p role="alert" className="text-xs">{error}</p>}
      {data.boot_guard?.unstable && <p role="alert" className="text-xs">{t('updates.unstable')}</p>}
    </div>
  );
}
