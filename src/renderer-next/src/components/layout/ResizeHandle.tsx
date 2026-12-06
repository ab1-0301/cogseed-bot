import { useRef } from 'react';
import { useI18n } from '@/lib/i18n';
import { defaultPanelWidths, panelWidths, useShellStore } from '@/stores/shell-store';

export function ResizeHandle({ panel }: { panel: 'sidebar' | 'inspector' }) {
  const { t } = useI18n();
  const sidebar = panel === 'sidebar';
  const width = useShellStore(s => sidebar ? s.sidebarWidth : s.inspectorWidth);
  const resize = useShellStore(s => sidebar ? s.setSidebarWidth : s.setInspectorWidth);
  const start = useRef({ x: 0, width: 0 });
  const direction = sidebar ? 1 : -1;
  const [min, max] = panelWidths[panel];

  const release = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t(`resize.${panel}`)}
      title={t('resize.reset_hint')}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={0}
      className={`resize-handle ${sidebar ? 'right-0' : 'left-0'}`}
      onDoubleClick={() => resize(defaultPanelWidths[panel])}
      onPointerDown={e => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, width };
      }}
      onPointerMove={e => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          resize(start.current.width + direction * (e.clientX - start.current.x));
        }
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onKeyDown={e => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        resize(width + direction * (e.key === 'ArrowRight' ? 10 : -10));
      }}
    />
  );
}
