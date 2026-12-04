# P1 collision admission review package (Aquinas)

## Actual failure and source fix

Real production-pipeline RED: executor.execute admitted S1/task T, the conversation adapter timed out into unknown, and the task/session became input-required/waiting. A separately identified new S2/M2 request reused T. The old executor reused T and replaced its reply context before adapter.deliver rejected the durable conflict. Its generic catch then marked the original T failed, emitted a sequence-0 failed event, and cleared original reply context. It also created S2's native session. A late actual S1 terminal remained in the ledger with no original forwarding. A freshly opened executor also emitted a misleading failed event against T on the same persistent conflict.

Fix:

- runtime-adapter.ts adds an optional host-only assertInboundTaskIdentity(envelope) Promise read contract.
- The ordinary conversation adapter reads the original user-local ledger under existing account/file guards before any executor admission. The preflight and deliver use one shared exact existingRequest comparison over protocol task/session/message, peer and semantic digest. No scope or identity is synthesized.
- executor.execute rejects existing local task session/message conflicts and current in-flight/admission collisions before overwriting forwards/context or opening a session.
- For adapters providing the durable guard, executor stages a separate admission Promise. Only after it passes does the original inbound lifecycle create/reactivate sessions, submit tasks, replace a reply context or stream. Preflight rejection is exposed through result.completion (or awaitForward), without a failed original task event. awaitForward includes the admission barrier. Other adapter callers retain their existing synchronous path.
- Approval parking stays behind the same durable preflight when available. It does not launch the runtime early or bypass confirmation. The established approval replay path retains its original IDs.
- The parent actor?: string | Actor type-only compatibility fix remains intact and was not changed.

## Minimum TDD evidence

RED command:
`npm run test:js -- test/main/features/p3394_bridge/conversation-recovery-pipeline.test.ts -t 'conflicting S2/T' --silent`

Both current-executor and reopened-executor fixtures failed. Assertions showed the original task changed input-required -> failed, S2 was added to the durable session ledger, an unowned sequence-0 failed event was emitted, and the original late result no longer completed/auto-replied.

GREEN minimum same selector: 2 passed, exit 0, 482 ms. The tests assert the original task/cursor/full durable ledger stay exactly unchanged after S2 rejection, no conflicting failed event is emitted, then the real S1 late terminal passes the existing sweep and reaches both onEvent and the original auto-reply context; enqueue remains exactly once.

Because admission scheduling and approval gating changed, the justified affected no-network increment was:
`npm run test:js -- test/main/features/p3394_bridge/conversation-recovery-pipeline.test.ts test/main/features/p3394_bridge/executor-native-resume.test.ts test/main/features/p3394_bridge/approval.test.ts --silent`
Result: 18 passed across 3 files, exit 0, 468 ms. No 140-case rerun, typecheck, product/model execution or listener in this increment.

## Correction to phase3 transport evidence

The prior phase3 claim of no listening port/no request was inaccurate. Its combined command included executor-autoreply.test.ts, which explicitly creates loopback HTTP servers and calls server.listen(0, '127.0.0.1') around lines 149-158 and 321-330, then sends local HTTP requests. Those are real local transport contract fixtures. They are not real user grants, product model execution, two-account login acceptance or cross-user/cross-device acceptance. phase3-evidence.md has been corrected in place, and its exact old text is preserved in phase4-before. This phase4 increment uses only controlled sink callbacks and no listener.

## Independent package

phase4-before/manifest.json + *.before.txt: exact starting bytes, including the parent's Actor union. phase4-after.json: current lengths/SHA256. phase4-owned.diff: this package only, including the evidence correction. Older source/hash manifests remain historical snapshots, not rewritten as if these edits existed earlier. No commit/push/branch/worktree/remote/dependency changes, unrelated dirty edits preserved. Review requested before beginning the receiver service source.
