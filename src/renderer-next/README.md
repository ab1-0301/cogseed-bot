# React candidate (isolated local slice)

This directory is the user-approved React 19 / Vite candidate. It is not the
production Renderer entry and does not change `src/renderer/index.html`,
preload, Main, or the classic application configuration.

## Current slice

- Connections rail now opens a real plugin manager backed by
  `packages.list` and `packages.action` (`enable`/`disable`/`remove`). It shows
  only the minimal package fields: display name, id, kind, enabled state,
  version, skill/bin counts, update time and UI declaration. It never renders
  the full manifest or credentials.
- Removal uses an explicit native confirmation panel; all actions show a busy
  state and reload the real list/selected detail after completion.
- Channel/account invalidation: a generation token drops late list/action
  results; leaving the rail unmounts the manager and a new visit reloads it.
- Plugin install, runtime/configuration, plugin iframe and external OAuth are
  intentionally not wired in this slice; `packages.install` and
  `common.pickDirectory` are not called.

- Search: explicit submit via `personal_bot.thread_search`; all-space omits
  `spaceId`, default sends `null`, real option sends the real `space_id`.
- Tasks: `personal_bot.thread_tasks` with the same filter; read-only cards show
  the original title, presented state and source, with native `<details>` for
  conversation/run/update/delivery/steps.
- Stable locators: `#react-thread-search-form`, `#react-thread-search-input`,
  `[data-react-thread-search-result]`, `[data-thread-task-id]`,
  `[data-assistant-shell-id]`, `[data-thread-message-id]`.

- First-level rail: reuses `src/renderer/modules/ui-app-rail.js` `APP_RAIL_ITEMS` (the original eight entries and order): task, contacts, workspace, kb, recall, auto, connections, run-center.
- Icons use the classic `src/renderer/modules/icons.js` registry through `hydrateUiIcons`; there is no lucide dependency.
- Assistant directory from the real
  `window.cogseed.invoke('personal_bot.list_bots', {})` bridge.
- Selecting an assistant reads the real
  `personal_bot.thread_page` channel with a real `spaces.list`-backed filter and
  retains each item's `origin`.
- The space filter is the native `select#react-thread-space`: `all` = all readable
  spaces, `default` = explicit null/default space, and each real option value is
  the real `space_id`. Changing it discards late results.
- Loading, empty, and error states surface the actual bridge/contract error;
  pagination failure preserves already-read messages and offers retry.
  There is no mock, HTTP, Node API, or synthetic fallback.
- Rapid assistant and space-filter switches discard late responses through a
  request sequence.
- Directory rows expose `data-assistant-shell-id`.
- Message rows expose `data-thread-message-id` (original message id when the
  contract provides it, otherwise the thread item key) plus source origin data.
- The seven non-task historical rail entries show an explicit "not wired in this
  slice" state and make no business request.

## Build

```bash
cd src/renderer-next
npm ci
npm run build
```

`vite.config.ts` uses `base: './'`; output is `src/renderer-next/dist/index.html`
plus relative assets.

## KSTAR recall and local execution records

- The `recall` rail entry mounts `RecallKstar`: real `kstar.episodes.list`,
  `recall.kstar.episode.read`, and `kstar.review.read`; shows real goal,
  conclusion, time, session and review state. No review writes.
- `RunCenter` includes local execution records read from the shared store via
  `p3394.execution.list` / `p3394.execution.read`. It shows status, kind,
  boundary, execution/session/conversation location and times. It renders
  no payload, secrets, platform address or network/online simulation, and calls
  no gateway start/inbound/host/replay/receipt-import/review write.
- Both use account-generation fences, request sequencing and empty/error/retry
  states.
- Stable locators: `[data-kstar]`, `[data-kstar-episode-id]`,
  `[data-kstar-detail]`, `[data-kstar-review-state]`, `[data-kstar-status]`;
  `[data-p3394-executions]`, `[data-p3394-execution-id]`,
  `[data-p3394-detail]`, `[data-p3394-status]`.

## Spaces

- The `workspace` rail entry mounts independent `WorkspaceSpaces`.
- Real channels: `spaces.list`, `spaces.get`, and
  `spaces.conversations.list`. No create, membership/resource write, project
  write, artifact file access or open-in-finder calls.
- Shows real space name/summary/type, template origin, whether a local project
  is linked (never the path), real conversations and timestamps.
- Loading/empty/list error/detail error are distinct; list/detail requests are
  sequenced and cleared on space switch or unmount.
- Stable locators: `[data-spaces]`, `[data-spaces-status]`,
  `[data-spaces-retry]`, `[data-space-id]`, `[data-space-detail]`,
  `[data-space-origin]`, `[data-space-conversation-id]`, `[data-space-retry]`.

## Run center

- The `run-center` rail entry opens `RunCenter`.
- Real channels: `cogseed.task.list`, `cogseed.task.read` (selected task), and
  `cogseed.runtime.status`. Eligible native tasks can be stopped through
  `cogseed.task.action` with the selected task ID and the classic confirmation.
  The same action stops an eligible Group Chat root's original run after
  confirmation. The host resolves the run from the stored task.
- Board tasks show real title/status/column/source; details show taskId, source,
  agent, update/execution state, error and whether the task is in the active
  Runtime id set. Runtime status is shown alongside the board.
- Loading, empty, board failure/retry, detail failure/retry and account/task
  switch guards are explicit; leaving the page cancels acceptance of late reads.
- Stable locators: `[data-run-center]`, `[data-run-center-task-id]`,
  `[data-run-center-column]`, `[data-run-center-detail]`,
  `[data-run-center-runtime]`, `[data-run-center-refresh]`,
  `[data-run-center-retry]`, `[data-run-center-status]`, `[data-run-center-abort]`.

## Native/group waiting form

- `TaskForm` reads the original `conversations.history` by task cid/project,
  matching descriptor messageId/formId, conversation cid/space/project, run id,
  native-form owner/parent task and turn/form ownership.
- Supported native fields: text, textarea, number, boolean, select, multiselect.
  Fields such as file/directory are not degraded: the component shows the
  original source and an explicit unsupported limitation with no submit action.
- Submission uses `personal_bot.thread_continue` with
  `confirmation:{messageId,formId,values}` and the same
  `personal_bot.thread_continuation_status` receipt path; no sendStream and no
  new task.
- Already submitted forms, source/run changes and unsupported fields block
  submission. A pre-submit history re-read checks the source again.
- Stable locators: `[data-task-form]`, `[data-task-form-source]`,
  `[data-task-form-field]`, `[data-task-form-input]`,
  `[data-task-form-submit]`, `[data-task-form-query]`,
  `[data-task-form-result]`.

## Task continuation

- Inline text continuation is available only when the task matches classic
  `canInlineContinue`: `executionKind === 'cogseed-native'`, status
  `waiting_user` or `recoverable`, and no native-form/review-gate/form waiting.
- The payload uses the original task fields (`taskId`, `cid`, optional `runId`,
  `assistantId`, `spaceId`, `projectId`) and never the current composer target.
- Real channels: `personal_bot.thread_continue` and
  `personal_bot.thread_continuation_status`; no task creation or sendStream.
- One new intent gets one requestId. Pending is in-memory only; repeated submit
  is blocked and status queries reuse the same payload/receipt. Acceptance
  refreshes tasks and timeline. Unavailable reasons are surfaced, including
  `confirmation_required`/`confirmation_unavailable` for original form paths.
- Account generation and unmount guard late receipts; pending/content clear on
  account changes. The component is keyed by task id and mounted inside task
  details.
- Stable locators: `[data-task-continuation]`,
  `[data-task-continuation-input]`, `[data-task-continuation-submit]`,
  `[data-task-continuation-query]`, `[data-task-continuation-status]`.

## Text composer

- Real attachments use `personal_bot.thread_draft_create` and
  `personal_bot.thread_draft_pick`; Main opens the original file/folder picker.
  Only filename/status is shown; selection removal is local and never deletes
  host files. Draft handles and selected `attachmentId`/`revision` are retained
  in candidate state, scoped to assistant + exact send space.
- `thread_pin` includes the original `draftAttachments` handle/selected rows when
  present; `sendStream` uses the owner receipt's `attachments` names. No direct
  attachment path or bytes cross into the UI.
- Pending receipt metadata is held in Workbench memory (not sessionStorage);
  account reset clears it. The latest accepted callback is read through a ref.
- Stable attachment locators: `[data-composer-attach-file]`,
  `[data-composer-attach-directory]`, `[data-composer-attachment-id]`,
  `[data-composer-attachment-remove]`, `[data-composer-attachment-status]`.

- The composer is rendered for the selected assistant and shows one explicit
  send target: `default` = `spaceId:null`, or a real `space_id`. The read filter
  (`all`/default/space) is independent and is never used as a send target.
- Submit sequence: `personal_bot.thread_pin` with
  `{requestId, target:{kind:'new-work', assistantId, spaceId}, content}`, then
  the original `window.cogseed.stream('conversations.sendStream', ...)` with
  `submit_request_id` and `personal_bot_thread_request_id` equal to that same
  request id.
- Acceptance requires the stream `accepted` event matching cid/request id,
  or a `personal_bot.thread_status` claim in state `accepted`. A command/stream
  end alone is not acceptance. No success is invented.
- Pin receipt `claim.accepted` short-circuits before the stream.
- One request ID is held in Workbench memory per pending submission. Returning
  to the selected assistant restores the `[data-composer-query]` action for
  that receipt.
- The same draft is cleared only after acceptance, and only if the editable
  content still equals the submitted text. A changed draft is preserved.
- Enter submits; Shift+Enter inserts a newline; IME composition and the submit
  lock prevent duplicate submits. The visible target selector is
  `#react-composer-target-space`.
- Account push events increment the generation, cancel the stream, clear the
  pending receipt, and remove the local draft without showing old-account
  results.
- Stable locators: `#react-composer-form`, `#react-composer-input`,
  `#react-composer-target-space`, `[data-composer-send]`,
  `[data-composer-target]`, `[data-composer-status]`, `[data-composer-query]`.

## Plugin detail: info, config, health

- `packages.ui.info` is fetched for the selected package; the first view shows
  only masked/status fields and never returns the stored API key.
- The native config contract fields are available in a collapsed editor:
  `server_url`, write-only `api_key`, `student_id`, `role`, `cohort`,
  `course_id`. An empty non-key field clears it; an empty API key keeps the
  stored key; unedited values are resubmitted unchanged. The key input is
  password-only, cleared after save, and never put into errors.
- Save calls `packages.ui.save-config`; the panel reloads `packages.ui.info` on
  success. No OAuth start/disconnect or iframe is invoked.
- Health is shown only for an enabled package with at least one skill and a
  declared `health` command. It is user-triggered and calls
  `packages.ui.invoke` with `{ skill, command: 'health', args: {} }` via the
  original runtime allowlist/runner.
- Stable locators: `[data-plugin-info]`, `[data-plugin-auth-state]`,
  `[data-plugin-config-key]`, `[data-plugin-config-server]`,
  `[data-plugin-config-role]`, `[data-plugin-config-student]`,
  `[data-plugin-config-cohort]`, `[data-plugin-config-course]`,
  `[data-plugin-config-save]`, `[data-plugin-health]`,
  `[data-plugin-health-result]`.

## Plugin authorization

- Detail auth status comes from `packages.ui.info` (`auth.state` A/B/C/D/F,
  masked access, hub signed-in state). No token or authorization URL is read.
- Explicit actions only: `packages.auth.start` with `{ name }`, and
  `packages.auth.disconnect` with `{ name }` after an explicit local
  disconnect confirmation. No revoke-all argument.
- The original Main owns the browser/deep link. The candidate listens to
  `packages:auth-changed` filtered by package name and current account
  generation, then refreshes info while preserving unsaved form text.
- Legacy manual-key configuration remains available; no iframe, automatic
  OAuth, URL parsing or new permission surface is added.
- Stable auth locators: `[data-plugin-auth]`, `[data-plugin-auth-state]`,
  `[data-plugin-auth-badge]`, `[data-plugin-auth-start]`,
  `[data-plugin-auth-disconnect]`, `[data-plugin-auth-disconnect-cancel]`,
  `[data-plugin-auth-disconnect-confirm]`, `[data-plugin-auth-notice]`,
  `[data-plugin-auth-error]`.

## Install dialog

- Open: `[data-plugin-install-open]`.
- Source: `[data-plugin-install-source]`; directory picker: `[data-plugin-install-pick]`
  (real `common.pickDirectory`).
- Name: `[data-plugin-install-name]`.
- Preview: `[data-plugin-install-preview]`; confirm only after both fields are valid.
- Cancel: `[data-plugin-install-cancel]`; confirm: `[data-plugin-install-confirm]`.
- Calls real `packages.install` only after explicit confirmation. It does not
  install dependencies, invoke a shell, probe a remote URL, or handle credentials.
- The install receipt alone is not accepted: `packages.list` must return the
  package before the UI reports success. No registry file is written.
- Same shared `uiModalController` as removal; cancel is the default focus; Escape
  is ignored while the install is busy.

## Stable plugin locators

- Page: `#plugin-page-title`
- Package row: `[data-plugin-name]`
- Plugin list/detail: `.plugin-list`, `.plugin-detail`

## Electron fixture seed suggestions

- Search: reuse the existing fixture conversation writer, then rebuild the chat
  search index before opening the page:
  `search/indexer.invalidateChatsIndex(uid)` followed by
  `await search/indexer.reconcileChatsIndex(uid)`; the seeded message text must
  be in the conversation JSONL. The search fixture channel should call the real
  `personal_bot.thread_search` handler with the same explicit scope.
- Tasks: create the task against the existing personal-bot conversation with
  `createCogSeedTask(uid, { requestId, task, conversationId, agentId,
  executionKind: 'cogseed-native' })`; use the existing task-store update/event
  writers to set the desired terminal/presented status. Do not insert task
  JSON by hand.

## Known limits

- Contacts, Knowledge Base and Auto Tasks still show their pending-integration state.
- No classic shared `ui*` APIs are imported; this isolated candidate owns its
  layout and uses the production token file plus native accessible controls.
- The production preload must be present; opening the built page without the
  Electron bridge shows the real bridge error.
- Copy comes from `window.__cogseedI18nBoot` and responds to `i18n-change`; candidate
  keys live in the classic zh/en locale tables.
