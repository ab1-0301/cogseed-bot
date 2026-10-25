import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { trustedIpcSender } from '../../helpers/trusted-ipc-sender';

type InvokeFn = (
  event: unknown,
  request: { channel: string; payload?: unknown },
) => Promise<{ ok: boolean; error?: string } & Record<string, unknown>>;

let invokeHandler: InvokeFn | null = null;
let tmp = '';
let previous: string | undefined;

const outboundMock = vi.hoisted(() => ({
  sendA2AQuestion: vi.fn(async () => ({ sent: true })),
  prepareA2AQuestion: vi.fn(async () => ({ prepared: true, requestId: 'request-1' })),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: InvokeFn) => {
      if (channel === 'cogseed.invoke') invokeHandler = fn;
    },
    on: vi.fn(),
  },
  shell: { openExternal: vi.fn(), showItemInFolder: vi.fn() },
  BrowserWindow: { getFocusedWindow: vi.fn(() => null), getAllWindows: vi.fn(() => []) },
  dialog: { showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })) },
  app: { getPath: vi.fn(() => os.tmpdir()), isPackaged: false },
}));
vi.mock('../../../src/main/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  logFromRenderer: vi.fn(),
}));
vi.mock('../../../src/main/features/a2a/outbound', () => outboundMock);
vi.mock('../../../src/main/features/a2a/relay-pump', () => ({ startRelayPump: vi.fn() }));
vi.mock('../../../src/main/features/contacts/presence', () => ({ startPresenceHeartbeat: vi.fn() }));

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-question-send-ipc-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = tmp;
  invokeHandler = null;
  outboundMock.sendA2AQuestion.mockClear();
  vi.resetModules();
  vi.doMock('../../../src/main/ipc/local_agents', () => ({ invokeHandlers: {} }));
  const users = await import('../../../src/main/features/users');
  users.activateUser('u1');
  const ipc = await import('../../../src/main/ipc/index');
  ipc.register();
});

afterEach(() => {
  if (previous === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(tmp, { recursive: true, force: true });
});

function call(payload: unknown): ReturnType<InvokeFn> {
  if (!invokeHandler) throw new Error('invoke handler not registered');
  return invokeHandler(
    { sender: trustedIpcSender() },
    { channel: 'a2a.question.send', payload },
  );
}

describe('ipc > a2a.question.send', () => {
  it('rejects an explicitly malformed mode before dispatching to outbound relay', async () => {
    const result = await call({ contactUserId: 'cs_alice', text: 'hello', mode: 'resume' });

    expect(result).toMatchObject({ ok: false, error: 'invalid a2a question mode' });
    expect(outboundMock.sendA2AQuestion).not.toHaveBeenCalled();
  });
});
