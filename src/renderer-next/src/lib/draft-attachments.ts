import { cogseedApi } from '@/api/client';
import type { DraftSelection, ThreadScope } from '@/api/thread-types';
import { useShellStore, type FileDraft } from '@/stores/shell-store';

const empty: FileDraft = { items: [] };

export function useDraftAttachments(scopeKey: string, scope: ThreadScope) {
  const draft = useShellStore(s => s.filesByScope[scopeKey] ?? empty);
  const set = useShellStore(s => s.setFiles);
  const current = () => useShellStore.getState().filesByScope[scopeKey] ?? empty;

  async function add(files?: File[]) {
    const previous = current();
    if (previous.busy) return;
    const pending = { ...previous, busy: true, error: undefined };
    set(scopeKey, pending);
    try {
      const handle = previous.handle ?? await cogseedApi.createDraft(scope);
      if (current() !== pending) return;
      const result = await cogseedApi.importDraftFiles(handle, files);
      if (current() !== pending) return;
      const byId = new Map(previous.items.map(item => [item.attachmentId, item]));
      for (const { name, attachmentId, revision } of result.items) byId.set(attachmentId, { name, attachmentId, revision });
      set(scopeKey, { handle, items: [...byId.values()],
        error: result.errors.map(row => `${row.name}: ${row.error}`).join('\n') });
    } catch (error) {
      if (current() === pending) set(scopeKey, { ...previous, error: (error as Error).message });
    }
  }

  const selection: DraftSelection | undefined = draft.handle && draft.items.length
    ? { draftCid: draft.handle.draftCid, bindingToken: draft.handle.bindingToken, selected: draft.items } : undefined;
  return {
    draft, selection, add,
    remove: (id: string) => set(scopeKey, { ...draft, items: draft.items.filter(item => item.attachmentId !== id) }),
    clear: () => set(scopeKey, undefined),
  };
}
