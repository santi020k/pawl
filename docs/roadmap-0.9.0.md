# Roadmap for 0.9.0

<!-- cspell:words escapace Coolstead -->

0.9.0 is the last feature release before 1.0. It finishes the adoption work deferred since 0.6.0, starts the store reviews and freezes the docs, so that [1.0.0](roadmap-1.0.0.md) adds nothing. It adds and fixes only, and the contract guard from [0.8.0](roadmap-0.8.0.md) checks that on every pull request.

Tick an item when it lands on the release branch; move an item to "Deferred" when it leaves this release. Sizes are relative: S is a contained change in one layer, M touches several layers, L is a feature of its own.

## Branch setup

- [ ] After 0.8.0 is released, create `release/v0.9.0` from `main`. Feature branches are named `0.9.0/<topic>`.

## Adoption

- [ ] More Git hook managers (S to M): a lint-staged entry `init` writes, an edit to lefthook's YAML that keeps comments (today it only prints a note), and a local hook in `.pre-commit-config.yaml`. Husky stays as it is.
- [ ] More coding agents (S each): Windsurf and Devin hooks from `init --agents` (the hook reader already accepts their payloads), and Aider (`read: [AGENTS.md]` and `lint-cmd`). Each gets the stop hook and the guard where the agent has those events.
- [ ] `pawl fix --baseline` with a coding agent (M): fix the findings the baseline still allows, check again and shrink the baseline. It never grows the baseline and never weakens a rule.
- [ ] `migrate` compacts what it writes (M), from the parked `0.8.0/migrate-compact`: compare options with each rule's defaults merged as ESLint merges them (deeply), drop root levels that change nothing and report them, with tests against real ESLint and real plugin defaults, on top of the 0.7.0 migrate fixes.

## Stretch, or 1.1

- [ ] Oxlint's type-aware rules next to Biome (L), from the parked `0.8.0/oxlint-typed`: the toolset runs Oxlint beside Biome for the typescript pack's type-aware rules, the config writer, `init` and `add` install `oxlint` and `oxlint-tsgolint`, the doctor reports them, ESLint does not report the same rules twice, and a missing tsgolint is exit 2. Read the levels from the project's installed typescript-eslint, not a copy frozen at build time. If it is not done with real-engine tests by the time everything above has landed, it moves to 1.1: 0.9.0 is not held for it.

## Ready for the launch

- [ ] Validate both agent plugin manifests and install the plugin in Claude Code and Codex against the 0.9.0 CLI; submit the Claude and Codex store listings so their review runs during the bake. See [Plugin stores at v1](../CONTRIBUTING.md#plugin-stores-at-v1).
- [ ] Read every page under `apps/docs/src/content/docs/` against 0.9.0's behavior, and the drafts in [`launch-v1`](launch-v1/README.md), which were written during 0.5.0.
- [ ] Deprecate the `0.0.0` and `0.0.0-stage` placeholders on npm.
- [ ] Ask npm or escapace for the unscoped `pawl` name. Until it is granted, everything says `@santi020k/pawl`.
- [ ] The required checks on `main`'s branch protection match the CI jobs (Node 22, Node 24, Windows, the contract guard, the pack plugin floors).

## The bake

- [ ] When 0.9.0 is out, update every repository that uses pawl (Quality, Coolstead, Astro Doctor, Lumen and the website) and start the two weeks 1.0.0 waits for. A P1 bug is fixed in a 0.9.x patch and restarts the two weeks.

## Not before 1.0

`pawl lsp`, Oxfmt as a formatter, and approved and retired AI models in the policy are features of their own. They wait for 1.1 and later so the release 1.0 freezes has run for its two weeks unchanged.

## Closing the release

- [ ] Run `pnpm version-packages`, commit, then `pnpm release:check` and `node scripts/release.ts contract`.
- [ ] Run the independent pre-push review of the whole diff against `main`, then `pnpm ok`.
- [ ] Open the pull request with `gh pr create --template release.md`.
- [ ] After the Release run is green, check npm and GitHub, then delete the branch and this file.
