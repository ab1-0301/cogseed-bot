# BOT09 phase3 independent spec must-fixes

## Completed in this write domain

### 2. A parked request can forward an actual later receipt

P3394RuntimeAdapter has an optional host-only eventSequenceFor(taskId) read contract. The ordinary conversation adapter returns its exact durable protocol high-water sequence under the existing user/file/account guard. It does not resume, synthesize events or enqueue. Other adapters without this capability do not acquire speculative waiting recovery.

The existing P3394RecoveryController.sweep now considers input-required tasks only if this durable sequence exceeds the acknowledged cursor. The cursor is the maximum of the existing persistent cursor callback and the executor's successfully consumed event high-water mark. The latter prevents repeated replay even when no cursor callback was supplied. An unchanged waiting/unknown ledger produces no resumeForward attempt. The existing sweep/timer is reused: no new scheduler, deliver, model invocation or execution admission is added.

Transport retries are bounded per actual durable evidence sequence. Concurrent recovery/forward calls coalesce. The same failing sink cannot restart indefinitely on every sweep; genuinely newer durable evidence can receive a new bounded retry budget. Sink acknowledgement is recorded only after onEvent resolves.

The executor also retains the originally admitted envelope and last acknowledged delta for same-process late auto-replies. Recovery uses that exact original auto-reply path after forwarding the actual terminal, instead of synthesizing endpoint/task authority. It does not invent an envelope after a restart: cross-process forwarding uses the existing onEvent/cursor contract; this change does not claim durable restoration of auto-reply credentials.

### 3. Live/native waiting semantics remain nonterminal

onBusEvent still requires the original exact cid, turn_id/msg.turn_id, source_msg_id and root executor. The matcher was not relaxed. cancelled remains stopped; actual waiting_input/form/native-form output parks as waiting; an explicit unrecognized terminal status parks as unknown; actual failure remains failed. Ordinary legacy official root replies without explicit status remain compatible. Waiting and unknown are not terminal ledger states, so a later actual matching completed receipt can settle the original task.

The production native reader applies the same semantics. Historical waiting/status/form JSONL rows do not compete with a later unique true terminal receipt for the same verified native task. A terminal still needs the exact native task/source/turn/actor, result-message/run identity when recorded, and unique eligible root terminal. Duplicate true terminals, missing source or ambiguous evidence remain unknown.

### 4. Every foreground gateway send has a durable original conversation guarantee

The gateway has an explicit local ForegroundOrigin union, not an optional-call send-through:

- Conversation binding: a current-account-owned bridge handle and an actual bindSessionCid function returning a Promise are required. A missing handle/capability, void/best-effort implementation, rejected Promise or stale account fails before send. Native/task mode can use this branch too when an actual durable binding capability is available.
- Host outbox: only in the existing non-conversation mode, with an actual supplied host execution and actual UI turn. The existing hub writes its submitted outbox record before authorizeBeforeSend. That existing pre-wire hook must read the exact submitted native outbox record, original envelope/message/peer and host binding (including uid/cid); mismatches/missing/unreadable bytes fail config/pre_send. The check is repeated after any original native admission await and as the hub's final pre-wire guard. The existing permissions/original-admission checks remain in place.

The previous turnId = executionId fallback was removed: declaring execution identity without a real turn is rejected instead of manufacturing a UI turn. No new execution/turn is generated, no outbox writer implementation was changed, and no unproved legacy downgrade sends.

app-wiring is still serviceworker-owned. Its conversation bindSessionCid contract must return the real Promise<void> from adapter.bindSession. The runtime check intentionally rejects its old void wrapper. The host-outbox branch uses the existing real hub's outbox persistence and guard; its tests use real temp outbox bytes at that boundary without network IO.

## Producer/root boundary deliberately preserved

bus.ts result construction/source_msg_id is rootworker-owned and was not edited. Events lacking source_msg_id remain unclaimable, including a production-pipeline negative test. No association value is substituted to fill missing producer proof. This evidence does not certify the separately owned producer fix.

## RED -> GREEN and cost assessment

These are correlation, lifecycle and pre-wire authority defects; source-only review or manually calling stream a second time would not prove them. The minimum new test uses actual bridge admission, executor.execute, conversation runtime/store, task/session managers and the existing recovery controller. Only bus producer emission and transport sinks are controlled seams. It never manually starts a second stream. Every emitted source/turn id is taken from the actual enqueue call. The new pipeline/origin-proof fixtures used controlled sinks and no network IO. The combined command below also ran existing executor-autoreply.test.ts cases which DID open ephemeral 127.0.0.1 HTTP listeners and send real local HTTP requests (see its server.listen calls). The prior blanket no-listening-port/no-request statement was inaccurate. These were local transport contract fixtures, not product startup, real model invocation, real grants, or cross-user acceptance. Relevant existing test files were selected because cursor/lifecycle and gateway admission changed; no full suite or typecheck claim.

Initial phase3 RED: 10 assertions failed as expected in the production executor/recovery pipeline and missing-origin gateway cases. They proved late ledgers were never forwarded, waiting/form/unknown text was promoted to completed, retry paths never ran, and missing/void bindings still sent. The strict missing-source pipeline negative already passed.

Further RED fixtures proved that a real native waiting row prevented a subsequent true terminal from being recovered; that the late completion bypassed the original auto-reply pipeline; and that an unreadable pre-wire outbox plus a fabricated execution-as-turn fallback were not classified/blocked correctly. Each was fixed in source before its GREEN.

Combined targeted GREEN command:

```sh
npm run test:js -- test/main/features/p3394_bridge/conversation-recovery-pipeline.test.ts test/main/features/p3394_bridge/recovery-controller.test.ts test/main/features/p3394_bridge/executor-native-resume.test.ts test/main/features/p3394_bridge/executor-autoreply.test.ts test/main/features/p3394_bridge/conversation-runtime.test.ts test/main/features/p3394_bridge/conversation-native-recovery.test.ts test/main/features/p3394_bridge/p3394-gateway-turn.test.ts --silent
```

Result: 7 files, 138 tests passed, exit 0, 3.61 seconds. Coverage included 8 real executor/recovery pipeline cases, 3 controller cases, 4 resume-order cases, 14 existing auto-reply contracts, 32 conversation adapter contracts, 26 native-reader contracts and then 51 gateway cases.

The final gateway-only change removed the legacy synthetic turn fallback and normalized unreadable outbox proof failures. Two added RED tests reproduced those gaps; then only the affected gateway proof/legacy-bound cases were run:

```sh
npm run test:js -- test/main/features/p3394_bridge/p3394-gateway-turn.test.ts -t 'never fabricates|pre-wire outbox original cid|absent actual UI turn|F3a' --silent
```

Result: 11 passed, 42 deliberately skipped, exit 0, 2.97 seconds. This includes the 2 added cases. Valid final distinct scoped coverage is 140 cases, not a second full regression run. Existing Vite native-loader/CommonJS advisory remains. Scoped tracked owned diffs passed git diff --check.

All commands explicitly used workdir /Users/sudai/cogseed-bot. Existing dirty work, branch and remote state were preserved. No commit, push, branch/worktree, dependency operation, product app run or real model invocation occurred. Existing auto-reply contract tests in the combined run used temporary loopback HTTP listeners and local requests; this is explicitly not cross-user/cross-device acceptance.

## Exact review artifacts

- phase3-before/manifest.json and *.before.txt preserve this phase's exact starting bytes, including all pre-existing dirty edits.
- phase3-after.json records current source/test lengths and SHA256; phase3-owned.diff is only this phase's before-to-after change, including the new pipeline test from /dev/null.
- phase1-owned.diff has now been generated from the original phase1 before images to the exact phase1 after images already preserved in phase2-before. Existing phase1/phase2 manifests and hash chain were not regenerated or rewritten.

Limits: the production executor/recovery path and real local persistence were exercised, with controlled producer/transport seams. This is not a two-account product login acceptance run, actual cross-end exchange or verification of the rootworker's producer source field. No result here authorizes broadening the matcher or fabricating missing native proof.
