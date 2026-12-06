import React from 'react';
import { cn } from '@/lib/cn';

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warn' | 'danger' | 'info';

const TONE_MAP: Record<BadgeTone, string> = {
  neutral: 'bg-[var(--bg-inset)] text-[var(--text-secondary)] border-[var(--border-subtle)]',
  accent: 'bg-[var(--accent-soft)] text-[var(--accent-text)] border-transparent',
  success: 'bg-[var(--status-success-soft)] text-[var(--status-success)] border-transparent',
  warn: 'bg-[var(--status-warn-soft)] text-[var(--status-warn)] border-transparent',
  danger: 'bg-[var(--status-danger-soft)] text-[var(--status-danger)] border-transparent',
  info: 'bg-[var(--status-info-soft)] text-[var(--status-info)] border-transparent',
};

export function Badge({
  tone = 'neutral',
  pulse = false,
  className,
  children,
}: {
  tone?: BadgeTone;
  pulse?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-4 whitespace-nowrap',
        TONE_MAP[tone],
        className,
      )}
    >
      {pulse && (
        <span className="relative flex h-1.5 w-1.5">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-current opacity-65" />
          <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-current" />
        </span>
      )}
      {children}
    </span>
  );
}
