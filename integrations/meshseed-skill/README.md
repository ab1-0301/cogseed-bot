# MeshSeed Skill distribution

Standalone macOS meeting-task Skill (0.2.0). Source-only integration; no changes to
Electron main, renderer, user configuration or the original MeshSeed adapter.
The sibling `meshseed-mcp/service.mjs` supplies the existing bound-preview and durable sending-state implementation; it is bundled into this Skill.

Build with existing installed esbuild and OpenCLI 1.8.6 (no download/install):

```sh
node integrations/meshseed-skill/build.mjs dist-dev/meshseed-meeting-0.2-release
```

The output directory must not already contain `meshseed-account`, preventing
stale executable files from leaking into a new archive. Override build-time
source locations via `MESHSEED_ADAPTER_SOURCE` / `MESHSEED_OPENCLI_SOURCE` when
needed. The adapter's request, pagination, field resolution, creation and read-back code is unmodified; OpenCLI's package
version lookup is replaced by its verified build-time constant because folder
import strips package.json. Source SHA-256 evidence accompanies the release.

The package includes readable JS bundles and upstream license notices. Optional
native ws accelerators are disabled; no global CLI, node_modules or Node binary
is required on the receiving Mac. Execution uses CogSeed's `run-skill.cjs`.

Verification commands:

```sh
MESHSEED_TEST_SKILL="$PWD/dist-dev/meshseed-meeting-0.2-release/meshseed-account" node --test integrations/meshseed-skill/test/account.test.mjs integrations/meshseed-skill/test/meeting.test.mjs integrations/meshseed-mcp/test/service.test.mjs
node integrations/meshseed-skill/test/cold-start.mjs dist-dev/meshseed-meeting-0.2-release/meshseed-account
node --import tsx integrations/meshseed-skill/test/verify-import.ts dist-dev/meshseed-meeting-0.2-release/MeshSeed-Meeting-Skill-0.2.0-macOS.zip dist-dev/meshseed-meeting-0.2-release/verification.json
```

Cold-start verification remaps the loopback port only in a test preload, runs the
real daemon/runner and a fixture browser, and cleans up only its own daemon.
Import verification uses an isolated user root, the actual import/security
functions with no overrides, and the real Chrome session for a read-only profile
query, project/task reads and a live dry-run using the user-selected MeshSeed tab. It never creates real tasks. This does not automate the graphical file picker.

Security result must remain visible: `restricted`, not a clean pass. See the
Chinese user guide for findings and coverage limits. Do not suppress warnings,
rename code to evade scanning, or add trust receipts to the distributed ZIP.
