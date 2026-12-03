# Roadmap for 0.8.0

0.8.0 keeps the promise. [0.7.0](roadmap-0.7.0.md) wrote down what 1.0 promises in [Versioning and support](../apps/docs/src/content/docs/reference/versioning.md); 0.8.0 makes every line of that page true today and has CI check it, so that 0.9.0 and 1.0.0 cannot break it by accident. It adds and fixes only.

The path to 1.0: 0.8.0 (this file), then [0.9.0](roadmap-0.9.0.md), then [1.0.0](roadmap-1.0.0.md).

Tick an item when it lands on the release branch; move an item to "Deferred" when it leaves this release.

## Branch setup

- [x] `release/v0.8.0` starts from the local tip of `release/v0.7.0` (f41638e), because 0.7.0 is still in review. Feature branches are named `0.8.0/<topic>`, start from `release/v0.8.0` and merge back into it.
- [ ] Merge `release/v0.7.0` into `release/v0.8.0` again whenever it gains fixes, until 0.7.0 is released.
- [ ] After 0.7.0 is released, `main` holds it as one squashed commit. Move the 0.8.0 work onto it with `git rebase --onto main release/v0.7.0 release/v0.8.0` (or cherry-pick the 0.8.0 commits onto a fresh `release/v0.8.0` from `main`, as 0.7.0 did), then run `pnpm ok`.

## Remove the two "Before 1.0" exceptions

The versioning page names two things that work differently today. Both go in 0.8.0.

- [x] `pawl check` keeps passing after a pawl update without `pawl sync` (`0.8.0/config-outdated`, M). `sync` and `init` record `.pawl/generated.json`: the pawl version, a hash of each file they wrote and a fingerprint of everything that file was written from. A file still as an older pawl wrote it, from the same policy and project, is `config-outdated`, a warning that does not fail CI. A file someone edited, or one an unsynced policy change left behind, still exits 2 in CI. Started as the parked `0.8.0/sync-staleness`.
- [x] Windows is a required check (`0.8.0/release-guards`, S). The job has passed on every run since the 0.7.0 fixes; `continue-on-error` is gone and the release lists it among its required checks.
- [ ] On GitHub, by hand: add `Windows` and `Pack plugins (floor)` to the required checks of `main`'s branch protection and drop `Windows (not required yet)`. `REQUIRED_CHECKS` in `release.yml` only decides whether the release run re-runs `pnpm ok`; branch protection is what blocks a release.
- [x] Take both sentences out of the caution on the versioning page.

## Freeze what 1.x reads

- [x] A JSON schema for `.pawl/baseline.json` (`0.8.0/baseline-schema`, S): generated, covered by `check:generated`, exported as `@santi020k/pawl/baseline.schema.json`, and a test that reads a baseline written by each release from 0.1.0 to 0.7.0 and keeps allowing the same findings. Started as the parked `0.8.0/roadmap-small`. `pawl baseline` now names the schema in a `$schema` key, which every earlier reader ignores.

## Let CI hold the promise

- [x] The contract guard (`0.8.0/release-guards`, S): `node scripts/release.ts contract [base]` compares the tree with the last release and fails a release that is not a major when a rule turns on or rises in level (default or strict), a new rule does not start off, a rule name or alias disappears, a stable export disappears, a config key or enum value disappears, `reportVersion` changes, a baseline key disappears or the Node.js floor rises. It covers `@santi020k/pawl-policy`, package subpath exports and the CLI's commands and flags too, and runs on every pull request. It compares with the newest release tag, so it fails on 0.8.0 pull requests until `v0.7.0` is tagged.
- [x] Pack plugins at their floors on every release pull request (`0.8.0/release-guards`, S): `scripts/check-pack-plugins.ts floor`, which only the weekly canary ran. The newest plugins stay in the canary.

## Open before the 0.8.0 pull request

- [ ] Decide how a report reader treats a setup code it does not know. `readCheckReport` returns `invalid` for one, so a reader older than the CLI refuses a report with `config-outdated`, and every later setup code would do the same in 1.x. Options: each setup issue in the JSON report says whether it blocks, and readers use that for codes they do not know (changes the stable `SetupIssue` type, so it has to land before 1.0); keep the refusal and say on the versioning page that a new setup code needs a reader at least as new as the CLI; or raise `reportVersion` whenever a setup code is added.
- [ ] `.pawl/generated.json` is attested by the repository itself: a pull request that edits a config file and rewrites the record to match passes CI with a warning. The coding-agent guard asks before an edit to the record; for people, review catches it. A possible hardening: under `--since`, treat a changed record as stale.

## Housekeeping

- [ ] Delete the branches these replace once their work lands: `0.7.0/windows-required` (its fix is already on 0.7.0 as f687cdd), `0.8.0/sync-staleness` and `0.8.0/roadmap-small`.
- [ ] `improvement.md`, the rollout backlog from 2026-11-23, is fully shipped (every item landed in 0.5.0 to 0.7.0). It is not tracked; it can go.

## Belongs to 0.7.0, not here

These may break something, so they have to land before 0.7.0 ships or wait for 2.0:

- Confirm the choices the versioning page makes (a new rule starts off, guards may gain retired APIs in a minor, `agent` and `pretty` wording may change, Node.js lines drop only in a major).
- Look over `pawl --help`, every command's flags and the config reference for renames or changed defaults.

## Deferred

These go to [0.9.0](roadmap-0.9.0.md):

- `0.8.0/migrate-compact`: compare options with rule defaults and drop root levels that change nothing. It conflicts with the 0.7.0 migrate fixes, merges defaults only at the top level where ESLint merges them deeply, and has no tests yet.
- `0.8.0/oxlint-typed`: Oxlint's type-aware rules next to Biome. The branch holds only the generated rule data; the sidecar itself (toolset, config writer, `init`, the doctor, real-engine tests) is still to build.

## Closing the release

- [ ] Run `pnpm version-packages`, commit, then `pnpm release:check` and `node scripts/release.ts contract`.
- [ ] Run the independent pre-push review of the whole diff against `main`, then `pnpm ok`.
- [ ] Open the pull request with `gh pr create --template release.md`.
- [ ] After the Release run is green, check npm and GitHub, then delete the branch and this file.
