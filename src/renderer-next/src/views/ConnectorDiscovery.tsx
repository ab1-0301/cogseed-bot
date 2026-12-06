import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy, RefreshCw } from 'lucide-react';
import { cogseedApi } from '@/api/client';
import { useConnectorPrompts, useConnectorResources } from '@/api/queries';
import { connectorPromptText, type ConnectorPrompt, type ConnectorResource } from '@/api/settings';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { useCopyFeedback } from '@/lib/clipboard';
import { useI18n } from '@/lib/i18n';

type Selection = { kind: 'resource'; item: ConnectorResource } | { kind: 'prompt'; item: ConnectorPrompt };

export function ConnectorDiscovery() {
  const { t } = useI18n();
  const resources = useConnectorResources();
  const prompts = useConnectorPrompts();
  const [selected, setSelected] = useState<Selection>();
  return <section className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">{t('mcp.discovery')}</h3>
      <Button size="xs" disabled={resources.isFetching || prompts.isFetching}
        onClick={() => { void resources.refetch(); void prompts.refetch(); }}>
        <RefreshCw size={12} />{t('common.refresh')}
      </Button>
    </div>
    <div className="grid gap-3 lg:grid-cols-2">
      {(['resources', 'prompts'] as const).map(kind => {
        const query = kind === 'resources' ? resources : prompts;
        const rows: Selection[] = kind === 'resources'
          ? (resources.data ?? []).map(item => ({ kind: 'resource', item }))
          : (prompts.data ?? []).map(item => ({ kind: 'prompt', item }));
        return <section key={kind} className="min-w-0 rounded-xl border border-[var(--border-subtle)] p-3">
          <h4 className="mb-2 text-xs font-semibold text-[var(--text-secondary)]">{t('mcp.' + kind)}</h4>
          {query.error && <p role="alert" className="text-xs text-[var(--status-danger)]">{query.error.message}</p>}
          {query.isLoading && <p role="status" className="text-xs">{t('common.loading')}</p>}
          {query.data?.length === 0 && <p className="text-xs text-[var(--text-muted)]">{t('mcp.empty_' + kind)}</p>}
          <ul className="max-h-64 overflow-y-auto">
            {rows.map(row => <li key={JSON.stringify([row.item.connector_id, row.kind === 'resource' ? row.item.uri : row.item.name])}>
              <Button variant="ghost" onClick={() => setSelected(row)} className="h-auto w-full flex-col items-start gap-0.5 py-2 text-left">
                <span className="max-w-full truncate">{row.item.name}</span>
                <span className="max-w-full truncate text-xs font-normal text-[var(--text-muted)]">
                  {row.item.connector_name}{row.kind === 'resource' && ' · ' + row.item.uri}
                </span>
              </Button>
            </li>)}
          </ul>
        </section>;
      })}
    </div>
    {selected && <Modal open onClose={() => setSelected(undefined)} title={selected.item.name}
      description={[selected.item.connector_name, selected.item.description].filter(Boolean).join(' · ')}>
      {selected.kind === 'resource' ? <ResourcePreview item={selected.item} /> : <PromptPreview item={selected.item} />}
    </Modal>}
  </section>;
}

function ResourcePreview({ item }: { item: ConnectorResource }) {
  const { t } = useI18n();
  const query = useQuery({ queryKey: ['connectors', 'resources', item.connector_id, item.uri],
    queryFn: () => cogseedApi.readConnectorResource(item.connector_id, item.uri) });
  const text = query.data?.contents.map(part => {
    if (typeof part.text === 'string') return part.text;
    const blob = part.blob as string;
    const bytes = Math.floor(blob.replace(/=+$/, '').length * 3 / 4);
    return t('mcp.binary', { uri: part.uri, n: bytes });
  }).join('\n\n');
  return <PreviewText loading={query.isLoading} error={query.error} text={text} />;
}

function PromptPreview({ item }: { item: ConnectorPrompt }) {
  const { t } = useI18n();
  const fields = item.arguments ?? [];
  const [values, setValues] = useState<Record<string, string>>({});
  const [submitted, setSubmitted] = useState<Record<string, string> | undefined>(() =>
    fields.some(f => f.required) ? undefined : {});
  const query = useQuery({ queryKey: ['connectors', 'prompts', item.connector_id, item.name, submitted],
    queryFn: () => cogseedApi.getConnectorPrompt(item.connector_id, item.name,
      submitted && Object.keys(submitted).length ? submitted : undefined), enabled: submitted !== undefined });
  return <div className="space-y-3">
    {!!fields.length && <form className="space-y-2" onSubmit={e => {
      e.preventDefault();
      setSubmitted(Object.fromEntries(Object.entries(values).filter(([, value]) => value.trim())));
    }}>
      {fields.map(field => <label className="block" key={field.name}>
        <span className="field-label">{field.name}{field.required && ' *'}</span>
        <input className="field w-full" required={field.required} value={values[field.name] ?? ''}
          placeholder={field.description} onChange={e => { setValues({ ...values, [field.name]: e.target.value }); setSubmitted(undefined); }} />
      </label>)}
      <Button type="submit" size="xs" disabled={query.isFetching || fields.some(f => f.required && !values[f.name]?.trim())}>
        {t('mcp.preview')}
      </Button>
    </form>}
    <PreviewText loading={query.isLoading} error={query.error} text={query.data && connectorPromptText(query.data)} />
  </div>;
}

function PreviewText({ loading, error, text }: { loading: boolean; error: Error | null; text?: string }) {
  const { t } = useI18n();
  const { copy, copied } = useCopyFeedback();
  if (loading) return <p role="status" className="text-xs">{t('common.loading')}</p>;
  if (error) return <p role="alert" className="text-xs text-[var(--status-danger)]">{error.message}</p>;
  if (text === undefined) return null;
  if (!text) return <p className="text-xs text-[var(--text-muted)]">{t('mcp.no_text')}</p>;
  return <div className="space-y-2">
    <pre tabIndex={0} className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--bg-code)] p-3 font-mono text-xs">{text}</pre>
    <Button size="xs" onClick={() => copy(text)}><Copy size={12} />{t(copied ? 'thread.copied' : 'thread.copy')}</Button>
  </div>;
}
