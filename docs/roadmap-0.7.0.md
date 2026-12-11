# Roadmap for 0.7.0

<!-- cspell:words escapace -->

0.7.0 is the contract release: the last 0.x release planned to break anything. It settles what 1.0 promises, written down in [Versioning and support](../apps/docs/src/content/docs/reference/versioning.md). After it, each release up to 1.0 only adds and fixes, so that 1.0.0 is a release that needed no breaking change. There is no release candidate: pawl goes 0.7.0, 0.8.0 and on, version by version, until 1.0.0.

Tick an item when it lands on the release branch; move an item to "Deferred" when it leaves this release.

## Branch setup

- [x] After 0.6.0 is released, create `release/v0.7.0` from `main` and merge `0.7.0/stability-contract` into it. Done by cherry-picking its own commits, since `main` holds 0.6.0 as one squashed commit. That branch starts from `0.6.0/improvements`, the 0.6.0 tip.
- [ ] Feature branches are named `0.7.0/<topic>` and merge into `release/v0.7.0` after `pnpm ok` passes on them.

## Landed

- [x] Two entries (`0.7.0/stability-contract`): `@santi020k/pawl` keeps the 59 exports (65 with `formatFile`, `formatFiles` and the new types) that config files, policy packages and tools that run pawl use, and `@santi020k/pawl/internal` has the other 104 (105 with the migration summary type). `api.md` lists the stable entry with its declarations and the internal one by name.
- [x] The Versioning and support page (`0.7.0/stability-contract`): what a patch, a minor and a major release can change from 1.0.

- [x] Gaps found moving Lumen from eslint-config-basic to pawl 0.6.0 (`fix/lumen-migration-gaps`): `migrate` reads `defineConfig({ projects })` configs and compares large scoped configs by effect; `packs-inactive` for packs no linter runs; a parse guard for `pawl fix` and no fixes for `noNegationElse` and `noUselessUndefined`; Astro frontmatter and custom element hints; out-of-memory, stack-overflow, unbuilt-package and root-config handling for type-aware ESLint; `formatFile` and `formatFiles`; `biomeOptions` without a level; `node:test` detection; `no-void`, `prefer-nullish-coalescing` and `useImportType` in the standard; named framework packs scoped to their packages; `.pawl/backups/` in `.gitignore`; `globals`; `--scope root`.

## To do in 0.7.0

Sizes are relative: S is a contained change in one layer, M touches several layers.

- [ ] Confirm the choices the versioning page makes, and change the page where they differ: a rule a minor release adds starts off, and only a major turns rules on or raises levels; a guard can gain a retired API in a minor; `--format agent` and `pretty` may change wording in a minor; a Node.js line is dropped only in a major, after its end of life.
- [ ] `pawl check` keeps passing after a 1.x update without `pawl sync` (M). Today it exits 2 when the files `sync` writes differ from what the installed pawl would write. Tell a file pawl's own update made stale from one someone edited, and only fail on the second.
- [x] Require the Windows package tests and self-check in CI and before publishing.
- [x] Freeze the baseline (S): a JSON schema for `.pawl/baseline.json`, generated and covered by `check:generated` like the config schema, and a test that reads a baseline written by each earlier release.
- [x] Check catalog levels in default and strict mode against the previous compatible release before merging a release branch and before publishing. A new enabled rule or an increased level fails the check.
- [x] Test every pack against its oldest and newest plugin version before publishing and in the weekly canary.
- [x] Reviewed the CLI flags and config defaults for 0.9.0. Keep the current names and defaults. The [upgrade guide](../apps/docs/src/content/docs/guide/upgrade.md#moving-to-09) covers the change to policy layer precedence.

## Outside the code

- [ ] Deprecate the `0.0.0` and `0.0.0-stage` placeholders on npm.
- [ ] Ask npm or escapace for the unscoped `pawl` name. Until then, every doc and post says `@santi020k/pawl`.

## After 0.7.0

- 0.8.0, 0.9.0 and on add and fix only, from the backlog in `CONTRIBUTING.md` and the project roadmap: more hook managers, more coding agents, `fix --baseline` with an agent, Oxfmt, `pawl lsp`. A release that needs a breaking change becomes the new contract release.
- Submit the Claude and Codex store listings during these releases, so review is done by 1.0.
- 1.0.0 comes when the release before it needed no breaking change and has run in every repo that uses pawl for about two weeks without a P1 bug. It removes the "Before 1.0" notes and goes out with the launch kit in `docs/launch-v1`.

## Closing the release

- [ ] Run `pnpm version-packages`, commit, then `pnpm release:check`.
- [ ] Open the pull request with `gh pr create --template release.md`.
- [ ] After the Release run is green, check npm and GitHub, then delete the branch and this file.
