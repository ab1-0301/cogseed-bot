import { create } from 'zustand';
import { cogseedApi, hasElectronBridge, ipcOnPush } from '@/api/client';
import { queryClient } from '@/api/queries';
import { dispatchThread, type TurnDelta } from '@/api/turn-stream';
import type { ThreadSubmission } from '@/api/thread-types';
import type { StreamHandle } from '@/api/types';
import type { PushEvent } from '../../../shared/ipc-contract';
import { useShellStore } from './shell-store';

export interface ActiveTurnStep {
  id: string;
  label: string;
  status: 'running' | 'done' | 'error';
  output?: string;
}

interface ActiveTurn {
  input: ThreadSubmission;
  startedAt: string;
  cid?: string;
  requestId: string;
  assistantText: string;
  thinkingText: string;
  steps: ActiveTurnStep[];
  steeredNotes?: string[];
  backendFollowUps?: Array<{ id: string; content: string }>;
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
  steerActiveTurn: (botId: string, content: string) => Promise<void>;
  followUpActiveTurn: (botId: string, content: string) => Promise<void>;
  removeQueued: (botId: string, id: string) => void;
  stopBotTurn: (botId: string) => Promise<void>;
  clearAll: () => void;
}

const handles = new Map<string, StreamHandle>();
const pendingDeltas = new Map<string, TurnDelta[]>();
const flushFrames = new Map<string, number>();
// A backend follow-up can outlive the stream that queued it, including after Stop.
const controlScopes = new Map<string, Pick<ThreadSubmission, 'botId' | 'spaceId'>>();

function scopeForConversation(cid: string) {
  return Object.values(useStreamStore.getState().activeByBot).find(turn => turn?.cid === cid)?.input ?? controlScopes.get(cid);
}

export function subscribeTurnControl(onRecovered: () => void) {
  const off = ipcOnPush<PushEvent<'conversations:turn-control'>>('conversations:turn-control', event => {
    const scope = scopeForConversation(event.cid);
    if (!scope) return;
    const { botId, spaceId } = scope;
    const turn = useStreamStore.getState().activeByBot[botId];
    if (event.type === 'turn.steered') {
      if (turn?.cid === event.cid) useStreamStore.setState(s => ({ activeByBot: { ...s.activeByBot,
        [botId]: { ...turn, steeredNotes: [...turn.steeredNotes ?? [], event.content] } } }));
      void queryClient.invalidateQueries({ queryKey: ['thread-page', botId] });
      return;
    }
    const messages = [...event.steering, ...event.followUps];
    if (!messages.length) return;
    useShellStore.getState().appendToDraft(JSON.stringify([botId, spaceId]), messages.map(m => m.content).join('\n'));
    if (turn?.cid === event.cid && turn.backendFollowUps?.length) {
      const returned = new Set(event.followUps.map(m => m.id));
      useStreamStore.setState(s => ({ activeByBot: { ...s.activeByBot, [botId]: { ...turn,
        backendFollowUps: turn.backendFollowUps?.filter(m => !returned.has(m.id)) } } }));
    }
    onRecovered();
  });
  const offUpdated = ipcOnPush<PushEvent<'conversations:updated'>>('conversations:updated', ({ cid }) => {
    const scope = controlScopes.get(cid);
    if (!scope) return;
    controlScopes.delete(cid);
    void queryClient.invalidateQueries({ queryKey: ['thread-page', scope.botId] });
  });
  return () => { off(); offUpdated(); };
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
function outputTail(previous: string, chunk: string) {
  const lines = (previous + chunk.slice(-4096)).slice(-4096).split(/(?<=\n)/).slice(-40).join('');
  const bytes = encoder.encode(lines);
  if (bytes.length <= 4096) return lines;
  let first = bytes.length - 4096;
  while ((bytes[first]! & 0xc0) === 0x80) first++;
  return decoder.decode(bytes.subarray(first));
}

function applyDeltas(turn: ActiveTurn, deltas: TurnDelta[]): ActiveTurn {
  let assistantText = turn.assistantText;
  let thinkingText = turn.thinkingText;
  let steps = turn.steps;
  let stepsCloned = false;

  for (let i = 0; i < deltas.length; i += 1) {
    const delta = deltas[i]!;
    if (delta.kind === 'tool' || delta.kind === 'tool-output') {
      const { id, name } = delta.kind === 'tool' ? delta.step : delta;
      if (!stepsCloned) {
        steps = steps.slice();
        stepsCloned = true;
      }
      const existing = steps.findIndex(s => s.id === id);
      const step: ActiveTurnStep = { status: 'running', ...steps[existing], id, label: name };
      if (delta.kind === 'tool-output') step.output = outputTail(step.output ?? '', delta.text);
      else if (delta.step.phase === 'end') step.status = delta.step.isError ? 'error' : 'done';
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
    const cid = get().activeByBot[botId]?.cid;
    if (cid) {
      void queryClient.invalidateQueries({ queryKey: ['checkpoints', cid] });
      void queryClient.invalidateQueries({ queryKey: ['branches', cid] });
    }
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

  async function directTurn(action: 'steerConversation' | 'followUpConversation', botId: string, content: string) {
    const turn = get().activeByBot[botId];
    if (!turn?.cid || !hasElectronBridge()) {
      return get().sendMessage({ botId, spaceId: turn ? turn.input.spaceId : useShellStore.getState().spaceByBot[botId] ?? null,
        content, executionConfig: turn?.input.executionConfig });
    }
    const cid = turn.cid;
    controlScopes.set(cid, { botId, spaceId: turn.input.spaceId });
    try {
      const receipt = await cogseedApi[action](cid, content);
      const current = get().activeByBot[botId];
      if (receipt.mode === 'queued' && current?.requestId === turn.requestId) {
        put(botId, { ...current, backendFollowUps: [...current.backendFollowUps ?? [], { id: receipt.id, content }] });
      }
      if (receipt.mode === 'started') void queryClient.invalidateQueries({ queryKey: ['thread-page', botId] });
    } catch (error) {
      controlScopes.delete(cid);
      throw error;
    }
  }

  return {
    activeByBot: {}, queueByBot: {},
    steerActiveTurn: (botId, content) => directTurn('steerConversation', botId, content),
    followUpActiveTurn: (botId, content) => directTurn('followUpConversation', botId, content),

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
        input, requestId, cid: previous?.cid, startedAt: previous?.startedAt ?? new Date().toISOString(),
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
      controlScopes.clear();
      for (const botId of [...flushFrames.keys()]) cancelPendingFlush(botId);
      pendingDeltas.clear();
      for (const handle of handles.values()) handle.cancel();
      handles.clear();
      set({ activeByBot: {}, queueByBot: {} });
    },
  };
});
