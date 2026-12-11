import { useLayoutEffect, useRef } from 'react';
import '../../../renderer/modules/ui-empty.js';
import '../../../renderer/modules/ui-page-header.js';
import '../../../renderer/modules/ui-segmented-control.js';
import '../../../renderer/modules/ui-tabs.js';

type Choice<T extends string> = { value: T; label: string; count?: number; attrs?: Record<string, string> };
type Choices<T extends string> = {
  label: string;
  value: T;
  items: Choice<T>[];
  className?: string;
  onChange: (value: T) => void;
};
type ChoiceMarkup = {
  ariaLabel: string;
  value: string;
  items: Choice<string>[];
  className?: string;
};

const shared = window as typeof window & {
  uiPageHeader(options: { title: string }): string;
  uiEmptyState(options: { title: string; kind: 'quiet' | 'explained'; icon?: string }): string;
  uiTabs(options: ChoiceMarkup): string;
  hydrateUiTabs(container: HTMLElement): void;
  uiSegmentedControl(options: ChoiceMarkup): string;
};

export function SharedPageTitle({ title, className }: { title: string; className?: string }) {
  return <div className={className} dangerouslySetInnerHTML={{ __html: shared.uiPageHeader({ title }) }} />;
}

export function SharedEmptyState({ title, icon, status }: { title: string; icon?: string; status?: Record<string, string> }) {
  return <div {...status} dangerouslySetInnerHTML={{
    __html: shared.uiEmptyState({ title, kind: icon ? 'explained' : 'quiet', icon }),
  }} />;
}

export function SharedTabs<T extends string>({ label, value, items, className, onChange }: Choices<T>) {
  const host = useRef<HTMLDivElement>(null);
  const html = shared.uiTabs({ ariaLabel: label, value, items, className });

  useLayoutEffect(() => {
    const container = host.current;
    if (!container) return;
    const focused = container.contains(document.activeElement);
    container.innerHTML = html;
    shared.hydrateUiTabs(container);
    if (focused) container.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  }, [html]);

  useLayoutEffect(() => {
    const container = host.current;
    if (!container) return;
    const select = (event: Event) => {
      const choice = items.find(item => item.value === (event as CustomEvent<{ value: string }>).detail.value);
      if (choice) onChange(choice.value);
    };
    container.addEventListener('ui-tabs-change', select);
    return () => container.removeEventListener('ui-tabs-change', select);
  }, [items, onChange]);

  return <div ref={host} />;
}

export function SharedSegments<T extends string>({ label, value, items, className, onChange }: Choices<T>) {
  const host = useRef<HTMLDivElement>(null);
  const html = shared.uiSegmentedControl({
    ariaLabel: label, value, className,
    items: items.map(item => ({ ...item, attrs: { ...item.attrs, 'data-react-segment': item.value } })),
  });

  useLayoutEffect(() => {
    const container = host.current;
    if (!container) return;
    const focused = container.contains(document.activeElement);
    container.innerHTML = html;
    if (focused) container.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
  }, [html]);

  return <div ref={host} onClick={event => {
    const picked = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-react-segment]') : null;
    const choice = items.find(item => item.value === picked?.dataset.reactSegment);
    if (choice) onChange(choice.value);
  }} />;
}
