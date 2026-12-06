import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useI18n } from '@/lib/i18n';
import { useToastStore } from '@/stores/toast-store';

export function ToastViewport() {
  const { t } = useI18n();
  const items = useToastStore((s) => s.items);
  const dismiss = useToastStore((s) => s.dismiss);

  if (items.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed right-5 bottom-5 z-[var(--z-overlay)] flex flex-col items-end gap-2"
    >
      {items.map((item) => (
        <div
          key={item.id}
          role="status"
          className={cn(
            'animate-appear pointer-events-auto flex max-w-sm items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-[12.5px] font-medium shadow-[var(--shadow-md)] backdrop-blur-md',
            'border-[var(--border-default)] bg-[var(--bg-elevated)]/95 text-[var(--text-primary)]',
          )}
        >
          {item.tone === 'success' && <CheckCircle2 size={15} className="shrink-0 text-[var(--status-success)]" />}
          {item.tone === 'info' && <Info size={15} className="shrink-0 text-[var(--status-info)]" />}
          {item.tone === 'error' && <AlertCircle size={15} className="shrink-0 text-[var(--status-danger)]" />}
          <span className="leading-snug">{item.message}</span>
          <button
            type="button"
            onClick={() => dismiss(item.id)}
            className="ml-1 rounded-md p-0.5 text-[var(--text-faint)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors"
            aria-label={t('common.close')}
          >
            <X size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}
