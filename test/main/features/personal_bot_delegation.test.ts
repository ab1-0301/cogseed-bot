import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { drainMainRuntimeForTest } from '../../helpers/drain-main-runtime';

vi.mock('../../../src/main/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

let tmpDir: string;
let prevWs: string | undefined;
const TEST_UID = 'u1';
const PARENT = 'cogseed-task-parent';

beforeEach(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogseed-pb-delegation-'));
  prevWs = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = tmpDir;
  vi.resetModules();
  const users = await import('../../../src/main/features/users');
  users.activateUser(TEST_UID);
});

afterEach(async () => {
  await drainMainRuntimeForTest();
  process.env.COGSEED_WORKSPACE_ROOT = prevWs;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function load() {
  return import('../../../src/main/features/personal_bot_delegation');
}

const receipt = {
  parentTaskId: PARENT,
  peerId: 'peer-abc',
  protocolTaskId: 'p3394-task-1',
  eventId: 'evt-1',
  outcome: 'delivered' as const,
};

describe('delegation payload guard', () => {
  it('keeps public clues and necessary text', async () => {
    const delegation = await load();
    const result = delegation.guardDelegationPayload({
      purpose: '查公开提交',
      clue: 'repo: bonc-ai/cogseed-internal PR #268',
      text: '请核对这条提交是否已合入',
    });
    expect(result.ok).toBe(true);
    expect(result.rejected).toEqual([]);
    expect(result.payload.purpose).toBe('查公开提交');
  });

  it('refuses local paths, file urls and private asset references', async () => {
    const delegation = await load();
    for (const file of ['/Users/me/secret.md', 'C:\\Users\\me\\secret.md', '~/secret.md', 'file:///etc/passwd']) {
      const result = delegation.guardDelegationPayload({ clue: 'ok', attachment: file });
      expect(result.ok).toBe(false);
      expect(result.rejected).toEqual(['attachment']);
      // The rejected value must not be echoed back.
      expect(JSON.stringify(result.rejected)).not.toContain('secret');
    }
    const assets = delegation.guardDelegationPayload({ ability_assets: ['aa-1'], nested: { assetId: 'aa-2' } });
    expect(assets.ok).toBe(false);
    expect(assets.rejected.sort()).toEqual(['ability_assets', 'nested.assetId'].sort());
  });
});

describe('delegation binding', () => {
  it('binds once and refuses a rebind with a new protocol task id', async () => {
    const delegation = await load();
    const first = await delegation.bindDelegation(TEST_UID, {
      parentTaskId: PARENT, peerId: 'peer-abc', protocolTaskId: 'p3394-task-1', purpose: '查公开提交',
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.delegation.state).toBe('pending');
    expect(first.delegation.idempotencyKey).toContain(PARENT);

    const again = await delegation.bindDelegation(TEST_UID, {
      parentTaskId: PARENT, peerId: 'peer-abc', protocolTaskId: 'p3394-task-1',
    });
    expect(again).toMatchObject({ ok: false, reason: 'already_bound' });

    const rebind = await delegation.bindDelegation(TEST_UID, {
      parentTaskId: PARENT, peerId: 'peer-abc', protocolTaskId: 'p3394-task-2',
    });
    expect(rebind).toMatchObject({ ok: false, reason: 'conflict' });
  });

  it('rejects malformed identity', async () => {
    const delegation = await load();
    expect(await delegation.bindDelegation(TEST_UID, { parentTaskId: '../x', peerId: 'p', protocolTaskId: 't' }))
      .toMatchObject({ ok: false, reason: 'invalid' });
    expect(await delegation.bindDelegation(TEST_UID, { parentTaskId: PARENT, peerId: '', protocolTaskId: 't' }))
      .toMatchObject({ ok: false, reason: 'invalid' });
  });
});

describe('delegation receipts', () => {
  beforeEach(async () => {
    const delegation = await load();
    await delegation.bindDelegation(TEST_UID, {
      parentTaskId: PARENT, peerId: 'peer-abc', protocolTaskId: 'p3394-task-1',
    });
  });

  it('applies one terminal receipt and ignores the repeated one', async () => {
    const delegation = await load();
    const first = await delegation.applyDelegationReceipt(TEST_UID, receipt);
    expect(first).toMatchObject({ ok: true, applied: true });
    if (!first.ok) return;
    expect(first.delegation?.state).toBe('delivered');

    const repeat = await delegation.applyDelegationReceipt(TEST_UID, receipt);
    expect(repeat).toMatchObject({ ok: true, applied: false, reason: 'duplicate' });
  });

  it('does not let a late different outcome overwrite a terminal one', async () => {
    const delegation = await load();
    await delegation.applyDelegationReceipt(TEST_UID, receipt);
    const late = await delegation.applyDelegationReceipt(TEST_UID, { ...receipt, eventId: 'evt-2', outcome: 'failed', errorCode: 'peer_error' });
    expect(late).toMatchObject({ ok: true, applied: false, reason: 'terminal_locked' });
  });

  it('refuses a receipt from another peer or protocol task id', async () => {
    const delegation = await load();
    expect(await delegation.applyDelegationReceipt(TEST_UID, { ...receipt, peerId: 'peer-other' }))
      .toMatchObject({ ok: false, reason: 'mismatch' });
    expect(await delegation.applyDelegationReceipt(TEST_UID, { ...receipt, protocolTaskId: 'p3394-task-9' }))
      .toMatchObject({ ok: false, reason: 'mismatch' });
  });

  it('records an unconfirmed result as awaiting reconciliation, never pending again', async () => {
    const delegation = await load();
    const marked = await delegation.markDelegationAwaitingReconciliation(TEST_UID, PARENT, 'send_timeout');
    expect(marked).toMatchObject({ state: 'awaiting_reconciliation', errorCode: 'send_timeout' });

    // The original protocol task id is reused for the query: a receipt that
    // finally arrives still applies to the same binding.
    const late = await delegation.applyDelegationReceipt(TEST_UID, receipt);
    expect(late).toMatchObject({ ok: true, applied: true });
  });

  it('reports not_found for an unbound parent task', async () => {
    const delegation = await load();
    expect(await delegation.applyDelegationReceipt(TEST_UID, { ...receipt, parentTaskId: 'cogseed-task-none' }))
      .toMatchObject({ ok: false, reason: 'not_found' });
  });
});
