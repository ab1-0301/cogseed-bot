# BOT07–08 local implementation evidence / parent handoff

Status: **local contract implemented; BOT07 and BOT08 are not fully complete**. No actual A/B account pairing, real endpoint verification, model call, app launch, socket listener, commit or push was performed. Existing dirty batches were preserved. The extension is opt-in and uses the existing listener; no new HTTP service/port/dependency.

## Implemented and wired

- Normal Hub login is the local account identity source. Contacts and deletion generations are reused, not reinterpreted as grants.
- `contacts/service-authorizations.ts`: user-local `p3394-service-authorizations.json`, storage/fileEditLock serialization, encrypted BOT private keys through local-secret-store, explicit account/BOT/public-key/endpoint pins, exact expiring incoming grants, revocation and receiver-signed outgoing grant receipts. Receipt import cannot create receiving authorization. Key rotation/deletion/re-add cannot revive prior grants.
- Missing files are distinct from existing `{}`, null, malformed JSON, unknown schema, invalid nested pin/key/grant shapes or duplicate ids. Mutations reject corrupt state and preserve bytes; permission checks fail closed.
- `a2a/service-approval.ts`: optional explicit reception-owner approval seam. Requires the same active inbound contact/message/receiving assistant; ordinary reception acceptance/default workspace/contact acceptance never calls it or grants services.
- `service-identity.ts`: Ed25519 proofs bind all envelope bytes, caller/target account and BOT, application, endpoint audience, nonce and timestamp. Canonical object sorting uses fixed lexical comparison, independent of host locale. Challenge response establishes possession of the independently pinned target BOT key. A signed claim alone does not prove ownership of a real account: the account/key association must be independently confirmed by the owner.
- `http-channel.ts` + `channel-adapter.ts`: optional signed challenge and proof headers; trusted listener context is separate from envelope metadata. Failed BOT negotiation clears stale identity. Invalid proofs never fall back to the legacy bearer lane.
- `app-wiring.ts`: installs identity hooks before existing subscriber dispatch, rechecks current pin, prevents unsigned legacy traffic from impersonating pinned peers, and prevents remote service hello/projection/forward/general Commander dispatch. Existing loopback gateways and pre-extension app Bearer endpoints remain compatible, labeled `local-bearer` / `legacy-bearer`; neither label proves account/BOT identity.
- `delegation-ingress.ts` is called from the production subscriber. It consults existing cloud mapping plus retained outbox delegation ownership. Known peer/task with missing/wrong session/reply_to/recipient, missing/corrupt mapping, damaged outbox or a changed binding rejects for reconciliation, never falls into a new conversation. Exact candidates go through `bridge.send` before `consumePersonalBotDelegationEnvelope`, guarded before/after awaits by bridgeAccount. No candidate means the normal executor still owns its first kernel admission.
- `remote-nodes.ts`: explicit pairing/register/probe seams extend the existing remote-node object. Bare connection add/probe does not create a pin/grant. Registry stores only `service_pin_id` routing references, never proof authority.

## Public APIs for parent integration

All owner/caller/root identity must come from native host state, not model arguments or a renderer-supplied uid.

1. `provisionServiceBot(uid, localBotId)` -> `{accountId,botId,publicKey}`; only an existing local BOT can be provisioned. Expose a public fingerprint/card, never a private key.
2. Original remote-node UI retains `{endpoint,token,expected_identity}`. The explicit service extension adds `{peerAccountId,peerBotId,applicationId,publicKey,confirmation:'owner-confirmed'}`. Call `configureP3394RemoteService(uid, remoteNodeId, fields)` in app-wiring to bind/register with the active bridge's owner guard. No new IPC is installed in this worker; parent can extend its original owner flow. `applicationId` is the application manifest id (usually `cogseed`), while `peerBotId` names a specific BOT. HTTPS is required outside loopback.
3. Receiver owner calls `approveServiceGrant(uid,{pinId,targetBotId,capability,expiresAt,confirmation:'owner-confirmed'})` or the stricter reception seam `approveReceptionService(uid,{conversationId,expectedMessageId,...same fields})`. Show both accounts/BOTs, capability, expiry and public-key fingerprints before passing confirmation. Defaults never mean approval.
4. Caller imports the receiver's receipt with `importServiceGrantReceipt(uid,pinId,receipt)` after independently pinning that receiver. Import verifies receiver signature and caller key fingerprint. Remote revocation is authoritative on the receiving side; a disconnected caller cannot know it immediately from an old receipt.
5. `createServiceSendAdmission(uid, resolveHostExecution)` takes an async **host callback** returning `{callerBotId,callerPublicAgentId,rootTaskId,isCurrent():boolean}`. Use `.list(capability)` for caller-filtered service discovery. Use `.admit({pinId,capability,envelope,bearerToken})` with the token from the host-owned, still-enabled remote node. It returns `{callerBotId,callerPublicAgentId,targetPublicAgentId,rootTaskId,pin,authorize:async()=>void,dial}`. The exact wire must have `sender.agent_id=publicServiceAgentId({accountId:currentAccount,botId:callerBotId,applicationId:"cogseed"})`, one recipient `publicServiceAgentId(pin)`, and `extensions.service_capability=capability`. The signed proof is carried outside the envelope in `X-P3394-Bot-Proof`.
6. **Do not add a second sender.** Parent must make its existing outbound-hub send choke point consume the returned signed `dial` config, await `authorize()` after dial and before send/durable mutations, and retain its own delegation/account generation fence. `authorize()` is async; passing it to a synchronous fire-and-forget callback is incorrect. `dial.signServiceEnvelope` rechecks live host identity/grants immediately before signing. A caller changing wire/caller/root/pin/contact after admission is rejected.
7. Parent must retrieve the current connection/token and ensure connection update/removal/disable also invalidates routing. This worker's admission helper does not own the remote-node UI lifecycle. Generic hub discovery/resolve excludes service-pinned rows until that integration exists; admin registry/pairing remains available. This exclusion does not disable old unpinned app endpoints or local gateways.
8. Inbound opt-in proofs target the listener's configured audience. With TLS termination in front of the existing app listener, set `COGSEED_P3394_SERVICE_ENDPOINT` to the independently confirmed HTTPS origin. This is an explicit configuration value, not trusted from an envelope/header. No TLS proxy was created or tested here.

## Deliberate stops / remaining work

- **Original service send entry is not complete:** parent still needs to attach the signed dial config and async service authorization to its existing outbound-hub path. Old hub/outbox were not edited by this worker. Existing generic replay cannot send a pinned service peer through the unmodified channel builder.
- **Exact incoming service execution is not implemented:** the existing ConversationRuntime targets Commander, not the grant's exact BOT and capability. Valid signed requests without an original delegation reply are rejected with `p3394_service_executor_unavailable` after exact grant checking. Parent must provide `targetBotId -> actual assistant` and `grant -> owner-confirmed workspace/tool ceiling` mappings plus a durable execution/result contract. No default workspace or unrestricted Commander dispatch may fill that gap. The current service grant is not a workspace grant.
- **Global wire namespace follow-up implemented locally:** `publicServiceAgentId({accountId,botId,applicationId})` derives a stable `svc-<sha256>` from the versioned triple. Proof/grant BOT fields stay real local BOT ids; wire sender/recipient and registry keys use public ids. Accounts with the same local BOT/display name now coexist. The same public identity cannot be taken over by a different pin, and disabled peers remain disabled. Legacy Bearer senders cannot claim this reserved namespace. No uid/session rewriting, real pin migration or user-data change was performed. See the incremental public-wire-id patch and evidence below.
- **Real account ownership is pending:** no automatic Hub account/BOT certification endpoint exists here. An owner-confirmed public-key pin is the configured trust root; a self-signed peer claim, contact display name or app manifest cannot replace independent account/key confirmation.
- **Legacy authority remains legacy:** preserving the original shared app Bearer means its holders retain pre-extension privileges. This extension provides verifiable identity for the opt-in service lane; it does not retroactively restrict the entire old protocol or make the old shared token a least-privilege service credential. Do not distribute that token while claiming it confers only one service grant. A restricted transport credential/enrollment design remains necessary for that product claim.
- Replay nonces are bounded per listener process; durable delegation idempotency remains in the original task records. Restart-proof general service execution is not claimed.
- Capability/workspace approval UX and receipt exchange are parent-owned. No Renderer, a2a/outbound.ts or relay-client.ts changes; no invented Hub replyTo support. Personal delegation consumer, model/core-agent, group_chat, host router and outbound hub/outbox were not edited here.

## Verification evidence

All runs used workdir `/Users/sudai/cogseed-bot` and repository scripts, with a necessity/cost assessment before execution.

- Initial authorization test: 3 expected failures (implementation absent).
- HTTP contract baseline: missing proof was accepted and failed negotiation retained identity; both were demonstrated as failing tests before the transport change.
- Final new package: `npm run test:js -- test/main/features/p3394_bridge/service-authorization.test.ts test/main/features/p3394_bridge/service-identity.test.ts test/main/features/p3394_bridge/service-http-contract.test.ts test/main/features/p3394_bridge/service-http-listener.test.ts test/main/features/p3394_bridge/delegation-ingress.test.ts test/main/features/p3394_bridge/remote-service-entry.test.ts` -> **18 passed / 6 files**.
- Affected existing local contracts: `registry.test.ts` + `channel-sdk.test.ts` -> **16 passed**. `npm run test:js -- test/main/features/p3394_bridge/remote-nodes.test.ts -t 'p3394 remote nodes store'` -> **2 passed, 4 socket tests deliberately skipped**. **36 distinct selected tests passed** across these runs.
- Two scoped integration checkpoints using `npm run typecheck` (the second after adding the owner-flow wrapper/outbox ingress typing) both reported only `src/main/features/group_chat/form-continuation.ts(27,7) TS2367`, an existing dirty file outside this write domain. It was not edited. Do not report the whole workspace typecheck as green.
- No full regression, real HTTP listener, app acceptance or true cross-user call was run. Those remain separate acceptance facts.


## Stable public wire-id follow-up (next small package)

The parent reports zero cached contacts and remote nodes in both the active variant and default data, and no service authorization file. This is supplied read-only evidence, not a reason to synthesize accounts/pins/grants. Real cross-user acceptance still has no target. This follow-up changes only four service source files, affected tests and docs; no hub/outbox, adapter, model/groupchat, account or user-data mutations.

Public identity protocol: `svc-` + SHA-256 UTF-8 of `p3394-service-agent-v1\n` followed by JSON `[accountId,botId,applicationId]`. All three inputs are validated without trimming/case folding. uid, session, endpoint, key and display name are excluded. The public id is a deterministic address, not authentication; only verified pins/host execution establish the triple.

Parent host usage:

```ts
const callerPublicAgentId = publicServiceAgentId({
  accountId: hostAccount.accountId, botId: hostTask.callerBotId, applicationId: 'cogseed',
});
const admission = createServiceSendAdmission(uid, async () => ({
  callerBotId: hostTask.callerBotId, callerPublicAgentId,
  rootTaskId: hostTask.rootTaskId, isCurrent: hostExecutionIsCurrent,
}));
// Host builds sender=callerPublicAgentId, recipient=publicServiceAgentId(verifiedPin).
// No caller/account/public-id argument from a model is an authority source.
const admitted = await admission.admit({ pinId, capability, envelope, bearerToken });
// Existing parent sender must await admitted.authorize() and consume admitted.dial.
```

`bindRemoteNodeServiceIdentity` and `configureP3394RemoteService` now also return `publicAgentId`. `registerServiceRemoteNode` registers that id with its separate display name; `testServiceRemoteNodeById` reports the verified public id. The HTTP verifier still returns a service principal with `target.botId` as the actual local receiving BOT. The production subscriber derives its kernel recipient id from that verified target; it never resolves a model's public id back into local BOT authority. Exact BOT/workspace execution remains unavailable, and signed dial consumption in the parent hub remains pending. Both ends must support this opt-in public-id protocol; there is no bare-BOT compatibility fallback in the service lane. Legacy unpinned gateways/app Bearer endpoints retain their existing lane outside the reserved `svc-<64hex>` namespace.

RED: the new public-wire-id file produced 2 expected failures because publicServiceAgentId was absent. GREEN: `npm run test:js -- test/main/features/p3394_bridge/service-public-wire-id.test.ts test/main/features/p3394_bridge/service-identity.test.ts test/main/features/p3394_bridge/service-authorization.test.ts test/main/features/p3394_bridge/remote-service-entry.test.ts test/main/features/p3394_bridge/delegation-ingress.test.ts` -> **17 passed / 5 files**, offline. Covers fixed derivation, same local BOT across accounts/apps, ignored display/uid/endpoint fields, signed tampered wire rejection, host public-id checks, registry coexistence/disabled preservation, real target BOT preservation and public-id receipt correlation. No full run or repeated typecheck. Review the exact turn-local code/test delta in `docs/bot07-08-public-wire-id.patch`; it excludes earlier dirty work.


## Independent-review corrections: mustfix 1/2/4

Original fence normalization, imported-receipt replacement and host-guard propagation gaps were reproduced and corrected in the next small patch. Exact before: `/tmp/cogseed-bot07-08-mustfix124-before-9awvb0zp`; SHA-256 manifest: `/tmp/cogseed-bot07-08-mustfix124-before-9awvb0zp/manifest.json`. See `docs/bot07-08-mustfix124-evidence.md` and `docs/bot07-08-mustfix124.patch` for the precise delta, RED/GREEN and API changes. 15 distinct targeted tests passed; no full/typecheck run. Binder/recovery hooks remain unchanged. Mustfix 3 is exclusively parent-owned and is not marked resolved here.

The earlier stable public-wire-id patch before directory (previously omitted from this record): `/var/folders/w_/kn7752195mv2hs8l04dybdmc0000gn/T/bot07-08-wire-id-before-y5qhalek`. It is separate from the new mustfix before above.

Receipt-schema quality follow-up is now also independently approved by Plato with no new mustfix. Exact separate before `/tmp/cogseed-bot07-08-receipt-schema-before-pp2sswx2`; incremental patch `docs/bot07-08-receipt-schema.patch`; evidence `docs/bot07-08-receipt-schema-evidence.md`. Two new real-signed invalid fixtures failed before the fix and passed after; no prior matrix or typecheck was repeated. The next implementation design remains `docs/bot07-08-runtime-owner-scope-continuation-design.md`, not an implemented or pre-authorized native service executor.
