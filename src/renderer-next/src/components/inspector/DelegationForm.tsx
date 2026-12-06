import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, GitBranch } from 'lucide-react';
import { cogseedApi } from '@/api/client';
import type { DelegationPeer, PersonalBotThreadTaskItem } from '@/api/types';
import { useI18n } from '@/lib/i18n';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Select';

export function DelegationForm({ botId, task, peers }: {
  botId: string; task: PersonalBotThreadTaskItem; peers: DelegationPeer[];
}) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [selected, setPeer] = useState('');
  const [purpose, setPurpose] = useState(task.title);
  const [message, setMessage] = useState('');
  const peerId = peers.find(peer => peer.agentId === selected)?.agentId ?? peers[0]!.agentId;
  const send = useMutation({
    mutationFn: cogseedApi.delegate,
    onSuccess: async () => {
      setMessage('');
      await client.invalidateQueries({ queryKey: ['thread-tasks', botId] });
    },
  });

  return (
    <div className="mt-1.5 border-t border-[var(--border-subtle)] pt-1.5 text-xs">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] transition-colors"
      >
        <span className="inline-flex items-center gap-1.5">
          <GitBranch size={13} className="text-[var(--text-muted)]" />
          <span>{t('delegate.title')}</span>
        </span>
        {open ? <ChevronDown size={13} className="text-[var(--text-muted)]" /> : <ChevronRight size={13} className="text-[var(--text-muted)]" />}
      </button>

      {open && (
        <form
          className="mt-2 space-y-2.5 rounded-lg bg-[var(--bg-inset)]/60 p-2.5"
          onSubmit={event => {
            event.preventDefault();
            send.mutate({ parentTaskId: task.id, peerId, message: message.trim(), purpose: purpose.trim() });
          }}
        >
          <div>
            <span className="field-label">{t('delegate.peer')}</span>
            <Select
              ariaLabel={t('delegate.peer')}
              value={peerId}
              options={peers.map(peer => ({ value: peer.agentId, label: peer.displayName }))}
              onChange={setPeer}
            />
          </div>
          <label className="block">
            <span className="field-label">{t('delegate.purpose')}</span>
            <input required className="field w-full" value={purpose} onChange={e => setPurpose(e.target.value)} />
          </label>
          <label className="block">
            <span className="field-label">{t('delegate.message')}</span>
            <textarea required rows={2} className="field w-full resize-none" value={message} onChange={e => setMessage(e.target.value)} />
          </label>
          <div className="flex items-center justify-between gap-2">
            <div>
              {send.isSuccess && <p role="status" className="text-[11.5px] text-[var(--status-success)]">{t('delegate.sent')}</p>}
              {send.error && <p role="alert" className="text-[11.5px]">{send.error.message}</p>}
            </div>
            <Button type="submit" variant="primary" size="xs" disabled={send.isPending || !message.trim() || !purpose.trim()}>
              {t(send.isPending ? 'common.loading' : 'delegate.send')}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
