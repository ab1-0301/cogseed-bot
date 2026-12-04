# BOT09 phase 2 — production native recovery and account generation fence

## Source delivered

- executor.ts::resumeForward now awaits runtime.resume(sessionId) before reading stream(taskId, afterSequence). Recovery failures never start a stream or re-admit a request. input_required restores waiting task/session state. A cursor with no unread events preserves an acknowledged wait instead of activating the session unconditionally.
- conversation-native-recovery.ts exports recoverP3394ConversationRequest(uid, association), directly assignable to the conversation adapter recoverRequest constructor dependency. This is a production reader, not a test mock or a resend path.
- p3394-gateway-turn.ts awaits bindSessionCid when provided. Both synchronous throws and rejected Promises become p3394_session_binding_failed with config/pre_send; no send and no error-driven recovery retry follow that failure. Abort is rechecked after the binding await. The existing optional binding capability remains optional for non-conversation runtime modes.
- P3394ConversationRuntimeDeps.assertCurrent(uid) is a host-only generation guard. activeUser/assertActive and bus admission use it; no guard is accepted from protocol/model input. The default association store receives the same captured adapter guard. Direct custom store users can pass assertCurrent(uid) as a store dependency.
- The store checks generation before waiting, immediately after acquiring the real shared fileEditLock, after reading, and inside storage.writeJson both before temporary IO and immediately before atomic rename. A captured uid alone is insufficient: the host generation guard can revoke an old adapter after switching away and back to the same uid. Stale failures do not replace target record bytes.
- Native terminal_status: failed is now treated as a failure receipt by the adapter, including recovered receipts without a separate failure_kind. Each streamed event rechecks the captured host generation before yielding.

## Native evidence requirements

The helper uses readCogSeedTaskByRequestIdStrict(uid, `req-groupchat-turn-${dispatchTurnId}`), which reads the real request claim and validates task/claim fingerprints without scanning or repairing orphan tasks. It requires the native task ownerId, conversationId, groupChatTurnId, explicit actor identity/kind and nonempty groupChatSourceMessageId to match the association. The task must have executionKind group-chat. Legacy Commander tasks may omit agentId only when the actual native groupChatActorKind is commander; missing actor evidence does not fall back to the association.

Original conversation bytes are read through conversationMessageFile and the shared JSONL line lock. All nonempty lines must parse as records: torn/read-invalid bytes produce unknown, never a partial success. A unique undeleted real source row must exist with the verified native source id and expected recipient. The strict native claim/task is read again after JSONL IO and must be unchanged.

A completion/failure requires a unique actual root JSONL message with matching native turn_id, from and turn_end:true, no deletion/form/dispatch flags, and consistent native result id/run id when present. Native waiting_user and cancelled remain waiting and stopped, respectively; running/recoverable or missing/conflicting evidence remains unknown. Source ids on the recovered event are taken only from the twice-verified native task field. The association is used to reject disagreements, never to fill missing source proof. All original message fields remain actual JSONL message fields. Task/receipt failure conflicts park rather than promote success.

## Exact parent/serviceworker seam

Only app-wiring and the coreSDK caller remain outside this worker's write ownership. The former integration work is now source implemented; executor no longer needs a caller to remember the resume ordering.

```ts
import { recoverP3394ConversationRequest } from './conversation-native-recovery';

new P3394ConversationRuntimeAdapter({
  // retain the existing bus, userId and other dependencies
  assertCurrent: () => bridgeAccount(),
  recoverRequest: recoverP3394ConversationRequest,
});

// Return, rather than ignore, the durable binding Promise.
bindSessionCid: (sessionId, cid) => adapter.bindSession(sessionId, cid);
// The public app handle contract should return Promise<void>.
```

If app-wiring injects a custom P3394ConversationAssociationStore, pass the same assertCurrent(uid) host guard into that store as well; the adapter's default construction already does this. Do not serialize the guard or expose it as model/wire data. The coreSDK p3394-tools.ts ignored-Promise call is still parent-owned and was not edited. app-wiring, mainroot fields/read APIs, nativehost adapter, outbound hub/outbox, paths.ts and all other workers' write domains were not changed.

## TDD and scoped evidence

Assessment: the new production boundaries need assertions over call order, real local task claims/JSONL, no-send admission, and actual lock/rename fences. Model calls, live ports and an app run would not add evidence for these local contracts. Repository npm run test:js was used throughout; no full suite or typecheck claim.

1. RED over executor/gateway/store boundary selectors: 8 expected failures showed missing native-resume ordering, lost waiting state, ignored synchronous/asynchronous binding failures and absent post-lock/commit generation checks.
2. The native helper began with safe unknown parking; three RED fixtures using real persisted task claims required acceptance of a valid root receipt, preservation of waiting_user and preservation of cancelled. Native negative fixtures cover wrong owner/cid/turn/source/actor/kind, missing source, missing or inconsistent claims, torn JSONL, duplicate/child/old receipts and read failures.
3. A production helper+adapter fixture exposed a native failed receipt being turned into success; it failed before the terminal_status mapping fix.
4. A combined scoped run covered the changed adapter/store, new helper/executor tests, existing recovery-controller and only four binding-related gateway cases. It passed 76 and timed out on one old user-switch fixture. The old fixture expected owner A data to be mutated while owner B was active; the new guard correctly rejected that callback. The fixture now asserts refusal for the inactive account and only supplies the valid A receipt while A is active. Only that test was rerun, and passed in 292 ms.
5. A final RED fixture showed an already acknowledged waiting session becoming active on empty cursor replay. After moving activation to actual event receipt, the executor-native-resume and recovery-controller files passed all 7 cases (exit 0, runner 3.92 s).

Valid final scoped coverage: 32 conversation adapter + 12 association store + 23 native helper (including helper/adapter composition) + 4 executor native resume + 3 recovery-controller + 4 gateway binding/abort cases = 78 tests with passing evidence. The 39 unrelated gateway cases were deliberately excluded. No unchanged passing scope was rerun after the final executor-only change. The existing Vite native-loader/CommonJS advisory remains in output.

Commands:

```sh
npm run test:js -- test/main/features/p3394_bridge/executor-native-resume.test.ts test/main/features/p3394_bridge/conversation-native-recovery.test.ts test/main/features/p3394_bridge/p3394-gateway-turn.test.ts test/main/features/p3394_bridge/conversation-association-store.test.ts test/main/features/p3394_bridge/conversation-runtime.test.ts test/main/features/p3394_bridge/recovery-controller.test.ts -t 'native resume barrier|production native conversation recovery|durable session binding|binding failure|abort while durable binding|user-local exact conversation association durability|P3394ConversationRuntimeAdapter|P3394RecoveryController' --silent
npm run test:js -- test/main/features/p3394_bridge/conversation-runtime.test.ts -t 'isolates identical protocol identities' --silent
npm run test:js -- test/main/features/p3394_bridge/executor-native-resume.test.ts test/main/features/p3394_bridge/recovery-controller.test.ts --silent
```

All commands ran with explicit workdir /Users/sudai/cogseed-bot. Tracked owned diffs pass git diff --check. phase2-before/ preserves exact starting bytes including the already-dirty executor.ts; phase2-owned.diff shows this turn's edits against those bytes; phase2-after.json records current hashes. New files are the native reader and its tests plus executor-native-resume.test.ts. Existing unrelated dirty work remains untouched.

Limits: real local production persistence APIs and adapter composition were exercised, but no actual product login switch, two-device/cross-user protocol exchange, native runtime/model execution, external request, listening port or app startup was used. This is production recovery source plus local contract evidence, not full cross-end acceptance. No commit, push, branch/worktree/remote or dependency operation occurred.
