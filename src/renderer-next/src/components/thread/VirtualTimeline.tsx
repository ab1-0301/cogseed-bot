import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowDown } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { useI18n } from '@/lib/i18n';
import type { TimelineRow } from './TimelineRow';

export function VirtualTimeline({ rows, hasOlder, loadOlder, loading, refresh, error, renderRow }: {
  rows: TimelineRow[]; hasOlder: boolean; loadOlder: () => void; loading: boolean;
  refresh: () => void; error?: string; renderRow: (row: TimelineRow) => ReactNode;
}) {
  const { t } = useI18n();
  const scroll = useRef<HTMLDivElement>(null);
  const progressBar = useRef<HTMLDivElement>(null);
  const [showJump, setShowJump] = useState(false);
  const showJumpRef = useRef(false);
  const list = useVirtualizer({
    count: rows.length, getScrollElement: () => scroll.current,
    getItemKey: useCallback((index: number) => rows[index]!.id, [rows]),
    estimateSize: () => 136, overscan: 4, paddingStart: hasOlder ? 64 : 32, paddingEnd: 32,
    anchorTo: 'end', followOnAppend: true, scrollEndThreshold: 48, useFlushSync: false,
  });
  const height = list.getTotalSize();
  const syncJump = useCallback(() => {
    const viewport = scroll.current;
    if (!viewport) return;
    const maxScroll = viewport.scrollHeight - viewport.clientHeight;
    const next = maxScroll - viewport.scrollTop > 160;
    if (next !== showJumpRef.current) {
      showJumpRef.current = next;
      setShowJump(next);
    }
    const bar = progressBar.current;
    if (bar) {
      if (maxScroll > 120 && viewport.scrollTop > 8) {
        bar.style.opacity = '1';
        bar.style.transform = `scaleX(${Math.min(1, Math.max(0.02, viewport.scrollTop / maxScroll))})`;
      } else {
        bar.style.opacity = '0';
      }
    }
  }, []);
  useLayoutEffect(() => { list.scrollToEnd(); }, [list]);
  useLayoutEffect(syncJump, [syncJump, height, list.scrollRect?.height]);

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={progressBar}
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 z-[var(--z-raised)] h-[1.5px] origin-left bg-[var(--accent)]/65 opacity-0 transition-opacity duration-180"
      />
      <div
        ref={scroll}
        role="region"
        aria-label={t('thread.timeline')}
        tabIndex={-1}
        onScroll={syncJump}
        className="thread-scroll-mask h-full overflow-y-auto px-6 sm:px-10 [overflow-anchor:none]"
      >
        <div className="relative mx-auto w-full max-w-[780px]" style={{ height }}>
          {hasOlder && (
            <div className="absolute inset-x-0 top-4 flex items-center justify-center gap-2">
              <Button size="xs" variant="secondary" disabled={loading} onClick={loadOlder}>
                {t(loading ? 'common.loading' : 'thread.load_older')}
              </Button>
              {error && (
                <>
                  <span role="alert" className="truncate text-xs" title={error}>{error}</span>
                  <Button size="xs" onClick={refresh}>{t('common.refresh')}</Button>
                </>
              )}
            </div>
          )}
          {list.getVirtualItems().map(item => (
            <div
              key={item.key}
              ref={list.measureElement}
              data-index={item.index}
              className="absolute inset-x-0 top-0 pb-[var(--row-gap)] [contain:layout_style]"
              style={{ transform: `translateY(${item.start}px)` }}
            >
              {renderRow(rows[item.index]!)}
            </div>
          ))}
        </div>
      </div>

      {showJump && (
        <Button
          size="sm"
          variant="secondary"
          className="animate-appear absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-[var(--bg-elevated)] px-3.5 shadow-[var(--shadow-md)]"
          onClick={() => {
            scroll.current!.focus({ preventScroll: true });
            list.scrollToEnd({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
          }}
        >
          <ArrowDown size={13} />
          {t('thread.jump_latest')}
        </Button>
      )}
    </div>
  );
}
