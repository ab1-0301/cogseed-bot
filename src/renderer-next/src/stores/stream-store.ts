import { create } from 'zustand';
import { cogseedApi, hasElectronBridge, ipcOnPush } from '@/api/client';
import { ipcStream } from '@/api/bridge';
import { queryClient } from '@/api/queries';
import { dispatchThread, type TurnDelta, type TurnHandle } from '@/api/turn-stream';
import type { ThreadSubmission } from '@/api/thread-types';
import type { StreamHandle } from '@/api/types';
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
  lastSteered?: string;
  backendFollowUps?: Array<{ id: string; content: string }>;
  status: 'submitting' | 'streaming' | 'stopping' | 'refreshing' | 'error';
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

const handles = new Map<string, TurnHandle>();
const pendingFrames = new Map<string, { frame: number; deltas: TurnDelta[] }>();
let accountVersion = 0;
// A follow-up may run after the primary stream ends or its UI is stopped.
type ControlScope = Pick<ThreadSubmission, 'botId' | 'spaceId'> & {
  watch: StreamHandle;
  pending: number;
  accepted: boolean;
  returned: Set<string>;
};
const controlScopes = new Map<string, ControlScope>();

function observeControls(cid: string, input: ThreadSubmission): ControlScope {
  const existing = controlScopes.get(cid);
  if (existing) return existing;
  const { botId, spaceId } = input;
  const watch = handles.get(botId)?.untilIdle ?? ipcStream('groupChat.events', { cid, untilIdle: true }, () => {});
  const scope = { botId, spaceId, watch, pending: 0, accepted: false, returned: new Set<string>() };
  controlScopes.set(cid, scope);
  const release = () => {
    if (controlScopes.get(cid) === scope) controlScopes.delete(cid);
  };
  void watch.promise.then(release, release);
  return scope;
}

export function subscribeTurnControl(onRecovered: () => void) {
  const off = ipcOnPush('conversations:turn-control', event => {
    const controls = controlScopes.get(event.cid);
    const scope = controls ?? Object.values(useStreamStore.getState().activeByBot).find(turn => turn?.cid === event.cid)?.input;
    if (!scope) return;
    const { botId, spaceId } = scope;
    const turn = useStreamStore.getState().activeByBot[botId];
    if (event.type === 'turn.steered') {
      if (turn?.cid === event.cid) useStreamStore.setState(s => ({ activeByBot: { ...s.activeByBot,
        [botId]: { ...turn, lastSteered: event.content } } }));
      return;
    }
    const messages = [...event.steering, ...event.followUps];
    if (!messages.length) return;
    if (controls?.pending) for (const item of event.followUps) controls.returned.add(item.id);
    useShellStore.getState().appendToDraft(JSON.stringify([botId, spaceId]), messages.map(m => m.content).join('\n'));
    if (turn?.cid === event.cid && turn.backendFollowUps?.length) {
      const returned = new Set(event.followUps.map(m => m.id));
      useStreamStore.setState(s => ({ activeByBot: { ...s.activeByBot, [botId]: { ...turn,
        backendFollowUps: turn.backendFollowUps?.filter(m => !returned.has(m.id)) } } }));
    }
    onRecovered();
  });
  const offUpdated = ipcOnPush('conversations:updated', ({ cid }) => {
    const scope = controlScopes.get(cid) ?? Object.values(useStreamStore.getState().activeByBot).find(turn => turn?.cid === cid)?.input;
    if (!scope) return;
    void queryClient.invalidateQueries({ queryKey: ['thread-page', scope.botId] }, { cancelRefetch: false });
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
  const put = (id: string, turn?: ActiveTurn) => set(s => {
    const activeByBot = { ...s.activeByBot };
    if (turn) activeByBot[id] = turn;
    else delete activeByBot[id];
    return { activeByBot };
  });

  const cancelPendingFlush = (botId: string) => {
    const pending = pendingFrames.get(botId);
    if (pending) cancelAnimationFrame(pending.frame);
    pendingFrames.delete(botId);
  };

  const flushDeltas = (botId: string, requestId: string) => {
    const active = get().activeByBot[botId];
    const pending = pendingFrames.get(botId);
    if (!pending || active?.requestId !== requestId || active.status !== 'streaming') return;
    cancelPendingFlush(botId);
    put(botId, applyDeltas(active, pending.deltas));
  };

  const enqueueDelta = (botId: string, requestId: string, delta: TurnDelta) => {
    const pending = pendingFrames.get(botId);
    if (pending) pending.deltas.push(delta);
    else pendingFrames.set(botId, { deltas: [delta], frame: requestAnimationFrame(() => flushDeltas(botId, requestId)) });
  };

  const finish = async (botId: string, cid = get().activeByBot[botId]?.cid) => {
    const active = get().activeByBot[botId]!;
    const requestId = active.requestId;
    if (cid) {
      void queryClient.invalidateQueries({ queryKey: ['checkpoints', cid] });
      void queryClient.invalidateQueries({ queryKey: ['branches', cid] });
    }
    cancelPendingFlush(botId);
    handles.delete(botId);
    put(botId, { ...active, cid, status: 'refreshing' });
    for (const prefix of ['thread-tasks', 'thread-search']) {
      void queryClient.invalidateQueries({ queryKey: [prefix, botId] });
    }
    // Keep the final reply visible while the mounted history reloads.
    await queryClient.invalidateQueries({ queryKey: ['thread-page', botId] });
    if (get().activeByBot[botId]?.requestId !== requestId) return;
    put(botId);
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
    const version = accountVersion;
    const scope = observeControls(cid, turn.input);
    scope.pending++;
    try {
      const receipt = await cogseedApi[action](cid, content);
      if (version !== accountVersion) return;
      scope.accepted = true;
      const current = get().activeByBot[botId];
      if (receipt.mode === 'queued' && current?.requestId === turn.requestId && !scope.returned.has(receipt.id)) {
        put(botId, { ...current, backendFollowUps: [...current.backendFollowUps ?? [], { id: receipt.id, content }] });
      }
      if (receipt.mode === 'started') void queryClient.invalidateQueries({ queryKey: ['thread-page', botId] });
    } catch (error) {
      if (version === accountVersion) throw error;
    } finally {
      if (--scope.pending === 0) {
        scope.returned.clear();
        if (!scope.accepted && handles.get(botId)?.untilIdle !== scope.watch) scope.watch.cancel();
      }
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
        return active?.requestId === requestId && (active.status === 'submitting' || active.status === 'streaming') ? active : undefined;
      };
      cancelPendingFlush(botId);
      put(botId, turn);
      try {
        if (previous?.status === 'error') {
          const accepted = await cogseedApi.acceptedThreadRequest(requestId);
          if (!current()) return;
          if (accepted) return finish(botId);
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
          if (!current()) return;
          flushDeltas(botId, requestId);
        }
        if (current()) await finish(botId, pin.cid);
      } catch (error) {
        if (!current()) return;
        flushDeltas(botId, requestId);
        const active = current()!;
        handles.get(botId)?.cancel();
        handles.delete(botId);
        put(botId, { ...active, status: 'error', error: (error as Error).message });
      }
    },

    stopBotTurn: async botId => {
      const active = get().activeByBot[botId];
      if (!active || active.status === 'stopping' || active.status === 'refreshing') return;
      flushDeltas(botId, active.requestId);
      const stopping = { ...get().activeByBot[botId]!, status: 'stopping' as const };
      put(botId, stopping);
      const handle = handles.get(botId);
      // The abort ends the shared watch after the backend has returned any unconsumed messages.
      if (!handle?.untilIdle || !active.cid || controlScopes.get(active.cid)?.watch !== handle.untilIdle) handle?.cancel();
      try {
        if (active.cid && active.status !== 'error') await cogseedApi.abortConversation(active.cid);
        if (get().activeByBot[botId]?.requestId === active.requestId) await finish(botId);
      } catch (error) {
        if (get().activeByBot[botId]?.requestId === active.requestId)
          put(botId, { ...stopping, status: 'error', error: (error as Error).message });
      }
    },

    clearAll: () => {
      accountVersion++;
      for (const scope of controlScopes.values()) scope.watch.cancel();
      controlScopes.clear();
      for (const botId of pendingFrames.keys()) cancelPendingFlush(botId);
      for (const handle of handles.values()) handle.cancel();
      handles.clear();
      set({ activeByBot: {}, queueByBot: {} });
    },
  };
});
