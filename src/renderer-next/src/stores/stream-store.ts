import { create } from 'zustand';
import { cogseedApi } from '@/api/client';
import { queryClient } from '@/api/queries';
import { dispatchThread, type TurnDelta } from '@/api/turn-stream';
import type { ThreadSubmission } from '@/api/thread-types';
import type { StreamHandle } from '@/api/types';

interface ActiveTurnStep {
  id: string;
  label: string;
  status: 'running' | 'done' | 'error';
}

interface ActiveTurn {
  input: ThreadSubmission;
  startedAt: string;
  cid?: string;
  requestId: string;
  assistantText: string;
  thinkingText: string;
  steps: ActiveTurnStep[];
  status: 'submitting' | 'streaming' | 'stopping' | 'error';
  error?: string;
}

export interface QueuedMessage extends ThreadSubmission {
  id: string;
}

interface StreamState {
  activeByBot: Record<string, ActiveTurn | undefined>;
  queueByBot: Record<string, QueuedMessage[]>;
  sendMessage: (input: ThreadSubmission, requestId?: string) => Promise<void>;
  removeQueued: (botId: string, id: string) => void;
  stopBotTurn: (botId: string) => Promise<void>;
  clearAll: () => void;
}

const handles = new Map<string, StreamHandle>();
const pendingDeltas = new Map<string, TurnDelta[]>();
const flushFrames = new Map<string, number>();

function applyDeltas(turn: ActiveTurn, deltas: TurnDelta[]): ActiveTurn {
  let assistantText = turn.assistantText;
  let thinkingText = turn.thinkingText;
  let steps = turn.steps;
  let stepsCloned = false;

  for (let i = 0; i < deltas.length; i += 1) {
    const delta = deltas[i]!;
    if (delta.kind === 'tool') {
      const { id, name, phase, isError } = delta.step;
      const step: ActiveTurnStep = {
        id,
        label: name,
        status: phase === 'end' ? (isError ? 'error' : 'done') : 'running',
      };
      if (!stepsCloned) {
        steps = steps.slice();
        stepsCloned = true;
      }
      const existing = steps.findIndex(s => s.id === id);
      if (existing >= 0) steps[existing] = step;
      else steps.push(step);
    } else if (delta.kind === 'thinking') {
      thinkingText += delta.text;
    } else {
      assistantText = delta.kind === 'message' ? delta.text : assistantText + delta.text;
    }
  }

  return { ...turn, assistantText, thinkingText, steps };
}

export const useStreamStore = create<StreamState>((set, get) => {
  const put = (id: string, turn?: ActiveTurn) => set(s => ({ activeByBot: { ...s.activeByBot, [id]: turn } }));

  const cancelPendingFlush = (botId: string) => {
    const frameId = flushFrames.get(botId);
    if (frameId !== undefined) {
      cancelAnimationFrame(frameId);
      flushFrames.delete(botId);
    }
    pendingDeltas.delete(botId);
  };

  const flushDeltas = (botId: string, requestId: string) => {
    const frameId = flushFrames.get(botId);
    if (frameId !== undefined) {
      cancelAnimationFrame(frameId);
      flushFrames.delete(botId);
    }
    const batch = pendingDeltas.get(botId);
    if (!batch?.length) return;
    pendingDeltas.delete(botId);
    const active = get().activeByBot[botId];
    if (active?.requestId === requestId && active.status !== 'stopping') {
      put(botId, applyDeltas(active, batch));
    }
  };

  const enqueueDelta = (botId: string, requestId: string, delta: TurnDelta) => {
    let batch = pendingDeltas.get(botId);
    if (!batch) {
      batch = [];
      pendingDeltas.set(botId, batch);
    }
    batch.push(delta);
    if (!flushFrames.has(botId)) {
      flushFrames.set(botId, requestAnimationFrame(() => flushDeltas(botId, requestId)));
    }
  };

  const finish = (botId: string) => {
    cancelPendingFlush(botId);
    handles.delete(botId);
    put(botId);
    for (const prefix of ['thread-page', 'thread-tasks', 'thread-search']) {
      void queryClient.invalidateQueries({ queryKey: [prefix, botId] });
    }
    const [next, ...rest] = get().queueByBot[botId] ?? [];
    if (next) {
      set(s => ({ queueByBot: { ...s.queueByBot, [botId]: rest } }));
      void get().sendMessage(next, next.id);
    }
  };

  return {
    activeByBot: {}, queueByBot: {},

    removeQueued: (botId, id) => set(s => ({ queueByBot: {
      ...s.queueByBot, [botId]: (s.queueByBot[botId] ?? []).filter(item => item.id !== id),
    } })),

    sendMessage: async (input, requestId = crypto.randomUUID()) => {
      const { botId } = input;
      const previous = get().activeByBot[botId];
      if (previous && !(previous.status === 'error' && previous.requestId === requestId)) {
        set(s => ({ queueByBot: { ...s.queueByBot, [botId]: [...s.queueByBot[botId] ?? [], { ...input, id: requestId }] } }));
        return;
      }
      const turn: ActiveTurn = {
        input, requestId, startedAt: previous?.startedAt ?? new Date().toISOString(),
        assistantText: '', thinkingText: '', steps: [], status: 'submitting',
      };
      const current = () => {
        const active = get().activeByBot[botId];
        return active?.requestId === requestId && active.status !== 'stopping' ? active : undefined;
      };
      cancelPendingFlush(botId);
      put(botId, turn);
      try {
        if (previous?.status === 'error') {
          const accepted = await cogseedApi.acceptedThreadRequest(requestId);
          if (!current()) return;
          if (accepted) { finish(botId); return; }
        }
        const pin = await cogseedApi.pinThreadSubmission({ ...input, requestId, assistantId: botId });
        if (!current()) return;
        if (pin.claim?.state !== 'accepted') {
          put(botId, { ...turn, cid: pin.cid, status: 'streaming' });
          const handle = dispatchThread(input, pin, delta => {
            if (current()) enqueueDelta(botId, requestId, delta);
          });
          handles.set(botId, handle);
          await handle.promise;
          flushDeltas(botId, requestId);
        }
        if (current()) finish(botId);
      } catch (error) {
        flushDeltas(botId, requestId);
        const active = current();
        if (!active) return;
        handles.get(botId)?.cancel();
        handles.delete(botId);
        put(botId, { ...active, status: 'error', error: (error as Error).message });
      }
    },

    stopBotTurn: async botId => {
      const active = get().activeByBot[botId];
      if (!active || active.status === 'stopping') return;
      cancelPendingFlush(botId);
      put(botId, { ...active, status: 'stopping' });
      handles.get(botId)?.cancel();
      try {
        if (active.cid && active.status !== 'error') await cogseedApi.abortConversation(active.cid);
        if (get().activeByBot[botId]?.requestId === active.requestId) finish(botId);
      } catch (error) {
        if (get().activeByBot[botId]?.requestId === active.requestId)
          put(botId, { ...active, status: 'error', error: (error as Error).message });
      }
    },

    clearAll: () => {
      for (const botId of [...flushFrames.keys()]) cancelPendingFlush(botId);
      pendingDeltas.clear();
      for (const handle of handles.values()) handle.cancel();
      handles.clear();
      set({ activeByBot: {}, queueByBot: {} });
    },
  };
});
