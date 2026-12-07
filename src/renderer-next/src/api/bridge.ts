import type { StreamHandle } from './types';
import type { InvokeChannel, InvokeInput, InvokeOutput, PushEvent, pushChannels } from '../../../shared/ipc-contract';

export function hasElectronBridge() {
  return !!window.cogseed;
}

export async function ipcInvoke<T = unknown>(channel: string, payload: Record<string, unknown> = {}): Promise<T> {
  const bridge = window.cogseed;
  if (!bridge) throw new Error(`IPC unavailable in preview mode: ${channel}`);
  const result = await bridge.invoke<T & { ok?: boolean; error?: string }>(channel, payload);
  if (result?.ok === false) throw new Error(result.error ?? channel);
  return result;
}

export const invokeContract: <C extends InvokeChannel>(channel: C, payload: InvokeInput<C>) => Promise<InvokeOutput<C>> = ipcInvoke;

export function ipcStream<T = Record<string, unknown>>(
  channel: string, payload: Record<string, unknown>, receive: (event: T) => void,
): StreamHandle {
  return window.cogseed?.stream(channel, payload, event => receive(event as T))
    ?? { promise: Promise.resolve(), cancel() {} };
}

export function ipcOnPush<C extends keyof typeof pushChannels>(channel: C, receive: (event: PushEvent<C>) => void) {
  return window.cogseed?.onPushEvent(channel, event => receive(event as PushEvent<C>)) ?? (() => {});
}
