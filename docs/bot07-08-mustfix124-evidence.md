# BOT07/08 review mustfix 1/2/4 — scoped patch evidence

Before directory (absolute, retained for independent review): `/tmp/cogseed-bot07-08-mustfix124-before-9awvb0zp`.
Manifest: `/tmp/cogseed-bot07-08-mustfix124-before-9awvb0zp/manifest.json` (SHA-256 for every pre-change file).
The incremental patch will be `docs/bot07-08-mustfix124.patch`, relative to this exact before, not Git HEAD. Binder/recovery hooks already present in the app-wiring before must remain unchanged.

Plan: first RED real on-disk malformed contact fences after delete/re-add, imported receipt resurrection (same/new pin), and host generation changes during actual service file-lock wait / storage commit. Then fix only service-authorizations, remote-nodes and configureP3394RemoteService host guard propagation. No second contact fence; no changes to original contact semantics, outbox, ingress, adapter, model/groupchat, user data, app launch, model calls, network or typecheck. Run only the new regression file and affected service authorization/remote entry tests.

P1: service paths must distinguish a missing original fence file/entry from an existing damaged ledger and validate every fence record/state/generation before interpreting it. P2: retained revoked imported grants are permanent local tombstones; same id cannot be rebound to another pin or replaced, and a fresh owner authorization needs a new id. P4: a trusted function argument from the original host scope is carried through every async boundary, lock and writeJson commit predicate; no serialized guard field or uid equality replaces that authority.

Execution evidence will be appended below.

## Result and precise API delta

- P1: service generation now parses `userContactDeletionFencesFile(uid)` directly and strictly validates the existing ledger's version, entries, peer ids, safe integer generations, fenced/state/cleanup consistency and optional pending-contact shape. Only ENOENT or a valid missing entry means generation 1. Existing bad bytes are retained; service permission fails closed. The original contacts/deletion-fence module is unchanged; no second fence is created.
- P2: existing outbound grant records are retained. A revoked record is a permanent local id tombstone, even after restoring the key/re-pinning or importing against another pin. An unrevoked identical receipt/pin is idempotent; a different binding/content with the same id is rejected. A genuinely new signed owner grant uses a new id. Signature validation keeps the earlier error-code precedence for tampered signatures.
- P4: `confirmServicePeer(uid,input,hostAssertCurrent?)`, `bindRemoteNodeServiceIdentity(uid,nodeId,input,hostAssertCurrent?)` and `registerServiceRemoteNode(uid,nodeId,pinId,registry,hostAssertCurrent?)` receive a separate trusted native function argument. The production configure entry supplies its ORIGINAL captured guard, checks it after dynamic imports, and passes it into mutate's before/after-lock/read/function checks and writeJson's commit predicate. It is never sourced from serialized input and never recaptured by uid equality.
- Phase2 `bindSessionCid` Promise forwarding, guarded adapter userId/assertCurrent and recoverRequest hook were compared byte-for-byte against this before and remain unchanged. Before manifest hashes were also rechecked.

RED: the new 7-test file produced five expected business assertion failures, one compatibility pass and one ESM spy fixture error. The fixture was changed to a transparent real-write hook; rerunning only the commit case then demonstrated the sixth expected business failure (pin was written despite stale host generation). No production code was added before those failures.

GREEN run: `npm run test:js -- test/main/features/p3394_bridge/service-mustfix124.test.ts test/main/features/p3394_bridge/service-authorization.test.ts test/main/features/p3394_bridge/remote-service-entry.test.ts` produced 14 passes and one old error-code assertion failure. Restoring signature-validation precedence required one narrow follow-up: `npm run test:js -- test/main/features/p3394_bridge/service-mustfix124.test.ts test/main/features/p3394_bridge/service-authorization.test.ts` -> **14 passed**. The unaffected remote entry's earlier **1 pass** remains valid. Total **15 distinct targeted tests passed**. No full regression, typecheck, application, listeners, model or remote network call. All test data lives in temporary roots.

The patch is relative to the absolute before directory above. It contains only the three owned production files and affected tests, not earlier dirty code. Parent's mustfix 3 remains exclusively parent-owned: this worker neither changed nor tested outbox/ingress, and does not claim that finding resolved. Public service sending/receiving execution and real two-account acceptance remain separately pending; no real account/pin/grant has been created.


## Independent review outcome and separate quality delta

Plato confirmed original mustfix 1/2/4 plus the separately owned parent issue3 specification fixes. Before manifest and the exact owned patch were independently matched; app wiring outside configure was byte-identical, including phase2/recovery hooks. Its limited quality review found the pre-existing signed-but-schema-invalid receipt input gap. That finding is fixed in the independent `docs/bot07-08-receipt-schema.patch` on top of this package (before `/tmp/cogseed-bot07-08-receipt-schema-before-pp2sswx2`), with two real-signature RED→GREEN cases and byte-preservation assertions. The original 1/2/4 matrix was not repeated. See separate receipt-schema evidence for the follow-up review status.

Plato's follow-up quality review subsequently passed the independent receipt-schema patch with no new mustfix; original quality P2 is closed within this local boundary package. Both exact before hashes and patch/current bytes were independently matched. Existing 1/2/4 plus parent3 spec pass remains limited to its reviewed scope. Signed hub consumption, exact service BOT/workspace executor and real A/B acceptance are still pending and are not covered by that pass.
