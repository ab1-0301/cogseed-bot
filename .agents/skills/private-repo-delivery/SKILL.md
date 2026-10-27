---
name: private-repo-delivery
description: Deliver CogSeed changes through the private repository (bonc-ai/cogseed-internal) — sync a branch onto the latest develop, run the required local gate, satisfy commit hygiene (DCO sign-off, noreply email, no secrets), push the branch and open a PR against develop. Use when committing, rebasing, gating, pushing or opening a PR for this repository, or when the user mentions 私仓、同步、rebase、门禁、DCO、签名、推送、PR、发版分支.
---

# Private Repository Delivery

Run every change through the private repository only. The public repository is not a development
target, and `develop` / `cicd` are never pushed to directly.

Authoritative rules live in `AGENTS.md` → `## Version Control`. This skill is the step-by-step
runbook for one delivery.

## Hard rules

- `origin` = private `cogseed-internal` — the only remote used for fetch/rebase/push.
- Never push to the public repository; never push directly to `develop` or `cicd`; never force push.
- `cicd` is a release-candidate branch chosen by the release owner; not a daily branch.
- Never overwrite someone else's work: commit or stash before any sync, and resolve conflicts by hand.
- Never commit secrets, tokens, certificates, personal data, internal scan reports or local logs.

## Step 1 — Sync

```bash
git status                      # dirty? commit or stash first
git fetch origin --prune
git switch develop && git pull --ff-only origin develop
git switch <branch> && git rebase develop
```

Rebase conflicts: fix by hand, keep both authors' intent, never `--force`/`-X ours` shortcuts. If the
conflict is semantic (not textual), verify the merge result against the current `develop` behaviour.

## Step 2 — Environment (first sync on a machine)

Require Node.js 24.x and npm 11.11.0 (`packageManager: npm@11.11.0`), then:

```bash
npm ci
npm run test:resources:setup
```

Worktrees need their own dependencies and the pinned offline resources — see Traps below.

## Step 3 — Local gate (required before a PR)

```bash
npm run typecheck
npm run lint
npm run tokens:check
npm run builtin:manifest:check
npm run readme:check
npm run community:skills:check
node scripts/check-skipped-tests.mjs --strict
npm run test:resources
BASE=$(git merge-base origin/develop HEAD)
node scripts/run-tests.mjs run --changed "$BASE" --maxWorkers=2 --passWithNoTests
```

- Main process, renderer, IPC, resource, dependency or packaging changes also need their specialist
  tests (renderer↔main IPC contracts, renderer integration coverage, packaging/resource gates).
- High-risk changes run `npm test` (js + resources).
- Keep the raw output (or the log path) of every gate; the PR must paste commands **and** results.

## Step 4 — Commit hygiene

```bash
git diff --check
git status
git commit -s                    # DCO sign-off; do it BEFORE pushing
```

Check: no secrets/tokens/certificates/personal data/internal scan reports/local logs; no
`node_modules`, `dist`, caches or machine-local config; author email is the GitHub noreply address;
the message contains no personal email.

**Sign before pushing.** The force-push ban means a pushed, unsigned branch cannot be re-signed
afterwards without rewriting published history.

## Step 5 — Push and open the PR

```bash
git push -u origin <branch>
```

Open a PR targeting `develop` and fill the description from
[references/pr-description-template.md](references/pr-description-template.md): what changed, whether
installers are affected, the gate commands run, their results, and any unverified platform or risk.

- GitHub Actions skipped for quota reasons never waives the local gate — paste local evidence instead.
- A real CI test, build or scan failure must be fixed before merge; do not merge red.

## Traps already hit

- **Sign-off ordering**: rebase onto the latest `develop` first, then `git rebase --signoff develop`
  (or `git commit -s`), then push. Once pushed, fixing missing sign-offs needs a force push.
- **Never rebase a branch that is already pushed** unless the owner accepts rewriting it; prefer
  finishing the rebase before the first push.
- **Worktree resources**: a worktree needs `node_modules` (a symlink to the main checkout is fine) and
  the pinned offline resources. `resources/embedding-model/fast-bge-small-zh-v1.5` must be a **real
  directory** — a symlink makes fastembed fail, the semantic ranking degrades, and recall/kstar tests
  fail spuriously. When fastembed fails it may leave a stray `*.tar.gz` in that directory, which then
  fails `packaged-resource-gate`; delete the stray archive.
- **`resources/sherpa-onnx`** symlink must resolve from the worktree's `resources/` directory
  (three levels up from `resources/`, not two) or the STT packaging gate reports ENOENT.
- **`/tmp` worktrees get wiped** by the OS; prefer `<repo>/.worktrees/<name>`.
- **Environment-only failures**: reproduce them in a clean `develop` worktree before touching product
  code; if they fail there too, report them (with the comparison) instead of blind-fixing.
- **Load flakes**: `--maxWorkers=2` avoids timing flakes such as the search indexer's 5 s poll timeout.
- **Red mainline is not yours by default**: e.g. a workflow-contract test that expects a CI job
  `develop` does not have fails on clean `develop` too — report it, do not "fix" it silently.
