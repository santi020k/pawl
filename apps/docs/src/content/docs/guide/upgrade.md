---

title: Upgrading
description: Move a repo to a new pawl release, match the tool versions it expects, sync the config and handle new findings.
---

Read the release's notes in the [changelog](/changelog/) first. [Versioning and support](/reference/versioning/) describes the compatibility guarantees for 1.x. The steps below upgrade a repo to any release. When a repo moves across several releases, also read the section of each version it passes, newest first.

## Upgrade a repo

1. Install the new version. A repo that extends `@santi020k/pawl-policy` upgrades it in the same command, because the two packages share one version.

   ```sh
   npm install -D @santi020k/pawl@latest
   npm install -D @santi020k/pawl@latest @santi020k/pawl-policy@latest   # with the policy
   ```

   With pnpm it is `pnpm add -D` (`pnpm add -D -w` at the root of a workspace), with yarn `yarn add -D` and with Bun `bun add -d`.

   npm holds pawl's optional peers to their ranges, so under npm this stops with `ERESOLVE` when a tool the project has is older than the new release takes, such as ESLint 9.30 for pawl 0.6. Run the new release's upgrade first to see what it would install, then install pawl with those versions in one command:

   ```sh
   npx @santi020k/pawl@latest upgrade --dry-run
   npm install -D @santi020k/pawl@latest eslint@9 typescript-eslint@8
   ```

2. Run `pawl upgrade`. It installs each tool that the new release no longer takes, then runs `pawl sync`, so this step and the next are one command. `pawl upgrade --dry-run` shows what it would install.
   - Biome must match its exact peer version. Oxlint and `oxlint-tsgolint` can stay at any version within their peer ranges. When one of these three tools needs an upgrade, pawl installs the exact version it was built with.
   - Any other tool goes to the newest version of the major version it is on, such as `eslint@9` for ESLint 9.30, when that major version has one pawl takes. Only a tool whose major version has none moves to a new one, the nearest that pawl takes, and the plan says so: a new major version can change or remove rules, so read its release notes. Below 1.0.0, each minor version counts as a major version, as it does for `^`.
   - In a workspace, a tool goes into each package that declares it, in the dependency group it is in there, so no package keeps the old version. A tool that no package declares goes into the root.
   - Under npm, moving `eslint-plugin-vue` from 9 to 10 installs `vue-eslint-parser` 10 first, in a command of its own. Version 9 of the plugin brought the parser itself, version 10 takes it as a peer, and npm cannot swap both in one install. The other package managers get the parser in the same command as the plugin, since Yarn 1 installs no peers.

   To do it by hand instead, run `pawl doctor`. A release can move the Biome version pawl pins, or the range it takes for ESLint, Oxlint, Prettier or a pack's plugin. The doctor names each tool that does not match and the version to install:

   ```txt wrap
   Problem: @biomejs/biome 2.5.0 is not a version pawl works with (2.6.12). Install @biomejs/biome@2.6.12.
   ```

   Install Biome at that exact version:

   ```sh
   npm install -D --save-exact @biomejs/biome@2.6.12
   ```

3. Run `pawl sync`. It rewrites the files pawl writes from the policy where the new release writes them differently: the root `biome.json`, the rules in `.pawl/rules/`, `.oxlintrc.json` and the Prettier config. ESLint reads the policy live, so it has nothing to sync. A stale config normally makes `pawl check --ci` exit with code 2. A compatible Pawl update can keep using generated Biome, Oxlint and Prettier configs, including existing Biome guard files, while their contents and inputs match the previous release’s record. Commit `.pawl/biome-overrides.json`, `.pawl/oxlint-globals.json` and `.pawl/prettier-generation.json` alongside the files they describe when Pawl creates them. Running `pawl sync` updates the generated files and their records.

4. Run `pawl check`. A release that adds a rule, or makes one stricter, can report findings the baseline does not cover, and they fail like any new finding. Fix them, or run `pawl baseline` to accept them; the change to `.pawl/baseline.json` shows in review.

5. Commit `package.json`, the lockfile, the files `sync` rewrote and the baseline together.

## Keep Biome exact

Pawl works with one exact Biome version, because it reads a report format Biome may change between releases. Keep that version exact in `package.json`, `2.6.12` rather than `^2.6.12`, so that installing without the lockfile cannot pick a Biome the installed pawl does not take. `npm install --save-exact`, `pnpm add --save-exact`, `yarn add --exact` and `bun add --exact` all write it that way.

## Which version a repo runs

```sh
npx --no -- pawl --version
```

The `--` matters: without it, npx takes `--version` for its own and prints the version of npm. `pawl doctor` prints the version on its first line too, and `pawl doctor --format json` puts it in the report CI keeps.

## A policy package of your own

A company policy package, such as `@acme/pawl-policy`, extends pawl's standard, so a pawl upgrade reaches every repo that uses it. Upgrade pawl in the policy package's own repo first, run its tests, then publish a version of the policy that repos move to with step 1. Name `@santi020k/pawl` as a peer dependency of the policy, as `@santi020k/pawl-policy` does from 1.1, so that a package manager flags a repo whose pawl is older than the policy expects. See [The policy](/guide/policy/#a-shared-policy).

## Moving to 1.2

**Move Biome with pawl.** Pawl 1.2 works with Biome 2.6.12 exactly. While Biome 2.6.11 is installed, `pawl check` reports `engine-failed` and exits with code 2. Run `pawl upgrade` after installing pawl: it installs Biome 2.6.12 and syncs. Update pull requests from Dependabot or Renovate that only move pawl need the same step.

**Drop a workaround after `pawl migrate`.** Pawl now skips `eslint.config.before-pawl.*`, the backup a migration keeps. If you added it to `ignore`, you can remove that line. Set `defaultIgnores: false` if you do want it checked.

## Moving to 1.1

**Move Biome with pawl.** Pawl 1.1 works with Biome 2.6.11 exactly. While Biome 2.6.10 is installed, `pawl check` does not run Biome: it reports `engine-failed` and exits with code 2, with or without `--ci`. An update that only changes pawl's version, such as one from Dependabot or Renovate, therefore fails until Biome moves too. Run `pawl upgrade` after installing pawl, on such a branch too: it installs Biome 2.6.11 and syncs.

**Reformat type aliases.** Biome 2.6.11 writes a type alias, such as a union, on one line when it fits the line width. Where Biome formats the code, `pawl check` reports those aliases until `pawl fix` rewrites them. Commit the result with the upgrade.

**Install the policy with pawl.** `@santi020k/pawl-policy` 1.1 names `@santi020k/pawl` as a peer dependency. Install the two in one command, as step 1 shows. Under npm, installing a newer policy next to an older pawl stops with `ERESOLVE`; the other package managers warn.

**Drop the ESLint plugins the policy now brings.** `@santi020k/pawl-policy` 1.1 depends on [the ESLint toolkit](/guide/install/#the-eslint-toolkit), so a repo that extends it can remove from its `devDependencies` ESLint and the plugins the toolkit brings, and an override that turns `import/no-unresolved` off, which the policy now does. A plugin the toolkit leaves out, such as `@eslint/markdown`, stays the repo's own. The plugins are no longer optional peers of pawl, so a repo that installed one for a pack keeps it, and pawl loads it as before.

**Read reports from later releases.** From 1.1, `readCheckReport` accepts the setup codes and engine names a later 1.x release adds. Code that switches on `setup[].code`, `findings[].engine` or `engines` needs a default branch. See [JSON report](/reference/report/).

## Moving to 1.0

**Widen the version range.** A caret range such as `^0.9.0` does not take 1.0. Install the new major explicitly, together with the policy if the repo extends it:

```sh
npm install -D @santi020k/pawl@^1
npm install -D @santi020k/pawl@^1 @santi020k/pawl-policy@^1   # with the policy
```

**Sync after installing.** Pawl keeps a generated config that a newer release would write differently only when the config's record comes from a compatible release. A record written by 0.x does not cover 1.0, so `pawl check` reports such a config as stale, and with `--ci` the check fails with exit code 2. Run `pawl upgrade`, which syncs, and commit the result. An automated dependency update that only changes the version, such as one from Dependabot or Renovate, needs the same step on its branch.

## Moving to 0.9

**Check layered policies before upgrading.** In 0.8, enabling `strict` in any layer kept strict mode on, and the smallest `maxWarnings` in the chain set the warning budget. In 0.9, Pawl reads `extends` from left to right, then applies the project config. The last layer that supplies each setting wins. A layer that omits a setting inherits its value.

For example, if a team policy sets `strict: true` and `maxWarnings: 0`, a project that sets `strict: false` and `maxWarnings: 5` now uses ordinary rule levels and allows five new warnings. To keep the team's settings, remove the two project overrides. If another extended policy also supplies them, set the intended values explicitly in the project:

```json
{
  "extends": ["./team-policy.json", "./framework-policy.json"],
  "strict": true,
  "maxWarnings": 0
}
```

Locked rules keep their protected levels when strict mode changes. In CI, `--max-warnings` can tighten the merged policy's budget. After reviewing the layers, run `pawl sync` and `pawl check --ci` with the same flags your CI uses. See [How layers merge](/reference/config/#how-layers-merge).

## Moving to 0.8

**Set `no-empty` on its own.** Migration and the policy keep TypeScript's `@typescript-eslint/no-empty-function` apart from ESLint's `no-empty`. A policy that set `@typescript-eslint/no-empty-function` to configure empty blocks should set `no-empty` explicitly.

**Commit the generation records.** `pawl sync` now records what it generated, so a compatible update can keep using those configs until the next sync. It adds `.pawl/prettier-generation.json` next to the Prettier config. Commit it with `.pawl/biome-overrides.json` and `.pawl/oxlint-globals.json`, as step 3 says.

## Moving to 0.7

- **Imports that moved.** Code that imports one of the names that moved from `@santi020k/pawl` must import it from `@santi020k/pawl/internal`. Config files that use `definePolicy` or `eslint`, and the files `init` writes, need no change. See [API](/reference/api/).
- **Packs with Biome.** A policy with `engine: 'biome'` and `packs` fails `pawl check --ci` with `packs-inactive`. Remove `engine` and keep an `eslint.config.js` to run the packs next to Biome, or remove the packs.
- **Unbuilt workspace packages.** `pawl check` reports `workspace-unbuilt`, with exit code 2, where the code imports a workspace package that has not been built. Build workspace packages before the check. A pre-commit hook or a `--changed` check fails only when a staged or changed file imports one; build first in that hook, or map the package to its source.
- **Report readers.** A program that reads the JSON report with an older `readCheckReport` refuses the new setup codes `packs-inactive` and `workspace-unbuilt`. Update pawl there too.
- **Workarounds that are now the default.** Run `pawl sync` to bring `biome.json`, `.oxlintrc.json` and the presets up to date. A policy can then drop:
  - a `rules` entry added only so that `biomeOptions` were accepted;
  - an override that turned `useImportType` off again for `**/*.astro`;
  - `no-undef` turned off for a host's globals: list them in `globals` instead;
  - `options: { '@typescript-eslint/prefer-nullish-coalescing': [{ ignorePrimitives: { string: true } }] }` and `biomeOptions: { 'biome:style/useImportType': { style: 'auto' } }`;
  - a `testRunners.node` entry that only lists `node:test` files, where ESLint lints (keep it where Oxlint lints);
  - an override that turns `@next/next/no-img-element` off in packages that do not use Next;
  - a `NODE_OPTIONS=--max-old-space-size` setting, if half the memory is enough, and a `typescript-eslint` pin to 8.72.1 that only avoided a stack overflow.
- **Rules that changed.** To keep rejecting every `void`, set `options: { 'no-void': [{ allowAsStatement: false }] }`, or turn on `biome:complexity/noVoid`. To keep inline `type` specifiers, set `biomeOptions: { '@typescript-eslint/consistent-type-imports': { style: 'inlineType' } }` and the matching ESLint `fixStyle`.
- **Migrations that stopped.** `pawl migrate` now leaves out what the policy cannot say and lists it under "Left out" in `.pawl/migration.md`. If a migration stopped before, run `pawl migrate` again and review that section.

## Moving to 0.6

- **ESLint and plugin floors.** Pawl 0.6 takes ESLint 9.35.0 or later, up from 9.22.0, and `typescript-eslint` 8.15.0 or later, up from 8.0.0. Several pack plugins have a higher floor, and the ones that took any version now have one. `pawl doctor` reports an installed version below its floor as a problem, which also fails the doctor step of the workflow `init --workflow` writes. `pawl upgrade` installs the newer versions, on the major version each tool is on when it can. Under npm, install pawl 0.6 with them in one command, as step 1 shows.
- **Annotations in GitHub Actions.** In a GitHub Actions job, `pawl check` and `pawl fix` now use `--format github` when no format is given: annotations in a folded log group, then the plain report. If a step reads what pawl prints, give it the format it reads, or set `PAWL_FORMAT=pretty` on the step. See [Findings on the pull request](/guide/ci/#findings-on-the-pull-request).
- **The guard.** Run `pawl init --agents` again to add the hook that hands a change to the baseline, the policy or an engine config to you, for Claude Code and Codex. See [A guard on what the check allows](/guide/agents/#a-guard-on-what-the-check-allows).
- **A baseline that allows more.** `pawl check --since <ref>` now fails with `pawl/no-baseline-growth` when the branch's baseline allows more than the one on `<ref>`. A branch that records new findings on purpose, as after a plugin upgrade that adds rules, needs a commit with a `Pawl-Baseline: accept` trailer. See [A baseline that allows more](/guide/ratchet/#a-baseline-that-allows-more).
- **Retries, raised timeouts and fixed sleeps.** A baseline from 0.5 has no count of these, so they have no floor yet. Once `pawl check` passes, run `pawl baseline` and commit `.pawl/baseline.json` to start counting. On a branch checked with `--since`, that commit needs the trailer only if the baseline allows more of something else.
- **New findings a 0.5 baseline does not cover.** Some fixes in 0.6 make the check see more, so run `pawl check` after the upgrade and before you merge it:
  - With ESLint as the linter, the standard's rules now reach the scripts of `.vue`, `.svelte` and `.astro` files.
  - A project that moved back to Biome from Oxlint or Prettier has Biome's linter or formatter switched on again by `pawl sync`; before, they could stay off.
  - The baseline no longer accepts a parse error, even one a 0.5 baseline recorded. Fix the file, or the config that cannot read it.
  - An `eslint-disable` comment that switches off nothing is now `eslint:unused-disable-directive`, not `eslint:parse`, so a 0.5 baseline entry for it no longer matches. `pawl fix` removes the comment.

  Fix what you can, then run `pawl baseline` to accept the rest. On a branch checked with `--since`, that commit needs the `Pawl-Baseline: accept` trailer.
- **An engine older than pawl takes stops the check.** With an installed Biome, Oxlint or ESLint below the version pawl works with, `pawl check` exits 2 with one problem that names both versions, instead of running it. Run `pawl upgrade`.

## Agent hooks before 0.5

Before 0.5, `init --agents` wrote `npx pawl check --changed --format agent` for Claude Code and `npx pawl fix --changed` for Cursor. Claude Code does not show the model a hook's plain output, so Claude never saw those findings, and a plain `npx pawl` can download the unscoped `pawl` package, which is someone else's, in a clone that has not installed pawl yet. Run `pawl init --agents` again: it swaps those commands for `npx --no pawl fix --hook` in place, adds the stop hook and the pawl skill, and leaves your other hooks alone. `pawl init --hooks` and `pawl init` do the same for a pre-commit line and the editor tasks pawl wrote. See [Coding agents](/guide/agents/).

A baseline recorded before 0.5 has no test counts, so `pawl/no-weaker-tests` has nothing to compare against yet; `pawl check` says so. Once `pawl check` passes, run `pawl baseline` to start counting, and commit `.pawl/baseline.json`.

## Workspace Biome configs before 0.4

Biome 2.6.8 interprets inherited file patterns relative to a nested config. Earlier Pawl setup generated nested configs, which could change root policy ignores and overrides. New setup writes package domains and rules as root-scoped overrides instead.

If a workspace already has `biome.json` or `biome.jsonc`, Pawl refuses to run Biome until it is explicitly migrated. `sync`, `check` and `fix` preserve those files; they do not delete, rename or overwrite them. Review the nested configuration and its inherited settings. Preserve an original backup with a name other than `biome.json` or `biome.jsonc`, without replacing an existing backup. Move package rules into root policy overrides with root-relative file patterns, preserve custom parser and formatter settings in the root configuration, and remove the active nested config only after that review. Run `pawl sync`, `pawl doctor`, `pawl check` and the framework's own validation. Commit the reviewed migration and backup together.

A customized child configuration may need additional manual work. Do not widen policy globs or create a baseline to hide changed scope. Until the migration is verified, keep the existing release in production.

## Existing inline root overrides

Pawl cannot distinguish custom entries from older generated entries in an existing root `overrides` array. When the expected array changes, `sync` preserves the file and reports the conflict; `check` and `fix` stop with exit code 2 before running Biome. This also protects templates when a new package adds technology scopes.

Keep a backup outside Biome's active config filenames before reconciling. Move rule exceptions into root-relative `pawl.config` overrides, retaining their order and rule options. Keep custom parser or formatter overrides in a separate JSON configuration extended after the Pawl preset, and verify their precedence against the generated package scopes. Do not discard any entry until its replacement is accounted for. Only then remove the reconciled inline array, run `pawl sync`, and review the generated diff. Run `pawl doctor`, `pawl check`, and framework validation before committing the configuration and backup. Restore the backup and prior Pawl version together if qualification fails.
