# T01 W41 two-RED source increment — READY STOP

Parent reports W41: 11 T01 cases, 9 GREEN and 2 true RED (continuation recreated removed chats root; original meta-only source omitted). Parent also reports W41B runner suite finished. Agent ran no tests, typechecks, automated checks, models or client.

## Scope / provenance

Changed: src/main/features/chats.ts and one negative contract in test/main/features/personal_bot_thread.test.ts. Thread module unchanged. Before raw dirty bytes include the already-present T03a default-marker/find-create delta; they were captured before this increment's first write in before/ and before.json. Delta patch is T01-W41-fix.patch; final SHA/changed flags are in after.json. No HEAD reconstruction, resets, Git mutation, UI, IPC, execution, or mutation-store recovery changes.

## Implemented (not verified)

- ConversationIndexStore.readRoot forwards its original sourceProof into _readConversationIndexRoot and no longer calls the creating index path on its source-read branch. Original root enumeration has a proof-only pure path, reused by compact enumeration and original metadata discovery; no directory creation on missing source roots.
- Strict source index reads reuse conversationJsonStrictOptional and conversationReferenceRowStrict (original normalization). Missing index is distinct from corrupt/unreadable/invalid shape/invalid row; only absence permits original metadata recovery. UI/non-proof index reads retain prior lenient behavior.
- Source candidate enumeration reuses original _readConversationMetas with proof-aware pure paths. Only cids absent from all compact indexes get recovery candidates; indexed rows and tombstones take precedence. No message-body scan, participant enrichment, writeback or second parser/store.
- Original ConversationIndexStore target lookup recovers only in sourceProof mode and only when the original compact cross-root authority has no indexed cid. It uses the original metadata path, strict reader and normalization. Recovery is request-local. An indexed tombstone is never replaced by its stale metadata in this source branch. Mutation-store target behavior remains unchanged.
- Each recovered source still passes the existing fresh source/account/space read admission and final proofs. Existing legacy-unscoped/default-marker semantics are untouched.

## Contract / remaining verification

One added original-store test distinguishes corrupt JSON and invalid-shaped indexes from a genuinely missing index. Corrupt cases must reject with no disk writes/body; missing index must read intact original metadata/body without index recreation. Total test cases now 12. This added contract has not been run or observed RED by this agent.

The 11 parent-observed W41 cases and the new contract await parent verification. Indexed tombstone/cross-root recovery precedence was reviewed in code, not empirically verified here. Other owners' exact existing IPC/marker/runner checks remain their responsibility; no broad regressions are queued. T11 full-file synchronous proof hashing, allocation, discovery/rescan cost and Windows behavior remain unverified and are not marked fixed.

All source/test writes are frozen and chats.ts is released for the parent/source owners.
