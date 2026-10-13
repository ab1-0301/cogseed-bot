# Standalone MeshSeed MCP distribution

User instructions: [使用说明.md](./使用说明.md).

This directory builds an independent macOS stdio connector. Electron continues to
launch custom MCPs exclusively through its existing MCP client. No new Electron
IPC, renderer UI, local HTTP listener, global npm dependency, or app config write
is introduced. Inside this external connector, the pinned OpenCLI runtime owns
its existing Browser Bridge daemon on port 19825. It is not an Electron backend.

The four adapter modules are copied unchanged from the user-designated
`agent-skills/custom/meshseed-tasks/assets/opencli/meshseed` source at build time.
Hashes and version are included in `adapter-provenance.json`. Their public
functions run through OpenCLI's BrowserBridge runtime (pinned internal API 1.8.6),
without invoking arbitrary CLI commands or overwriting `~/.opencli` adapters.
Only the browser performs authenticated MeshSeed requests. Tokens never pass
through MCP responses, installation config, or package artifacts.

Offline build (explicit source paths, existing dependencies only):

```sh
node integrations/meshseed-mcp/build.mjs \
  --opencli /path/to/installed/@jackwener/opencli \
  --adapter /path/to/meshseed-tasks/assets/opencli/meshseed
node --test integrations/meshseed-mcp/test/service.test.mjs
node integrations/meshseed-mcp/test/package-smoke.mjs \
  dist-dev/meshseed-mcp/MeshSeed-MCP-0.1.0-macOS-arm64
```

Build output includes bundled Node from `resources/runtime/node/darwin-arm64`,
OpenCLI and its installed dependencies, an esbuild bundle of the existing MCP
SDK, license notices, install/check scripts, file integrity hashes and a ZIP
SHA-256. No user profile or credential files are included. No network package
installation or npm lifecycle scripts run. Browser extension installation still
requires Chrome Web Store access; a stopped OpenCLI daemon starts on first use,
but an existing incompatible daemon is refused without automatic replacement.

Installer checks architecture and payload hashes, copies into a versioned per-OS
user directory, atomically switches a stable launcher, preserves old versions,
and opens copyable configuration instructions. `--target` exists only for QA;
it does not override HOME. CogSeed secrets/config/marketplace files are untouched.

Writes require an immutable preview tied to project, resolved fields and browser
identity. Caller workflow must obtain actual human consent; the MCP protocol
does not authenticate consent. Before remote POST, persist `sending` so a crash
or uncertain response cannot auto-replay. Repeated successful execution returns
the saved receipt. Per-preview exclusive locks serialize overlapping clients;
interrupted locks are never stolen. These are transport safeguards, not a claim
of server-side MeshSeed idempotency. No tests may mutate actual MeshSeed tasks.

Scope of this delivery: install and read-only connection validation. It does not
claim meeting workflow acceptance, cross-machine verification, Intel support,
Developer ID signing, or notarization.
