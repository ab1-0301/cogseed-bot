# T01 W45 strict source authority increment — READY STOP

Parent reports WINDOW45 selected seven original-store counterexamples all true RED, including the two indexed-legacy scope variants and continuation behind a stronger cross-root tombstone. Parent observed no source changes during that window. Agent ran no tests/typechecks/models/client or automated checks.

Only src/main/features/chats.ts changed. Current dirty bytes were captured before this increment's first write (before/ and before.json), preserving marker/find-create and other-owner batches. after.json and T01-W45-source-proof.patch describe this delta only. Test/thread/storage/IPC/execution files were not edited.

Implemented, not verified:
- ConversationIndexStore sourceProof legacy-meta merge now uses original strict optional JSON reader plus conversationReferenceRowStrict before original record merge. Missing metadata remains missing; malformed JSON/type/scope/identity or unreadable metadata throws instead of falling through normalization. Mutation instances keep the original JSON.parse/normalization/catch tolerance.
- SourceProof findTarget now resolves original compact candidates across every original project/global root before consulting a hint, using the original normalized merge/rank and deterministic root order. Stronger tombstone/owner/move records supersede a stale live hinted row. No participant/message scan supplies authority.
- Each involved root index and project input is registered with the same retained sourceProof, which getConversationSourceSnapshot and the aggregate reassert at their existing final boundaries. Pure root enumeration also records absent project.json files in existing empty project directories, so making one authoritative during an await invalidates the retained proof.
- Only truly unindexed cids may use original metadata recovery; explicit recovery hints preserve original paths, while hintless recovery uses original normalization/rank. No recovery writes, mkdir, UI enrichment or mutation-store lookup changes.
- Existing byte offsets, signed fixed frontiers, source-local native identity dedupe, account epoch, default/legacy scope semantics and message-file final synchronous guards are unchanged.

All source/test writes are frozen; chats.ts released. Parent should rerun only its justified selected/compatibility scope and perform the requested original spec review. New first GREEN is not claimed. T11 full-file synchronous read-proof hashing/allocation, repeated compact-root/history IO, and Windows remain unresolved/unverified.
