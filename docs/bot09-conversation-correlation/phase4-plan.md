# P1 task identity collision admission

- [x] RED real execute + S1/T waiting + new S2/message using T + original S1 late receipt, against current and freshly opened executor identity state. Assert no original task/cursor/context/ledger mutation, and original sink/auto-reply remains live.
- [x] Add read-only durable inbound identity guard before executor lifecycle mutations; reject in-memory/in-flight collisions before touching original forwards/context. Keep the adapter deliver guard using the same comparison.
- [x] GREEN only new collision pipeline cases and affected no-network pipeline/resume/approval contract selectors. No 140-case repeat. Preserve parent Actor union edit exactly.
- [x] Correct prior HTTP/listening claims; snapshot this package independently and request Aquinas review before service continuation.
