import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookMarked, Camera, Check, FileOutput, Globe } from 'lucide-react';
import { cogseedApi } from '@/api/client';
import { queryKeys, useBotRules } from '@/api/queries';
import type { PersonalBotThreadTaskItem } from '@/api/types';
import type { EvidenceAsset } from '@/api/workbench-types';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { useI18n } from '@/lib/i18n';

export function TaskEvidence({ botId, task }: { botId: string; task: PersonalBotThreadTaskItem }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const evidence = useQuery({ queryKey: ['task-evidence', botId, task.id], queryFn: () => cogseedApi.getTaskEvidence(task.id) });
  const { data: rules = [] } = useBotRules(botId);
  const confirm = useMutation({
    mutationFn: (asset: EvidenceAsset) => cogseedApi.confirmRule({
      agentId: botId, sourceTaskId: task.id, purpose: task.title, assetId: asset.assetId, assetVersion: asset.assetVersion,
    }),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.rules(botId) }),
  });
  const open = useMutation({ mutationFn: (path: string) => cogseedApi.openEvidenceFile(task.cid, path) });

  if (evidence.error) {
    return (
      <div className="flex items-center justify-between gap-2 text-xs">
        <p role="alert" className="truncate">{evidence.error.message}</p>
        <Button size="xs" onClick={() => void evidence.refetch()}>{t('common.retry')}</Button>
      </div>
    );
  }
  const data = evidence.data;
  if (!data) return <p role="status" className="text-xs text-[var(--text-muted)]">{t('common.loading')}</p>;
  if (data.unavailable) return <p className="text-xs text-[var(--text-muted)]">{t('evidence.unavailable')} · {data.unavailable}</p>;
  const { pages, snapshots, publishes, assets } = data;
  if (!pages.length && !snapshots.length && !publishes.length && !assets.length) {
    return <p className="text-xs text-[var(--text-muted)]">{t('evidence.empty')}</p>;
  }

  return (
    <div className="space-y-3 break-words text-xs text-[var(--text-secondary)]">
      {pages.length > 0 && (
        <section className="space-y-1.5">
          <h4 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-faint)]">
            <Globe size={11} />
            <span>{t('evidence.pages')}</span>
          </h4>
          <ul className="space-y-1">
            {pages.map((page, i) => (
              <li key={i} className="truncate rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-secondary)]">
                {page.url}
              </li>
            ))}
          </ul>
        </section>
      )}

      {snapshots.length > 0 && (
        <section className="space-y-1.5">
          <h4 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-faint)]">
            <Camera size={11} />
            <span>{t('evidence.snapshots')}</span>
          </h4>
          <ul className="flex flex-wrap gap-1.5">
            {snapshots.map((shot, i) => (
              <li key={i}>
                {shot.kind === 'snapshot' ? (
                  <Badge tone="neutral">{t('evidence.snapshot')}</Badge>
                ) : shot.path && shot.exists ? (
                  <Button variant="secondary" size="xs" title={shot.path} onClick={() => open.mutate(shot.path!)}>
                    {shot.path.split(/[\\/]/).pop()}
                  </Button>
                ) : (
                  <span className="text-[11px] text-[var(--text-muted)]">{shot.path} · {t('evidence.missing')}</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {publishes.length > 0 && (
        <section className="space-y-1.5">
          <h4 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-faint)]">
            <FileOutput size={11} />
            <span>{t('evidence.publishes')}</span>
          </h4>
          <ul className="space-y-1">
            {publishes.map((file, i) => (
              <li key={i} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5">
                <span className="truncate font-mono text-[11px] text-[var(--text-primary)]">{file.path}</span>
                <span className="flex items-center gap-1.5">
                  <Badge tone={file.status === 'added' ? 'success' : file.status === 'skipped' ? 'neutral' : 'danger'}>
                    {file.status}
                  </Badge>
                  {file.reason && <span className="text-[11px] text-[var(--text-muted)]">{file.reason}</span>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {assets.length > 0 && (
        <section className="space-y-1.5">
          <h4 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-faint)]">
            <BookMarked size={11} />
            <span>{t('evidence.assets')}</span>
          </h4>
          <ul className="space-y-1.5">
            {assets.map((asset, i) => {
              const confirmed = rules.some(rule => !rule.revokedAt && rule.assetId === asset.assetId && rule.assetVersion === asset.assetVersion);
              return (
                <li key={i} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5">
                  <span className="font-mono text-[11px] text-[var(--text-primary)]">
                    {asset.assetId} <span className="text-[var(--text-faint)]">· {asset.assetVersion}</span>
                  </span>
                  {confirmed ? (
                    <Badge tone="success">
                      <Check size={10} />
                      {t('evidence.confirmed')}
                    </Badge>
                  ) : (
                    <Button size="xs" variant="secondary" onClick={() => confirm.mutate(asset)} disabled={confirm.isPending}>
                      {t('evidence.confirm')}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {(confirm.error || open.error) && <p role="alert">{(confirm.error ?? open.error)?.message}</p>}
    </div>
  );
}
