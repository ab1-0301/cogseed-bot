# Stable public service wire identity — scoped follow-up

Goal: prevent accounts with the same local BOT id from colliding, without enrolling real accounts/pins/grants or changing any session id. Work inline in the existing dirty checkout, no commit/push/app/model/network/typecheck.

Source: service-identity currently compares wire participants to local botId; service-admission accepts that same bare id; remote-nodes registers that id; app-wiring also treats it as the registry key. All four must use one public derivation while proofs/grants retain real BOT ids.

1. RED: fixed deterministic identity vectors, two accounts with reviewer, tampered account/app/BOT/recipient and local bare-id rejection; registration of both names without overwrite.
2. GREEN: export publicServiceAgentId({accountId,botId,applicationId}), SHA-256 of a versioned/domain-separated JSON tuple, svc- prefix. No uid/path/session/display/endpoint/key in the derivation.
3. Require host callback callerPublicAgentId and rederive it from current normal account + actual host caller BOT. Require exact public wire participants; preserve true BOT identity in signed proofs. Receiver maps only from verified proof.target to a local BOT; do not dispatch or infer workspace.
4. Register pinned public ids, separate display names, preserve disable/conflict checks. Reject legacy claims in the reserved public namespace. For owned signed receipts, register the verified local recipient public id for existing kernel admission.
5. Run only changed identity/admission/remote entry/ingress test files, offline temp data. Preserve parent hub/outbox/adapter/model/groupchat files.
6. Save exact incremental source/test patch relative to this turn's snapshot and evidence/API handoff. Signed dial consumption, receiver BOT/workspace executor and real A/B acceptance stay pending.
