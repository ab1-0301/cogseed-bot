# BOT07/08 signed receipt schema quality fix

Exact before: `/tmp/cogseed-bot07-08-receipt-schema-before-pp2sswx2`. SHA-256 manifest: `/tmp/cogseed-bot07-08-receipt-schema-before-pp2sswx2/manifest.json`. This independent patch is based on the already reviewed mustfix124 state, not Git HEAD. Scope: one schema validator shared by strict read and receipt import; two real Ed25519-signed invalid new-grant fixtures. No outbox/ingress, app wiring, full matrix, typecheck, model, network or app operations. Prior mustfix124 and parent issue3 review passed; this follow-up does not change their claims.

RED/GREEN and read-only review will be recorded below.

RED: `npm run test:js -- test/main/features/p3394_bridge/service-mustfix124.test.ts -t 'quality:'` -> **2 expected failures / 7 skipped**. Both fixtures create a new grant with the real pinned receiver's Ed25519 signature and first assert verification succeeds, then demonstrate that import wrongly succeeds for id='' and capability='*'.

GREEN: the exact same narrow command -> **2 passed / 7 skipped**. Each verifies rejection, byte-for-byte preservation, continued valid original authorization and a successful idempotent original-receipt mutation. No old matrix/typecheck was rerun.

Fix: `validServiceReceipt` is the one full receipt/grant schema validator used both in strict persisted reads and import before it can append. It validates id, account/BOT ids, caller key fingerprint, capability, expiry and signature shape. Cryptographic signature/current pin/caller/expiry checks remain required. It preserves the earlier explicit-invalid/monotonic tombstone behavior; no grant is repaired or erased. The only other source extraction is sharing the same bounded-string helper with the reader.

Independent incremental patch: `docs/bot07-08-receipt-schema.patch`; base is the exact before above, containing the already-reviewed mustfix124 implementation. Apply/review this quality patch AFTER mustfix124, rather than interpreting either as a Git HEAD diff or attributing prior dirty work. Before hashes were rechecked. Only service-authorizations.ts and two added cases in service-mustfix124.test.ts changed; app wiring, outbox, ingress, adapter and Runtime were untouched by this follow-up. Parent reports typecheck green separately; this worker did not rerun it.

Plato independent read-only re-review passed this limited quality increment: original P2 can close, no new mustfix. Reviewer matched both before SHA-256 hashes and the patch/current bytes, confirmed the shared schema at strict read and pre-write import, preservation of cryptographic/relation/expiry/tombstone checks, and both real-signature/byte-preservation fixtures. Review turn `01a232f0-7b03-7273-b92a-bd7711db77f4` completed; no reviewer tests/typecheck were run. Native service executor remains a separate implementation task; the short source-bound continuation design is `docs/bot07-08-runtime-owner-scope-continuation-design.md`.
