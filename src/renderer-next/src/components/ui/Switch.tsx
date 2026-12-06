import { cn } from '@/lib/cn';

export function Switch({
  checked,
  onChange,
  disabled = false,
  ariaLabel,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  ariaLabel: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors duration-150 ease-out',
        'disabled:opacity-45',
        checked
          ? 'border-transparent bg-[var(--accent)] shadow-[inset_0_1px_2px_rgba(0,0,0,0.18)]'
          : 'border-[var(--border-default)] bg-[var(--bg-inset)] shadow-[inset_0_1px_2px_rgba(0,0,0,0.06)]',
      )}
    >
      <span
        className={cn(
          'block h-3.5 w-3.5 rounded-full transition-transform duration-150 ease-out',
          checked
            ? 'translate-x-4.5 bg-white shadow-[0_1px_2px_rgba(0,0,0,0.28)]'
            : 'translate-x-0.5 bg-[var(--bg-surface)] shadow-[0_1px_2px_rgba(15,23,42,0.2)] ring-1 ring-[var(--border-default)]',
        )}
      />
    </button>
  );
}
