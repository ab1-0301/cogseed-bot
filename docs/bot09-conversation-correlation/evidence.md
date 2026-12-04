> Phase 1 historical evidence. Current production recovery and account-generation work is recorded in [phase2-evidence.md](phase2-evidence.md).

# BOT09 ordinary inbound conversation association evidence

## Delivered source

Only conversation-runtime.ts, the new conversation-association-store.ts, the existing conversation-runtime test, the new store/recovery contract test, and this documentation directory were written. paths.ts is already dirty from other work and was not edited. app-wiring, outbound-hub/outbox, host-runtime adapter, group_chat/model and repository configuration were not edited.

Exact before images of both changed existing files are preserved as *.before.txt. before.json records byte lengths and SHA256. after.json records the four source/test files at delivery. The initial conversation-runtime.ts was 21,397 bytes, SHA256 28a47eca8cd8689f2eda1a0576d878831801d4b25735d0905221e659514b3460; its test was 16,338 bytes, SHA256 968dc4c0aacc1b9eaa8524c78ce87af7056691a4347f8e1a8cdf2550fb457f98.

## Implemented contract

- Local user ledger is userLocalRoot(uid)/p3394/conversation-associations.json, with the uid as an opaque path segment only. Wire/session ids contain no uid. All ledger operations use the shared fileEditLock; strict readJson and atomic writeJson own the IO. Missing file alone initializes a new ledger; malformed/foreign/unsupported or inconsistent event files fail closed without byte replacement. Existing legacy rows missing host message/turn ids remain parked with those fields absent. No older global/variant ledger is rewritten or inferred into this new ledger.
- Each reservation persists user, cid, peer, protocol session/task/message, semantic digest, host-generated messageId and dispatchTurnId, expected root actor and prepared state BEFORE the ordinary bus.enqueue call. Both subscription and waiter exist before enqueue. Task ids must be unambiguous within a user because stream(taskId) has no session parameter; conflicting reuse is refused, rather than silently selecting a session.
- The default root is Commander, matching the existing ordinary inbound forceTo route. Receipt ownership requires the subscription owner, exact cid, turn_id (or msg.turn_id), source_msg_id and root msg.from; conflicting turn/actor fields, child messages, side effects and events without evidence cannot claim a request. Waiting, unknown, stopped, failed and completed states persist. Duplicates/late old results cannot claim newer requests. Same user/protocol identities across different users remain separate local ledger records.
- Duplicate deliveries reuse the existing reservation, never enqueue twice. Changed request bytes under the same protocol identity fail as a conflict. Enqueue rejection is uncertain because native acceptance may already have happened; retain the same ids and park instead of redispatching.
- resume reads existing associations, restores subscriptions, optionally consults exact native evidence, and never enqueues. Missing records fail; missing evidence parks; a waiting state survives an unknown recovery result; stopped/terminal records are immutable in the adapter. A late exact result may close an unknown/waiting request. Protocol events append durable sequence numbers so afterSequence can cross input_required and still receive later delta/completed.
- Session closure retains the relation and stop state; it affects only that protocol session. Other explicit sessions sharing the cid retain their subscription. Legacy deterministic cid hash collisions (Aa/BB) are refused at ownership reservation instead of merging conversations.
- bindSession is an explicit outbound mapping, persisted separately from ordinary inbound sessions. deliver refuses outbound bindings and responder/inform traffic. Unbound reply_to requests cannot create private conversations; evidenced inbound peers can send follow-up requests with reply_to.

## Parent/service-worker integration seam (not edited here)

1. Provide P3394ConversationRuntimeDeps.recoverRequest(uid, association). It is a READ of native state under that exact user/cid/messageId/dispatchTurnId/expectedActorId. Return {state:'completed', event} only with an actual root terminal event carrying verified cid/source_msg_id/turn_id (or msg.turn_id)/msg.from. Do not populate missing native evidence from the association itself to manufacture proof. Return {state:'waiting'|'stopped'|'unknown'} otherwise. A callback must never enqueue, invoke a model, or resend. The adapter revalidates completed events with the same live matcher.
2. Await adapter.resume(sessionId) before restoring executor.resumeForward/stream subscriptions. Without a native evidence callback, an already persisted adapter receipt still replays; a result produced only in native history during downtime remains unknown. This is intentional parking, not completed restart integration.
3. Await adapter.bindSession(sessionId,cid) before a new outbound send. Its return changed from void to Promise<void>. Existing void wiring receives an immediate cache entry and later operations await the pending persistence barrier, but awaiting at the outbound admission boundary is needed to gate sending on durable binding success. conversationIdForSession is now a synchronous cache lookup only: hydrate through awaited bindSession or resume, never fall back to deriving a new cid for unknown old outbound results.
4. No paths.ts seam is required. The existing userLocalRoot is reused. The current conversation adapter route targets Commander; any future change of that root route must change and persist expectedActorId from host authority together with dispatch, never infer it from a child reply.

## Verification and limits

Necessity/cost: exact ownership, crash recovery and protocol cursors cannot be established by a happy-path mock alone. The minimum two-file repository test scope uses a faithful enqueue/listener seam plus real temp-directory ledger IO; each run takes under a second here. No full regression, app startup, real model or external request was performed. No typecheck claim is made. Existing Vite CommonJS/native-loader advisory appears in runner output.

Initial RED command:
`npm run test:js -- test/main/features/p3394_bridge/conversation-runtime.test.ts -t 'inside enqueue|reverse-order|rejects a child'`
Three expected assertion failures: missing host ids, reversed replies assigned by FIFO, child output consumed as root.

Review RED command covered restart cursor, cancellation during preparation and Aa/BB cid collision: three expected failures; forged recovery evidence already remained unknown. A separate inconsistent persisted-event fixture failed until event/state consistency validation was added. One intermediate implementation run had a parser error from an extra brace; it was corrected before the subsequent green run. A compatibility RED fixture also exposed overbroad blocking of legitimate inbound request reply_to, then passed after checking durable inbound session evidence.

Final GREEN command:
`npm run test:js -- test/main/features/p3394_bridge/conversation-runtime.test.ts test/main/features/p3394_bridge/conversation-association-store.test.ts`
Result: exit 0; 31 adapter + 10 ledger tests = 41 passed, 2 files. Final runner duration 489 ms. Scoped git diff --check also exited 0.

The tests establish adapter/ledger/recovery callback contracts and disk preservation, using fake bus events derived from actual enqueue parameters. They are not an actual two-account/two-user end-to-end run, native-runtime restart acceptance, platform certification, or proof that the parent integration seams above have been connected. Existing byte snapshots and all unrelated dirty work are preserved; no commit, push, branch/worktree/remote or dependency changes.
