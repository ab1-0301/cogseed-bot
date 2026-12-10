import { useEffect, useRef } from 'react';
import { hydrateUiIcons } from '../legacy';

export function LegacyIcon({ name }: { name: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => { hydrateUiIcons(ref.current); }, [name]);
  return <span ref={ref} className="legacy-icon" aria-hidden="true"><span data-ui-icon={name} /></span>;
}
