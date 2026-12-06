import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RotateCcw, Trash2 } from 'lucide-react';
import { cogseedApi } from '@/api/client';
import { queryKeys } from '@/api/queries';
import { StreamingMarkdown } from '@/components/markdown/StreamingMarkdown';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { cn } from '@/lib/cn';
import { useI18n } from '@/lib/i18n';
import { toast } from '@/stores/toast-store';

export function SkillEditorModal({ skillId, onClose }: { skillId: string | 'new' | null; onClose: () => void }) {
  const { t, lang } = useI18n();
  const qc = useQueryClient();
  const isNew = skillId === 'new';

  const doc = useQuery({
    queryKey: ['skill-doc', skillId],
    queryFn: () => cogseedApi.getSkill(skillId!),
    enabled: Boolean(skillId && !isNew),
  });

  const versions = useQuery({
    queryKey: ['skill-versions', skillId],
    queryFn: () => cogseedApi.listSkillVersions(skillId!),
    enabled: Boolean(skillId && !isNew),
  });

  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [content, setContent] = useState('');
  const [mode, setMode] = useState<'write' | 'preview'>('write');
  const hydratedKey = useRef<string | null>(null);

  useEffect(() => {
    if (!skillId) {
      hydratedKey.current = null;
      return;
    }
    if (isNew) {
      if (hydratedKey.current === 'new') return;
      hydratedKey.current = 'new';
      setMode('write');
      setId(`skill-${Date.now().toString(36)}`);
      setName('');
      setDescription('');
      setContent('# Skill\n\n');
    } else if (doc.data && hydratedKey.current !== skillId) {
      hydratedKey.current = skillId;
      setMode('write');
      setId(doc.data.id);
      setName(doc.data.name);
      setDescription(doc.data.description ?? '');
      setContent(doc.data.content);
    }
  }, [skillId, isNew, doc.data]);

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: queryKeys.skills });
    if (skillId && !isNew) {
      void qc.invalidateQueries({ queryKey: ['skill-doc', skillId] });
      void qc.invalidateQueries({ queryKey: ['skill-versions', skillId] });
    }
  };

  const save = useMutation({
    mutationFn: () => cogseedApi.saveSkill({ id: id.trim(), name: name.trim(), description: description.trim(), content, enabled: true, source: 'custom' }),
    onSuccess: () => {
      invalidate();
      toast.success(t('skills.saved_toast'));
      onClose();
    },
  });

  const remove = useMutation({
    mutationFn: () => cogseedApi.deleteSkill(skillId!),
    onSuccess: () => {
      invalidate();
      onClose();
    },
  });

  const rollback = useMutation({
    mutationFn: (version: string) => cogseedApi.rollbackSkill(skillId!, version),
    onSuccess: invalidate,
  });

  return (
    <Modal
      open={Boolean(skillId)}
      onClose={onClose}
      title={t(isNew ? 'skills.new_title' : 'skills.edit_title')}
      description={isNew ? t('skills.new_desc') : id}
      size="lg"
    >
      <form
        className="space-y-3.5"
        onSubmit={e => {
          e.preventDefault();
          if (name.trim()) save.mutate();
        }}
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="field-label">{t('skills.name')}</span>
            <input required value={name} onChange={e => setName(e.target.value)} className="field w-full" />
          </label>
          <label className="block">
            <span className="field-label">{t('skills.desc')}</span>
            <input value={description} onChange={e => setDescription(e.target.value)} className="field w-full" />
          </label>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="field-label mb-0">{t('skills.content')}</span>
            <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-0.5">
              {(['write', 'preview'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  className={cn(
                    'rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors',
                    mode === m ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]' : 'text-[var(--text-muted)]',
                  )}
                >
                  {t(`skills.${m}`)}
                </button>
              ))}
            </div>
          </div>

          {mode === 'write' ? (
            <textarea
              required
              rows={9}
              value={content}
              onChange={e => setContent(e.target.value)}
              className="field w-full font-mono text-[12.5px] leading-relaxed"
            />
          ) : (
            <div className="min-h-[210px] max-h-[300px] overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-code)] p-4">
              <StreamingMarkdown content={content} />
            </div>
          )}
        </div>

        {!isNew && !!versions.data?.length && (
          <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-code)] p-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              {t('skills.versions')}
            </div>
            {versions.data.slice(0, 4).map(ver => (
              <div key={ver.digest} className="flex items-center justify-between text-[12px]">
                <span className="font-mono text-[var(--text-secondary)]">
                  {ver.digest.slice(0, 12)} · {new Date(ver.createdAt).toLocaleString(lang)}
                </span>
                <Button variant="ghost" size="xs" disabled={rollback.isPending} onClick={() => rollback.mutate(ver.digest)}>
                  <RotateCcw size={11} />
                  {t('skills.rollback')}
                </Button>
              </div>
            ))}
          </div>
        )}

        {(save.error || remove.error || rollback.error) && (
          <p role="alert" className="text-xs">{(save.error ?? remove.error ?? rollback.error)?.message}</p>
        )}

        <div className="flex items-center justify-between pt-2">
          <div>
            {!isNew && (
              <Button variant="ghost" size="xs" className="text-[var(--status-danger)]" disabled={remove.isPending} onClick={() => remove.mutate()}>
                <Trash2 size={13} />
                {t('common.delete')}
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
            <Button type="submit" variant="primary" disabled={!name.trim() || save.isPending}>{t('common.save')}</Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
