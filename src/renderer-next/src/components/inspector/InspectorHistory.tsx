import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GitBranch, RotateCcw } from 'lucide-react';
import { cogseedApi } from '@/api/client';
import type { BranchNode } from '@/api/history';
import { useThreadPage, useThreadTasks } from '@/api/queries';
import type { ThreadFilter } from '@/api/types';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { useI18n } from '@/lib/i18n';
import { useStreamStore } from '@/stores/stream-store';
import { toast } from '@/stores/toast-store';

const panel = 'space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3';
const muted = 'text-xs text-[var(--text-muted)]';
const alert = 'break-words text-xs text-[var(--status-danger)]';
const code = 'max-h-48 overflow-auto rounded-md bg-[var(--bg-code)] p-2 font-mono text-[11px]';
type Segment = 'checkpoints' | 'branches';

export function InspectorHistory({ botId, filter }: { botId: string; filter: ThreadFilter }) {
  const { t } = useI18n();
  const [segment, setSegment] = useState<Segment>('checkpoints');
  const page = useThreadPage(botId, filter);
  const tasks = useThreadTasks(botId, filter);
  const scopedTurn = (s: ReturnType<typeof useStreamStore.getState>) => {
    const turn = s.activeByBot[botId];
    return filter.kind === 'all-readable-spaces' || turn?.input.spaceId === filter.spaceId ? turn : undefined;
  };
  const liveCid = useStreamStore(s => scopedTurn(s)?.cid);
  const status = useStreamStore(s => scopedTurn(s)?.status);
  // Thread pages and tasks are both ordered newest first.
  const latestCid = useMemo(() => {
    for (const p of page.data?.pages ?? []) {
      const item = p.items.find(item => item.kind === 'message');
      if (item) return item.origin.conversationId;
    }
  }, [page.data]);
  const cid = liveCid ?? latestCid ?? (page.isPending ? undefined : tasks.data?.[0]?.cid);
  const busy = (!!status && status !== 'error') || !!tasks.data?.some(task => task.cid === cid &&
    ['created', 'queued', 'running', 'waiting_approval'].includes(task.status));
  const qc = useQueryClient();
  function refresh() {
    return Promise.all([
      qc.invalidateQueries({ queryKey: ['checkpoints', cid] }),
      qc.invalidateQueries({ queryKey: ['branches', cid] }),
      qc.invalidateQueries({ queryKey: ['thread-page', botId] }),
      qc.invalidateQueries({ queryKey: ['thread-tasks', botId] }),
    ]);
  }
  return <section className="min-w-0 space-y-3" aria-label={t('inspector.history')}>
    <div role="group" aria-label={t('inspector.history')} className="flex gap-1 rounded-lg bg-[var(--bg-inset)] p-1">
      {(['checkpoints', 'branches'] as const).map(value =>
        <Button key={value} size="xs" variant={segment === value ? 'secondary' : 'ghost'}
          className="flex-1 justify-center" aria-pressed={segment === value} onClick={() => setSegment(value)}>
          {t('history.' + value)}
        </Button>)}
    </div>
    {!cid && <p className={muted} role={page.error || tasks.error ? 'alert' : 'status'}>
      {page.error?.message ?? tasks.error?.message ?? t(page.isLoading || tasks.isLoading ? 'common.loading' : 'history.no_conversation')}
    </p>}
    {segment === 'checkpoints' && cid && <Checkpoints key={cid} cid={cid} busy={busy} refresh={refresh} />}
    {segment === 'branches' && <Branches key={cid} cid={cid} busy={busy} refresh={refresh} />}
  </section>;
}

type Actions = { busy: boolean; refresh: () => Promise<unknown> };

function Checkpoints({ cid, busy, refresh }: { cid: string } & Actions) {
  const { t, lang } = useI18n();
  const [diffId, setDiffId] = useState<string>();
  const [confirmId, setConfirmId] = useState<string>();
  const query = useQuery({ queryKey: ['checkpoints', cid], queryFn: () => cogseedApi.listCheckpoints(cid) });
  const revert = useMutation({
    mutationFn: (id: string) => cogseedApi.revertCheckpoint(cid, id),
    onSuccess: ({ safety }) => {
      setConfirmId(undefined);
      toast.success(t('history.reverted', { snapshot: safety.checkpointId.slice(0, 7) }));
      return refresh();
    },
  });
  const locked = busy || revert.isPending;
  return <>
    {query.isLoading && <p role="status" className={muted}>{t('common.loading')}</p>}
    {query.error && <p role="alert" className={alert}>{query.error.message}</p>}
    {query.data?.length === 0 && <p className={muted}>{t('history.empty_checkpoints')}</p>}
    {query.data?.map(snapshot => {
      const id = snapshot.checkpointId;
      return <article key={id} className={panel}>
        <div className="flex flex-wrap items-center justify-between gap-1">
          <Badge>{snapshot.label}</Badge>
          <time className={muted} dateTime={snapshot.createdAt}>{new Date(snapshot.createdAt).toLocaleString(lang)}</time>
        </div>
        <p className={muted}><code>{snapshot.treeHash.slice(0, 7)}</code> · {t('history.changed_files', { n: snapshot.changedFiles })}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="xs" aria-expanded={diffId === id} onClick={() => setDiffId(diffId === id ? undefined : id)}>
            {t('history.diff')}
          </Button>
          <Button size="xs" variant="ghost" disabled={locked} onClick={() => { revert.reset(); setConfirmId(id); }}>
            <RotateCcw size={12} />{t('history.revert')}
          </Button>
        </div>
        {diffId === id && <CheckpointDiff cid={cid} id={id} />}
        {confirmId === id && <div className="space-y-2 rounded-md bg-[var(--status-warn-soft)] p-2">
          <p className="text-xs">{t('history.confirm_hint')}</p>
          <div className="flex gap-2">
            <Button size="xs" variant="danger" disabled={locked} onClick={() => revert.mutate(id)}>
              {t(revert.isPending ? 'common.loading' : 'history.confirm_revert')}
            </Button>
            <Button size="xs" disabled={revert.isPending} onClick={() => setConfirmId(undefined)}>{t('common.cancel')}</Button>
          </div>
          {revert.error && <p role="alert" className={alert}>{revert.error.message}</p>}
        </div>}
      </article>;
    })}
  </>;
}

function CheckpointDiff({ cid, id }: { cid: string; id: string }) {
  const { t } = useI18n();
  const { data, error, isLoading } = useQuery({
    queryKey: ['checkpoints', cid, 'diff', id], queryFn: () => cogseedApi.diffCheckpoint(cid, id), staleTime: 0,
  });
  if (error) return <p role="alert" className={alert}>{error.message}</p>;
  if (isLoading || !data) return <p role="status" className={muted}>{t('common.loading')}</p>;
  if (!data.files.length) return <p className={muted}>{t('history.no_changes')}</p>;
  return <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2">
    <ul className="max-h-36 space-y-1 overflow-y-auto">
      {data.files.map(file => <li key={file.path} className="flex flex-wrap items-center gap-1.5 text-xs">
        <Badge tone={({ added: 'success', modified: 'warn', deleted: 'danger' } as const)[file.status]}>
          {t('history.' + file.status)}
        </Badge>
        <code className="break-all">{file.path}</code>
        {file.additions !== null && <span className="text-[var(--status-success)]">+{file.additions}</span>}
        {file.deletions !== null && <span className="text-[var(--status-danger)]">−{file.deletions}</span>}
      </li>)}
    </ul>
    {data.truncated && <p role="status" className="text-xs text-[var(--status-warn)]">{t('history.truncated')}</p>}
    {data.patch && <pre tabIndex={0} className={code}>{data.patch}</pre>}
  </div>;
}

// Iterative preorder preserves parent-child order even for long transcripts.
function branchRows(nodes: BranchNode[]) {
  const children = new Map<string | null, BranchNode[]>();
  for (const node of nodes) {
    const siblings = children.get(node.parentId);
    if (siblings) siblings.push(node);
    else children.set(node.parentId, [node]);
  }
  const stack = (children.get(null) ?? []).map(node => ({ node, depth: 0 })).reverse();
  const rows = [];
  while (stack.length) {
    const { node, depth } = stack.pop()!;
    const next = children.get(node.id) ?? [];
    rows.push({ node, depth, forks: next.length });
    for (let i = next.length - 1; i >= 0; i--) {
      stack.push({ node: next[i]!, depth: depth + 1 });
    }
  }
  return rows;
}

function Branches({ cid, busy, refresh }: { cid?: string } & Actions) {
  const { t, lang } = useI18n();
  const query = useQuery({
    queryKey: ['branches', cid], queryFn: () => cogseedApi.listBranches(cid!), enabled: !!cid,
  });
  const rows = useMemo(() => branchRows(query.data?.nodes ?? []), [query.data]);
  const compact = useMutation({
    mutationFn: () => cogseedApi.compactConversation(cid!),
    onSuccess: result => {
      if (!result.compacted) { toast.info(t('history.already_compact')); return; }
      toast.success(t('history.compacted', { n: result.tokenEstimate }));
      return refresh();
    },
  });
  const checkout = useMutation({
    mutationFn: (messageId: string) => cogseedApi.checkoutBranch(cid!, messageId),
    onSuccess: () => {
      toast.success(t('history.checked_out'));
      return refresh();
    },
  });
  const locked = !cid || busy || compact.isPending || checkout.isPending;
  const error = query.error ?? compact.error ?? checkout.error;
  return <>
    <div className="flex justify-end">
      <Button size="xs" disabled={locked} onClick={() => compact.mutate()}>
        {t(compact.isPending ? 'common.loading' : 'history.compact')}
      </Button>
    </div>
    {error && <p role="alert" className={alert}>{error.message}</p>}
    {query.isLoading && <p role="status" className={muted}>{t('common.loading')}</p>}
    {query.data && !rows.length && <p className={muted}>{t('history.empty_branches')}</p>}
    <ol className="space-y-1.5">
      {rows.map(({ node, depth, forks }) => {
        const active = node.id === query.data?.activeLeafId;
        return <li key={node.id} aria-level={depth + 1} aria-current={active || undefined} style={{ marginInlineStart: Math.min(depth, 5) * 10 }}
          className="space-y-1 border-l-2 border-[var(--border-default)] py-1.5 pl-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-medium">{['assistant', 'user', 'system'].includes(node.role) ? t('history.role_' + node.role) : node.role}</span>
            {active && <Badge tone="accent">{t('history.active')}</Badge>}
            {forks > 1 && <Badge><GitBranch size={11} />{t('history.forks', { n: forks })}</Badge>}
          </div>
          <p className="break-words text-xs text-[var(--text-secondary)]">{node.preview}</p>
          <div className="flex flex-wrap items-center justify-between gap-1">
            {node.createdAt && <time className={muted} dateTime={node.createdAt}>{new Date(node.createdAt).toLocaleString(lang)}</time>}
            {!active && <Button size="xs" variant="ghost" disabled={locked} onClick={() => checkout.mutate(node.id)}>
              {t(checkout.isPending && checkout.variables === node.id ? 'common.loading' : 'history.checkout')}
            </Button>}
          </div>
        </li>;
      })}
    </ol>
  </>;
}
