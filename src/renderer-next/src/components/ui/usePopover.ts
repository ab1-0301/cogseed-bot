import { useEffect, useRef, useState } from 'react';

// LIFO stack so nested popovers (e.g. Select inside ModelSelector or Modal)
// dismiss strictly one layer per Escape press.
const openStack: Array<() => void> = [];

export function usePopover() {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;

    const closeFromEscape = () => {
      setOpen(false);
      trigger.current?.focus();
    };
    openStack.push(closeFromEscape);

    const outside = (event: Event) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
      if (openStack[openStack.length - 1] !== closeFromEscape) return;
      event.preventDefault();
      event.stopPropagation();
      closeFromEscape();
    };

    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    return () => {
      const idx = openStack.lastIndexOf(closeFromEscape);
      if (idx !== -1) openStack.splice(idx, 1);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  return { open, setOpen, container, trigger };
}
