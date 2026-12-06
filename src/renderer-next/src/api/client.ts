import { hasElectronBridge, invokeContract, ipcInvoke } from './bridge';
import { historyApi } from './history';
import { catalogApi } from './catalog';
import { workbenchApi } from './workbench';
import { settingsApi } from './settings';
import { appendPreviewMessage, previewPage, previewSearch } from './preview-thread';
import type { PersonalBotThreadPage, ThreadFilter, ThreadPinReceipt } from './types';
import type {
  DraftBinding, DraftFile, DraftHandle, DraftImportResult, ThreadScope, ThreadSearchHit, DraftSelection, ExecutionConfig,
} from './thread-types';

export { hasElectronBridge, ipcOnPush } from './bridge';

function browserFiles(): Promise<File[]> {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  return new Promise(resolve => {
    input.onchange = () => resolve(Array.from(input.files ?? []));
    input.oncancel = () => resolve([]);
    input.click();
  });
}

async function uploadFile(handle: DraftHandle, file: File): Promise<DraftFile> {
  if (!hasElectronBridge()) return { name: file.name, attachmentId: crypto.randomUUID(), revision: '1' };
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve((reader.result as string).split(',')[1]!);
    reader.readAsDataURL(file);
  });
  const { info } = await ipcInvoke<{ info: DraftFile }>('personal_bot.thread_draft_upload', {
    ...handle, name: file.name, data,
  });
  return info;
}

export const cogseedApi = {
  ...catalogApi,
  ...workbenchApi,
  ...historyApi,
  ...settingsApi,

  async getEnv() {
    const env = window.cogseed ? await window.cogseed.env() : { isDev: true, version: '1.5.0-next' };
    return { ...env, preview: !hasElectronBridge() };
  },

  async getThreadPage({ assistantId, filter, cursor, limit = 50 }: {
    assistantId: string; filter: ThreadFilter; cursor?: string; limit?: number;
  }): Promise<PersonalBotThreadPage> {
    if (!hasElectronBridge()) return previewPage(assistantId, filter, limit, cursor);
    return ipcInvoke('personal_bot.thread_page', { assistantId, filter, limit, ...(cursor && { cursor }) });
  },

  async searchThread(assistantId: string, query: string, spaceId?: string | null) {
    if (!hasElectronBridge()) return previewSearch(assistantId, query, spaceId);
    const { results } = await ipcInvoke<{ results: ThreadSearchHit[] }>('personal_bot.thread_search', {
      assistantId, query, ...(spaceId !== undefined && { spaceId }),
    });
    return results;
  },

  async createDraft(scope: ThreadScope): Promise<DraftHandle> {
    const binding = hasElectronBridge()
      ? await ipcInvoke<DraftBinding>('personal_bot.thread_draft_create', { ...scope })
      : { draftCid: crypto.randomUUID(), bindingToken: crypto.randomUUID() };
    return { ...scope, draftCid: binding.draftCid, bindingToken: binding.bindingToken };
  },

  async importDraftFiles(handle: DraftHandle, files?: File[]): Promise<DraftImportResult> {
    if (!files && hasElectronBridge()) {
      try {
        return await ipcInvoke('personal_bot.thread_draft_pick', { ...handle, kind: 'file' });
      } catch (error) {
        if (!(error instanceof Error) || !(('code' in error && error.code === 'E_IPC_CHANNEL') ||
          /unknown channel|Unavailable (?:IPC channel|channel on this transport)/i.test(error.message))) throw error;
      }
    }
    const result: DraftImportResult = { items: [], errors: [] };
    for (const file of files ?? await browserFiles()) {
      try {
        const imported = await window.cogseed?.importDroppedAttachments?.(handle.draftCid, [file], handle);
        if (imported && 'items' in imported) {
          result.items.push(...imported.items);
          result.errors.push(...imported.errors);
        } else if (imported && imported.error !== 'no local paths') {
          result.errors.push({ name: file.name, error: imported.error });
        } else {
          result.items.push(await uploadFile(handle, file));
        }
      } catch (error) {
        result.errors.push({ name: file.name, error: (error as Error).message });
      }
    }
    return result;
  },

  async pinThreadSubmission(input: ThreadScope & {
    requestId: string; content: string; attachments?: string[];
    draftAttachments?: DraftSelection; executionConfig?: ExecutionConfig;
  }): Promise<ThreadPinReceipt> {
    const { assistantId, spaceId, requestId, content, attachments, draftAttachments, executionConfig } = input;
    if (!hasElectronBridge()) {
      const names = draftAttachments?.selected.map(file => file.name) ?? attachments ?? [];
      appendPreviewMessage({ botId: assistantId, spaceId, content }, requestId, false, names);
      return { requestId, cid: `conv-${assistantId}`, created: false, fingerprint: requestId, attachments: names };
    }
    return ipcInvoke('personal_bot.thread_pin', {
      requestId, target: { kind: 'new-work', assistantId, spaceId }, content,
      recipientAgentId: assistantId, recipientOrigin: 'user_selection',
      ...(draftAttachments ? { draftAttachments } : attachments?.length && { attachments }),
      ...(executionConfig && { executionConfig }),
    });
  },

  async sendGroupChat(params: {
    cid: string; content: string; recipientAgentId?: string; submitRequestId?: string; attachments?: string[];
  }): Promise<{ ok?: boolean; run_id?: string }> {
    if (!hasElectronBridge()) return { ok: true };
    return ipcInvoke('groupChat.send', {
      cid: params.cid, content: params.content, attachments: params.attachments,
      submit_request_id: params.submitRequestId,
      ...(params.recipientAgentId && { recipient_agent_id: params.recipientAgentId, recipient_origin: 'user_selection' }),
    });
  },

  async acceptedThreadRequest(requestId: string) {
    if (!hasElectronBridge()) return false;
    const res = await ipcInvoke<Pick<ThreadPinReceipt, 'claim'>>('personal_bot.thread_status', { requestId });
    return res.claim?.state === 'accepted';
  },

  async abortConversation(cid: string) {
    if (hasElectronBridge()) await ipcInvoke('groupChat.abort', { cid });
  },

  async steerConversation(cid: string, content: string) {
    if (!hasElectronBridge()) return { mode: 'steered' as const, runId: cid, messageId: crypto.randomUUID() };
    return invokeContract('conversations.steer', { cid, content });
  },

  async followUpConversation(cid: string, content: string) {
    if (!hasElectronBridge()) return { mode: 'queued' as const, runId: cid, id: crypto.randomUUID() };
    return invokeContract('conversations.followUp', { cid, content });
  },
};
