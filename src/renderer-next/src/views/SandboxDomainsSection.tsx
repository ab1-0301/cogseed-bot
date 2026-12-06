import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { cogseedApi, hasElectronBridge } from '@/api/client';
import { Button } from '@/components/ui/Button';
import { useI18n } from '@/lib/i18n';

const queryKey = ['settings', 'sandbox.allowedDomains'];

export function SandboxDomainsSection() {
  const { t } = useI18n();
  const client = useQueryClient();
  const [domain, setDomain] = useState('');
  const query = useQuery({ queryKey, queryFn: cogseedApi.getAllowedDomains });
  const save = useMutation({
    mutationFn: cogseedApi.setAllowedDomains,
    onSuccess: domains => client.setQueryData(queryKey, domains),
  });
  const domains = query.data;
  const value = domain.trim().toLowerCase();
  const canAdd = !!domains && !!value && !domains.includes(value) && !save.isPending;
  return <section className="settings-card space-y-3 p-5">
    <h3 className="text-sm font-semibold">{t('security.domains')}</h3>
    <p className="text-xs text-[var(--text-muted)]">{t('security.domains_hint')}</p>
    {query.isLoading && <p role="status">{t('common.loading')}</p>}
    {!!domains?.length && <ul className="flex flex-wrap gap-2">
      {domains.map(domain => <li key={domain} className="flex items-center gap-1 rounded-lg bg-[var(--bg-inset)] pl-2 font-mono text-xs">
        {domain}<Button size="xs" variant="ghost" aria-label={t('files.remove', { name: domain })} disabled={save.isPending}
          onClick={() => save.mutate(domains.filter(item => item !== domain))}><X size={12} /></Button>
      </li>)}
    </ul>}
    <form className="flex flex-wrap gap-2" onSubmit={e => {
      e.preventDefault();
      if (canAdd) save.mutate([...domains, value], { onSuccess: () => setDomain('') });
    }}>
      <input className="field min-w-32 flex-1 font-mono" aria-label={t('security.domain')} placeholder="api.github.com"
        pattern={hasElectronBridge() ? undefined : String.raw`\s*(?:\*\.)?(?:[A-Za-z0-9](?:[A-Za-z0-9\-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9\-]{0,61}[A-Za-z0-9])?\.?\s*`}
        value={domain} disabled={!domains || save.isPending} onChange={e => setDomain(e.target.value)} />
      <Button type="submit" disabled={!canAdd}><Plus size={14} />{t('security.add_domain')}</Button>
    </form>
    {(query.error || save.error) && <p role="alert" className="text-xs text-[var(--status-danger)]">{(save.error ?? query.error)?.message}</p>}
  </section>;
}
