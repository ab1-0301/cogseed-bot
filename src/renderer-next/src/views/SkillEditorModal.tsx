import { useState } from 'react';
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

async function skillContent(content: string, name: string, description: string, edits: { name?: string; description?: string }) {
  const front = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(content);
  if (!front) return `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(description)}\n---\n${content}`;
  if (edits.name === undefined && edits.description === undefined) return content;
  const { parseDocument } = await import('yaml');
  const header = parseDocument(front[1]!);
  if (header.errors.length) throw header.errors[0];
  if (edits.name !== undefined) header.set('name', name);
  if (edits.description !== undefined) header.set('description', description);
  const newline = front[0].includes('\r\n') ? '\r\n' : '\n';
  return '---' + newline + header.toString().replace(/\n/g, newline) + '---' + newline + content.slice(front[0].length);
}

export function SkillEditorModal({ skillId, onClose }: { skillId: string; onClose: () => void }) {
  const { t, lang } = useI18n();
  const qc = useQueryClient();
  const isNew = skillId === 'new';

  const doc = useQuery({
    queryKey: ['skill-doc', skillId],
    queryFn: () => cogseedApi.getSkill(skillId),
    enabled: !isNew,
  });

  const versions = useQuery({
    queryKey: ['skill-versions', skillId],
    queryFn: () => cogseedApi.listSkillVersions(skillId),
    enabled: !isNew,
  });

  const [id] = useState(() => isNew ? `skill-${crypto.randomUUID()}` : skillId);
  const [edits, setEdits] = useState<{ name?: string; description?: string; content?: string }>({});
  const name = edits.name ?? doc.data?.name ?? '';
  const description = edits.description ?? doc.data?.description ?? '';
  const content = edits.content ?? doc.data?.content ?? (isNew ? '# Skill\n\n' : '');
  const [mode, setMode] = useState<'write' | 'preview'>('write');

  const invalidate = () => Promise.all([
    qc.invalidateQueries({ queryKey: queryKeys.skills }),
    qc.invalidateQueries({ queryKey: ['skill-doc', id] }),
    qc.invalidateQueries({ queryKey: ['skill-versions', id] }),
  ]);

  const save = useMutation({
    mutationFn: async () => cogseedApi.saveSkill({ enabled: doc.data?.enabled ?? true, source: 'custom',
      id, name: name.trim(), description: description.trim(), content: await skillContent(content, name.trim(), description.trim(), edits) }),
    onSuccess: () => {
      void invalidate();
      toast.success(t('skills.saved_toast'));
    },
  });

  const remove = useMutation({
    mutationFn: () => cogseedApi.deleteSkill(skillId),
    onSuccess: () => {
      qc.removeQueries({ queryKey: ['skill-doc', id] });
      qc.removeQueries({ queryKey: ['skill-versions', id] });
      void qc.invalidateQueries({ queryKey: queryKeys.skills });
    },
  });

  const rollback = useMutation({
    mutationFn: (version: string) => cogseedApi.rollbackSkill(skillId, version),
    onSuccess: invalidate,
  });
  const busy = save.isPending || remove.isPending || rollback.isPending;
  const canSave = !busy && (isNew || doc.isSuccess) && !!name.trim() && !!content.trim();

  return (
    <Modal
      open
      onClose={onClose}
      title={t(isNew ? 'skills.new_title' : 'skills.edit_title')}
      description={isNew ? t('skills.new_desc') : id}
      size="lg"
    >
      <form
        className="space-y-3.5"
        onSubmit={e => {
          e.preventDefault();
          if (canSave) save.mutate(undefined, { onSuccess: onClose });
        }}
      >
        {doc.error && <p role="alert" className="text-xs">{doc.error.message}
          <Button size="xs" onClick={() => void doc.refetch()}>{t('common.retry')}</Button></p>}
        <fieldset disabled={busy || (!isNew && !doc.isSuccess)} className="space-y-3.5">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="field-label">{t('skills.name')}</span>
            <input required value={name} onChange={e => setEdits({ ...edits, name: e.target.value })} className="field w-full" />
          </label>
          <label className="block">
            <span className="field-label">{t('skills.desc')}</span>
            <input value={description} onChange={e => setEdits({ ...edits, description: e.target.value })} className="field w-full" />
          </label>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label htmlFor="skill-instructions" className="field-label mb-0">{t('skills.content')}</label>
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
              id="skill-instructions"
              required
              rows={9}
              value={content}
              onChange={e => setEdits({ ...edits, content: e.target.value })}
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
                <Button variant="ghost" size="xs" onClick={() => rollback.mutate(ver.digest, { onSuccess: () => setEdits({}) })}>
                  <RotateCcw size={11} />
                  {t('skills.rollback')}
                </Button>
              </div>
            ))}
          </div>
        )}

        </fieldset>
        {(save.error || remove.error || rollback.error) && (
          <p role="alert" className="text-xs">{(save.error ?? remove.error ?? rollback.error)?.message}</p>
        )}

        <div className="flex items-center justify-between pt-2">
          <div>
            {!isNew && (
              <Button variant="ghost" size="xs" className="text-[var(--status-danger)]" disabled={busy} onClick={() => remove.mutate(undefined, { onSuccess: onClose })}>
                <Trash2 size={13} />
                {t('common.delete')}
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
            <Button type="submit" variant="primary" disabled={!canSave}>{t('common.save')}</Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
