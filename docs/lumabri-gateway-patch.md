# Lumabri gateway patch maintenance

Until Lumabri ships an equivalent **`lumabri gateway`** and P2P hooks upstream,
this repository carries git patches under `native/`:

| Patch | Used by |
| --- | --- |
| `native/lumabri-gateway.patch` | Supported contract lines (`stable-*`) |
| `native/lumabri-gateway-main.patch` | `dev-next` and `upstream-head` (Lumabri main) |

Patches add:

- NDJSON **gateway** command in `lumabri.c` (QVAC adapter transport)
- Colibri engine **P2P delegation** hooks in `engine_patches/*`
- `gateway_test.sh` contract test used in CI

## When upstream moves

**Upstream compatibility** fails when Lumabri `main` or Colibri changes and the
patch no longer applies. Typical fix:

1. Check out Lumabri at the **old** pinned SHA from `contracts.json`, apply the
   current patch, commit the overlay (or use the last known-good overlay).
2. Rebase that overlay onto the **new** Lumabri `sourceRef` (merge conflicts
   often appear in `engine_patches/make_patches.py`,
   `engine_patches/deepseek_v4_p2p.py`, and `lumabri.c` when upstream refactors
   serve-codec or Qwen3.6 hooks).
3. Regenerate the patch file from the diff against vanilla Lumabri at the new
   base: `git diff <new-base>...` → update `native/lumabri-gateway-main.patch`.
4. Bump `dev-next` Lumabri and Colibri `sourceRef` values to the new `main`
   SHAs. A release tag may remain behind `main`. Run `npm run check`,
   `check:native-upstreams`, `check:freshness`, and `docs:contracts`.

`scripts/apply-lumabri-gateway.sh` runs `git apply --check` first; on failure
it prints remediation hints.

## Long-term direction

The maintainable end state is **upstream Lumabri** (and Colibri) absorbing the
gateway protocol and P2P hooks so this repo only pins SHAs — no patch file.
Track that as an upstream feature request; until then, expect periodic rebases
when `check:native-upstreams` or the upstream-head CI job fails.

## Autofix automation (optional)

When **Upstream compatibility** fails on `main`, `.github/workflows/upstream-autofix.yml`
can launch a Cursor Cloud Agent (requires `CURSOR_API_KEY`). The workflow sets
`CURSOR_AGENT_MODEL` (default `composer-2.5`) and passes it as `model.id` on
`POST https://api.cursor.com/v1/agents`. It masks its generated handoff token
immediately with `::add-mask::`, never puts any token into the agent prompt,
PR description, PR comments, or workflow outputs, and logs only non-sensitive
fields (`agentId`, `runId`, `status`, and `url`) from the Cursor API response.

Verification without spending agent credits:

1. **Workflow parse / key smoke test:** Actions → **Upstream autofix** →
   **Run workflow** → enable **`force_launch`** (minimal API call, no PR).
2. **Full chain (after a real upstream failure):** confirm a `workflow_run`
   fired, the agent PR includes `<!-- upstream-autofix -->` (with no token in
   the PR body or comments), **Verify** and **Upstream compatibility** pass,
   and **Auto-merge upstream autofix** labels the PR `autofix:needs-human` with
   a workflow summary note indicating manual merge is required.

### Merge policy and private-record handoff design (disabled)

- **Autofix PRs (`<!-- upstream-autofix -->`):** Automatic merge is **disabled**.
  PR-body tokens are never accepted because PR descriptions, comments, and edit
  history on a public repository are publicly readable. When **Upstream
  compatibility** succeeds on an autofix PR, `.github/workflows/upstream-automerge.yml`
  skips auto-merge, applies `autofix:needs-human`, and writes a step summary
  note requesting manual review and merge.
- **Pin-refresh PRs (`cursor/upstream-pins-*`):** Pin-only drift PRs opened by
  `.github/workflows/upstream-pin-refresh.yml` do not use the autofix handoff
  token and remain eligible for auto-merge when **Upstream compatibility**
  passes and only allowed files changed (requires repository **Allow auto-merge**).
- **Private-record handoff scaffold (disabled):** `scripts/autofix-handoff.mts`
  scaffolds the verification gate (`PRIVATE_HANDOFF_VERIFICATION_ENABLED = false`)
  required before re-enabling automatic merge for autofix PRs. To enable it in
  the future, a private store inaccessible to public repository readers (for
  example, a private backend/KV store or private repository/API record read
  only with a repository secret — never PR bodies, PR comments, workflow logs,
  or public workflow artifacts) must record the exact `{ prNumber, headSha }`
  bound to the launched agent run, and the merge workflow must verify that
  exact PR number and head commit SHA before queueing auto-merge.
