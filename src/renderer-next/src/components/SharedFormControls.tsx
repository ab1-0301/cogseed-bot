import { useLayoutEffect, useRef, type KeyboardEvent, type Ref } from 'react';
import '../../../renderer/modules/ui-button.js';
import '../../../renderer/modules/ui-form.js';

type Attrs = Record<string, string | number | boolean | undefined>;
type ButtonOptions = {
  label: string;
  role?: 'primary' | 'secondary' | 'ghost' | 'danger';
  icon?: string;
  disabled?: boolean;
  className?: string;
  attrs?: Attrs;
};

type FieldOptions = {
  id: string;
  type?: 'search';
  disabled?: boolean;
  required?: boolean;
  className?: string;
  placeholder?: string;
  attrs?: Attrs;
  options?: { value: string; label: string }[];
  ariaLabel?: string;
};

const shared = window as typeof window & {
  uiButton(options: ButtonOptions): string;
  uiIconButton(options: ButtonOptions): string;
  uiInput(options: FieldOptions): string;
  uiTextarea(options: FieldOptions): string;
  uiSelect(options: FieldOptions & { native: true }): string;
};

export function SharedButton({ onClick, iconOnly, hostRef, ...options }: ButtonOptions & {
  onClick: () => void;
  iconOnly?: boolean;
  hostRef?: Ref<HTMLSpanElement>;
}) {
  const html = iconOnly ? shared.uiIconButton(options) : shared.uiButton(options);
  return <span ref={hostRef} className="react-shared-button" onClick={event => {
    if (event.target instanceof Element && event.target.closest('button:not(:disabled)')) onClick();
  }} dangerouslySetInnerHTML={{ __html: html }} />;
}

export function SharedField({ kind, value, onChange, onKeyDown, ...options }: FieldOptions & {
  kind?: 'textarea' | 'select';
  value: string;
  onChange: (value: string) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLSpanElement>) => void;
}) {
  const host = useRef<HTMLSpanElement>(null);
  const html = kind === 'textarea' ? shared.uiTextarea(options)
    : kind === 'select' ? shared.uiSelect({ ...options, native: true })
      : shared.uiInput(options);
  useLayoutEffect(() => {
    const control = host.current?.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input,textarea,select');
    if (!control) return;
    if (control.value !== value) control.value = value;
    if (!(control instanceof HTMLSelectElement)) return;

    // Shared selects are inserted as HTML, outside React's managed input tree.
    const handleChange = () => onChange(control.value);
    control.addEventListener('change', handleChange);
    return () => control.removeEventListener('change', handleChange);
  }, [html, value, onChange]);

  return <span ref={host} className="react-shared-field" onKeyDown={onKeyDown}
    onInput={event => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) onChange(event.target.value);
    }}
    dangerouslySetInnerHTML={{ __html: html }} />;
}
