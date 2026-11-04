# Apple Reminders and Notes connectors

The connector catalog offers two optional entries: Apple Reminders and Apple Notes. Both require macOS. Other platforms can see the entries and their requirements, but cannot connect or invoke their tools. Browsing the catalog never starts an MCP server or reads Apple data.

## Install and connect

- **Reminders:** install [RemCTL](https://github.com/viticci/remctl) and follow its Capability Host authorization flow. The connector launches `remctl mcp serve` over stdio.
- **Notes:** install [Node.js 20 or newer](https://nodejs.org/en/download) with npm/npx. An explicit Connect action launches the pinned `apple-notes-mcp@2.15.14` package; npx may download it on first use. Upstream: [apple-notes-mcp](https://github.com/sweetrb/apple-notes-mcp).

Missing local dependencies replace the card's connect action with an installation and permissions guide. Its buttons open official documentation. Install the dependency, then reopen the connectors page to refresh detection. No installer or macOS authorization change runs automatically.

For advanced launch environments, `COGSEED_REMCTL_BIN`, `COGSEED_APPLE_NPX_BIN` and `COGSEED_APPLE_NODE_BIN` accept absolute executable paths. Invalid overrides fail closed. Finder's restricted PATH, Homebrew and compatible NVM installations are considered without starting the executables during catalog discovery.

## Permissions and optional Notes features

Grant access to the responsible application or RemCTL Capability Host when macOS requests it. A terminal's existing authorization does not establish authorization for CogSeed's process tree. Follow upstream diagnostics before granting Full Disk Access, and fully restart the responsible host after changing that permission. Successful connection confirms MCP handshake and discovery; individual reads and writes can still fail permission checks.

Notes optional Shortcuts and helper components are installed separately through upstream setup:

```sh
npx -y apple-notes-mcp@2.15.14 setup
npx -y apple-notes-mcp@2.15.14 setup --check
npx -y apple-notes-mcp@2.15.14 setup --public-helper
npx -y apple-notes-mcp@2.15.14 setup --public-helper --check
```

Review the upstream requirements before installing. Shortcut consent, native helper compilation and signing, and capability readiness are upstream responsibilities. Check `get-capabilities` and verify the operation's actual result before relying on an advanced feature.

## Read/write behavior and recovery

Discovery and calls use the standard `list_connector_tools` and `call_connector_tool` umbrella tools. Only live, enabled connectors in the session's scope are exposed. Initial tool selection includes core queries and individual changes; deletion and RemCTL's arbitrary `run` surface are not selected by default. Reconnect preserves the user's selection.

Read current Notes content and its hash before update or append. The connector forwards upstream `expectedContentHash` checks and errors; it never silently retries a conflicting write. Avoid replacing an attachment-bearing note through plain body updates. If an upstream mutation reports an indeterminate result, read the returned item ID before retrying to avoid duplicates. Reminders changes require an upstream stable identifier; a refused mutation does not imply success.

Startup errors remain visible for retry. Protocol success alone does not prove a mutation succeeded. Recheck permissions, tool readiness, item IDs and readback when diagnosing errors. No fallback bypasses the upstream permission or conflict checks.
