import { useMemo } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  BookOpenCheck,
  ExternalLink,
  Eye,
  FileText,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import type { PersonalBotSummary, ThreadFilter } from '@/api/types';
import { cogseedApi, hasElectronBridge } from '@/api/client';
import {
  useBotRoutines,
  useBotRules,
  useDelegationPeers,
  useRevokeRuleMutation,
  useThreadTasks,
} from '@/api/queries';
import { cn } from '@/lib/cn';
import { useI18n } from '@/lib/i18n';
import { useShellStore, type InspectorTab } from '@/stores/shell-store';
import { Badge } from '@/components/ui/Badge';
import { ArtifactPreview } from './ArtifactPreview';
import { InspectorRoutines } from './InspectorRoutines';
import { InspectorTask } from './InspectorTask';
import { InspectorHistory } from './InspectorHistory';
import { ResizeHandle } from '@/components/layout/ResizeHandle';
import { Button } from '@/components/ui/Button';

export function InspectorPanel({ bot }: { bot: PersonalBotSummary }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const inspectorTab = useShellStore((s) => s.inspectorTab);
  const setInspectorTab = useShellStore((s) => s.setInspectorTab);
  const inspectorWidth = useShellStore((s) => s.inspectorWidth);
  const toggleInspector = useShellStore((s) => s.toggleInspector);
  const previewArtifact = useShellStore((s) => s.previewArtifact);
  const openArtifactPreview = useShellStore((s) => s.openArtifactPreview);
  const closeArtifactPreview = useShellStore((s) => s.closeArtifactPreview);
  const spaceId = useShellStore((s) => s.spaceByBot[bot.agent_id] ?? null);
  const filterMode = useShellStore((s) => s.filterModeByBot[bot.agent_id] ?? 'all-readable-spaces');

  const filter: ThreadFilter = useMemo(
    () =>
      filterMode === 'current-space'
        ? { kind: 'current-space', spaceId }
        : { kind: 'all-readable-spaces' },
    [filterMode, spaceId],
  );

  const tasksQuery = useThreadTasks(bot.agent_id, filter);
  const rulesQuery = useBotRules(bot.agent_id);
  const routinesQuery = useBotRoutines(bot.agent_id);
  const peersQuery = useDelegationPeers();

  const revokeRule = useRevokeRuleMutation(bot.agent_id);

  const tasks = tasksQuery.data ?? [];
  const rules = rulesQuery.data ?? [];
  const routines = routinesQuery.data ?? [];

  const allArtifacts = tasks.flatMap(task => (task.published_files?.filter(f => ['added', 'modified'].includes(f.status)).map(f => f.path) ?? task.artifacts ?? []).map(path => ({
    taskId: task.id, taskCid: task.cid, taskTitle: task.title, path,
  })));
  const desktop = hasElectronBridge();
  const openFile = useMutation({
    mutationFn: (item: (typeof allArtifacts)[number]) => cogseedApi.openEvidenceFile(item.taskCid, item.path),
  });

  const tabs: Array<{ id: InspectorTab; label: string; count?: number }> = [
    { id: 'tasks', label: t('inspector.tasks'), count: tasks.length },
    { id: 'rules', label: t('inspector.rules'), count: rules.filter((r) => !r.revokedAt).length },
    { id: 'routines', label: t('inspector.routines'), count: routines.length },
    { id: 'artifacts', label: t('inspector.artifacts'), count: allArtifacts.length },
    { id: 'history', label: t('inspector.history') },
  ];

  const handleRefresh = () => {
    if (inspectorTab === 'history') {
      for (const key of ['checkpoints', 'branches']) void client.refetchQueries({ queryKey: [key], type: 'active' });
      void client.invalidateQueries({ queryKey: ['thread-page', bot.agent_id] });
      void tasksQuery.refetch();
      return;
    }
    void tasksQuery.refetch();
    void rulesQuery.refetch();
    void routinesQuery.refetch();
  };

  return (
    <aside
      style={{ width: inspectorWidth }}
      className="workbench-panel floating-canvas flex h-full shrink-0 flex-col overflow-hidden"
    >
      <ResizeHandle panel="inspector" />
      <div className="flex h-[var(--titlebar-h)] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4">
        <span className="text-[13px] font-semibold tracking-tight text-[var(--text-primary)]">
          {inspectorTab === 'artifacts' && previewArtifact ? t('artifact.canvas_title') : t('thread.inspector')}
        </span>
        <div className="flex items-center gap-0.5">
          <Button variant="ghost" size="icon" onClick={handleRefresh} title={t('inspector.refresh')}>
            <RefreshCw className="h-3.5 w-3.5" />
          </Button>
          <Button variant="ghost" size="icon" onClick={() => toggleInspector(false)} title={t('common.close')}>
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Horizontal Underline Tab Bar */}
      <div className="flex items-center gap-1 overflow-x-auto border-b border-[var(--border-subtle)] px-3">
        {tabs.map((tab) => {
          const active = inspectorTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              aria-pressed={active}
              onClick={() => setInspectorTab(tab.id)}
              className={cn(
                'relative inline-flex items-center gap-1.5 whitespace-nowrap px-2 py-2.5 text-[12px] font-medium transition-colors',
                active
                  ? 'text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]',
              )}
            >
              <span>{tab.label}</span>
              {typeof tab.count === 'number' && tab.count > 0 && (
                <span className={cn(
                  'rounded-full px-1.5 py-0.25 text-[10px] tabular-nums',
                  active ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]' : 'bg-[var(--bg-inset)] text-[var(--text-muted)]',
                )}>
                  {tab.count}
                </span>
              )}
              {active && (
                <span className="absolute inset-x-1.5 bottom-0 h-[2px] rounded-full bg-[var(--accent)]" />
              )}
            </button>
          );
        })}
      </div>

      {/* Inline Artifact Canvas when an artifact is focused */}
      {inspectorTab === 'artifacts' && previewArtifact ? (
        <ArtifactPreview
          key={previewArtifact.id}
          artifact={previewArtifact}
          onBack={closeArtifactPreview}
          onOpenDesktop={
            desktop && previewArtifact.taskCid && previewArtifact.filePath
              ? () => openFile.mutate({
                  taskId: previewArtifact.id,
                  taskCid: previewArtifact.taskCid!,
                  taskTitle: previewArtifact.title,
                  path: previewArtifact.filePath!,
                })
              : undefined
          }
        />
      ) : (
        <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
          {inspectorTab === 'history' && <InspectorHistory botId={bot.agent_id} filter={filter} />}
          {inspectorTab === 'tasks' && (
            <>
              {tasksQuery.error ? <p role="alert">{tasksQuery.error.message}</p> : tasksQuery.isLoading
                ? <p role="status" className="text-xs text-[var(--text-muted)]">{t('common.loading')}</p> : tasks.length === 0 ? (
                <EmptyHint text={t('inspector.empty_tasks')} />
              ) : (
                tasks.map(task => <InspectorTask key={task.id} botId={bot.agent_id} task={task} peers={peersQuery.data ?? []} />)
              )}
            </>
          )}

          {inspectorTab === 'rules' && (
            <>
              {rules.length === 0 ? (
                <EmptyHint text={t('inspector.empty_rules')} />
              ) : (
                rules.map((rule) => (
                  <div
                    key={rule.ruleId}
                    className={cn(
                      'rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-code)]/70 p-3.5 transition-colors hover:border-[var(--border-default)]',
                      rule.revokedAt && 'opacity-55',
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5 text-[12.5px] font-medium text-[var(--text-primary)]">
                        <BookOpenCheck className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                        <span className="truncate">{rule.assetId}</span>
                      </div>
                      <Badge tone={rule.revokedAt ? 'neutral' : 'success'}>
                        {rule.revokedAt ? t('inspector.revoked') : rule.assetVersion}
                      </Badge>
                    </div>
                    <p className="mt-2 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                      {rule.purpose}
                    </p>
                    {!rule.revokedAt && (
                      <div className="mt-2.5 flex justify-end border-t border-[var(--border-subtle)] pt-2">
                        <Button
                          variant="ghost"
                          size="xs"
                          disabled={revokeRule.isPending}
                          onClick={() => revokeRule.mutate(rule.ruleId)}
                        >
                          <Trash2 className="h-3 w-3" />
                          {t('inspector.revoke')}
                        </Button>
                      </div>
                    )}
                  </div>
                ))
              )}
            </>
          )}

          {inspectorTab === 'routines' && <InspectorRoutines botId={bot.agent_id} routines={routines} />}

          {inspectorTab === 'artifacts' && (
            <>
              {tasksQuery.error ? <p role="alert">{tasksQuery.error.message}</p> : tasksQuery.isLoading
                ? <p role="status" className="text-xs text-[var(--text-muted)]">{t('common.loading')}</p> : allArtifacts.length === 0 ? (
                <EmptyHint text={t('inspector.empty_artifacts')} />
              ) : (
                allArtifacts.map((item) => {
                  const filename = item.path.split(/[\\/]/).pop() ?? item.path;
                  return (
                    <button
                      type="button"
                      key={`${item.taskId}-${item.path}`}
                      title={item.path}
                      disabled={desktop ? openFile.isPending : false}
                      onClick={() => {
                        if (desktop) {
                          openFile.mutate(item);
                        } else {
                          openArtifactPreview({
                            id: `${item.taskId}-${item.path}`,
                            title: filename,
                            subtitle: item.taskTitle,
                            kind: 'markdown',
                            content: `# ${filename}\n\n> ${item.taskTitle}\n\n- **路径**: \`${item.path}\`\n- **状态**: 已交付至当前工作空间\n\n可在桌面应用中直接打开完整本地文件，或点击任意助手回复右上角的「画布预览」将长文本与代码展开到此画布。`,
                            taskCid: item.taskCid,
                            filePath: item.path,
                          });
                        }
                      }}
                      className="flex w-full items-center gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-code)]/70 p-2.5 text-left transition-all hover:border-[var(--accent)]/40 hover:bg-[var(--bg-surface)] hover:shadow-[var(--shadow-xs)] disabled:opacity-65"
                    >
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                        <FileText className="h-4 w-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                          {filename}
                        </span>
                        <span className="block truncate text-[11px] text-[var(--text-muted)]">
                          {item.taskTitle}
                        </span>
                      </span>
                      {desktop ? (
                        <ExternalLink size={13} className="shrink-0 text-[var(--text-muted)]" />
                      ) : (
                        <Eye size={13} className="shrink-0 text-[var(--accent)]" />
                      )}
                    </button>
                  );
                })
              )}

              {!desktop && allArtifacts.length > 0 && (
                <p className="px-1 text-[11.5px] text-[var(--text-muted)]">{t('inspector.artifact_desktop')}</p>
              )}
              {openFile.error && (
                <p role="alert" className="break-words px-1 text-xs">
                  {t('inspector.artifact_failed', { path: openFile.variables.path, reason: openFile.error.message })}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </aside>
  );
}

function EmptyHint({ text }: { text: string }) {
  return (
    <div className="rounded-xl border border-dashed border-[var(--border-default)] px-4 py-8 text-center text-[12.5px] text-[var(--text-muted)]">
      {text}
    </div>
  );
}
