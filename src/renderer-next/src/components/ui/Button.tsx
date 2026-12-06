import React from 'react';
import { cn } from '@/lib/cn';

type ButtonVariant = 'primary' | 'accent' | 'secondary' | 'ghost' | 'danger';
type ButtonSize = 'xs' | 'sm' | 'md' | 'icon';

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-[var(--ink-cta)] text-[var(--ink-cta-text)] hover:bg-[var(--ink-cta-hover)] active:opacity-90 border border-transparent shadow-[var(--shadow-xs)]',
  accent:
    'bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] active:opacity-90 border border-transparent shadow-[var(--shadow-xs)]',
  secondary:
    'bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-strong)] active:bg-[var(--bg-surface-active)] border border-[var(--border-default)] shadow-[var(--shadow-xs)]',
  ghost:
    'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] active:bg-[var(--bg-surface-active)] border border-transparent',
  danger:
    'bg-[var(--status-danger-soft)] text-[var(--status-danger)] hover:bg-[var(--status-danger)] hover:text-white border border-transparent',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: 'h-6.5 px-2 text-[11.5px] rounded-md gap-1',
  sm: 'h-7.5 px-2.5 text-[12.5px] rounded-lg gap-1.5',
  md: 'h-9 px-3.5 text-[13px] rounded-[10px] gap-2',
  icon: 'h-7.5 w-7.5 p-0 rounded-lg justify-center',
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'secondary', size = 'sm', type = 'button', ...props }, ref) => (
    <button
      ref={ref}
      type={type}
      className={cn(
        'inline-flex items-center font-medium transition-colors duration-140 ease-out select-none shrink-0',
        'disabled:opacity-40 disabled:pointer-events-none',
        VARIANT_CLASSES[variant],
        SIZE_CLASSES[size],
        className,
      )}
      {...props}
    />
  ),
);

Button.displayName = 'Button';
