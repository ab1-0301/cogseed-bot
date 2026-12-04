# T01 W39 two-MUSTFIX increment — READY STOP

Parent W39 evidence: original four T01 cases GREEN, two Halley original-store cases RED (excluded ordinary roster bytes changed; latest same-id tombstone resurrected an old body). Original storage compatibility two cases GREEN. This agent ran no tests/checks/typechecks/model/client.

Only source files changed: src/main/features/chats.ts and src/main/features/personal_bot_thread.ts. No test/storage.ts/IPC/execution/marker edits in this delta. Before raw dirty bytes and their SHA are captured in before/ and before.json before the first W39 fix write. Delta patch: T01-W39-mustfix.patch; after hashes: after.json. Earlier snapshots in ../source-increment remain unchanged except for an appended handoff link.

Fix 1: listPersonalBotConversationSources uses the original compact _readIndexConversations + original normalization/merge with an operation-local proof, bypassing cache/in-flight UI enrichment. The proof path reads original indexes without ensureUserDir/mkdir and records project directory/index inputs. It never reads participants or history and retains a final account/directory/index assert. Existing UI list behavior is unchanged. Thread still obtains a fresh authoritative source snapshot and read-space admission for each included source.

Fix 2: original getMessagesPage has opt-in includeDeleted (default remains false); original byte offsets stay aligned. Only the T01 message snapshot adapter requests deleted rows. Thread scans newest physical records first, records native IDs before the tombstone check, then omits deleted rows. Thus a latest tombstone suppresses older same-id bodies, including across original 100-record batches and display pages. Distinct cids and id-less legacy physical rows remain separate.

All source/test writes stopped; chats.ts is released for T03a marker owner. No tests added or executed. Legacy-unscoped origin remains unchanged. Parent should verify the existing six T01 contracts and previously valid compatibility scope; further append/tamper/late-await/account contracts remain deferred and require a separate observed RED window.
