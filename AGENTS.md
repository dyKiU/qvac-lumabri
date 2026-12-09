# Repository Guidelines

## Scope and Change Discipline

- Only change files required for the task at hand.
- Do not include unrelated formatter, linter, dependency-install, or user changes.
- Preserve the existing async control-flow style unless the required behavior depends on changing it.
- Do not remove or refactor adjacent code without an explicit reason in scope.

## Git Commits

- Check `git status` before committing.
- Stage specific paths; do not use `git add .` or `git add -A`.
- Do not add AI-generated co-author trailers.

## Safe Deletion

- Avoid `rm -rf` for routine cleanup.
- Remove only explicit, narrowly scoped paths.
- Prefer `perl -MFile::Path=remove_tree -e 'remove_tree(q{PATH})'` for directory cleanup.

## Code Quality and Verification

- Prefer small, intent-revealing functions and focused comments for non-obvious decisions.
- Add or update focused tests for behavior changes.
- Run the relevant JavaScript and native checks before committing.
- Run `npm run check:hygiene` before publishing.

## Lumabri gateway patch rebases

When Lumabri `main` moves and `native/lumabri-gateway-main.patch` fails to apply:

- Follow [docs/lumabri-gateway-patch.md](docs/lumabri-gateway-patch.md).
- Update `dev-next` Lumabri and Colibri `sourceRef` values to current `main`.
  Release tags may sit behind `main`. Run `npm run docs:contracts`,
  `check:native-upstreams`, and `check:freshness`.
- Keep supported-line `native/lumabri-gateway.patch` unchanged unless promoting
  pins for a release.
- Pin-only drift is refreshed by `.github/workflows/upstream-pin-refresh.yml`.
  Autofix launches only when a Lumabri or QVAC canary job fails.

## Dependency updates

- Dependabot groups production npm bumps, TypeScript tooling bumps, transitive npm bumps, and GitHub Actions bumps into separate pull requests.
- Do not accept a Dependabot bump of `@qvac/sdk`, `@qvac/cli`, or a routine Zod bump. Those versions come from `contracts.json`. A Zod security pull request must change `runtime.zod.tested` in the same change.
- Keep TypeScript on 5.9.x and `@types/node` on 20.x. Majors are outside this release's Node range.

## Upstream autofix workflows

- Do not change `CURSOR_API_KEY` values or billing settings in the repo.
- To verify workflows without a failed canary: use **workflow_dispatch** on
  **Upstream autofix** with `force_launch` (see workflow header comments).
- Never place handoff tokens, secrets, or raw Cursor API responses in PR
  descriptions, comments, commit messages, or workflow logs.
- Automatic merge is disabled for autofix PRs: `.github/workflows/upstream-automerge.yml`
  skips autofix PRs, applies the `autofix:needs-human` label, and requires
  manual review and merge. Pin-refresh PRs (`cursor/upstream-pins-*`) remain
  eligible for auto-merge.
