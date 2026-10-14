import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { trustedIpcSender } from '../../helpers/trusted-ipc-sender';

vi.mock('electron', () => ({
  app: { isPackaged: false },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  dialog: { showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })) },
  BrowserWindow: { getAllWindows: vi.fn(() => []), getFocusedWindow: vi.fn(() => null) },
  shell: { showItemInFolder: vi.fn(), openPath: vi.fn(async () => '') },
  systemPreferences: {
    getMediaAccessStatus: vi.fn(() => 'granted'),
    askForMediaAccess: vi.fn(async () => true),
  },
}));

vi.mock('../../../src/main/features/kb_indexer', () => ({
  enqueue: vi.fn(),
  kbEvents: { on: vi.fn(), off: vi.fn(), emit: vi.fn() },
}));
vi.mock('../../../src/main/features/search', () => ({ upsertContext: vi.fn(), dropContext: vi.fn() }));
vi.mock('../../../src/main/features/kb_vector', () => ({ findBySha1: vi.fn(() => null) }));

let tmpDir: string;
let previousWorkspaceRoot: string | undefined;
const TEST_UID = 'uResolvePathHint';

beforeEach(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-path-hint-'));
  previousWorkspaceRoot = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = tmpDir;
  vi.resetModules();
  vi.clearAllMocks();
  const users = await import('../../../src/main/features/users');
  users.activateUser(TEST_UID);
  const userWorkspace = await import('../../../src/main/features/user_workspace');
  userWorkspace.setWorkspacePath(TEST_UID, tmpDir);
});

afterEach(() => {
  process.env.COGSEED_WORKSPACE_ROOT = previousWorkspaceRoot;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function invoke(hint: string): Promise<any> {
  const electron = await import('electron') as any;
  const { register } = await import('../../../src/main/ipc/index');
  register();
  const registered = electron.ipcMain.handle.mock.calls.find(([name]: [string]) => name === 'cogseed.invoke');
  expect(registered).toBeTruthy();
  return registered[1](
    { sender: trustedIpcSender() },
    { channel: 'workspace.resolvePathHint', payload: { hint } },
  );
}

describe('workspace.resolvePathHint', () => {
  it('resolves an agent-shortened `.../<dir>/<file>` hint to the workspace file', async () => {
    const dir = path.join(tmpDir, '跟进下下午和张浩的会议-4');
    fs.mkdirSync(dir);
    const file = path.join(dir, '2026-10-14_下午_张浩会议_任务清单_v001.md');
    fs.writeFileSync(file, '# 清单');

    const result = await invoke('.../跟进下下午和张浩的会议-4/2026-10-14_下午_张浩会议_任务清单_v001.md');

    expect(result).toMatchObject({ ok: true, exists: true, path: file });
  });

  it('reports a missing file without throwing', async () => {
    expect(await invoke('.../nowhere/missing.md')).toMatchObject({ ok: true, exists: false });
  });

  it('does not resolve directories', async () => {
    fs.mkdirSync(path.join(tmpDir, 'folder.md'));
    expect(await invoke('folder.md')).toMatchObject({ ok: true, exists: false });
  });

  it('never resolves an absolute file outside the workspace sandbox', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-path-hint-outside-'));
    const file = path.join(outside, 'secret.md');
    fs.writeFileSync(file, 'x');
    try {
      expect(await invoke(file)).toMatchObject({ ok: true, exists: false });
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});
