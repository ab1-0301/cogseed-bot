import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plug, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { cogseedApi, hasElectronBridge } from '@/api/client';
import { ConnectorDiscovery } from './ConnectorDiscovery';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { Switch } from '@/components/ui/Switch';
import { cn } from '@/lib/cn';
import { useI18n } from '@/lib/i18n';

type TransportKind = 'stdio' | 'streamable-http' | 'sse';

const MCP_TEMPLATES = [
  { name: 'Filesystem MCP', kind: 'stdio' as const, command: 'npx', args: '-y @modelcontextprotocol/server-filesystem .' },
  { name: 'GitHub MCP', kind: 'stdio' as const, command: 'npx', args: '-y @modelcontextprotocol/server-github' },
  { name: 'Fetch MCP', kind: 'stdio' as const, command: 'uvx', args: 'mcp-server-fetch' },
  { name: 'SQLite MCP', kind: 'stdio' as const, command: 'uvx', args: 'mcp-server-sqlite --db-path ./data.db' },
] as const;

export function ConnectorsTab() {
  const { t } = useI18n();
  const client = useQueryClient();
  const [modalOpen, setModalOpen] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [kind, setKind] = useState<TransportKind>('stdio');
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('');
  const [url, setUrl] = useState('');

  const saved = useQuery({ queryKey: ['connectors', 'saved'], queryFn: () => cogseedApi.listConnectors() });
  const verified = useQuery({
    queryKey: ['connectors', 'verified'],
    queryFn: () => cogseedApi.listConnectors(true),
    enabled: saved.isSuccess,
    placeholderData: saved.data,
    refetchOnMount: 'always',
  });

  const invalidate = () => void client.invalidateQueries({ queryKey: ['connectors'] });

  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => cogseedApi.setConnectorEnabled(id, enabled),
    onSuccess: invalidate,
  });

  const add = useMutation({
    mutationFn: cogseedApi.addConnector,
    onSuccess: () => {
      setDisplayName('');
      setCommand('');
      setArgs('');
      setUrl('');
      setModalOpen(false);
      invalidate();
    },
  });

  const remove = useMutation({
    mutationFn: cogseedApi.removeConnector,
    onSuccess: invalidate,
  });

  const error = saved.error ?? verified.error ?? toggle.error ?? remove.error;
  const rows = verified.data ?? saved.data ?? [];

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-[15px] font-semibold tracking-tight text-[var(--text-primary)]">{t('capabilities.connectors')}</h2>
          <p className="mt-0.5 text-[12.5px] text-[var(--text-muted)]">{t('connectors.subtitle')}</p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={saved.isFetching || verified.isFetching || toggle.isPending}
            onClick={() => void (saved.isError ? saved.refetch() : verified.refetch())}
          >
            <RefreshCw size={13} className={verified.isFetching ? 'animate-spin' : undefined} />
            {t(verified.isFetching ? 'connectors.verifying' : 'connectors.verify')}
          </Button>
          <Button variant="primary" size="sm" onClick={() => setModalOpen(true)}>
            <Plus size={14} />
            {t('connectors.add')}
          </Button>
        </div>
      </div>

      {error && <p role="alert" className="text-xs">{error.message}</p>}
      {saved.isLoading && <p role="status" className="text-xs text-[var(--text-muted)]">{t('common.loading')}</p>}

      {!saved.isLoading && rows.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--border-default)] py-14 text-center space-y-3">
          <p className="text-[13px] text-[var(--text-muted)]">{t('connectors.empty')}</p>
          <Button variant="secondary" size="sm" onClick={() => setModalOpen(true)}>
            <Plus size={14} />
            {t('connectors.add')}
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {rows.map(row => (
            <article
              key={row.id}
              className="flex flex-col justify-between gap-3 rounded-[14px] border border-[var(--border-subtle)] bg-[var(--bg-code)]/55 p-4 transition-all hover:border-[var(--border-default)] hover:bg-[var(--bg-surface)] hover:shadow-[var(--shadow-xs)]"
            >
              <div className="flex items-start gap-3">
                <span className="flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-[10px] bg-[var(--accent-soft)] text-[var(--accent)]">
                  <Plug size={14} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">{row.display_name}</h3>
                    <Badge tone={row.status.kind === 'connected' ? 'success' : row.status.kind === 'error' ? 'danger' : row.status.kind === 'degraded' ? 'warn' : 'neutral'}>
                      <span
                        className={cn(
                          'h-1.5 w-1.5 rounded-full',
                          row.status.kind === 'connected'
                            ? 'bg-[var(--status-success)]'
                            : row.status.kind === 'error'
                              ? 'bg-[var(--status-danger)]'
                              : row.status.kind === 'degraded'
                                ? 'bg-[var(--status-warn)]'
                                : 'bg-[var(--text-faint)]',
                        )}
                      />
                      {t(`connector.${row.status.kind}`)}
                    </Badge>
                  </div>
                  {row.transport && (
                    <div className="mt-1 truncate font-mono text-[11.5px] text-[var(--text-muted)]">
                      {row.transport.kind} · {row.transport.summary}
                    </div>
                  )}
                  {row.status.message && <p className="mt-1 text-xs text-[var(--text-secondary)]">{row.status.message}</p>}
                </div>
              </div>

              <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-3">
                <Button
                  variant="ghost"
                  size="xs"
                  className="text-[var(--text-muted)] hover:text-[var(--status-danger)]"
                  aria-label={t('common.delete')}
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(row.id)}
                >
                  <Trash2 size={12.5} />
                  <span>{t('common.delete')}</span>
                </Button>
                <Switch
                  checked={row.enabled}
                  ariaLabel={row.display_name}
                  disabled={toggle.isPending || verified.isFetching}
                  onChange={enabled => toggle.mutate({ id: row.id, enabled })}
                />
              </div>
            </article>
          ))}
        </div>
      )}

      {(!hasElectronBridge() || rows.some(row => row.enabled && row.status.kind === 'connected')) && <ConnectorDiscovery />}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={t('connectors.add')} description={t('connectors.subtitle')}>
        <form
          className="space-y-3.5"
          onSubmit={e => {
            e.preventDefault();
            if (!displayName.trim()) return;
            if (kind === 'stdio') {
              if (!command.trim()) return;
              add.mutate({
                display_name: displayName.trim(),
                transport: { kind: 'stdio', command: command.trim(), args: args.trim() ? args.trim().split(/\s+/) : [] },
              });
            } else {
              if (!url.trim()) return;
              add.mutate({
                display_name: displayName.trim(),
                transport: { kind, url: url.trim() },
              });
            }
          }}
        >
          <div className="space-y-1.5">
            <span className="field-label">{t('connectors.templates')}</span>
            <div className="flex flex-wrap gap-1.5">
              {MCP_TEMPLATES.map(tpl => (
                <button
                  key={tpl.name}
                  type="button"
                  onClick={() => {
                    setDisplayName(tpl.name);
                    setKind(tpl.kind);
                    setCommand(tpl.command);
                    setArgs(tpl.args);
                  }}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)]/45 hover:bg-[var(--accent-soft)] hover:text-[var(--accent-text)] transition-colors"
                >
                  {tpl.name}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="field-label">{t('connectors.name')}</span>
              <input required value={displayName} onChange={e => setDisplayName(e.target.value)} placeholder="GitHub MCP" className="field w-full" />
            </label>
            <div>
              <span className="field-label">{t('connectors.transport')}</span>
              <Select
                ariaLabel={t('connectors.transport')}
                value={kind}
                options={[
                  { value: 'stdio', label: 'stdio' },
                  { value: 'streamable-http', label: 'streamable-http' },
                  { value: 'sse', label: 'sse' },
                ]}
                onChange={setKind}
              />
            </div>
          </div>

          {kind === 'stdio' ? (
            <>
              <label className="block">
                <span className="field-label">{t('connectors.command')}</span>
                <input required value={command} onChange={e => setCommand(e.target.value)} placeholder="npx" className="field w-full font-mono" />
              </label>
              <label className="block">
                <span className="field-label">{t('connectors.args')}</span>
                <input value={args} onChange={e => setArgs(e.target.value)} placeholder="-y @modelcontextprotocol/server-filesystem" className="field w-full font-mono" />
              </label>
            </>
          ) : (
            <label className="block">
              <span className="field-label">{t('connectors.url')}</span>
              <input required type="url" value={url} onChange={e => setUrl(e.target.value)} placeholder="https://mcp.example.com/sse" className="field w-full font-mono" />
            </label>
          )}

          {add.error && <p role="alert" className="text-xs">{add.error.message}</p>}

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setModalOpen(false)}>{t('common.cancel')}</Button>
            <Button type="submit" variant="primary" disabled={add.isPending}>{t('common.create')}</Button>
          </div>
        </form>
      </Modal>
    </section>
  );
}
