# BOT09 production recovery and account fence continuation

- [x] RED/GREEN: executor.resumeForward awaits runtime.resume before activate/stream; recovery failure does not read stream; input_required stays waiting.
- [x] Add read-only recoverP3394ConversationRequest(uid, association): strict native req-groupchat-turn claim, owner/conversation/actor/source/turn checks, strict original JSONL source and root terminal receipt. Missing/read-invalid/ambiguous evidence => unknown. No redispatch.
- [x] Gateway await bindSessionCid; persistence failure is config/pre_send and cannot self-heal or send.
- [x] Host-only assertCurrent(uid) in adapter and default store; recheck after lock waits and in writeJson commit callback. Same-uid new generation revokes old awaits.
- [x] Only targeted repository runner tests for these contracts and previously changed adapter/store; no full suite, app, model, port, dependencies or remote operations.

Owned phase2 files: executor.ts, p3394-gateway-turn.ts, new conversation-native-recovery.ts, existing conversation adapter/store and own tests/docs. app-wiring, root fields, nativehost adapter and coreSDK tools are owned elsewhere and remain untouched. Exact starting bytes including pre-existing dirty executor edits are in phase2-before/manifest.json and snapshots.
