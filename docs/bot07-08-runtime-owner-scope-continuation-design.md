# BOT07/08: minimum continuation from explicit owner approval to native Runtime

Status: source-grounded design, not implementation or owner approval. Mustfix 1/2/4 is in independent read-only review first. Parent owns hub/outbox integration. No real users, contacts, pins or grants are created by this design; supplied read-only facts are zero contacts/remote nodes and no service authorization file.

## Existing seams and actual gaps

| Concern | Existing source | Continuation |
| --- | --- | --- |
| Owner connection entry | remote-node handlers/UI; `remote-nodes.ts` and `configureP3394RemoteService` | Extend the existing node detail/edit flow with explicit service pairing and approval; do not introduce another management page or treat add/test as permission. |
| Workspace approval | `a2a/reception-service.ts::previewReceptionWorkspace`, `confirmReception`, `validateReceptionWorkspaceGrant` | Reuse the owner preview/expected-snapshot/explicit-selection discipline and canonical path validator. The existing preview requires a real inbound reception conversation: do not pass a fabricated marker/CID to bypass that precondition. Extract only the common read-only workspace resolver for a service-owner preview. |
| Selected receiving assistant | `getReceptionSetupReadOnly`, exact `getAgentForUser`/enabled checks; `resolveCogSeedAgentExecutionContext` | Owner explicitly selects one existing in-process/native BOT. Require exact identity and supported runtime; do not fall back to Commander or CLI. No assistant is auto-created. |
| Reception execution | `a2a/reception-run.ts` reserves durable identity, creates waiter, then `group_chat/bus.enqueue` with `forceTo`, `externalInbound`, source/message/turn ids | Reuse this native dispatch lane with a service-specific durable admission/ceiling. The ordinary P3394 ConversationRuntime remains the ordinary app-peer lane. Do not call generic Run Center IPC: it may choose/provision a default root. |
| Runtime policy | `runtime-controller.ts` derives toolPolicy via `resolveRuntimeToolPolicyForRun`; `runtime-tool-policy.ts` and `a2a/reception-scope.ts` intersect reception restrictions | Persist the service binding and rederive/intersect it in the main process at launch, tool use, resume and retry. A working directory or prompt alone does not establish capability scope. |

## Smallest usable capability

Start with one main-owned versioned contract, `workspace.summary.read.v1`: return a text summary of owner-selected existing workspace content. Its ceiling is fileRead=explicit_roots within the confirmed canonical root; fileWrite/shell/skillRun/network/connectors=none. It exposes no delegation, contact/account operations, private memory/Recall/KB/global search or personal task-tracking authority. Text parameters cannot name another BOT, root, tool policy or permission mode.

The contract registry is a main-owned allowlist, not arbitrary capability strings supplied by the model. Owner permission is intersected with the target BOT's actual available capability and the Runtime base restrictions, never used to broaden the base. A later write/run capability must be a separately reviewed owner choice with the existing per-action approval path; it is outside this first functioning service. This first read-only contract still produces a real completed service response and removes the permanent executor-unavailable state for that supported capability.

## Original owner UI flow, minimum fields

1. Existing remote-node add/test remains connection-only. In the same node detail, an owner explicitly chooses service pairing: peer account, actual peer BOT, application, public key/fingerprint. Main rechecks the cached contact and strict deletion fence. Public wire ids are derived by main; display names never become authority.
2. The owner selects one existing local target BOT, the fixed capability, expiry, and an existing workspace (or an explicitly selected project/space root). Main performs a read-only canonical preview and returns an opaque snapshot of current pin/contact generation, target availability, capability version and workspace selection. No default workspace, mkdir or implicit service enable.
3. Display an explicit confirmation of caller account/BOT, receiving BOT, capability, workspace and expiry. Commit requires that exact preview snapshot and the original captured native account-generation guard through file locks/writeJson. The service approval is distinct from contact acceptance, endpoint connectivity and ordinary A2A reception confirmation.
4. Where a real active A2A reception already exists, `approveReceptionService` may extend the original owner confirmation using its exact pending message/selected assistant/workspace. With no such reception, the remote-node owner panel uses its own explicit preview; it must not manufacture a Hub question or add unsupported replyTo fields to old relay DTOs.

The main feature API proposed for that owner flow is:

- `previewServiceExecutionGrant(uid,{pinId,targetBotId,capability,workspaceSelection,expiresAt},hostGuard)` -> read-only preview plus snapshot.
- `confirmServiceExecutionGrant(uid,{...same selection,expectedPreviewSnapshot,confirmation:'owner-confirmed'},hostGuard)` -> a new signed grant receipt and a local execution binding.

These are future APIs, not currently registered IPC or model tools. Any renderer uid/account/public-id/policy fields are ignored as authority; the host supplies the real owner and captured lifecycle guard.

## Persisted authority and privacy

Extend the existing locked user-local service grant record, without another authorization store. Keep the receipt/public contract separate from a receiver-local execution binding:

- existing exact issuer/caller account/BOT, pin id, receipt/grant id, expiry and monotonic revocation;
- local confirmation id/snapshot and target BOT id;
- local canonical workspace root, capability contract version, fixed tool ceiling and scope revision/digest;
- later, the dedicated receiving conversation association for this grant.

The signed receipt may carry an opaque scope/contract digest; it must not export the receiver's real OS path. Changing target/capability/root/policy/key/contact generation never mutates an old grant into broader permission: require a new explicit confirmation and grant id; retain old tombstones. Legacy service grants with no local execution binding remain non-executable until explicitly reapproved. No migration invents authority.

## Verified admission to existing Runtime

1. HTTP Bearer + signature verification yields the independently pinned caller identity and verified target identity. Derive public sender/recipient ids from those identities, preserving real `target.botId` for the native lookup. Resolve an active exact grant and its local execution binding; do not use model/wire-supplied root, assistant, account or tool policy.
2. Revalidate native host generation, strict contact generation, pin key, unrevoked grant, expiry, exact target availability and canonical root. Reject missing/mismatched execution binding with a concrete owner-action state. Once the owner has completed the above flow, the supported summary capability proceeds rather than returning executor-unavailable.
3. Reserve a durable service-call association under the current user's local bridge state, keyed by caller public id + original message/idempotency key. Bind original wire task/session/message/recipient to grant/scope digest, host-created native source message, dispatch turn and Runtime request/task. Reuse the established association-store/strict native recovery approach; do not create a new scheduler or blindly replay an uncertain dispatch.
4. Use a dedicated receiving conversation per grant/caller-BOT association, created only for an authorized call. Its host-owned inbound reception marker records the true contact account, selected target BOT and confirmed workspace, allowing existing guest history/approval behavior to be reused. It must not share the target BOT's private ordinary conversation/model session. A per-grant association keeps two BOTs of the same contact isolated even if existing reception actor conventions remain account-based; BOT-level authority stays in the exact service-call/grant binding.
5. Enter the existing group-chat bus with the exact selected native BOT (`forceTo:[targetBotId]`), `externalInbound:true`, original host-generated source/turn ids and a host-only frozen service admission. No Commander fallback, no alternative enqueue path. Validate that the target's execution identity/workflow is loaded; normal user/request text must not choose it.
6. At the main Runtime boundary, restore the service reference from the persisted task/call association and intersect its capability ceiling with the existing guest reception/base policy. `runtime-controller` currently recomputes policy, so passing a transient policy only to the caller would be lost. The host router/tool catalog must recognize this service-origin task and exclude private/global/delegation tools; the file sandbox must receive only the granted root. Do not allow a renderer/model policy field, ordinary permission_mode=full, added attachment or inherited private context to enlarge it. The first contract permits no child delegation; future descendants must inherit the same ceiling or fail closed.
7. Recheck the same binding before launch and every privileged host action, including an action resumed from waiting/approval. Revocation, contact/key change, deleted/replaced root, account-generation change or missing proof parks/refuses the original task and never retries under ordinary-user authority.
8. Publish a response only from the exact original native task/source/turn/actor's durable terminal evidence; waiting/unknown is not completion. Keep partial/uncertain ownership parked, as in the ordinary adapter's recovery fixes. Return only the granted contract's text output through the existing parent's signed response sender, with original task/session/reply_to and the public identities. UI/readers observe the existing task/events; model prose cannot create success or a new call.

Implementation can use a service-specific adapter/dispatcher selected by the authenticated service lane in app-wiring, feeding the existing kernel admission and bus/Runtime. It must receive a host-owned admission object rather than route by unverified envelope metadata. The ordinary conversation adapter and legacy unpinned app/gateway behavior remain separate. Parent's signed dial consumption is the only outbound change; no new sender/outbox/service/port is proposed here.

## Minimum staged delivery and evidence

1. After mustfix review: implement owner preview/confirmation + local execution binding in the existing remote-node UI/IPC. Show real failure reasons, and make absence of user data a disabled/pending owner choice. No fabricated account or authorization.
2. Add exact read-only native service dispatch and Runtime/tool-boundary intersection. Test the actual owner handler -> persisted grant -> verified service admission -> canonical bus/Runtime facade -> correlated text reply with temporary fixture accounts and a fake model runtime; no real LLM/network is required for that local chain.
3. Negative fixtures must exercise actual host boundaries: different target, outside-root reads, private history/KB/tool access, expired/revoked grant after queue but before launch, same-uid switch-away/back, corrupt fence/store, changed preview/root, two accounts with identical BOT names, uncertain restart and waiting followed by a real terminal. Verify that no ordinary executor/Commander/default workspace handles failures.
4. Real A/B accounts, endpoint TLS/pairing, owner approval and reciprocal extension support remain external acceptance facts. No such target currently exists. Local deterministic full-chain evidence and real cross-user acceptance must be reported separately.

Write ownership for the follow-up must be assigned before implementation: service store/approval/admission/app-wiring here; renderer/IPC owner flow with its existing worker; bus/runtime-controller/tool-policy/host-tool ceiling with the native-runtime owner; hub/outbox stays parent-owned. This document grants no new access and does not mark BOT07/08 complete.
