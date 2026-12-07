import { useId, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '@/lib/cn';
import { usePopover } from './usePopover';

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
  group?: string;
}

export function Select<T extends string>({
  value,
  options,
  onChange,
  placeholder,
  disabled = false,
  ariaLabel,
  className,
  align = 'left',
  placement = 'auto',
}: {
  value: T | '';
  options: Array<SelectOption<T>>;
  onChange: (value: T) => void;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
  align?: 'left' | 'right';
  placement?: 'auto' | 'top' | 'bottom';
}) {
  const { open, setOpen, container, trigger } = usePopover();
  const [openUp, setOpenUp] = useState(placement === 'top');
  const listId = useId();
  const selected = options.find(opt => opt.value === value);

  const toggle = () => {
    if (!open) {
      if (placement === 'top') {
        setOpenUp(true);
      } else if (placement === 'bottom') {
        setOpenUp(false);
      } else {
        const rect = trigger.current!.getBoundingClientRect();
        const spaceBelow = window.innerHeight - rect.bottom;
        setOpenUp(spaceBelow < 220 && rect.top > spaceBelow);
      }
    }
    setOpen(!open);
  };

  return (
    <div ref={container} className={cn('relative', className)}>
      <button
        ref={trigger}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={toggle}
        className={cn(
          'flex h-8.5 w-full items-center justify-between gap-2 rounded-[10px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[13px] text-[var(--text-primary)] shadow-[var(--shadow-xs)] transition-colors',
          'hover:border-[var(--border-strong)] disabled:opacity-45',
          open && 'border-[var(--accent)] ring-3 ring-[var(--accent-ring)]',
        )}
      >
        <span className={cn('truncate', !selected && 'text-[var(--text-muted)]')}>
          {selected?.label ?? placeholder ?? ''}
        </span>
        <ChevronDown size={14} className={cn('shrink-0 text-[var(--text-muted)] transition-transform', open && 'rotate-180')} />
      </button>

      {open && (
        <div
          id={listId}
          role="listbox"
          className={cn(
            'popover min-w-full max-h-56 overflow-y-auto overscroll-contain',
            openUp ? 'bottom-full mb-1.5' : 'top-full mt-1.5',
            align === 'right' ? 'right-0' : 'left-0',
          )}
        >
          {options.map((opt, idx) => {
            const showGroup = opt.group && opt.group !== options[idx - 1]?.group;
            const active = opt.value === value;
            return (
              <div key={opt.value}>
                {showGroup && (
                  <div className="px-2.5 pt-2 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-faint)]">
                    {opt.group}
                  </div>
                )}
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                    trigger.current?.focus({ preventScroll: true });
                  }}
                  className={cn(
                    'flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] transition-colors',
                    active
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium'
                      : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]',
                  )}
                >
                  <span className="min-w-0">
                    <span className="block truncate">{opt.label}</span>
                    {opt.description && (
                      <span className="block truncate text-[11px] font-normal text-[var(--text-muted)]">
                        {opt.description}
                      </span>
                    )}
                  </span>
                  {active && <Check size={13} className="mt-0.5 shrink-0" />}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
