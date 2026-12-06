import type { InvokeChannel, InvokeInput, InvokeOutput, StreamChannel, StreamInput, StreamEvent } from '../../shared/ipc-contract';
export type Routes = { [C in InvokeChannel]: (input: InvokeInput<C>, signal: AbortSignal) => InvokeOutput<C> | Promise<InvokeOutput<C>> };
export type Streams = { [C in StreamChannel]: (input: StreamInput<C>, signal: AbortSignal, lifetime: AbortSignal) => AsyncIterable<StreamEvent<C>> };
export const ok = { ok: true } as const;
