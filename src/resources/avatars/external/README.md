# External agent product icons

Retrieved 2026-11-27 from official product distributions. Unmodified assets;
product names and marks belong to their respective owners. These files identify
external integrations and do not imply affiliation. No network fetch at runtime.

The canonical catalog `src/main/data/avatars.json` records the exact asset URL in
`source_url` and maps the runtime CLI key with `external_cli`.

| File | Official source |
| --- | --- |
| codex.png | OpenAI's Codex extension, publisher `openai`, extension ID `openai.chatgpt`, VS Code Marketplace |
| claude.png | Anthropic's Claude Code extension, publisher `anthropic`, VS Code Marketplace |
| hermes.png | `NousResearch/hermes-agent`, `apps/desktop/assets/icon.png` |
| openclaw.png | `openclaw/openclaw`, iOS AppIcon `1024.png` |
| opencode.png | `anomalyco/opencode`, `packages/ui/src/assets/favicon/favicon-96x96.png` (resolved public symlink target) |
| workbuddy.svg | WorkBuddy website's official `download.codebuddy.ai` CDN logo |

Native assistant portrait selection and its frozen default pool exclude these
icons. Unknown external products retain their prior icon. A renamed external
agent resolves by runtime identity, never by its display name.
