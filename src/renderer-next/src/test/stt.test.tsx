import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Composer } from '@/components/thread/Composer';
import { useShellStore } from '@/stores/shell-store';
import { bot, coreReads, host, renderPage } from './renderer-host';

function microphone(options: { addModule?: () => Promise<void> } = {}) {
  const track = { stop: vi.fn() };
  const getUserMedia = vi.fn(async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }));
  const close = vi.fn(async () => {});
  const port = {
    onmessage: (_event: { data: ArrayBuffer | null }) => {},
    postMessage: () => port.onmessage({ data: null }),
    close: vi.fn(),
  };
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
  vi.stubGlobal('AudioContext', class {
    audioWorklet = { addModule: options.addModule ?? (async () => {}) };
    createMediaStreamSource() { return { connect: (node: AudioWorkletNode) => node }; }
    resume = async () => {};
    close = close;
  });
  vi.stubGlobal('AudioWorkletNode', class { port = port; connect() {} disconnect() {} });
  return { track, port, close, getUserMedia };
}

afterEach(() => {
  Reflect.deleteProperty(navigator, 'mediaDevices');
  vi.unstubAllGlobals();
});

it('replaces interim text at the selection, drains PCM before stop and releases the microphone', async () => {
  const mic = microphone();
  let acceptAudio!: () => void;
  const h = host({
    ...coreReads, 'modelAuthorizations.list': () => ({ authorizations: [] }),
    'stt.start': () => ({ sessionId: 'speech-1' }),
    'stt.pushAudio': () => new Promise(resolve => { acceptAudio = () => resolve({}); }),
    'stt.stop': () => ({ text: 'final' }),
  });
  renderPage(<Composer bot={bot} />);
  const input = screen.getByRole<HTMLTextAreaElement>('textbox');
  fireEvent.change(input, { target: { value: 'before [gap] after' } });
  input.setSelectionRange(7, 12);
  fireEvent.click(screen.getByTitle('Start dictation'));
  const stop = await screen.findByTitle('Finish dictation');
  const results = h.streams.get('stt.results')!;
  act(() => {
    results.emit({ type: 'event', event: { partial: 'fi' } });
    results.emit({ type: 'event', event: { partial: 'fina' } });
    mic.port.onmessage({ data: new Uint8Array([1, 2]).buffer });
  });
  expect(input).toHaveValue('before fina after');
  fireEvent.click(stop);
  await waitFor(() => expect(h.invoke).toHaveBeenCalledWith('stt.pushAudio', { sessionId: 'speech-1', chunk: 'AQI=' }));
  expect(h.invoke.mock.calls.some(([key]) => key === 'stt.stop')).toBe(false);
  await act(async () => acceptAudio());
  await screen.findByTitle('Start dictation');
  expect(input).toHaveValue('before final after');
  expect(mic.track.stop).toHaveBeenCalledOnce();
  expect(mic.close).toHaveBeenCalledOnce();
  expect(results.cancel).toHaveBeenCalledOnce();
});

it('cancels on a space switch and ignores late results from the old recording', async () => {
  const mic = microphone();
  const h = host({ ...coreReads, 'modelAuthorizations.list': () => ({ authorizations: [] }),
    'stt.start': () => ({ sessionId: 'speech-old' }), 'stt.cancel': () => ({}) });
  renderPage(<Composer bot={bot} />);
  fireEvent.click(screen.getByTitle('Start dictation'));
  await screen.findByTitle('Finish dictation');
  const stream = h.streams.get('stt.results')!;
  act(() => useShellStore.getState().setBotSpace(bot.agent_id, 'lab'));
  expect(h.invoke).toHaveBeenCalledWith('stt.cancel', { sessionId: 'speech-old' });
  expect(stream.cancel).toHaveBeenCalledOnce();
  expect(mic.track.stop).toHaveBeenCalledOnce();
  act(() => stream.emit({ type: 'event', event: { final: 'old text' } }));
  expect(screen.getByRole('textbox')).toHaveValue('');
});

it('releases media resources when cancelled while the worklet is loading', async () => {
  let finishModule!: () => void;
  const mic = microphone({ addModule: () => new Promise(resolve => { finishModule = resolve; }) });
  host({ ...coreReads, 'modelAuthorizations.list': () => ({ authorizations: [] }) });
  renderPage(<Composer bot={bot} />);
  fireEvent.click(screen.getByTitle('Start dictation'));
  await waitFor(() => expect(mic.getUserMedia).toHaveBeenCalledOnce());
  await waitFor(() => expect(finishModule).toEqual(expect.any(Function)));

  act(() => useShellStore.getState().setBotSpace(bot.agent_id, 'lab'));
  expect(mic.track.stop).toHaveBeenCalledOnce();
  expect(mic.close).toHaveBeenCalledOnce();

  await act(async () => finishModule());
  expect(mic.track.stop).toHaveBeenCalledOnce();
  expect(mic.close).toHaveBeenCalledOnce();
});

it('ignores a delayed cancellation error once another recording has started', async () => {
  microphone();
  let rejectCancel!: (error: Error) => void;
  let id = 0;
  host({ ...coreReads, 'modelAuthorizations.list': () => ({ authorizations: [] }),
    'stt.start': () => ({ sessionId: String(++id) }),
    'stt.cancel': () => new Promise((_, reject) => { rejectCancel = reject; }) });
  renderPage(<Composer bot={bot} />);
  fireEvent.click(screen.getByTitle('Start dictation'));
  await screen.findByTitle('Finish dictation');
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
  fireEvent.click(screen.getByTitle('Start dictation'));
  await screen.findByTitle('Finish dictation');
  await act(async () => rejectCancel(new Error('old cancel')));
  expect(screen.queryByRole('alert')).toBeNull();
});
