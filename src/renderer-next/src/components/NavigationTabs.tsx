import { useLayoutEffect, useRef, useState } from 'react';
import '../../../renderer/modules/ui-tabs.js';

interface Tab<T extends string> {
  value: T;
  label: string;
  attrs: Record<string, string>;
}

const { uiTabs, hydrateUiTabs } = window as typeof window & {
  uiTabs(options: {
    className: string;
    ariaLabel: string;
    value: string;
    items: Tab<string>[];
    attrs: Record<string, string>;
  }): string;
  hydrateUiTabs(container: HTMLElement): void;
};

export function NavigationTabs<T extends string>({ label, value, items, onChange }: {
  label: string;
  value: T;
  items: Tab<T>[];
  onChange: (value: T) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [vertical, setVertical] = useState(() => matchMedia('(min-width: 901px)').matches);
  useLayoutEffect(() => {
    const query = matchMedia('(min-width: 901px)');
    const sync = () => setVertical(query.matches);
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, []);

  useLayoutEffect(() => {
    const container = host.current;
    if (!container) return;
    const hadFocus = container.contains(document.activeElement);
    container.innerHTML = uiTabs({
      className: 'module-tabs', ariaLabel: label, value, items,
      attrs: { 'aria-orientation': vertical ? 'vertical' : 'horizontal' },
    });
    hydrateUiTabs(container);
    const select = (event: Event) => {
      const selected = items.find(item => item.value === (event as CustomEvent).detail.value);
      if (selected) onChange(selected.value);
    };
    container.addEventListener('ui-tabs-change', select);
    if (hadFocus) container.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
    return () => container.removeEventListener('ui-tabs-change', select);
  }, [items, label, onChange, value, vertical]);

  return <div className="module-subnav" ref={host} />;
}
