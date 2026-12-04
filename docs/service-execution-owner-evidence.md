# Service execution owner/store slice

Final status: **limited owner/store specification and quality approved by Plato**. Final evidence is 16 distinct new cases across the recorded narrow runs, with no new typecheck/full regression. The artifact chain is original before -> frozen owner patch -> explicitly reconstructed review-before -> independent repair -> current source. The reconstructed review-before is not asserted to be a historical disk snapshot. See the final review sections and `docs/service-execution-owner-review-repair-evidence.md`; earlier RED/13-case text below records intermediate evidence only.

Plan: docs/superpowers/plans/2026-12-02-service-execution-continuation.md. Exact before: `/tmp/cogseed-service-execution-owner-before-6v6f13mj`; SHA-256 manifest `/tmp/cogseed-service-execution-owner-before-6v6f13mj/manifest.json`. Scope: service-authorizations.ts, new service-execution-grants.ts, service-approval.ts, new tests/docs. No git mutations, app/model/network/typecheck or changes to other owners' files. Interfaces were sent to Newton/Hume/Halley before dependent edits. Native ancestor messaging is not supported by this session's app tool; parent-facing updates are in this worker's commentary/final.

- [x] Review plan and freeze APIs
- [x] RED owner preview/confirm/read and host fence
- [x] Implement exact native BOT and canonical root binding, receipt digest, strict local schema
- [x] Implement owner options/pairing wrappers without IPC business logic
- [x] GREEN focused tests; exact patch, evidence and handoff

## Delivered API contract

`src/main/features/p3394_bridge/service-execution-grants.ts`:

- `SERVICE_EXECUTION_CAPABILITY = 'workspace.summary.read.v1'`; fixed `SERVICE_EXECUTION_TOOL_POLICY` allows explicit-root reads only, fileWrite/shell/skillRun/network/connectors all `none`.
- `ServiceExecutionSelection = {pinId,targetBotId,capability,workspace,expiresAt}`. All required. workspace is an explicitly selected existing canonical directory, no default or creation.
- `previewServiceExecutionGrant(uid,selection,hostGuard)` -> `{...selection,workspaceRoot,scopeDigest,snapshot,targetName,callerAccountId,callerBotId}`. Read-only preview, random opaque snapshot retained in main for at most 5 minutes/expiry, bound to original native+Hub guard, exact selection and scope facts.
- `confirmServiceExecutionGrant(uid,{...selection,expectedPreviewSnapshot,confirmation:'owner-confirmed'},hostGuard)` -> `ServiceExecutionGrantView`. Consumes the exact preview, revalidates target/root/pin and uses its original guard through real lock/writeJson commit. Target must be the exact enabled existing in-process native BOT, never Commander fallback or CLI.
- `ServiceExecutionGrantReference = {pinId,grantId,scopeDigest}`. `readServiceExecutionGrant(uid,ref,hostGuard)` -> view or null; corruption may throw. Null/throw both deny. Old scope-less grants never upgrade. Multiple workspaces must use exact reference, never first/latest/any capability grant.
- `captureServiceExecutionGrant(uid,ref,hostGuard)` -> `{grant:view,assertCurrent:()=>void}` or null. Sync after-await fence checks original native/Hub generation, service ledger/contact cache/fence bytes, target definition/install/enable/runtime config and canonical root realpath/dev/ino, expiry and DTO integrity. Native consumers must use the capture fence for launch/tool/resume, not pass an IPC/model object as authority. Conservative file changes invalidate a capture and require re-read.
- View `{pin,receipt,execution}`: pin is the confirmed remote CALLER, receipt.grant.issuerAccountId is local receiving account, receipt.grant.targetBotId is real receiving native BOT, callerAccountId/callerBotId are actual caller. Receipt adds only opaque scopeDigest and signature, no receiver OS path. Execution contains version=1, targetBotId, fixed capability, local workspaceRoot and workspaceIdentity `{dev,ino}` (strings), fixed toolPolicy, pinSnapshot, targetSnapshot, scopeDigest.
- `captureServiceOwnerGuard(uid,hostGuard)` is host-only native+Hub generation capture for thin main features. No serialized guard field is accepted as authority.

`contacts/service-authorizations.ts` keeps the SAME locked user-local store and receipt tombstones. Optional receiver-local execution is validated on strict read and signed scope digest is checked. Commit compares current pin snapshot to the preview, including a writer already holding the lock when confirmation starts. `approveServiceGrant` keeps its prior legacy receipt behavior unless called with the explicit execution binding and native commit guard; old grant APIs do not implicitly grant workspace access.

Outbound exports in that store:

- `readOutboundServiceExecutionGrant(uid,ref,callerBotId,capability,hostAssertCurrent): Promise<ServiceExecutionGrantReceipt|null>` verifies exact imported receipt, receiver signature, monotonic revocation, expiry, current owner/caller key, strict contact generation and live pin. No root paths.
- `listOutboundServiceExecutionGrantReferences(uid,callerBotId,capability,hostAssertCurrent)` returns every currently valid exact ref; caller must explicitly select one.
- Existing `importServiceGrantReceipt` accepts optional separate host-only guard so the explicit owner import wrapper retains generation through writeJson commit.

`a2a/service-approval.ts` additional exported feature wrappers:

- `getServiceOwnerOptions(uid,hostGuard)` -> `{agents:[{agentId,name}],contacts:[{accountId,name}],pins:[{id,accountId,botId,applicationId,endpoint,publicKeyFingerprint}],workspaces:[{spaceId,name,workspaceRoot}],capabilities:[fixedCapability]}`. Uses read-only existing contact/agent/space sources, filters exact native enabled targets, no Hub refresh/default root/mkdir/provisioning.
- `previewServicePeerPairing(uid,{remoteNodeId,peerAccountId,peerBotId,applicationId,publicKey},hostGuard)` -> input + `{endpoint,publicKeyFingerprint,snapshot}`. Main-owned bounded opaque preview binds current contact generation, endpoint/application and public key; no implicit pin/grant.
- `confirmServicePeerPairing(uid,{...input,expectedPreviewSnapshot,confirmation:'owner-confirmed'},hostGuard)` uses the EXISTING bind/register owner feature seams under the active bridge owner guard after original preview checks. It passes the original preview/account + endpoint/contact file-fact guard through the bind service-file lock and writeJson commit; it does not drop authority at an async configure call. No IPC/renderer logic here; no app-wiring/remote-nodes source modification by this slice.
- `importServiceOwnerReceipt(uid,{pinId,receipt},hostGuard)` -> `{grantId,scopeDigest}` only, explicit fixed-capability receiver-signed execution receipt import. Does not turn receipt import into local incoming authorization.
- Existing ordinary `approveReceptionService` remains compatibility-only and scope-less; it does not auto-upgrade execution. New owner UI uses the explicit execution preview/confirm APIs.

Expected errors: `service_account_required`, `service_host_guard_required`, native account guard errors, `service_pin_unavailable`, `service_target_unavailable`, `service_workspace_invalid`, `service_execution_capability_unsupported`, `service_execution_grant_invalid`, `service_execution_preview_changed`, `service_pairing_preview_changed`, `service_state_invalid` / `service_contact_fence_invalid`. Caller refreshes preview on stale snapshot; no optimistic success/default grant.

## RED / GREEN evidence

Every run used explicit workdir `/Users/sudai/cogseed-bot`, the repository runner and a necessity/cost assessment in commentary. Only this NEW slice's file ran. Initial 6 tests correctly failed because helper APIs were missing. The first implementation exposed macOS `/var` versus canonical `/private/var` in a fixture; the test root was canonicalized, preserving production workspace checks. New parent-requested outbound/owner-options tests each demonstrated missing API (2 RED). Core implementation then passed 8 tests. A real-lock pin-change race and mutable captured view were independently demonstrated RED (2 failures); fixed by final pin snapshot comparison and DTO integrity in lease assertions.

Final: `npm run test:js -- test/main/features/p3394_bridge/service-execution-grants.test.ts` -> **13 passed / 1 file**. New cases cover read-only preview and explicit persisted grant, signed digest/path privacy, exact enabled/native BOT, existing canonical/symlink/missing root, stale preview/host generation and real lock wait, original scope-less rejection, revocation/capture fence, two exact imported scopes, owner options/pairing preview and no implicit grants, current pin committed while waiting, mutated scope DTO, root inode replacement, disabled target, corrupt persisted ceiling, two receiving workspace grants with mismatch refusal, explicit safe owner receipt import. Tests use temporary fixture data and fake account/agent/transport boundaries; the canonical workspace validator and storage/locks are real. No real user authorization, model, socket, remote request, full matrix or typecheck.

Incremental patch `docs/service-execution-owner.patch` is relative to exact before above, not Git HEAD. Before hashes matched. It includes only the two owned source files, new helper and new test; no app-wiring/remote-nodes/IPC/renderer/hub/outbox/bus/runtime changes. Parent/other workers consume the frozen contracts and own their actual production wiring. This slice does not by itself prove end-to-end native execution or real A/B acceptance.

## Coordination

Newton/Hume/Halley received exports/types and later actual-source ready notice. Native ancestor app messaging was rejected by tool, so parent updates are in commentary/final, not falsely reported as delivered direct messages. Newton reports the original remote renderer consumer was retired and is integrating detail into the existing Settings execution/collaboration host without new navigation; that UI work is not part of this patch. Parent owns signed sender; exact signed wire extensions must be `service_grant_id` and `service_scope_digest`, matching the imported receipt and verified pin. Hume/Halley use the same exact reference, not `hasOutboundServiceGrant` any-boolean authority.


## Initial independent spec review and repairs

Plato initially found two mustfix items in this new slice (not in the already approved earlier packages): pairing-preview facts did not cross the async configure/bind window, and padded but parseable expiry could violate the strict storage receipt schema. Both were verified as failing tests before repair. The first expiry fixture used a whitespace ISO string already refused by Node; it was corrected to whitespace RFC datetime, then produced the intended business RED.

Pairing confirmation now dynamically obtains the active bridge handle, captures it under the original native/Hub/preview guard, and invokes the PRE-EXISTING bindRemoteNodeServiceIdentity and registerServiceRemoteNode with that guard. Sync endpoint/app/enable/contact-cache/original-fence byte facts remain bound from preview through bind's actual storage lock/writeJson commit. All source changes remain in service-approval.ts; app-wiring and remote-nodes are untouched. Return shape is unchanged. A real temporary remote-node record, actual bind implementation and real held service-store lock prove an endpoint edit while confirmation waits returns service_pairing_preview_changed without changing pin store bytes.

Expiry preview now requires a bounded trimmed nonempty parseable future string. Generated receipts run through the same complete validServiceReceipt schema BEFORE appending; this also prevents older approveServiceGrant callers from persisting schema-invalid grants. The fixed receipt contract and caller/target/scope signatures remain unchanged.

After repairs, the same NEW file full run passed **15 tests**. The final added actual-bind/held-lock fixture was then run alone with `-t 'review: real pairing'` -> **1 passed / 15 skipped**. Thus **16 distinct new tests passed** across the valid runs; no unchanged broad matrix or typecheck was run. The initial 13-case evidence is superseded by these repairs, not cumulative. Incremental patch rebuilt against the unchanged exact before and reverse-check requested again. The later observed independent re-review result is recorded in the final sections below; this paragraph describes the repair checkpoint.

Artifact freeze correction: original frozen 13-case package patch is restored as `docs/service-execution-owner.patch`. Review fixes are now a separate `docs/service-execution-owner-review-repair.patch`, with transparent reconstructed review-before provenance in `docs/service-execution-owner-review-repair-evidence.md`. Read frozen+repair in sequence to match current code; the frozen patch alone intentionally does not represent the final repaired state. No repository source rollback or git mutation occurred.

Final independent status: Plato approved the limited spec/quality of frozen+repair combination, with no remaining P1/P2 for this slice. Review confirmed manifest hashes and the four-file byte chain, expressly retaining reconstruction provenance limitations; see independent repair evidence. Production exports are ready for parent/Newton/Hume/Halley integration. The local fixture evidence remains 16 distinct new cases, no typecheck or old regression matrix.
