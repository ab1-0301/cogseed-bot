# A2A Multiple Conversations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use $superpower-subagents (recommended) or $superpower-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking via update_plan.

**Goal:** Allow one contact pair to create multiple independent A2A conversations while preserving an explicit path to continue an existing conversation.

**Architecture:** Keep the account-level contact relation unchanged and make each A2A conversation an independent instance. Main issues an idempotency request ID for a new draft, derives the shared `a2a-<20 hex>` conversation ID from the unordered account pair plus that request ID, and validates every continue request against the stored marker before relay. Renderer uses existing shared form/modal controls to choose new versus existing and passes an explicit `new` or `continue` send mode.

**Tech Stack:** Electron main/renderer IPC, TypeScript, vanilla renderer JavaScript, Vitest via `npm run test:js`, existing shared Renderer UI and i18n.

---

## File Map

**Create**

- `src/main/features/a2a/conversation-list.ts`: contact-scoped safe projection of existing A2A conversations.
- `test/main/features/a2a/conversation-list.test.ts`: projection, ordering, privacy and ended-conversation coverage.
- `test/main/features/a2a/multiple-conversations.test.ts`: cross-side contract for two independent conversation IDs.

**Modify**

- `src/main/features/a2a/extensions.ts`: add deterministic per-instance ID derivation while retaining the legacy pair ID.
- `src/main/features/a2a/outbound.ts`: add prepare/new/continue modes and stored-marker validation.
- `src/main/features/a2a/conversation-marker.ts`: update stale “one conversation per contact” documentation.
- `src/main/ipc/index.ts`: expose prepare, contact-scoped list and explicit send-mode arguments.
- `src/renderer/modules/contacts.js`: add the safe conversation-list bridge method.
- `src/renderer/modules/contacts-page.js`: render the shared new/continue chooser and route its result.
- `src/renderer/modules/a2a-compose-guards.js`: expose pure new-versus-continue payload selection.
- `src/renderer/modules/conversation.js`: prepare and retain new-conversation request IDs; continue the current A2A conversation explicitly.
- `src/renderer/locales/{zh,en,ja,pt}.json`: add chooser, loading, empty and failure strings.
- `test/main/features/a2a/extensions.test.ts`: instance ID contract.
- `test/main/features/a2a/outbound.test.ts`: prepare/new/continue/idempotency and spoof rejection.
- `test/renderer/contacts-bridge.test.ts`: bridge normalization and IPC payload.
- `test/renderer/contacts-page.test.ts`: real page-level chooser behavior using shared UI seams.
- `test/renderer/a2a-compose-guards.test.ts`: explicit send-mode routing.

**Verify without planned modification**

- `test/main/features/a2a/reception-run.test.ts`: existing delete-all regression remains part of focused verification; change it only if implementation exposes a scoped defect.

**Delete after replacement**

- `test/main/features/a2a/single-thread.test.ts`: its “one contact, one thread” invariant is intentionally superseded by `multiple-conversations.test.ts`.

**Renderer classification:** Page-specific composition using existing `uiFormModal`, `uiForm`, `uiSegmentedControl`, `uiSelect`, and `uiButton` contracts. No new shared component, raw control, overlay shell, CSS structural primitive, or structural-registry entry is required.

**Verification discipline:** Before every `Run:` step below, state the concrete evidence gap, how the result will be used, why that command is the smallest sufficient scope, and its expected cost. Focused Vitest files should take seconds; type/line-ending checks should take under a minute; the single full `npm test` gate and two-client Electron acceptance are reserved for Task 7 because only they close the cross-layer and real-environment gaps. Stop after a valid result unless a scoped fix creates new evidence needs.

### Task 1: Introduce Conversation Instance Identity And Send Modes

**Files:**
- Modify: `src/main/features/a2a/extensions.ts:15-73`
- Modify: `src/main/features/a2a/outbound.ts:14-197`
- Test: `test/main/features/a2a/extensions.test.ts`
- Test: `test/main/features/a2a/outbound.test.ts`

- [ ] **Step 1: Write failing instance-ID tests**

Add these cases to `extensions.test.ts`:

```ts
import {
  a2aConversationId,
  a2aConversationInstanceId,
} from '../../../../src/main/features/a2a/extensions';

it('derives one shared instance id from the unordered pair and request id', () => {
  const first = a2aConversationInstanceId('cs_alice', 'cs_bob', 'req-1');
  expect(first).toBe(a2aConversationInstanceId('cs_bob', 'cs_alice', 'req-1'));
  expect(first).toMatch(/^a2a-[0-9a-f]{20}$/);
  expect(first).not.toBe(a2aConversationId('cs_alice', 'cs_bob'));
});

it('creates different conversation instances for different request ids', () => {
  expect(a2aConversationInstanceId('cs_alice', 'cs_bob', 'req-1'))
    .not.toBe(a2aConversationInstanceId('cs_alice', 'cs_bob', 'req-2'));
});
```

- [ ] **Step 2: Run the focused test and verify the missing export fails**

Run: `npm run test:js -- test/main/features/a2a/extensions.test.ts`

Expected: FAIL because `a2aConversationInstanceId` is not exported.

- [ ] **Step 3: Implement instance ID derivation without changing the legacy helper**

Add to `extensions.ts`:

```ts
export function a2aConversationInstanceId(a: string, b: string, requestId: string): string {
  const pair = [String(a || '').trim(), String(b || '').trim()].sort().join('|');
  const request = String(requestId || '').trim();
  const digest = createHash('sha256').update(`${pair}|${request}`).digest('hex').slice(0, 20);
  return `a2a-${digest}`;
}
```

Keep `a2aConversationId(a, b)` unchanged for legacy callers and historical sessions.

- [ ] **Step 4: Write failing outbound tests for prepare, new, continue and rejection**

Add the following tests to `outbound.test.ts`:

```ts
it('prepares a main-issued request id only for a current contact', async () => {
  await seedContact();
  const { prepareA2AQuestion } = await import('../../../../src/main/features/a2a/outbound');
  await expect(prepareA2AQuestion(USER, PEER, {
    selfAccountId: async () => ME,
    newRequestId: () => 'req-main-1',
  })).resolves.toEqual({ prepared: true, requestId: 'req-main-1' });
});

it('creates two independent conversations for two new request ids', async () => {
  await seedContact();
  const { sendA2AQuestion } = await import('../../../../src/main/features/a2a/outbound');
  const send = vi.fn(async () => ({ messageId: 'out' }));
  const first = await sendA2AQuestion(USER, {
    contactUserId: PEER, text: '第一条', mode: 'new', requestId: 'req-main-1',
  }, { ...deps(), send });
  const second = await sendA2AQuestion(USER, {
    contactUserId: PEER, text: '第二条', mode: 'new', requestId: 'req-main-2',
  }, { ...deps(), send });
  expect(first.conversationId).not.toBe(second.conversationId);
});

it('reuses the same new conversation when one request id is retried', async () => {
  await seedContact();
  const { sendA2AQuestion } = await import('../../../../src/main/features/a2a/outbound');
  const send = vi.fn(async () => ({ messageId: 'out' }));
  const input = { contactUserId: PEER, text: '同一草稿', mode: 'new' as const, requestId: 'req-main-1' };
  const first = await sendA2AQuestion(USER, input, { ...deps(), send });
  const retry = await sendA2AQuestion(USER, input, { ...deps(), send });
  expect(retry.conversationId).toBe(first.conversationId);
});

it('does not convert an ordinary conversation on a derived-id collision', async () => {
  await seedContact();
  const chats = await import('../../../../src/main/features/chats');
  const { a2aConversationInstanceId } = await import('../../../../src/main/features/a2a/extensions');
  const { sendA2AQuestion } = await import('../../../../src/main/features/a2a/outbound');
  const send = vi.fn(async () => ({ messageId: 'out' }));
  const requestId = 'req-main-collision';
  const collision = a2aConversationInstanceId(ME, PEER, requestId);
  await chats.createConversation(USER, { conversationId: collision, title: '普通会话' });
  await expect(sendA2AQuestion(USER, {
    contactUserId: PEER, text: '不能覆盖', mode: 'new', requestId,
  }, { ...deps(), send })).resolves.toMatchObject({ sent: false, error: 'invalid_conversation' });
  expect(send).not.toHaveBeenCalled();
  expect((await chats.getConversation(USER, collision))?.a2a).toBeUndefined();
});

it('continues only a live A2A conversation owned by this contact', async () => {
  await seedContact();
  const chats = await import('../../../../src/main/features/chats');
  const { a2aConversationId } = await import('../../../../src/main/features/a2a/extensions');
  const { sendA2AQuestion } = await import('../../../../src/main/features/a2a/outbound');
  const send = vi.fn(async () => ({ messageId: 'out' }));
  const live = a2aConversationId(ME, PEER);
  const wrongPeer = 'a2a-1123456789abcdef0123';
  const ended = 'a2a-2123456789abcdef0123';
  const ordinary = 'a2a-3123456789abcdef0123';
  for (const [cid, peer, state] of [
    [live, PEER, 'active'], [wrongPeer, 'cs_other', 'active'], [ended, PEER, 'ended'],
  ] as const) {
    await chats.createConversation(USER, { conversationId: cid, title: cid });
    await chats.updateConversation(USER, cid, {
      a2a: { outgoing: true, peer_user_id: peer, state, exchange_id: cid },
    });
  }
  await chats.createConversation(USER, { conversationId: ordinary, title: ordinary });

  await expect(sendA2AQuestion(USER, {
    contactUserId: PEER, text: '继续', mode: 'continue', conversationId: live,
  }, { ...deps(), send })).resolves.toMatchObject({ sent: true, conversationId: live });

  for (const conversationId of [wrongPeer, ended, ordinary, 'a2a-4123456789abcdef0123']) {
    const calls = send.mock.calls.length;
    await expect(sendA2AQuestion(USER, {
      contactUserId: PEER, text: '不能继续', mode: 'continue', conversationId,
    }, { ...deps(), send })).resolves.toMatchObject({ sent: false, error: 'invalid_conversation' });
    expect(send).toHaveBeenCalledTimes(calls);
  }
});
```

The final test must explicitly cover: the legacy deterministic conversation, missing conversation, ordinary conversation with no marker, marker for another peer, and `state: 'ended'`. Replace the existing test comment that says “一个联系人一条会话” with: `Legacy callers without mode keep the deterministic account-pair conversation.`

- [ ] **Step 5: Run the outbound test and verify the new contract fails**

Run: `npm run test:js -- test/main/features/a2a/outbound.test.ts`

Expected: FAIL because prepare and explicit send modes do not exist.

- [ ] **Step 6: Implement prepare and mode-aware conversation resolution**

In `outbound.ts`, import `randomUUID` and `a2aConversationInstanceId`, then define:

```ts
export type A2AQuestionMode = 'new' | 'continue';

export interface SendQuestionInput {
  contactUserId: string;
  text: string;
  mode?: A2AQuestionMode;
  requestId?: string;
  conversationId?: string;
}

export interface OutboundDeps {
  send?: (input: {
    to: string;
    conversationId: string;
    kind: RelayMessage['kind'];
    text: string;
  }) => Promise<{ messageId: string } | null>;
  sendDetailed?: (input: {
    to: string;
    conversationId: string;
    kind: RelayMessage['kind'];
    text: string;
  }) => Promise<{ ok: true; messageId: string } | { ok: false; code: string }>;
  selfAccountId?: () => Promise<string | null>;
  record?: (input: {
    userId: string;
    conversationId: string;
    actorId: string;
    actorName: string;
    text: string;
  }) => Promise<void>;
  newRequestId?: () => string;
}

export async function prepareA2AQuestion(
  userId: string,
  contactUserId: string,
  deps: Pick<OutboundDeps, 'selfAccountId' | 'newRequestId'> = {},
): Promise<{ prepared: true; requestId: string } | { prepared: false; error: string }> {
  const peerUserId = String(contactUserId || '').trim();
  if (!peerUserId || !(await getCachedContact(userId, peerUserId))) {
    return { prepared: false, error: 'not_contact' };
  }
  if (!(await (deps.selfAccountId ?? hubSelfAccountId)())) {
    return { prepared: false, error: 'no_account' };
  }
  const requestId = String((deps.newRequestId ?? randomUUID)()).trim();
  return safeId(requestId)
    ? { prepared: true, requestId }
    : { prepared: false, error: 'invalid_request' };
}
```

Resolve the ID before relay:

```ts
async function resolveConversationId(
  userId: string,
  selfAccountId: string,
  peerUserId: string,
  input: SendQuestionInput,
): Promise<string | null> {
  if (input.mode === 'new') {
    const requestId = String(input.requestId || '').trim();
    if (!safeId(requestId)) return null;
    const cid = a2aConversationInstanceId(selfAccountId, peerUserId, requestId);
    const existing = await getConversation(userId, cid).catch(() => null);
    if (!existing) return cid;
    const marker = parseA2AConversationMarker(existing.a2a);
    return marker && isOutboundMarker(marker)
      && marker.peer_user_id === peerUserId && marker.state !== 'ended'
      ? cid
      : null;
  }
  if (input.mode === 'continue') {
    const cid = String(input.conversationId || '').trim();
    if (!safeId(cid)) return null;
    const conversation = await getConversation(userId, cid).catch(() => null);
    const marker = parseA2AConversationMarker(conversation?.a2a);
    return marker && marker.peer_user_id === peerUserId && marker.state !== 'ended' ? cid : null;
  }
  return a2aConversationId(selfAccountId, peerUserId);
}
```

Use `resolveConversationId` in `sendA2AQuestion`. Return `invalid_conversation` before relay when explicit `new` or `continue` resolution fails. Preserve the legacy deterministic fallback only when `mode` is omitted. In `ensureInitiatorConversation`, reject an existing ordinary conversation or A2A marker for a different peer instead of overwriting it; the pre-relay resolution above makes this a defensive invariant rather than a post-send discovery.

- [ ] **Step 7: Run focused core tests**

Run: `npm run test:js -- test/main/features/a2a/extensions.test.ts test/main/features/a2a/outbound.test.ts`

Expected: PASS.

- [ ] **Step 8: Commit the identity and sender contract**

```bash
git add src/main/features/a2a/extensions.ts src/main/features/a2a/outbound.ts \
  test/main/features/a2a/extensions.test.ts test/main/features/a2a/outbound.test.ts
git commit -m "feat(a2a): support independent conversation instances"
```

### Task 2: Add A Contact-Scoped Conversation Directory

**Files:**
- Create: `src/main/features/a2a/conversation-list.ts`
- Create: `test/main/features/a2a/conversation-list.test.ts`
- Modify: `src/main/ipc/index.ts:3691-3835`

- [ ] **Step 1: Write the failing directory test**

Create `conversation-list.test.ts` with this isolated root, contact fixture, row helpers and bounded-projection assertion:

```ts
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const ME = 'cs_self';
const PEER = 'cs_alice';
const USER = 'u1';
let tmp: string;
let previous: string | undefined;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-conversation-list-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = tmp;
  vi.resetModules();
});

afterEach(() => {
  if (previous === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function seedContact() {
  const { writeJson } = await import('../../../../src/main/storage');
  const { userContactsFile } = await import('../../../../src/main/paths');
  await writeJson(userContactsFile(USER), {
    version: 1,
    contacts: [{ userId: PEER, name: 'Alice', addedAt: '2026-10-25T00:00:00.000Z' }],
  });
}

async function seedA2A(cid: string, peer: string, state: 'active' | 'waiting' | 'ended', title: string) {
  const chats = await import('../../../../src/main/features/chats');
  await chats.createConversation(USER, { conversationId: cid, title });
  await chats.updateConversation(USER, cid, {
    a2a: { outgoing: true, peer_user_id: peer, state, exchange_id: cid, workspace: `/private/${cid}` },
  });
  return chats;
}

async function appendMessage(cid: string, text: string, createdAt: string) {
  const { conversationLayout } = await import('../../../../src/main/util/project-layout');
  const { appendJsonlAtomic } = await import('../../../../src/main/storage');
  const file = conversationLayout(USER, cid).messageFile;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await appendJsonlAtomic(file, {
    id: `m-${cid}`, from: 'user', to: ['user'], text, created_at: createdAt,
  });
  const stamp = new Date(createdAt);
  fs.utimesSync(file, stamp, stamp);
}

it('returns only live conversations for this contact in deterministic activity order', async () => {
  await seedContact();
  const { a2aConversationId } = await import('../../../../src/main/features/a2a/extensions');
  const legacyCid = a2aConversationId(ME, PEER);
  await seedA2A(legacyCid, PEER, 'active', '旧会话');
  await seedA2A('a2a-newer', PEER, 'waiting', '报价讨论');
  await seedA2A('a2a-ended', PEER, 'ended', '已结束');
  await seedA2A('a2a-other', 'cs_other', 'active', '其他联系人');
  await appendMessage(legacyCid, '较早一条', '2099-01-01T00:00:00.000Z');
  await appendMessage('a2a-newer', '最新一条', '2099-01-02T00:00:00.000Z');

  const { listA2AConversationsForContact } = await import(
    '../../../../src/main/features/a2a/conversation-list'
  );
  const rows = await listA2AConversationsForContact(USER, PEER);
  expect(rows.map((row) => row.conversationId)).toEqual(['a2a-newer', legacyCid]);
  expect(rows[0]).toEqual(expect.objectContaining({
    title: '报价讨论', state: 'waiting', preview: '最新一条',
  }));
  expect(rows[0]).not.toHaveProperty('workspace');
  expect(rows[0]).not.toHaveProperty('messages');
});
```

- [ ] **Step 2: Run the new test and verify it fails**

Run: `npm run test:js -- test/main/features/a2a/conversation-list.test.ts`

Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement the bounded safe projection**

Create `conversation-list.ts`:

```ts
import { getMessages, listConversations } from '../chats';
import { getCachedContact } from '../contacts/store';
import { parseA2AConversationMarker } from './conversation-marker';

export interface A2AConversationSummary {
  conversationId: string;
  title: string;
  updatedAt: string;
  state: string;
  preview: string;
}

export async function listA2AConversationsForContact(
  userId: string,
  peerUserId: string,
): Promise<A2AConversationSummary[]> {
  const peer = String(peerUserId || '').trim();
  if (!peer || !(await getCachedContact(userId, peer))) return [];
  const matches = (await listConversations(userId))
    .filter((row) => {
      const marker = parseA2AConversationMarker(row.a2a);
      return marker?.peer_user_id === peer && marker.state !== 'ended';
    })
    .sort((a, b) => String(b.last_active_at || b.updated_at).localeCompare(String(a.last_active_at || a.updated_at)))
    .slice(0, 50);
  return Promise.all(matches.map(async (row) => {
    const latest = (await getMessages(userId, row.conversation_id, 1).catch(() => [])).at(-1);
    return {
      conversationId: row.conversation_id,
      title: String(row.title || ''),
      updatedAt: String(row.last_active_at || row.updated_at || ''),
      state: String(parseA2AConversationMarker(row.a2a)?.state || ''),
      preview: String(latest?.text || '').replace(/\s+/g, ' ').trim().slice(0, 80),
    };
  }));
}
```

The 50-row cap and 80-character preview are part of the public projection contract.

- [ ] **Step 4: Add IPC handlers with no business logic**

In `src/main/ipc/index.ts`, import the list helper and add:

```ts
'a2a.conversations.listForContact': async ({ contactUserId }, ctx) => ({
  conversations: await listA2AConversationsForContact(ctx.userId, String(contactUserId || '')),
}),
'a2a.conversation.prepare': async ({ contactUserId }, ctx) => (
  outbound.prepareA2AQuestion(ctx.userId, String(contactUserId || ''))
),
'a2a.question.send': async ({ contactUserId, text, mode, requestId, conversationId }, ctx) => (
  outbound.sendA2AQuestion(ctx.userId, {
    contactUserId: String(contactUserId || ''),
    text: String(text || ''),
    ...(mode === 'new' || mode === 'continue' ? { mode } : {}),
    ...(requestId ? { requestId: String(requestId) } : {}),
    ...(conversationId ? { conversationId: String(conversationId) } : {}),
  })
),
```

- [ ] **Step 5: Run directory and sender tests**

Run: `npm run test:js -- test/main/features/a2a/conversation-list.test.ts test/main/features/a2a/outbound.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit the directory and IPC seam**

```bash
git add src/main/features/a2a/conversation-list.ts src/main/ipc/index.ts \
  test/main/features/a2a/conversation-list.test.ts
git commit -m "feat(a2a): list conversations for a contact"
```

### Task 3: Expose The Directory Through The Renderer Bridge

**Files:**
- Modify: `src/renderer/modules/contacts.js:65-190`
- Modify: `test/renderer/contacts-bridge.test.ts`

- [ ] **Step 1: Write the failing bridge test**

Add a response for `a2a.conversations.listForContact`, then assert normalization and the exact IPC payload:

```ts
it('lists only the safe conversation summary fields for one contact', async () => {
  const h = createHarness({
    'a2a.conversations.listForContact': { conversations: [{
      conversationId: 'a2a-1', title: '报价', updatedAt: '2026-10-25T10:00:00Z',
      state: 'active', preview: '最后一条', workspace: '/private/path',
    }] },
  });
  await expect(h.api.conversationsFor('cs_alice')).resolves.toEqual([{
    conversation_id: 'a2a-1', title: '报价', updated_at: '2026-10-25T10:00:00Z',
    state: 'active', preview: '最后一条',
  }]);
  expect(h.invoke).toHaveBeenCalledWith('a2a.conversations.listForContact', { contactUserId: 'cs_alice' });
});
```

- [ ] **Step 2: Run the bridge test and verify it fails**

Run: `npm run test:js -- test/renderer/contacts-bridge.test.ts`

Expected: FAIL because `conversationsFor` is absent.

- [ ] **Step 3: Implement the normalized bridge method**

Add to `contacts.js`:

```js
async function conversationsFor(userId) {
  const result = await invoke('a2a.conversations.listForContact', { contactUserId: String(userId || '') });
  const rows = field(result, 'conversations');
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    conversation_id: String(row.conversationId || ''),
    title: String(row.title || ''),
    updated_at: String(row.updatedAt || ''),
    state: String(row.state || ''),
    preview: String(row.preview || ''),
  })).filter((row) => row.conversation_id);
}
```

Expose it on `window.contacts` beside `history`, `remove`, and other bridge methods.

- [ ] **Step 4: Run the bridge tests**

Run: `npm run test:js -- test/renderer/contacts-bridge.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit the renderer data seam**

```bash
git add src/renderer/modules/contacts.js test/renderer/contacts-bridge.test.ts
git commit -m "feat(contacts): expose a2a conversation choices"
```

### Task 4: Add The New-Or-Continue Choice On The Contacts Page

**Files:**
- Modify: `src/renderer/modules/contacts-page.js:320-573`
- Modify: `src/renderer/locales/zh.json`
- Modify: `src/renderer/locales/en.json`
- Modify: `src/renderer/locales/ja.json`
- Modify: `src/renderer/locales/pt.json`
- Modify: `test/renderer/contacts-page.test.ts`

- [ ] **Step 1: Extend the page harness and write failing integration cases**

This is a **page-specific composition** under `cogseed-component-change`: keep the shared component contracts unchanged and exercise the real `contacts-page.js` entry point. Give the harness `uiFormModal`, `uiForm`, `uiSegmentedControl`, and `uiSelect` fakes. Extend its return value with `startChat(userId)`, `modalHtml()`, `chooseMode(mode)`, `chooseConversation(cid)`, `submitModal()`, `dispatchI18nChange()`, `setView`, and `insertMention`; `startChat` calls the exported `contactsPage.startChat`. Let `createHarness({ conversationResults })` consume one array, `Error`, or Promise per `contacts.conversationsFor` call, retaining the final array for later calls. Add this helper and these cases:

```ts
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

it('shows a loading state while the contact directory is pending', async () => {
  const pending = deferred<any[]>();
  const h = createHarness({ conversationResults: [pending.promise] });
  h.setContacts([{ user_id: 'cs_alice', name: 'Alice', online: true }]);
  const opening = h.startChat('cs_alice');
  expect(h.modalHtml()).toContain('contacts.conversation_loading');
  pending.resolve([]);
  await opening;
  expect(h.modalHtml()).toContain('contacts.conversation_new');
});

it('offers new and continue when the contact has existing conversations', async () => {
  const h = createHarness({ conversationResults: [[
    { conversation_id: 'a2a-existing-1', title: '报价', preview: '第一条', updated_at: '2026-10-25T10:00:00Z' },
    { conversation_id: 'a2a-existing-2', title: '排期', preview: '第二条', updated_at: '2026-10-25T11:00:00Z' },
  ]] });
  h.setContacts([{ user_id: 'cs_alice', name: 'Alice', online: true }]);
  await h.startChat('cs_alice');
  expect(h.modalHtml()).toContain('contacts.conversation_continue');
  expect(h.modalHtml()).toContain('contacts.conversation_new');
  expect(h.modalHtml()).toContain('a2a-existing-1');
  expect(h.modalHtml()).toContain('a2a-existing-2');
});

it('opens the selected existing conversation without inserting a new mention', async () => {
  const h = createHarness({ conversationResults: [[
    { conversation_id: 'a2a-existing-2', title: '排期', preview: '', updated_at: '2026-10-25T11:00:00Z' },
  ]] });
  h.setContacts([{ user_id: 'cs_alice', name: 'Alice', online: true }]);
  await h.startChat('cs_alice');
  h.chooseMode('continue');
  h.chooseConversation('a2a-existing-2');
  await h.submitModal();
  expect(h.setView).toHaveBeenCalledWith('conversation', 'a2a-existing-2');
  expect(h.insertMention).not.toHaveBeenCalled();
});

it('opens a new contact draft when new conversation is selected', async () => {
  vi.useFakeTimers();
  try {
    const h = createHarness({ conversationResults: [[]] });
    h.setContacts([{ user_id: 'cs_alice', name: 'Alice', online: true }]);
    await h.startChat('cs_alice');
    expect(h.modalHtml()).toContain('contacts.conversation_empty');
    h.chooseMode('new');
    await h.submitModal();
    vi.runAllTimers();
    expect(h.setView).toHaveBeenCalledWith('new-chat');
    expect(h.insertMention).toHaveBeenCalledWith('new-chat', {
      kind: 'contact', user_id: 'cs_alice', name: 'Alice',
    });
  } finally {
    vi.useRealTimers();
  }
});

it('keeps the chooser open and supports retry after a list failure', async () => {
  const h = createHarness({ conversationResults: [new Error('read failed'), []] });
  h.setContacts([{ user_id: 'cs_alice', name: 'Alice', online: true }]);
  await h.startChat('cs_alice');
  expect(h.modalHtml()).toContain('contacts.conversation_load_failed');
  expect(h.setView).not.toHaveBeenCalled();
  await h.submitModal();
  expect(h.modalHtml()).toContain('contacts.conversation_new');
});

it('does not open a conversation that became unavailable after selection', async () => {
  const row = { conversation_id: 'a2a-existing-1', title: '报价', preview: '', updated_at: '2026-10-25T10:00:00Z' };
  const h = createHarness({ conversationResults: [[row], []] });
  h.setContacts([{ user_id: 'cs_alice', name: 'Alice', online: true }]);
  await h.startChat('cs_alice');
  h.chooseMode('continue');
  h.chooseConversation('a2a-existing-1');
  await h.submitModal();
  expect(h.modalHtml()).toContain('contacts.conversation_unavailable');
  expect(h.setView).not.toHaveBeenCalled();
});

it('reopens the chooser on i18n-change so modal chrome is translated', async () => {
  const h = createHarness({ conversationResults: [[], []] });
  h.setContacts([{ user_id: 'cs_alice', name: 'Alice', online: true }]);
  await h.startChat('cs_alice');
  h.dispatchI18nChange();
  await Promise.resolve();
  expect(h.modalHtml()).toContain('contacts.conversation_choice_title');
  expect(h.setView).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: Run the page test and verify the new behavior fails**

Run: `npm run test:js -- test/renderer/contacts-page.test.ts`

Expected: FAIL because `startChat` still always opens a new draft.

- [ ] **Step 3: Add all localized strings before rendering them**

Add these keys to all four renderer locale files with these translations:

`zh.json`:

```json
"contacts.conversation_choice_title": "发起对话",
"contacts.conversation_choice_mode": "选择方式",
"contacts.conversation_new": "创建新会话",
"contacts.conversation_continue": "继续已有会话",
"contacts.conversation_existing": "已有会话",
"contacts.conversation_confirm": "确认",
"contacts.conversation_loading": "正在读取会话…",
"contacts.conversation_empty": "还没有可继续的会话",
"contacts.conversation_load_failed": "读取已有会话失败，请重试。",
"contacts.conversation_retry": "重试",
"contacts.conversation_unavailable": "这条会话已不可用，请重新选择。",
"contacts.conversation_untitled": "未命名会话"
```

`en.json`:

```json
"contacts.conversation_choice_title": "Start conversation",
"contacts.conversation_choice_mode": "Choose how to start",
"contacts.conversation_new": "Create new conversation",
"contacts.conversation_continue": "Continue existing conversation",
"contacts.conversation_existing": "Existing conversation",
"contacts.conversation_confirm": "Confirm",
"contacts.conversation_loading": "Loading conversations…",
"contacts.conversation_empty": "There are no conversations to continue.",
"contacts.conversation_load_failed": "Could not load conversations. Try again.",
"contacts.conversation_retry": "Retry",
"contacts.conversation_unavailable": "This conversation is no longer available. Choose another one.",
"contacts.conversation_untitled": "Untitled conversation"
```

`ja.json`:

```json
"contacts.conversation_choice_title": "会話を開始",
"contacts.conversation_choice_mode": "開始方法を選択",
"contacts.conversation_new": "新しい会話を作成",
"contacts.conversation_continue": "既存の会話を続ける",
"contacts.conversation_existing": "既存の会話",
"contacts.conversation_confirm": "確認",
"contacts.conversation_loading": "会話を読み込んでいます…",
"contacts.conversation_empty": "続けられる会話はありません。",
"contacts.conversation_load_failed": "会話を読み込めませんでした。再試行してください。",
"contacts.conversation_retry": "再試行",
"contacts.conversation_unavailable": "この会話は利用できなくなりました。別の会話を選択してください。",
"contacts.conversation_untitled": "無題の会話"
```

`pt.json`:

```json
"contacts.conversation_choice_title": "Iniciar conversa",
"contacts.conversation_choice_mode": "Escolha como iniciar",
"contacts.conversation_new": "Criar nova conversa",
"contacts.conversation_continue": "Continuar conversa existente",
"contacts.conversation_existing": "Conversa existente",
"contacts.conversation_confirm": "Confirmar",
"contacts.conversation_loading": "Carregando conversas…",
"contacts.conversation_empty": "Não há conversas para continuar.",
"contacts.conversation_load_failed": "Não foi possível carregar as conversas. Tente novamente.",
"contacts.conversation_retry": "Tentar novamente",
"contacts.conversation_unavailable": "Esta conversa não está mais disponível. Escolha outra.",
"contacts.conversation_untitled": "Conversa sem título"
```

- [ ] **Step 4: Implement the shared form modal composition**

Split the existing mention insertion into `openNewContactDraft(contact)`. Build the modal body with existing shared controls:

```js
function formatConversationTime(value) {
  const date = new Date(String(value || ''));
  if (!Number.isFinite(date.getTime())) return '';
  try {
    const locale = root.document && root.document.documentElement
      ? root.document.documentElement.lang || undefined
      : undefined;
    return new Intl.DateTimeFormat(locale, {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(date);
  } catch (_) {
    return String(value || '').slice(0, 16).replace('T', ' ');
  }
}

function conversationChoiceFormHtml(rows, mode) {
  const options = rows.map((row) => ({
    value: row.conversation_id,
    label: [row.title || tr('contacts.conversation_untitled', '未命名会话'), String(row.preview || '').slice(0, 80), formatConversationTime(row.updated_at)]
      .filter(Boolean).join(' · '),
  }));
  const modeControl = root.uiSegmentedControl({
    ariaLabel: tr('contacts.conversation_choice_mode', '选择方式'),
    role: 'group',
    value: mode,
    items: [
      { value: 'continue', label: tr('contacts.conversation_continue', '继续已有会话'), attrs: { 'data-contact-conversation-mode': 'continue' } },
      { value: 'new', label: tr('contacts.conversation_new', '创建新会话'), attrs: { 'data-contact-conversation-mode': 'new' } },
    ],
  });
  const select = root.uiSelect({
    id: 'contact-conversation-select',
    native: true,
    ariaLabel: tr('contacts.conversation_existing', '已有会话'),
    value: options[0] ? options[0].value : '',
    options,
    attrs: { 'data-contact-conversation-select': '1' },
  });
  const existing = rows.length
    ? select
    : root.uiEmptyState({ title: tr('contacts.conversation_empty', '还没有可继续的会话') });
  return root.uiForm({
    ariaLabel: tr('contacts.conversation_choice_title', '发起对话'),
    fields: [
      { html: modeControl },
      { html: `<div data-contact-existing-field${mode === 'continue' ? '' : ' hidden'}>${existing}</div>` },
    ],
  });
}

function conversationStatusFormHtml(key, fallback) {
  return root.uiForm({
    ariaLabel: tr('contacts.conversation_choice_title', '发起对话'),
    fields: [{ html: `<p role="status">${esc(tr(key, fallback))}</p>` }],
  });
}
```

Use the native `uiSelect` mode because it is the mode that supports `attrs`, direct `.value` reads, and normal `change` semantics. Make `startChat` async, open the modal before starting IPC, and follow this structure:

```js
async function startChat(userId) {
  const id = String(userId || '');
  const api = contactsApi();
  const contact = api && api.list().find((row) => row.user_id === id);
  if (!id || !contact || typeof api.conversationsFor !== 'function') return;
  if (typeof root.uiFormModal !== 'function') return;
  let rows = [];
  let mode = 'new';
  let status = 'loading';
  const modal = root.uiFormModal({
    title: tr('contacts.conversation_choice_title', '发起对话'),
    closeLabel: tr('common.cancel', '取消'),
    cancelLabel: tr('common.cancel', '取消'),
    submitLabel: tr('contacts.conversation_confirm', '确认'),
    busyLabel: tr('contacts.conversation_loading', '正在读取会话…'),
    bodyHtml: conversationStatusFormHtml('contacts.conversation_loading', '正在读取会话…'),
    onSubmit: async () => {
      if (status === 'error') {
        await loadRows();
        return;
      }
      if (status !== 'ready') return;
      if (mode === 'new') {
        modal.close('new');
        openNewContactDraft(contact);
        return;
      }
      const select = modal.dialog.querySelector('[data-contact-conversation-select]');
      const cid = select ? String(select.value || '') : '';
      if (!cid) {
        modal.setFeedback(tr('contacts.conversation_empty', '还没有可继续的会话'));
        return;
      }
      modal.setBusy(true);
      try {
        const latestRows = await api.conversationsFor(id);
        const available = latestRows.some((row) => row.conversation_id === cid);
        if (!available) {
          rows = latestRows;
          mode = rows.length ? 'continue' : 'new';
          renderReady();
          modal.setFeedback(tr('contacts.conversation_unavailable', '这条会话已不可用，请重新选择。'));
          return;
        }
        modal.close(cid);
        if (typeof root.setView === 'function') root.setView('conversation', cid);
      } catch (_) {
        modal.setFeedback(tr('contacts.conversation_load_failed', '读取已有会话失败，请重试。'));
      } finally {
        modal.setBusy(false);
      }
    },
  });

  function bindChoiceControls() {
    const existingField = modal.dialog.querySelector('[data-contact-existing-field]');
    const modeButtons = modal.dialog.querySelectorAll('[data-contact-conversation-mode]');
    const applyMode = (nextMode) => {
      mode = nextMode === 'continue' ? 'continue' : 'new';
      modeButtons.forEach((button) => {
        button.setAttribute('aria-pressed', String(button.dataset.contactConversationMode === mode));
      });
      if (existingField) existingField.hidden = mode !== 'continue';
      modal.setFeedback('');
    };
    modeButtons.forEach((button) => {
      button.addEventListener('click', () => applyMode(button.dataset.contactConversationMode));
    });
    applyMode(mode);
  }

  function renderReady() {
    status = 'ready';
    modal.update({
      submitLabel: tr('contacts.conversation_confirm', '确认'),
      bodyHtml: conversationChoiceFormHtml(rows, mode),
    });
    bindChoiceControls();
  }

  async function loadRows() {
    status = 'loading';
    modal.update({
      submitLabel: tr('contacts.conversation_confirm', '确认'),
      bodyHtml: conversationStatusFormHtml('contacts.conversation_loading', '正在读取会话…'),
    });
    modal.setFeedback('');
    modal.setBusy(true);
    try {
      rows = await api.conversationsFor(id);
      mode = rows.length ? 'continue' : 'new';
      renderReady();
    } catch (_) {
      status = 'error';
      modal.update({
        submitLabel: tr('contacts.conversation_retry', '重试'),
        bodyHtml: conversationStatusFormHtml('contacts.conversation_load_failed', '读取已有会话失败，请重试。'),
      });
    } finally {
      modal.setBusy(false);
    }
  }

  const onI18nChange = () => modal.close('rerender', 'i18n-change');
  if (typeof root.addEventListener === 'function') root.addEventListener('i18n-change', onI18nChange);
  modal.then((result) => {
    if (typeof root.removeEventListener === 'function') root.removeEventListener('i18n-change', onI18nChange);
    if (result && result.reason === 'i18n-change') void startChat(id);
  });
  await loadRows();
}
```

`conversationChoiceFormHtml` must use `uiForm`, `uiSegmentedControl`, `uiSelect`, and `uiEmptyState`; option labels combine title, 80-character preview and localized timestamp. Re-fetch before navigation so an ended/deleted selection stays in the chooser with an explicit message. Do not add raw controls, a new modal shell, page CSS, inline SVG, or literal z-index.

Add `startChat` to the existing `root.contactsPage` export so the integration harness exercises the same page action as the `[data-contact-start]` click handler.

- [ ] **Step 5: Run page and shared-UI guard tests**

Run: `npm run test:js -- test/renderer/contacts-page.test.ts test/renderer/shared-ui-adoption-guard.test.ts`

Expected: PASS with no baseline increase.

- [ ] **Step 6: Commit the chooser UI**

```bash
git add src/renderer/modules/contacts-page.js src/renderer/locales/zh.json \
  src/renderer/locales/en.json src/renderer/locales/ja.json src/renderer/locales/pt.json \
  test/renderer/contacts-page.test.ts
git commit -m "feat(contacts): choose new or existing a2a conversation"
```

### Task 5: Route Composer Sends As New Or Continue

**Files:**
- Modify: `src/renderer/modules/a2a-compose-guards.js`
- Modify: `src/renderer/modules/conversation.js:12841-12887,13280-13404`
- Modify: `test/renderer/a2a-compose-guards.test.ts`

- [ ] **Step 1: Write failing pure routing tests**

Add to `a2a-compose-guards.test.ts`:

```ts
it('routes a send inside an a2a thread as continue', () => {
  expect(guards.questionRoute({
    contactUserId: 'cs_bob', threadConversationId: 'a2a-live', requestId: '',
  })).toEqual({
    contactUserId: 'cs_bob', mode: 'continue', conversationId: 'a2a-live',
  });
});

it('routes a contact mention outside an a2a thread as new', () => {
  expect(guards.questionRoute({
    contactUserId: 'cs_bob', threadConversationId: '', requestId: 'req-main-1',
  })).toEqual({
    contactUserId: 'cs_bob', mode: 'new', requestId: 'req-main-1',
  });
});
```

- [ ] **Step 2: Run the routing test and verify it fails**

Run: `npm run test:js -- test/renderer/a2a-compose-guards.test.ts`

Expected: FAIL because `questionRoute` is missing.

- [ ] **Step 3: Implement and export the pure route helper**

Add to `a2a-compose-guards.js`:

```js
function questionRoute({ contactUserId, threadConversationId, requestId }) {
  const contact = String(contactUserId || '');
  const cid = String(threadConversationId || '');
  if (cid) return { contactUserId: contact, mode: 'continue', conversationId: cid };
  return { contactUserId: contact, mode: 'new', requestId: String(requestId || '') };
}
```

Expose `questionRoute` on `window.a2aComposeGuards`.

- [ ] **Step 4: Add stable prepare state to the composer**

In `conversation.js`, add one prepared-new record per composer key:

```js
const _a2aPreparedNewByComposer = new Map();

async function _a2aPreparedRequestId(target, cid, contactUserId, text) {
  const key = `${target}:${String(cid || '')}`;
  const current = _a2aPreparedNewByComposer.get(key);
  if (current && current.contactUserId === contactUserId && current.text === text) return current.requestId;
  const prepared = await window.cogseed.invoke('a2a.conversation.prepare', { contactUserId });
  if (!prepared || prepared.prepared !== true || !prepared.requestId) return '';
  _a2aPreparedNewByComposer.set(key, { contactUserId, text, requestId: String(prepared.requestId) });
  return String(prepared.requestId);
}

function _clearA2APreparedRequest(target, cid) {
  _a2aPreparedNewByComposer.delete(`${target}:${String(cid || '')}`);
}
```

Replace the direct `a2a.question.send` call inside `_tryA2AContactSend` with this mode-aware block, leaving its existing attachment, mixed-recipient and cleaned-text guards before the block in place:

```js
  const guards = window.a2aComposeGuards;
  let requestId = '';
  if (!threadPeer) {
    requestId = await _a2aPreparedRequestId(target, cid, contactId, text);
    if (!requestId) {
      const message = typeof t === 'function'
        ? t('composer.a2a.send_failed', '没能发给对方，请稍后重试')
        : '没能发给对方，请稍后重试';
      if (typeof uiAlert === 'function') await uiAlert(message);
      return { handled: true };
    }
  }
  const route = guards.questionRoute({
    contactUserId: contactId,
    threadConversationId: threadPeer ? cid : '',
    requestId,
  });
  let result = null;
  try {
    result = await window.cogseed.invoke('a2a.question.send', { ...route, text });
  } catch (err) {
    _convLog.warn('a2a question send failed', err);
  }
```

Follow that block with the complete failure/success tail below. The prepared record is deliberately cleared only after `result.sent === true`:

```js
  const input = document.getElementById(target === 'new-chat' ? 'new-chat-input' : 'chat-input');
  if (!result || !result.sent) {
    const reason = (result && result.error) || 'delivery_failed';
    const key = `composer.a2a.send_failed_${reason}`;
    let message = typeof t === 'function' ? t(key) : key;
    if (!message || message === key) message = t('composer.a2a.send_failed', '没能发给对方，请稍后重试');
    if (typeof uiAlert === 'function') await uiAlert(message);
    return { handled: true };
  }

  _clearA2APreparedRequest(target, cid);
  if (input) { input.value = ''; autoGrow(input, target === 'new-chat' ? 260 : 200); }
  if (typeof _clearDraft === 'function') _clearDraft(cid || DRAFT_CID);
  _clearQuotes(cid || DRAFT_CID);
  if (cm && typeof cm.resetDraftTracking === 'function') cm.resetDraftTracking(target);
  if (typeof loadConversations === 'function') {
    try { await loadConversations({ startup: false }); } catch (_) { /* Sidebar refresh is best-effort. */ }
  }
  if (result.conversationId && typeof setView === 'function') {
    setView('conversation', result.conversationId);
  }
  const sentToast = typeof t === 'function' ? t('composer.a2a.sent') : '';
  if (sentToast && sentToast !== 'composer.a2a.sent' && typeof uiToast === 'function') {
    uiToast(sentToast, { variant: 'info' });
  }
  return { handled: true };
```

- [ ] **Step 5: Run renderer A2A tests**

Run: `npm run test:js -- test/renderer/a2a-compose-guards.test.ts test/renderer/a2a-message-marks.test.ts test/renderer/contacts-page.test.ts test/renderer/contacts-bridge.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit explicit composer routing**

```bash
git add src/renderer/modules/a2a-compose-guards.js src/renderer/modules/conversation.js \
  test/renderer/a2a-compose-guards.test.ts
git commit -m "feat(a2a): route new and continued conversations explicitly"
```

### Task 6: Replace The Single-Thread Contract With Multi-Conversation Coverage

**Files:**
- Delete: `test/main/features/a2a/single-thread.test.ts`
- Create: `test/main/features/a2a/multiple-conversations.test.ts`
- Verify: `test/main/features/a2a/reception-run.test.ts:455-492`
- Modify: `src/main/features/a2a/conversation-marker.ts:1-15`
- Modify: `src/main/features/a2a/outbound.ts:1-12,94-138`
- Modify: `src/main/features/a2a/extensions.ts:1-17,49-73`

- [ ] **Step 1: Write the replacement cross-side contract test**

Create `multiple-conversations.test.ts` with this setup and contact fixture, then add the contract flow below:

```ts
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const USER_A = 'u-a';
const USER_B = 'u-b';
const ACC_A = 'cs_a';
const ACC_B = 'cs_b';
let tmp: string;
let previous: string | undefined;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-multiple-'));
  previous = process.env.COGSEED_WORKSPACE_ROOT;
  process.env.COGSEED_WORKSPACE_ROOT = tmp;
  vi.resetModules();
});

afterEach(() => {
  if (previous === undefined) delete process.env.COGSEED_WORKSPACE_ROOT;
  else process.env.COGSEED_WORKSPACE_ROOT = previous;
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function seedMutualContacts() {
  const contacts = await import('../../../../src/main/features/contacts/store');
  const requestA = await contacts.requestAdd(USER_A, {
    phone: '13800001234', peerUserId: ACC_B, peerName: 'Bob',
  });
  await contacts.acceptRequest(USER_A, requestA.id);
  const requestB = await contacts.requestAdd(USER_B, {
    phone: '13800005678', peerUserId: ACC_A, peerName: 'Alice',
  });
  await contacts.acceptRequest(USER_B, requestB.id);
}

function writeReceptionAgent(userId: string, agentId: string) {
  const dir = path.join(tmp, userId, 'cloud', 'agents', agentId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agent.json'), JSON.stringify({
    agent_id: agentId,
    name: agentId,
    description: 'A2A test reception agent',
    category: 'general',
    workflow: '',
    created_at: '2026-10-25T00:00:00.000Z',
    updated_at: '2026-10-25T00:00:00.000Z',
  }));
}

it('keeps two account-pair conversations independent on both clients', async () => {
  await seedMutualContacts();
  writeReceptionAgent(USER_B, 'reception-agent');
  const { sendA2AQuestion } = await import('../../../../src/main/features/a2a/outbound');
  const { handleInboundQuestion, confirmReception } = await import('../../../../src/main/features/a2a/reception-service');
  const chats = await import('../../../../src/main/features/chats');
  const send = vi.fn(async () => ({ messageId: 'relay-message' }));
  const outboundDeps = {
    selfAccountId: async () => ACC_A,
    send,
    record: vi.fn(async () => {}),
  };
  const first = await sendA2AQuestion(USER_A, {
    contactUserId: ACC_B, text: '会话一', mode: 'new', requestId: 'req-1',
  }, outboundDeps);
  const second = await sendA2AQuestion(USER_A, {
    contactUserId: ACC_B, text: '会话二', mode: 'new', requestId: 'req-2',
  }, outboundDeps);
  const cidOne = first.conversationId!;
  const cidTwo = second.conversationId!;
  expect(cidOne).not.toBe(cidTwo);

  for (const [messageId, conversationId, text] of [
    ['m-1', cidOne, '会话一'], ['m-2', cidTwo, '会话二'],
  ] as const) {
    const decision = await handleInboundQuestion(USER_B, {
      messageId, fromAccount: ACC_A, conversationId, text, fromName: 'Alice',
    });
    expect(decision).toMatchObject({ accepted: true, outcome: { awaitingConfirmation: true } });
  }

  expect((await chats.getConversation(USER_B, cidOne))?.a2a).toMatchObject({
    state: 'waiting', peer_user_id: ACC_A,
  });
  expect((await chats.getConversation(USER_B, cidTwo))?.a2a).toMatchObject({
    state: 'waiting', peer_user_id: ACC_A,
  });

  const workspaceOne = fs.mkdtempSync(path.join(tmp, 'scope-one-'));
  const workspaceTwo = fs.mkdtempSync(path.join(tmp, 'scope-two-'));
  expect('error' in await confirmReception(USER_B, {
    conversationId: cidOne, workspace: workspaceOne, assistantAgentId: 'commander',
  })).toBe(false);
  expect((await chats.getConversation(USER_B, cidTwo))?.a2a).toMatchObject({
    state: 'waiting', peer_user_id: ACC_A,
  });
  expect((await chats.getConversation(USER_B, cidTwo))?.a2a).not.toHaveProperty('workspace');
  expect((await chats.getConversation(USER_B, cidTwo))?.a2a).not.toHaveProperty('assistant_agent_id');
  expect('error' in await confirmReception(USER_B, {
    conversationId: cidTwo, workspace: workspaceTwo, assistantAgentId: 'reception-agent',
  })).toBe(false);

  expect((await chats.getConversation(USER_B, cidOne))?.a2a).toMatchObject({
    state: 'active', workspace: workspaceOne, assistant_agent_id: 'commander',
  });
  expect((await chats.getConversation(USER_B, cidTwo))?.a2a).toMatchObject({
    state: 'active', workspace: workspaceTwo, assistant_agent_id: 'reception-agent',
  });
  expect((await chats.listConversations(USER_B)).filter((row) => row.a2a?.peer_user_id === ACC_A)).toHaveLength(2);

  const beforeTwo = (await chats.getConversation(USER_A, cidTwo))?.a2a;
  const continued = await sendA2AQuestion(USER_A, {
    contactUserId: ACC_B, text: '继续会话一', mode: 'continue', conversationId: cidOne,
  }, outboundDeps);
  expect(continued).toMatchObject({ sent: true, conversationId: cidOne });
  expect((await chats.getConversation(USER_A, cidTwo))?.a2a).toEqual(beforeTwo);
  expect((await chats.listConversations(USER_A)).filter((row) => row.a2a?.peer_user_id === ACC_B)).toHaveLength(2);
});

it('falls back to the default workspace when the receiver picks none', async () => {
  const contacts = await import('../../../../src/main/features/contacts/store');
  const { handleInboundQuestion, confirmReception } = await import('../../../../src/main/features/a2a/reception-service');
  const { a2aConversationId } = await import('../../../../src/main/features/a2a/extensions');
  const { getWorkspacePath } = await import('../../../../src/main/features/user_workspace');
  const chats = await import('../../../../src/main/features/chats');
  const legacyCid = a2aConversationId(ACC_A, ACC_B);
  const request = await contacts.requestAdd(USER_A, {
    phone: '13800001234', peerUserId: ACC_B, peerName: 'Bob',
  });
  await contacts.acceptRequest(USER_A, request.id);
  await handleInboundQuestion(USER_A, {
    messageId: 'm-default-workspace',
    fromAccount: ACC_B,
    conversationId: legacyCid,
    text: '看下你的文件夹',
    fromName: 'Bob',
  });
  expect('error' in await confirmReception(USER_A, { conversationId: legacyCid })).toBe(false);
  expect((await chats.getConversation(USER_A, legacyCid))?.a2a?.workspace)
    .toBe(getWorkspacePath(USER_A));
});
```

Keep Agent selection validation in the existing `reception-run.test.ts` “who answers” cases; this replacement test proves independently selected Agents and workspaces stay on their own markers. The second case above retains the default-workspace regression while explicitly using the legacy deterministic ID.

- [ ] **Step 2: Verify the existing delete-all lifecycle coverage**

Do not rewrite this test: `reception-run.test.ts` already seeds two conversations for `A`, one for another peer, asserts the first two become `ended`, and asserts the third remains `waiting`. Run that exact case in Step 3; change it only if Task 1 exposes a real regression.

- [ ] **Step 3: Run the replacement contract tests**

Run: `npm run test:js -- test/main/features/a2a/multiple-conversations.test.ts test/main/features/a2a/reception-run.test.ts`

Expected: PASS; the deleted `single-thread.test.ts` is no longer part of the suite.

- [ ] **Step 4: Update stale source documentation**

Replace the top-level comments in `conversation-marker.ts`, `outbound.ts`, and `extensions.ts` that claim “one contact, one conversation” with the new invariant:

```text
One contact relation may own multiple conversation instances. A single instance is
shared bidirectionally by both clients, while its marker independently tracks inbound
and outgoing directions.
```

At the legacy fallback in `outbound.ts`, use this narrower comment instead:

```text
Legacy callers that omit an explicit mode retain the deterministic account-pair
conversation ID. New UI calls always provide new or continue explicitly.
```

Do not change marker fields or inbound reception logic: arbitrary valid A2A IDs already create separate local conversations and each fresh marker already enters `waiting`.

- [ ] **Step 5: Run all focused A2A and contact tests**

Run:

```bash
npm run test:js -- test/main/features/a2a test/main/features/contacts \
  test/main/features/cogseed_backend/runtime-tool-policy.test.ts \
  test/renderer/relay-inbox.test.ts test/renderer/a2a-message-marks.test.ts \
  test/renderer/a2a-compose-guards.test.ts test/renderer/contacts-page.test.ts \
  test/renderer/contacts-bridge.test.ts
```

Expected: PASS.

- [ ] **Step 6: Commit the replaced invariant and contracts**

```bash
git add src/main/features/a2a/conversation-marker.ts src/main/features/a2a/outbound.ts \
  src/main/features/a2a/extensions.ts \
  test/main/features/a2a/multiple-conversations.test.ts
git rm test/main/features/a2a/single-thread.test.ts
git commit -m "test(a2a): cover multiple independent conversations"
```

### Task 7: Verify Cross-Layer Behavior And Real Clients

**Files:**
- Verify only; modify production files only if a failing assertion identifies a scoped defect.

- [ ] **Step 1: Assess and run type and line-ending checks**

This change crosses TypeScript, IPC, classic Renderer scripts and locale JSON, so type and line-ending checks close concrete integration gaps.

Run:

```bash
npm run typecheck
npm run check:line-endings
```

Expected: both exit 0.

- [ ] **Step 2: Run the justified full test gate once**

The feature changes shared A2A behavior across Renderer/Main IPC and contact deletion contracts, which cannot be fully covered by one layer's focused suite.

Run: `npm test`

Expected: PASS. Do not rerun merely to obtain green output; investigate any failure, fix its cause, then run the smallest affected scope before one final full gate if the fix changed cross-layer behavior.

- [ ] **Step 3: Check the scoped diff**

Run:

```bash
git diff --check origin/develop...HEAD
git status --short
```

Expected: no whitespace errors; only task files plus the two pre-existing untracked directories are present. Confirm there are no raw controls, untranslated visible strings, inline SVGs, literal z-index values, dependency changes, or structural-registry baseline increases.

- [ ] **Step 4: Restart the worktree app and confirm startup**

Run `scripts/restart-cogseed.sh`, then inspect launcher/runtime logs for a successful Renderer boot and absence of IPC registration errors. Stop that single instance before starting the two-client fixture.

- [ ] **Step 5: Run the two-client acceptance flow**

Prepare the local Hub fixture and two variants using the existing A2A scripts, then verify:

1. Add the two accounts as contacts.
2. From A's contact card choose “创建新会话”, send `会话一`, and accept it on B with Agent/workspace 1.
3. From the same contact card choose “创建新会话” again, send `会话二`, and accept it on B with Agent/workspace 2.
4. Read `conversations.list` on ports 9223 and 9224. Each side must have exactly two live rows for this peer, with the same two IDs and separate markers.
5. From A's contact card choose “继续已有会话” and select conversation 1. Send `继续会话一`; assert no third ID appears and conversation 2 history does not change.
6. On B, assert each new conversation independently showed `waiting` before confirmation and no confirmation was inherited from the other conversation.
7. Delete the contact and assert both markers become `ended` and neither conversation can send again.

Capture desktop and constrained-width screenshots of the chooser under `~/.cogseed/a2a-dev/shots/`; check that labels fit, mode switching is keyboard reachable, Escape returns focus, and no modal or text overlaps.

- [ ] **Step 6: Preserve verification evidence without changing repository scripts**

Use the existing `a2a-cdp-eval.mjs` and `a2a-cdp-shot.mjs` helpers directly. Do not modify or commit dev scripts for this feature; report the exact commands, two conversation IDs, screenshot paths and acceptance result in the implementation handoff.

## Verification Summary

- Focused core: extension ID, outbound modes, conversation directory, reception isolation, delete-all lifecycle.
- Focused Renderer: contacts bridge, contacts page modal, composer route helper, shared UI adoption guard.
- Cross-layer: `npm run typecheck`, one justified `npm test`, line-ending and diff checks.
- Real page: shared form modal at desktop and constrained width.
- Real clients: two new IDs shared across both sides, continue without a third ID, per-session reception confirmation, contact deletion ending all sessions.

## Next Skill

Use `$superpower-subagents` for task-by-task implementation with review between tasks, or `$superpower-executing-plans` for inline batch execution with checkpoints.
