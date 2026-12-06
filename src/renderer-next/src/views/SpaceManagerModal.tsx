import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { cogseedApi } from '@/api/client';
import { queryKeys, useSpaces } from '@/api/queries';
import { SPACE_DOTS } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { cn } from '@/lib/cn';
import { useI18n } from '@/lib/i18n';
import { useShellStore } from '@/stores/shell-store';

export function SpaceManagerModal() {
  const open = useShellStore(s => s.spaceModalOpen);
  if (!open) return null;
  return <SpaceManagerDialog />;
}

function SpaceManagerDialog() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const setOpen = useShellStore(s => s.setSpaceModalOpen);
  const { data: spaces = [] } = useSpaces();

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [path, setPath] = useState('');

  const create = useMutation({
    mutationFn: cogseedApi.createSpace,
    onSuccess: () => {
      setName('');
      setDescription('');
      setPath('');
      void qc.invalidateQueries({ queryKey: queryKeys.spaces });
    },
  });

  const remove = useMutation({
    mutationFn: cogseedApi.deleteSpace,
    onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.spaces }),
  });

  return (
    <Modal open onClose={() => setOpen(false)} title={t('spaces.manage')} description={t('spaces.subtitle')} size="lg">
      <div className="space-y-4">
        <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          {spaces.length === 0 ? (
            <p className="px-4 py-6 text-center text-xs text-[var(--text-muted)]">{t('spaces.empty')}</p>
          ) : (
            spaces.map((sp, i) => (
              <div key={sp.space_id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                <div className="flex min-w-0 items-center gap-3">
                  <span className={cn('h-2.5 w-2.5 shrink-0 rounded-full', SPACE_DOTS[i % SPACE_DOTS.length])} />
                  <div className="min-w-0">
                    <div className="truncate text-[13px] font-medium text-[var(--text-primary)]">{sp.name}</div>
                    <div className="truncate text-[11.5px] text-[var(--text-muted)]">
                      {[sp.description, sp.path].filter(Boolean).join(' · ') || sp.space_id}
                    </div>
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 text-[var(--text-muted)] hover:text-[var(--status-danger)]"
                  aria-label={t('common.delete')}
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(sp.space_id)}
                >
                  <Trash2 size={13} />
                </Button>
              </div>
            ))
          )}
        </div>

        <form
          className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-code)] p-4"
          onSubmit={e => {
            e.preventDefault();
            if (!name.trim()) return;
            create.mutate({
              name: name.trim(),
              ...(description.trim() && { description: description.trim() }),
              ...(path.trim() && { path: path.trim() }),
            });
          }}
        >
          <div className="text-[12px] font-semibold text-[var(--text-primary)]">{t('spaces.new')}</div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <input
              required
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder={t('spaces.name_hint')}
              className="field w-full"
            />
            <input
              value={path}
              onChange={e => setPath(e.target.value)}
              placeholder={t('spaces.path_hint')}
              className="field w-full font-mono"
            />
          </div>
          <input
            value={description}
            onChange={e => setDescription(e.target.value)}
            placeholder={t('spaces.desc_hint')}
            className="field w-full"
          />
          {(create.error || remove.error) && (
            <p role="alert" className="text-xs">{(create.error ?? remove.error)?.message}</p>
          )}
          <div className="flex justify-end">
            <Button type="submit" variant="primary" size="sm" disabled={!name.trim() || create.isPending}>
              <Plus size={14} />
              {t('common.create')}
            </Button>
          </div>
        </form>
      </div>
    </Modal>
  );
}
