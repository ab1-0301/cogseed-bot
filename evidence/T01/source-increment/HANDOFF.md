# T01 production increment — READY STOP

Only this increment is represented by T01.patch (diffed against captured dirty bytes, not HEAD). Original unrelated dirty batches are retained. Before bytes and SHA manifest: before/ and before.json. After SHA manifest: after.json.

## Implemented, not verified by this agent

- New readPersonalBotThreadPage(userId, {assistantId,filter,cursor?,limit?}) returns {items,nextCursor}; limit 1..100, default 50.
- Original explicitly bound conversations only; fresh original source snapshots and exact project/space admission before returned bodies. Shared validatePersonalBotSpace(...,proof,'read') preserves disabled readable membership. Old null scope is marked legacy-unscoped, never execution/default authority.
- Stable account/source composite keys and descending original timestamp/cid/source identity order. Legacy id/timestamp absence stays absent; original parser reports true JSONL byte offsets.
- Signed process-local cursor binds user/assistant/filter and original per-source fixed-prefix lengths/hashes. Between-page appends remain outside old frontiers; first-page refresh sees them. Changed/truncated existing prefixes reject. Deleted/reassigned/unreadable original conversations are excluded on reread.
- Original-store paging opt-in offsets retains old return shapes when not requested. New narrow original message snapshot adapter has async prefix checks and retained final synchronous bytes/stat/realpath proof; it detects within-request rewrite/ABA rather than resetting a proof.
- Per-source newest physical native-ID record wins across batches and pages, metadata-only seen IDs; no cross-cid deduplication. At most limit+1 aggregate body candidates, original read batches of 100. No history body store/cache, model projection, tasks, execution, IPC or UI changes.
- Missing original body with readable metadata yields unavailable origin only, no summary/body/result reconstruction.

## Tests and evidence status

Parent reports WINDOW38 observed the original three temp-store integration tests RED on the missing feature. Agent ran no tests, typechecks, automated checks, model or client. Initial three contracts preserved; one minimal original-store disabled-history read contract added (unrun). Four tests now in test/main/features/personal_bot_thread.test.ts.

## Deferred until parent first GREEN / next scoped verification

Real insert-between-pages, deletion/revocation, signed cursor tamper/cross-account/filter/assistant, in-flight account A-B-A, controlled late-final-await source rewrite/ABA, duplicate-native-ID updated body, and missing legacy conversation kind. Code review confirmed original chats normalizer defaults absent/empty kind to normal; no new interpretation added.

T11 performance is unverified: each display page rescans original prefixes in batches, native-ID metadata grows with one source, and original ReadInputProof.file synchronously hashes full file bytes (temporary proof allocation). Process restart invalidates process-local cursor signatures explicitly; fresh first page reconstructs from authoritative sources. Windows and client integration unverified. No total counts/title DTOs are emitted. Scope/execution T02/T03 and task/run projections remain with parent.

All touched source/test files are frozen for parent verification; no agent-side verification is queued.

## W39 follow-up

Two parent-observed RED failures addressed by a separately captured delta in ../w39-mustfix/. See its HANDOFF.md, before.json, after.json and T01-W39-mustfix.patch. No agent-side verification performed.
