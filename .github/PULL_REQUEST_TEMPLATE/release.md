## Release

Version: `v`

- [ ] The branch is `release/v<version>` and `pnpm release:check` passes.
- [ ] `pnpm version-packages` consumed every changeset; versions, changelogs and the lockfile are committed together.
- [ ] A fresh independent review of the complete release diff was completed before the first push; every finding has a verified disposition.
- [ ] `pnpm ok` passes on this revision.
- [ ] Required checks and security checks pass; actionable Codex and human review findings are resolved on the current revision.

## Changes

<!-- The highlights of the changelogs. -->

## Migration notes

<!-- What a user has to change, or "None". -->

## Rollback

<!-- A published version is never replaced. Say how a bad release is handled: deprecate it on npm and release a fix. -->

## After the merge

- [ ] The Release workflow passed on `main`.
- [ ] The exact released versions of both `@santi020k/pawl` and `@santi020k/pawl-policy` are verified on npm, with provenance.
- [ ] The GitHub release exists and its tag resolves to the intended merged commit.
- [ ] The separate Deploy Docs workflow passed; the deployed homepage, a guide and the changelog load and show the expected release where applicable.
- [ ] After verification, the remote and local release branches are deleted; local `main` is fast-forwarded to `origin/main` and checked out, preserving unrelated work.
