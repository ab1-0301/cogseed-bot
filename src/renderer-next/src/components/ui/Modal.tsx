import React, { useId, useLayoutEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/cn';
import { Button } from './Button';

export function DialogLayer({ onClose, children, ...props }: React.HTMLAttributes<HTMLDivElement> & { onClose: () => void }) {
  const container = useRef<HTMLDivElement>(null);
  const opener = useRef(document.activeElement);
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const node = container.current!;
    const previous = opener.current;
    if (!node.contains(document.activeElement)) node.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || (e.key !== 'Escape' && e.key !== 'Tab')) return;
      const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]');
      if (dialogs[dialogs.length - 1] !== node) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        close.current();
        return;
      }
      const controls = node.querySelectorAll<HTMLElement>(
        'button:enabled, input:enabled:not([type="hidden"]), textarea:enabled, select:enabled, a[href], [tabindex="0"]',
      );
      const first = controls[0] ?? node;
      const last = controls[controls.length - 1] ?? node;
      if (!node.contains(document.activeElement) || document.activeElement === (e.shiftKey ? first : last) ||
          (e.shiftKey && document.activeElement === node)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return <div {...props} ref={container} role="dialog" aria-modal="true" tabIndex={-1}
    onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>{children}</div>;
}

export function Modal({
  open,
  onClose,
  title,
  description,
  size = 'md',
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  size?: 'md' | 'lg';
  children: React.ReactNode;
}) {
  const { t } = useI18n();
  const titleId = useId();
  if (!open) return null;

  return (
    <DialogLayer
      className="fixed inset-0 z-[var(--z-overlay)] flex items-center justify-center bg-black/40 backdrop-blur-[3px] p-4"
      aria-labelledby={titleId}
      onClose={onClose}
    >
      <div
        className={cn(
          'animate-appear w-full overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--bg-elevated)] shadow-[var(--shadow-lg)]',
          size === 'lg' ? 'max-w-xl' : 'max-w-md',
        )}
      >
        <div className="flex items-start justify-between gap-3 px-5 pt-4.5 pb-3.5 border-b border-[var(--border-subtle)]">
          <div className="min-w-0">
            <h2 id={titleId} className="text-[15px] font-semibold tracking-tight text-[var(--text-primary)]">
              {title}
            </h2>
            {description && (
              <p className="mt-0.5 text-[12.5px] text-[var(--text-muted)] leading-relaxed">{description}</p>
            )}
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label={t('common.close')}>
            <X className="h-4 w-4" />
          </Button>
        </div>
        <div className="max-h-[75vh] overflow-y-auto p-5">{children}</div>
      </div>
    </DialogLayer>
  );
}
