import { useRef } from 'react';
import { elicitationContent, ElicitationFields } from './ElicitationFields';
import { ShieldAlert, Terminal, Trash2, Plug } from 'lucide-react';
import { useI18n } from '@/lib/i18n';
import { useApprovalStore, type PendingApproval } from '@/stores/approval-store';
import { Button } from '@/components/ui/Button';

export function InlineApprovalCard({ item }: { item: PendingApproval }) {
  const { t } = useI18n();
  const resolveApproval = useApprovalStore((s) => s.resolveApproval);

  const form = useRef<HTMLFormElement>(null);
  const kindMeta = {
    bash: { icon: <Terminal className="h-4 w-4" />, label: t('approval.title_bash'), allowAlways: item.persistable !== false },
    bridge: { icon: <Plug className="h-4 w-4" />, label: t('approval.title_bridge'), allowAlways: true },
    delete_file: { icon: <Trash2 className="h-4 w-4" />, label: t('approval.title_delete'), allowAlways: false },
    action: { icon: <ShieldAlert className="h-4 w-4" />, label: t('approval.title_action'), allowAlways: item.persistable },
  }[item.kind];

  return (
    <div className="rounded-xl border border-[var(--status-warn)]/35 bg-[var(--status-warn-soft)]/70 p-3.5 shadow-[var(--shadow-xs)]">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--status-warn)]/15 text-[var(--status-warn)]">
          {kindMeta.icon}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
              {kindMeta.label}
            </span>
            {item.agentName && (
              <span className="text-[11px] text-[var(--text-muted)]">{item.agentName}</span>
            )}
          </div>
          <p className="mt-1 text-[13px] font-medium text-[var(--text-primary)] break-words">
            {item.title}
          </p>
          {item.command && (
            <pre className="mt-2 rounded-lg bg-[var(--bg-surface)] px-3 py-2 text-[12px] font-mono text-[var(--text-primary)] border border-[var(--border-subtle)] overflow-x-auto">
              {item.command}
            </pre>
          )}
          {item.detail && (
            <p className="mt-1 text-[12px] text-[var(--text-secondary)]">{item.detail}</p>
          )}
          {item.requestedSchema && <form ref={form} onSubmit={event => event.preventDefault()}>
            <fieldset disabled={item.submitting}><ElicitationFields schema={item.requestedSchema} /></fieldset>
          </form>}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              size="xs"
              disabled={item.submitting}
              onClick={() => {
                if (form.current && !form.current.reportValidity()) return;
                const content = form.current && item.requestedSchema ? elicitationContent(form.current, item.requestedSchema) : undefined;
                void resolveApproval(item.id, 'allow_once', content);
              }}
            >
              {t('approval.allow_once')}
            </Button>
            {kindMeta.allowAlways && (
              <Button
                variant="secondary"
                size="xs"
                disabled={item.submitting}
                onClick={() => void resolveApproval(item.id, 'allow_always')}
              >
                {t('approval.allow_always')}
              </Button>
            )}
            <Button
              variant="danger"
              size="xs"
              disabled={item.submitting}
              onClick={() => void resolveApproval(item.id, 'deny')}
            >
              {t('approval.deny')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
