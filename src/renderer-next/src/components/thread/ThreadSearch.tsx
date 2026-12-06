import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search, X } from 'lucide-react';
import { cogseedApi } from '@/api/client';
import { Button } from '@/components/ui/Button';
import { useI18n } from '@/lib/i18n';

export function ThreadSearch({ botId, spaceId, onClose }: {
  botId: string; spaceId?: string | null; onClose: () => void;
}) {
  const { t, lang } = useI18n();
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const hits = useQuery({
    queryKey: ['thread-search', botId, { spaceId }, query],
    queryFn: () => cogseedApi.searchThread(botId, query, spaceId),
    enabled: !!query,
  });
  return (
    <section className="mx-4 my-2 rounded-xl border border-[var(--border-default)] bg-[var(--bg-elevated)] p-2.5 shadow-[var(--shadow-sm)]"
      aria-label={t('thread.search')} onKeyDown={e => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) {
          if (e.key === 'Enter') e.preventDefault();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          onClose();
        }
      }}>
      <form className="flex items-center gap-2" onSubmit={e => { e.preventDefault(); setQuery(input.trim()); }}>
        <Search size={15} className="ml-1 shrink-0 text-[var(--text-muted)]" />
        <input type="search" autoFocus className="field flex-1" aria-label={t('thread.search')}
          placeholder={t('thread.search_hint')} value={input} onChange={e => {
            setInput(e.target.value);
            if (e.target.value.trim() !== query) setQuery('');
          }} />
        <Button type="submit" disabled={!input.trim()}>{t('thread.search')}</Button>
        <Button size="icon" variant="ghost" aria-label={t('common.close')} onClick={onClose}><X size={14} /></Button>
      </form>
      {query && <div className="mt-2 border-t border-[var(--border-subtle)] px-1 pt-2 text-xs">
        <p role="status" className="text-[var(--text-muted)]">
          {hits.isLoading && t('common.loading')}
          {hits.data && (hits.data.length ? t(hits.data.length === 1 ? 'thread.one_hit' : 'thread.hits', { n: hits.data.length })
            : t('thread.no_hits', { query }))}
        </p>
        {hits.error && <p role="alert">{hits.error.message}</p>}
        {!!hits.data?.length && <ul className="mt-1 max-h-56 divide-y divide-[var(--border-subtle)] overflow-y-auto overscroll-contain">
          {hits.data.map(hit => <li key={`${hit.cid}/${hit.msg_index}`} className="py-2">
            <div className="truncate text-[var(--text-muted)]">
              {[hit.conv_title, hit.space_name, hit.time && new Date(hit.time).toLocaleString(lang)].filter(Boolean).join(' · ')}
            </div>
            <p className="mt-0.5 whitespace-pre-wrap break-words text-[13px]">{hit.snippet}</p>
          </li>)}
        </ul>}
      </div>}
    </section>
  );
}
