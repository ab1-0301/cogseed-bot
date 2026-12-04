# BOT09 Runtime host interop mini plan

Goal: bind Runtime host p3394_send to persisted local conversation/task identity, preserve outbox no-resend and foreground proof, park unsupported native asynchronous recovery.

Authorized scope: p3394-host-adapter.ts, host-tool-router.ts, a new p3394-host-trusted-binding.ts helper, corresponding cogseed_backend tests and this evidence directory. No other production files, commits, dependencies, application or model calls.

Source findings:
- host-tool-router.ts p3394_send passes only userId/sourceKey/roots/signal after capability derivation.
- p3394-host-adapter.ts runP3394HostTool uses userId as scope and omits hub options; its randomized envelope id prevents call dedupe.
- task-store.ts request-claim reader can fall back to scans; this seam must require an actual matching persisted claim and the current request/attempt.
- outbound-outbox.ts outboxFindHostExecution/foregroundReplyMatches provide durable exact-call lookup and plaintext terminal proof. Bound envelopes never enter automatic replay.
- app-wiring.ts captureLegacyFlatBackgroundDelivery requires executionId === turn-turnId and nested !== true; native host calls must set nested:true and must never supply a gateway parentInvocation. Native asynchronous results cannot enter either authorized gateway consumer. Keep native executionId unchanged.

Chosen design:
- Derive cid, actor, current task/execution and root by claim -> task -> session and parent lineage, checking ownership/runtime/active task/lifecycle/current request. Do not take identity from tool input or traceId.
- Use actual task executionId, a deterministic namespaced request+Runtime-session+call turn key, observedTaskId/rootTaskId, nested:true/outputDelivery:process in local-only hostBinding. Raw request+call sourceKey remains in the existing outbox envelope; no identity claim is added to wire metadata; sender cogseed stays unchanged.
- Compare duplicate call payload with its exact saved outbox envelope. Return retained foreground only while scope is still current. Retry only an existing known pre-send failure with its exact original envelope. Submitted/sent/cancelled/uncertain/completed-without-foreground park, no remote resend.
- Recheck current account generation and persisted scope before send (authorizeBeforeSend) and before returning any reply. Bind bridge session to persisted cid; pass signal. No new scheduler, task state transition or background consumer.

Tasks:
- [x] Read source and preserve byte-exact before snapshots plus SHA256 manifest.
- [x] Add regression tests through real router/adapter, real persisted claim/task/session and real outbox/Hub with in-process fake channel; no external endpoint/model/CLI.
- [x] Run targeted RED using repository npm run test:js runner and preserve output.
- [x] Implement trusted-binding helper, wire router context and adapter call/outbox handling.
- [x] Run targeted GREEN plus existing builder reference tests, inspect exact diff and record limitations/changed-file hashes.

Verification necessity/cost:
New behavior changes authorization, duplicate execution and terminal-result handling. Existing source inspection cannot prove concurrent/restart/late-reply behavior. One new bounded suite will check persisted identity refusal, two-cid separation, signal cancellation, duplicate/conflicting calls, exact pre-send retry, retained foreground recovery, background parking and gateway-consumer rejection. Expected seconds to tens of seconds per run. Existing builder references verify shared envelope compatibility. No full test suite, model, app or platform UI verification; no whole-tree typecheck while parent changes shared domains. Parent reviews integration separately.

Implementation review notes:
- Internal scope is JSON.stringify(['runtime', uid, cid]); the SDK cid-only entry remains outside scope.
- No extra durable call map was needed: the existing outbox stores the exact native binding, raw request+call source key and original envelope. No tokens copied to cloud.
- Lock/index key preserves the canonical request+call tuple; the bound turn digest also includes the actual Runtime session. Existing same-call binding conflicts reject changed execution, Runtime session, actor or cid before wire.
- Initial RED: 16 failures/2 passes. Corrected one malformed traceId fixture and reran its RED. Follow-up RED for execution rebind proved a second wire execution before the fix.
- GREEN attempt 1: 19 passes/2 failures; both remaining failures were fixture errors (an already-aborted signal retried through router preflight; a background job id violating the existing deterministic Hub contract). Corrected fixtures and added cross-user/cancelled-original coverage.
- Intermediate GREEN: 24/24 across two files, exit 0, 4.40 seconds. Review then found and RED reproduced same-call Runtime-session rebind; final GREEN is 25/25, exit 0, 3.96 seconds (green-final.log). Expected refusal logs and pre-existing Vite configuration warning remain in the log.
- Shared envelope builder has no behavioral changes; native helper loads dynamically only on runP3394HostTool.
- Parent review is the next review stage. No full tests, whole-tree typecheck or live acceptance was performed.
