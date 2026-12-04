# Runtime host p3394_send review handoff

Scope: only three production files (adapter/router/new trusted-binding helper), one new cogseed_backend test and this evidence directory. changes.patch is relative to exact initial working bytes, not HEAD. The before router already contained unrelated search_ability_assets adoption; the patch preserves it. No commit/push/branch/worktree/fetch/dependency changes.

Implemented:
- Router passes requestId/runtimeSessionId/callId only from the validated host protocol.
- Helper requires an actual persisted request claim; reads validated task/session, current request/attempt, owner/lifecycle/activeTask, actor/cid agreement and persisted parent lineage. traceId and model identity fields grant nothing. Active account generation, capability and file input proofs are rechecked before wire and before successful result return.
- Internal protocol-session scope is JSON.stringify(['runtime', uid, cid]); wire session remains random. No uid is encoded in session ids.
- Existing local outbox is the only durable association: native executionId, actual actor/root/task, canonical request+call source key, Runtime-session-bound turn digest and exact original wire. A call mutex prevents concurrent duplicate sends without locking task/session files over remote awaits. No token is copied into cloud or a second mapping.
- Exact retained foreground may be returned after Hub reload while original scope remains current. Known pre-send failed calls reuse the exact original wire; submitted/sent/uncertain/cancelled/acceptance-only records park. Changed payload or same-call scope/execution/session identity rejects before sending.
- Signal reaches Hub. Bound late original/cancel replies cannot settle a newer call.
- Background acceptance is awaiting_reconciliation + completed:false + isError:true. Native nested:true binding has no gateway parentInvocation and retains cogseed-exec identity; actual existing gateway consumer rejects it before sink/task writes. No task status is fabricated or changed here.
- General sender cogseed and shared envelope-builder body are byte-for-byte behaviorally unchanged.

Verification necessity: authorization, duplicate wire execution and terminal proof needed targeted behavioral evidence. No live endpoint was needed. The new suite uses real persisted claim/task/session, actual router/adapter, real Hub/outbox and an in-process replacement HTTP channel; it does not exercise real HTTP auth or model execution. The gateway background consumer rejection uses the actual exported consumer. Account lifecycle is represented by a generation-aware fixture around the existing guard seam.

Runs (repository npm run test:js runner):
1. red.log: 16 failed / 2 passed, expected existing missing protections.
2. red-root-fixture.log: corrected valid traceId fixture, 1 expected failure / 17 skipped.
3. green-1.log: 19 passed / 2 failed. Remaining failures were fixture mismatches: reused aborted signal hit router preflight; arbitrary background id violated existing deterministic Hub contract.
4. red-execution-rebind.log: 1 expected failure / 20 skipped, same request/call otherwise executed again under replacement execution.
5. green-2.log: 24 passed across new suite + existing builder references.
6. red-session-rebind.log: 1 expected failure / 21 skipped, another Runtime session could reuse the prior result before turn digest fix.
7. green-final.log: 25 passed (22 new + 3 existing), two files, exit 0, 3.96s. Command: npm run test:js -- test/main/features/cogseed_backend/p3394-host-runtime-binding.test.ts test/main/features/cogseed_backend/p3394-host-adapter-references.test.ts

Final source boundary checks: before snapshot bytes/hashes match manifest; router differs from before by exactly three host identity fields; shared builder function body unchanged. No whole-tree typecheck/full regression/app/model/live-account acceptance was run. Expected refusal logs and existing Vite configuration warning are retained in logs.

Remaining boundaries for parent/follow-up:
- This is a host-tool result contract, not a new root-task parking state machine. Parent/root orchestration must honor isError/awaiting_reconciliation and must not infer final delivery from acceptance. Native asynchronous settlement/resume remains unsupported; records stay retained and do not enter gateway recovery.
- Dedupe identifies the same host protocol request+call. A newly issued call id is a distinct invocation; semantic intention dedupe and kernel replay identity outside this seam are not added.
- SDK p3394_send still uses cid-only scope and unbound sends; personal delegation/other gateway entries are outside this patch.
- Existing per-variant legacy sessions/outbox are not migrated or retrospectively assigned to native calls. Old user-wide sessions are not silently reused.
- BOT07 service authorization, BOT08 verified user/BOT public identity and BOT01-05 root role changes remain separate. This patch records actual persisted actor; it does not rename Commander or claim BOT identity verification.
- Independent parent review is pending; this evidence is not a production/live acceptance claim.
