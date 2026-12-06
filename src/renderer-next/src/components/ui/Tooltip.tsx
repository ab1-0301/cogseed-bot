import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

type Side = 'top' | 'bottom' | 'right' | 'left';
type Align = 'center' | 'end';

const POS_CLASS: Record<Side, string> = {
  top: 'bottom-full mb-1.5',
  bottom: 'top-full mt-1.5',
  right: 'left-full top-1/2 -translate-y-1/2 ml-2',
  left: 'right-full top-1/2 -translate-y-1/2 mr-2',
};

export function Tooltip({
  label,
  kbd,
  side = 'top',
  align = 'center',
  children,
}: {
  label: string;
  kbd?: string;
  side?: Side;
  align?: Align;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const show = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      setOpen(true);
    }, 120);
  };

  const hide = () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    setOpen(false);
  };

  const horizontalAlign =
    side === 'top' || side === 'bottom'
      ? align === 'end'
        ? 'right-0'
        : 'left-1/2 -translate-x-1/2'
      : '';

  return (
    <span
      className="relative inline-flex"
      onMouseEnter={show}
      onMouseLeave={hide}
      onMouseDown={hide}
      onClick={hide}
      onBlur={hide}
    >
      {children}
      {open && (
        <span
          role="tooltip"
          className={cn(
            'pointer-events-none absolute z-[var(--z-tooltip)] inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--border-default)] bg-[var(--ink-cta)] px-2 py-1 text-[11px] font-medium text-[var(--ink-cta-text)] shadow-[var(--shadow-md)]',
            POS_CLASS[side],
            horizontalAlign,
          )}
        >
          <span>{label}</span>
          {kbd && (
            <kbd className="rounded bg-white/15 px-1 py-0.25 font-mono text-[9.5px] opacity-85 dark:bg-black/15">
              {kbd}
            </kbd>
          )}
        </span>
      )}
    </span>
  );
}
