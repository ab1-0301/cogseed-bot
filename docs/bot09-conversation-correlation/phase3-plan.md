# BOT09 phase3 independent spec must-fixes

- [x] RED actual executor + existing recovery-controller pipeline: a waiting/unknown stream ends, a matching late ledger cursor arrives, the sweep forwards it once without redeliver. No new scheduler and no resume loops without new cursor evidence; bound retries for a failing sink.
- [x] RED real waiting_input/form/unknown status receipts remain parked; a later exact terminal completes. Preserve the identity matcher. Native recovery must respect the same waiting semantics.
- [x] RED missing handle/bind and non-durable void bindings cannot send. Conversation mode requires durable binding. A non-conversation route may rely only on an actual input hostBinding whose original cid is proved by the existing durable outbox before wire; never manufacture turn/execution identity.
- [x] GREEN only the assessed pipeline/status/origin-proof tests, followed by the affected existing targeted contracts if source changes justify them.
- [x] Save phase3-after/owned diff/evidence independently. Root producer source_msg_id remains rootworker-owned; app-wiring/outbox are not edited. Existing phase1/2 hashes stay intact, and phase1-owned.diff now uses the exact phase2-before after images.
