# In progress — receipt scope extension required

Actual source edits: personal_bot_collaboration.ts, group_chat/{index,bus,run_store,visibility}.ts. Separate new tests bot-root.test.ts, bot-root-sdk.test.ts and fixtures/bot-root.cjs. Existing dirty baseline saved before any edits; incremental.patch excludes prior batches.

RED contracts: 4 expected failures, 5.53s. Current contracts: 4 passed, 5.59s. SDK deterministic integration: 2 failed, 2.99s; no provider requests occurred. Real bus starts actor=owner, kind=agent, routes user to owner, then completion-policy constructor rejects the non-Commander actor before the SDK request.

Source blocker: execution-receipts.ts::validPolicyContext/persistentParent/assertPolicyParent and continuation completion proof enforce Commander actor/session; form-continuation.ts enforces Commander parent. RunPolicyParentContext also types actorId as literal commander, so current draft awaits this necessary type change. These files were not in the explicit unique write scope and remain untouched. Do not treat current draft as deliverable/fully compiling.

Proposed narrow extension: keep strict legacy Commander checks for snapshots without personal_bot_root; marked roots require exact owner actor id + gmember session + original observed parent task with matching agentId + live host binding and original immutable Run. Child execution source must equal that same parent, never an arbitrary string. Form/continuation proofs retain their original task/execution/step/attempt/source/account fences.

No full suite, app, real model, commit, push, branch/worktree change, remote mutation or dependency installation. Remote root P3394 capabilities remain Commander-only and are not claimed by this local dispatch implementation. Independent parent spec/quality review remains pending.
