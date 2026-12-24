# @santi020k/pawl

## 1.2.0

### Minor Changes

- Works with Biome 2.6.12, up from 2.6.11. Run `pawl upgrade` after installing pawl: with another Biome, `pawl check` exits with code 2. The Oxlint version pawl installs is now 1.99.0; the supported range stays `>=1.94.0`.

### Patch Changes

- `pawl init --engine eslint` installs `@eslint/js` 9 in a project on ESLint 9. Version 10 takes only ESLint 10, so npm stopped the install.

- `pawl migrate`, `pawl add` and `pawl init` install a plugin version that takes the project's TypeScript or ESLint. On TypeScript 5 that is `@vitest/eslint-plugin` 1.6.27, since 1.6.28 needs TypeScript 6, and on ESLint 9 it is `eslint-plugin-astro` 1.7.0, since 2.0.0 needs ESLint 10. npm stopped the install before.

- `pawl migrate` asks for a supported version of a plugin the old shared config brought too old, such as `eslint-plugin-n` 16, which npm would keep. Under npm it installs the plugins after pawl, so a plugin that npm refuses no longer keeps pawl from being installed.

- `pawl migrate` adds the backup it keeps, `eslint.config.before-pawl.js`, to `ignore` in the new policy. The backup still imports the old shared config, so `pawl check` failed once that package was removed.

- `pawl migrate` no longer leaves a project it cannot check when the old config turns off a rule that its plugin has since removed, such as `@typescript-eslint/indent`. Turning a rule off in an override needs no plugin that has the rule.

- `pawl migrate --engine` and `--formatter` write the choice into the new policy. The command only printed a note asking you to add it, and until you did, `pawl check` ran Biome and reported its config as out of date.

## 1.1.0

### Minor Changes

- ESLint and the plugins of the packs can come from one package, `@santi020k/pawl-eslint`, the ESLint toolkit. Pawl looks for ESLint and each plugin in the project first, then in the toolkit: the project's own, or one that a package the project depends on brings, as `@santi020k/pawl-policy` now does. A project that extends that policy installs `@santi020k/pawl` and the policy and adds no ESLint plugin by hand. `pawl init` installs the toolkit in place of the plugins it brings; `pawl add`, `pawl doctor` and `pawl migrate` count what it brings as installed.

  The ESLint plugins are no longer optional peers of pawl. Package managers that install optional peers, or keep the ones an older lockfile resolved, no longer pull hundreds of plugin packages into a project that runs Biome alone. Pawl still checks each plugin against its pack's floor through `pawl doctor`. This does not break users: a project that installed its plugins keeps them, and pawl loads them as before.

- Pawl now works with Biome 2.6.11, exactly. Run `pawl upgrade` to install it and sync the generated config; until then, `pawl check` stops with a setup problem and exit code 2, also on a Dependabot or Renovate branch that changes only pawl's version. See [Moving to 1.1](https://pawl.santi020k.com/guide/upgrade/#moving-to-11). Biome 2.6.11 writes a type alias on one line when it fits the line width, so `pawl check` can report formatting in code that Biome 2.6.10 had formatted until `pawl fix` runs. The standard does not change: the nursery rules Biome added are not part of the catalog.

### Patch Changes

- Pawl now installs Oxlint 1.98.0 and oxlint-tsgolint 7.1.2000 when adding these tools or upgrading an out-of-range version. The rules and peer ranges stay the same.

- ESLint leaves locked rules that Biome enforces to Biome, so a project can lock `unused-imports/no-unused-imports` without installing the plugin just for that rule. Vue and Svelte components with TypeScript still use the TypeScript version of each locked rule that has one.

- Pawl checks for competing import sorters even when the ESLint toolkit provides the project's only copy of ESLint. This prevents ESLint and Biome from rewriting the same imports during a fix.

- `pawl doctor` and `pawl upgrade` check the versions of ESLint and plugins supplied by the toolkit. A version installed directly in the project still takes precedence. When TypeScript 7 is installed, Pawl can use the toolkit's TypeScript 6 API to check which config files belong to a TypeScript project.

- `pawl sync` now removes rules from `biome.json` when the policy drops them. It keeps track of which rules it wrote even if setup stopped partway through a config update.

- `pawl migrate` no longer seems to hang on a config with a block per workspace package, such as the one `projects` in `@santi020k/eslint-config-basic` writes: it compared every block with every earlier one for each rule. It now works out once which blocks share files, and reads such a config in under a second where it took minutes.

- `pawl init` in a pnpm workspace with a catalog installs what the catalog names from it, as `eslint@catalog:`, and writes `catalog:` in `devDependencies` with `--no-install`. Biome stays pinned to the version pawl takes.

- `pawl init` and `pawl migrate` now explain how to convert a legacy ESLint config. To keep your rules, run `npx @eslint/migrate-config .eslintrc.json` with your own filename. For `eslintConfig` in `package.json`, use `package.json` as the filename and rename the generated `package.mjs` to `eslint.config.mjs`. Review the flat config, then run `pawl migrate` with ESLint 9.35 or later. The "Left out" note for scoped parsers and globals now names the correct policy keys, `detect` and an override's `globals`.

- `readCheckReport` accepts setup codes and engine names that a later 1.x release adds. With an unknown setup code, exit `2` indicates a setup problem. Outside CI, it also means the check was blocked, so the parser rejects a claim that the baseline can shrink. Other exit codes must still match the report. Setup codes and engine names must still look like `biome-missing` or `swift-format`.

  This is backward compatible. Every report that 1.0.0 accepted reads the same. A `switch` on `setup[].code`, `findings[].engine` or `engines` should have a default branch for names this release does not list.

- `pawl check` is faster: on pawl's own repository it takes about 40% less time. Its own scans, the count of tests and the search for comments that switch checks off now run while the engines do, in place of after them; a fix still waits for the engines, since they write the files. The check starts Biome's native binary directly, as `formatFiles` already did, without starting Node for Biome's launcher; it runs the launcher when `BIOME_BINARY` is set, and when the only binary in reach is not of the launcher's own version, which `formatFiles` now checks too. Detection reads only the test files that spell `node:test` for an import of it, and the hidden-character scan skips text that is all ASCII. Nothing a check reports changes.

## 1.0.0

### Major Changes

- Adopt the 1.x compatibility policy for the CLI, public API, policy files, baseline and machine-readable reports. New catalog rules start off in both ordinary and strict mode during 1.x. The internal entry point can change in any release.

  The root entry adds the `PolicyLayer` and `CheckProgress` types. ESLint integrations can use `EslintIntegrationOptions` for all shared options, including plugin roots and explicit plugins. These additions preserve existing calls. The JSON report reader now rejects a non-boolean `testsUncounted` field as malformed. Valid reports remain compatible.

  Projects using a 0.x caret range must update their dependency range to take 1.0. Upgrade Pawl and its shared policy together. Projects upgrading from before 0.9 should review the change to strict mode and warning-budget precedence in the upgrade guide.

## 0.9.0

### Minor Changes

- Add a composable accessibility policy for React web projects with checks for accessible names, descriptive links, focus visibility to assistive technology, semantic elements and document language. Biome also checks mobile zoom in HTML, inline SVG titles and CSS font fallbacks.

  The public rule definition gains an optional `optIn` field. Existing configs remain compatible.

- Add an optional MDX lint pack. Sample MDX, JSONC, JSON5 and GraphQL files during ESLint migration. Migrate Storybook story globs and leave Perfectionist import and export sorting to Biome. Support Jest projects that provide their runner version through installed Jest types. Recognize Jest and Cypress globals in their test files during migration and allow Cypress command assertions.

- **Breaking policy behavior:** The last policy layer that specifies `strict` or `maxWarnings` wins. Projects that previously relied on an earlier layer enforcing strict mode or a lower warning budget should put those settings in the final layer. Locked rules keep their minimum levels when strict mode changes.

- Preview the full migration report with `pawl migrate --dry-run --format markdown`. Scoped comparisons list the target and resolved ESLint settings for every remaining lower level or different option. The release check also detects removed or reassigned rule names and aliases on compatible release lines. The public API is unchanged.

  The CLI help also clarifies the `-y` alias and how `--no-baseline` treats an existing baseline.

### Patch Changes

- Update the required Biome version to 2.6.10. Run `pawl upgrade` to align the installed engine with the preset. New Oxlint setups use Oxlint 1.97.0 and oxlint-tsgolint 7.0.2009.

- Keep type-aware ESLint overrides on TypeScript files when migrating component projects. Preserve Nuxt rules loaded through a shared config. Install the Vue parser alongside its plugin and retain compatible plugin versions discovered in shared configs. NestJS migrations support the 6.18 plugin used by eslint-config-basic and enable the Swagger file-upload rule on versions that provide it.

- Keep the plugins needed by migrated ESLint rules installed after removing the old shared config. Resolve nested rule names such as `n/no-unsupported-features/node-builtins` through the same namespace as ESLint. The optional plugin package list on the ESLint plan is backwards compatible.

- Run SwiftLint checks and fixes with the selected macOS Command Line Tools when using their Swift compiler.

## 0.8.0

### Minor Changes

- Compare TypeScript declaration files during ESLint migration so rules specific to declarations carry over in large scoped configurations.

  Stop expanding ignore patterns once they exceed the migration limit and report them for manual review.

  Add `pawl migrate --existing-files-only` to compare the old config on existing project files and skip stand-ins for future scopes. The default still compares both. This addition is backward compatible.

  Finish first-time migrations when Pawl is running from outside the project. Setup now reuses the migrated policy before installing local dependencies and lists each missing rule and plugin requirement once.

  Publish the baseline JSON schema at `@santi020k/pawl/baseline.schema.json` for editors and tools.

  Keep TypeScript's empty-function rule independent of ESLint's empty-block rule during migration. Policies that used `@typescript-eslint/no-empty-function` to configure empty blocks should set `no-empty` explicitly.

  Try package-specific overrides when a broader migration override has no effect. The migration report now identifies pairs of rules and files with a lower severity or different options.

- Record fingerprints of the inputs and contents of the Biome, Oxlint and Prettier configs and Biome guard files Pawl generates. After a compatible Pawl update, checks can use those files until the next sync. Conflicting edits to managed settings and changes to policy inputs still produce a setup diagnostic when the config is stale. Older ownership records continue to work and gain the fingerprints the next time Pawl writes the corresponding files.

### Patch Changes

- Reject unsupported dry runs before touching project files. A baseline requested with file paths, `--changed`, `--since` or `--scope` now exits with a usage error instead of recording the whole project.

  Reject file scopes passed to project-wide setup commands before applying their plans.

  Show the supported preview and installation flags in command-specific help for `sync` and `add`.

## 0.7.0

### Minor Changes

- Close gaps found moving a large monorepo to Biome.
  
  - `pawl fix` checks with Biome that every file it changed still parses. A file a fix left unparsable is put back as it was and reported as `pawl/fix-rolled-back`; the other files keep their fixes. The standard also stops applying Biome's fix for `style/noNegationElse` (`unicorn/no-negated-condition`), which joined an unbraced `if (!a) b()` / `else c()` without semicolons into a line that does not parse. The rule is still reported.
  - The standard also stops applying Biome's fix for `complexity/noUselessUndefined` (`unicorn/no-useless-undefined`): it deleted the `undefined` of `return undefined`, which TypeScript's `noImplicitReturns` then refused. The rule is still reported.
  - A level or `biomeOptions` the policy gives at the top level for a rule the standard turns off in Vue, Svelte and Astro files, such as `useImportType`, no longer turns it back on there. Biome cannot see what the template uses, so it rewrote a value import the template needs into `import type`. Only an override that names those files turns such a rule on for them.
  - A parse error in an Astro file whose frontmatter has a line that is `---` inside a template literal, a string or a comment now says so: Biome ends the frontmatter there. `pawl doctor` names those files. Move such text into a `.ts` module and import it.
  - New `formatFile(path, content)` and `formatFiles([{ path, content }])` format text with the project's Biome config, by each file's language, for code generators. They reject with a clear message when Biome is not installed, and with the path of a file Biome cannot format.
  - `biomeOptions` for a `biome:group/name` rule no longer needs a level. With none anywhere in the policy, the rule runs at Biome's own default severity, and an override can give options without `rules`.
  - New `globals` option, at the top level and in overrides: a list of names, or a map to `'readonly'` or `'writable'`. Biome, Oxlint and ESLint take them; where two overrides with `globals` match the same file, the names add up in all three.
  - `pawl doctor` notes HTML files with custom elements, which Biome's HTML rules `noInteractiveElementToNoninteractiveRole`, `useSemanticElements` and `useAriaPropsSupportedByRole` read as interactive native elements, and the troubleshooting guide gives the override to turn them off for those files.
  
  Nothing breaks: the new exports and options are additions, and a policy that gave a `biome:` rule both a level and options works as before.
  
  Migration: run `pawl sync` to bring `biome.json`, `.oxlintrc.json` and the presets up to date. A policy can drop a `rules` entry it added only so that `biomeOptions` were accepted, and an override that turned `useImportType` off again for `**/*.astro`, and use `globals` in place of turning `no-undef` off for a host's globals.

- Say when packs do nothing, keep config backups out of git, and check only the root files of a workspace.
  
  - **Packs that do not run.** When the policy names `packs` but ESLint does not run, because the policy sets `engine: 'biome'` (Biome only) or the repo has no flat ESLint config, `pawl check` and `pawl fix` report the setup problem `packs-inactive`, `pawl sync` and `pawl init` note it, and `pawl doctor` lists the packs on a `Packs` line, as a coverage note and in `inactivePacks` of `--format json`, without failing. It is a warning: the exit code does not change, except with `--ci`, which fails on any setup drift.
  - **Config backups.** `pawl init`, and `pawl sync` once it keeps backups in `.pawl/backups/`, add `.pawl/backups/` to the root `.gitignore`. Pawl appends that one line only when no line covers it yet, leaves every other line as it is, and leaves a `.gitignore` that takes `.pawl` back in alone with a note.
  - **`--scope root`.** `pawl check --scope root` and `pawl fix --scope root` look only at the files outside every workspace package (from `pnpm-workspace.yaml` and the `workspaces` of `package.json`), such as root scripts and config that can be checked before any package is built. The scope narrows `--changed`, `--since` and a list of files too. The library takes it as `check({ scope: 'root' })`.
  
  Migration: a policy with `engine: 'biome'` and `packs` now fails `pawl check --ci` with `packs-inactive`. Remove `engine` and keep an `eslint.config.js` to run the packs next to Biome, or remove the packs. A program that reads the JSON report with an older `readCheckReport` refuses the new setup code; update pawl there too.

- ESLint runs that need type information are sturdier on large repos.
  
  - ESLint starts with a larger heap: `--max-old-space-size` set to half the memory it can use (a container's limit when there is one), from 2 GiB up to 16 GiB but never more than three quarters of that memory, unless `NODE_OPTIONS` already sets it or that would be no larger than Node's own default heap. When it still runs out of memory, the setup problem says so and what to do, instead of "terminated by SIGABRT".
  - A setup problem for an ESLint that could not lint shows the first lines of what it printed and a few stack frames, and counts the lines it cut, instead of the whole stack trace.
  - The `typescript` pack turns off `@typescript-eslint/no-unsafe-class-instance-assignment`, which typescript-eslint 8.73.0 added to `strictTypeChecked` and which can overflow the stack and stop ESLint. A policy can turn it back on; `pawl doctor` then lists a warning on a `Coverage` line while the installed typescript-eslint has the problem, without failing. When ESLint crashes with "Maximum call stack size exceeded", the setup problem names the rule.
  - In a workspace, when ESLint, or Oxlint with `oxlint-tsgolint`, runs rules that need type information and a package other packages depend on has not built the declaration files its `types`, `typings` or `exports` name, that engine does not run. `check` reports one `workspace-unbuilt` setup problem that lists the packages and files to build, and exits with 2, rather than thousands of `no-unsafe-*` findings. `pawl doctor` reports it too. A whole-repo check always stops there. A narrowed check (`--scope root`, `--changed`, `--since`, named files, or the Git hook) only stops when a file it checks reaches one of those packages: by an import of it that resolves to nothing, through a workspace package whose scripts import one among its runtime dependencies (not `devDependencies`), or through relative imports, tsconfig `paths` aliases and `#` subpath imports, followed up to 2,000 files or 20 MiB, past which it stops. A module a tool provides, such as `astro:content` or `$app/stores`, does not stop it. Whether a package needs a build is decided per imported entry point: every import of it, `name` or `name/subpath`, including `import()`, `require()` and `/// <reference types>`, in the files the engine's type-aware rules lint (TypeScript files for ESLint, JavaScript too for Oxlint, not components) and the scripts they import by relative path, outside comments, by a file whose package declares it, in the package itself or wherever Node finds it, is resolved as the importing file sees it, under the tsconfig that owns the file (the referenced project that includes it, under a solution `tsconfig.json`), the files that tsconfig extends, TypeScript's default resolution for its version (bundler from TypeScript 6 on), and the mode of that import. A package needs a build when one of those imports finds no source or declaration file, or only JavaScript for an entry that declares types; an entry point nothing imports, a condition the importer does not match, a stylesheet, JSON file, image or `.astro` component, a bundler query such as `?url`, a subpath exported as `null`, a built package an install has not linked yet, and a package in a project the importer's tsconfig references, whose source the language service and `oxlint-tsgolint` read, do not count. Pawl asks the project's own `typescript` when it has an API pawl can call, and otherwise, as with TypeScript 7, which has none, applies the same rules itself: `paths`, then the package's `exports` entry for the subpath, matched with `types`, `types@` ranges that fit the installed TypeScript, `import` or `require`, `node`, `default` and `customConditions`, each condition and array entry tried in turn as TypeScript does, and `typesVersions` for a package without `exports`. A whole-repo check reads every script for those imports, up to 20,000 files or 200 MiB; past that, every subpath that leads to a script, of each package another one declares, must resolve for it. The setup problem lists the imports that fail and the missing type files, including the declaration next to `main` of a package that declares none.
  - `pawl doctor` no longer exits with 2 for warnings: packs the policy names that do not run (`packs-inactive`) and a rule that can crash in the installed plugin are listed on `Coverage` lines and in `limitations` of `--format json`, not in `problems`. `pawl check` already exits 0 for `packs-inactive` without `--ci`.
  - Config files at the root that no tsconfig includes, such as `vitest.config.ts` or `playwright.config.mts`, go to typescript-eslint's default project (`allowDefaultProject`), up to its limit of 8 files, so they parse and keep the rules that need types. Past the limit they are linted without those rules. `pawl doctor` lists them.
  - The check that no real folder is named like a processor's virtual files, such as `component.vue/`, no longer walks the folders pawl skips: those the defaults, the root `.gitignore` or the policy's `ignore` leave out. A repo with tens of thousands of ignored folders, such as build output or agent worktrees, no longer fails with "Cannot verify processor output scopes within the directory scan limit". A `!` pattern that can bring files back from an ignored folder keeps it in the walk, and the limit still applies to the folders that are walked.
  
  Migration: remove a `NODE_OPTIONS=--max-old-space-size` workaround if half the memory is enough, and a typescript-eslint pin to 8.72.1 that only avoided the stack overflow. Build workspace packages before `pawl check` where it now reports `workspace-unbuilt`. A pre-commit hook or `--changed` check fails with exit code 2 only when a staged or changed file imports an unbuilt package; build first in that hook, or map the package to its source. A program that reads the JSON report with an older `readCheckReport` refuses the new `workspace-unbuilt` setup code; update pawl there too.

- `pawl migrate` now migrates ESLint configs built with `defineConfig({ projects })` from `@santi020k/eslint-config-basic`, and other flat configs with `basePath` or local `ignores`, instead of stopping with "basePath and local ignores are not supported".
  
  - An entry with a `basePath` becomes an override for that folder, and the ignores of a project folder's `.gitignore` become `ignore` patterns written from the root.
  - What the policy can't say is left out instead of stopping the migration: scoped parser, globals, settings and processors, local ignores, scoped formatting rules, two names of one rule in one entry, and options that depend on the file. `.pawl/migration.md` lists each one under "Left out" with what to do, and `migrate` says the migration is partial.
  - Repeated workspace entries are folded away, so each project keeps only the rules it changes.
  - A config with more than 24 file-scoped entries is compared by its effect instead of replayed. `migrate` lints one file of each kind in each package, and in each `scripts`, `tests` or similar folder, with the old config and with pawl. It keeps only real differences, as root `rules` and a few overrides by package or kind of file, and checks that no sampled file ends up looser. Files the old config ignores are never samples; a folder whose first 50 files it ignores is listed for review instead. The report counts what matched, what was kept and why.
  
  - New `pawl migrate --adopt-standard` (`adoptStandard` in `planMigrate`) keeps only what pawl would not enforce. It takes pawl's standard where both run a rule at different levels, and for rules the old config turned off. The report lists the adopted rules. Without the flag, `migrate` behaves as before.
  - An override that changes nothing, because pawl turns the rule off or renames it after the policy, is no longer written. The report names those rules.
  
  Migration: nothing to change. If a migration was stopped by one of these errors before, run `pawl migrate` again and review the "Left out" section of the report.

- The package now has two entries, so it is clear which exports semantic versioning covers.
  
  - `@santi020k/pawl` keeps what config files, policy packages and tools that run pawl use: `definePolicy`, `eslint`, `eslintPlan`, `eslintPlanFor`, `check`, `exitCode` and the exit codes, `formatJson`, `readCheckReport`, `defaultPolicy`, `loadPolicy`, `resolvePolicy`, `mergeLayers`, `effectiveRules`, the rule catalog (`RULES`, `getRule`, `findRule`, `canonicalName`, `GATED_TAGS`), `VERSION`, the formatter API for code generators (`formatFile`, `formatFiles`) and their types, including `GlobalsInput` and `GlobalAccess`. From 1.0, only a major release changes these.
  - `@santi020k/pawl/internal` has the rest: the setup planners and `applyPlan`, detection, the engine configs, the baseline functions, the doctor, `explainRule`, the pack catalog, `satisfies`, `analyzeLintTraversal`, `analyzeTaskReachability` and the other output formats, including `format`. Any release may change them.
  
  **Breaking:** code that imports one of the names that moved from `@santi020k/pawl` must import it from `@santi020k/pawl/internal`. Config files that use `definePolicy` or `eslint`, and the files `init` writes, need no change. The docs have a new [Versioning and support](https://pawl.santi020k.com/reference/versioning/) page with what 1.0 will keep stable.

- Resolve rules of the standard that contradicted each other or misfired.
  
  - `void promise` works for a promise started on purpose. `@typescript-eslint/no-floating-promises` already accepts it, but `no-void` (Biome's `complexity/noVoid`) rejected it. `no-void` now allows `void` as a statement (`allowAsStatement: true`) under ESLint and Oxlint, and the standard no longer turns on Biome's `noVoid`, which has no such option.
  - `@typescript-eslint/prefer-nullish-coalescing` ignores strings (`ignorePrimitives: { string: true }`), as `@santi020k/eslint-config-basic` did: `label || 'Untitled'` replaces an empty string on purpose. The option also reaches the level the TypeScript pack's preset gives the rule.
  - `@typescript-eslint/consistent-type-imports` keeps `import type` for an import of types only. Biome's `useImportType` now uses `style: 'auto'` instead of `inlineType`, and ESLint's fix uses `separate-type-imports`. Under `verbatimModuleSyntax`, `import { type X } from 'mod'` still loads `mod` at runtime.
  - Vitest's and Jest's ESLint rules, such as `vitest/no-import-node-test` and `vitest/expect-expect`, leave `node:test` suites alone. Pawl finds the test files (`*.test.*`, `*.spec.*`, `test/`, `__tests__/`) that import `node:test` when the repo depends on Vitest or Jest. A runner named in `testRunners` still gets exactly its files, and `testRunners.node` takes the place of detection. Oxlint keeps Vitest's and Jest's rules out of the `testRunners.node` files only, so its committed config does not change with each new suite; `pawl doctor` points at detected `node:test` files Oxlint still checks.
  - In a monorepo, a pack the policy names in `packs`, such as `next`, runs only in the workspace packages whose `package.json` depends on its framework, as a pack that switches on by itself already did. It stays repo-wide when the root depends on the framework or no package does.
  
  Migration: remove workarounds that are now the default, such as `options: { '@typescript-eslint/prefer-nullish-coalescing': [{ ignorePrimitives: { string: true } }] }`, `biomeOptions: { 'biome:style/useImportType': { style: 'auto' } }`, a `testRunners.node` entry that only lists `node:test` files (ESLint only; keep it where Oxlint lints), and an override that turns `@next/next/no-img-element` off in packages that do not use Next. To keep rejecting every `void`, set `options: { 'no-void': [{ allowAsStatement: false }] }`, or turn on `biome:complexity/noVoid`. To keep inline `type` specifiers, set `biomeOptions: { '@typescript-eslint/consistent-type-imports': { style: 'inlineType' } }` and the matching ESLint `fixStyle`.

### Patch Changes

- A `pawl sync` that stops part way can no longer leave a policy global in `biome.json` or `.oxlintrc.json` looking like the project's own. Pawl records the globals it owns before writing the config, and the check reports the config stale until the record matches the policy, even when only the root globals changed. Oxlint's record, like Biome's, is refused when `.pawl` is a link or leads outside the project.
- `pawl migrate` keeps the `!` re-inclusions of the old config's ignores, in order, instead of dropping them. Before, `generated/**/*` then `!generated/keep.js` migrated as `generated` alone, so pawl skipped `keep.js`, which ESLint checked. A re-inclusion ESLint ignores, because an earlier pattern skips the whole folder, as `vendor/**` does for `!vendor/own.js`, is left out as before.

## 0.6.0

### Minor Changes

- Findings show where people read them in CI: on their line in the pull request, and in code scanning.

  - `--format github` prints a GitHub Actions annotation for each new finding, with its file, line, column, rule and fix, so it shows on that line in the pull request. Setup problems and the warning limit show on the run; in CI every setup problem is an error. The annotations sit in a log group that GitHub folds away, and the plain report follows, so the log reads as before.
  - In a GitHub Actions job, `pawl check` and `pawl fix` now use `--format github` when no format is given, so a workflow written by an earlier version also puts each new finding on its line in the pull request. A coding agent that runs pawl there still gets `agent`, and `--format` and `PAWL_FORMAT` still win. If a step reads what pawl prints, name the format it reads, or set `PAWL_FORMAT=pretty` on the step for the plain report alone.
  - `--format sarif` prints the new findings as SARIF 2.1.0, the format GitHub code scanning and other code-scanning tools read. Each finding is a result with its rule, level and location, and each rule from pawl's catalog carries its summary and its fix. Setup problems are notifications of the run, and `executionSuccessful` is false when the check could not complete. Upload the file with `github/codeql-action/upload-sarif`; the [CI guide](https://pawl.santi020k.com/guide/ci/#code-scanning-with-sarif) has the steps and the permissions.
  - Findings the baseline allows are left out of both formats.
  - Under GitHub Actions, both formats name files from the root of the repository the job checked out, also when pawl runs in a folder below it. SARIF percent-encodes the characters a URI cannot hold, such as spaces, `#` and `?`, and the plain report after the annotations cannot start a workflow command, whatever a finding's message says.
  - The workflow `init --workflow` writes runs `pawl check --ci --format github`.
  - The API gains `formatGithub`, `formatSarif` and the `CiOutputOptions` type. `OutputFormat` takes `github` and `sarif`, and `format` takes the `ci` and `base` options. Nothing is removed, but code that handles every `OutputFormat` by name needs a case for the two new ones.

- `pawl upgrade` installs the tool versions this pawl works with, then syncs the config files. Run it after you move to a new version of pawl.

  It installs each tool that is installed and outside the versions pawl works with, as `pawl doctor` reports them. Biome, Oxlint and `oxlint-tsgolint` go to the exact version pawl is built for. ESLint, Prettier, `typescript-eslint` and the plugins of the packs the policy names go to the newest version of the major version they are on, such as `eslint@9` for ESLint 9.30, when it has one pawl works with; only a tool whose major version has none moves to a new one, the nearest pawl works with, and the plan says so. It uses the project's own package manager, and runs `pawl sync` once the new versions are in place. `--dry-run` shows what it would install and changes nothing, and `--no-install` only syncs. A tool that is not installed is left to `pawl add` and `pawl init`, and Node to you.

  - In a workspace, a tool goes into each package that declares it, in the dependency group it is in there, and into the root only when no package declares it. A package with no name, which no install command can point at, gets a note with what to install there.
  - Moving `eslint-plugin-vue` from 9 to 10 also installs `vue-eslint-parser` 10, which the plugin takes as a peer from version 10 on. Under npm it goes first, in a command of its own, because npm cannot swap the plugin and the parser its old version brought in one install and stops with `ERESOLVE`.

- A guard on the baseline, so neither a coding agent nor a branch can make the check allow more without a person deciding it.

  - `init --agents` adds a hook that runs before each tool, `PreToolUse`, for Claude Code and Codex. When the agent is about to edit `.pawl/baseline.json`, the policy or an engine config, run `pawl baseline`, or run a command that writes the baseline, Claude Code asks you first and shows what the call would change. Codex cannot ask yet, so the hook refuses a change to the baseline, says why, and lets an edit to the policy or an engine config through. Run `pawl init --agents` again to add the hook next to the ones pawl already wrote.
  - A git command that restores a folder or a pattern, such as `git restore .` or `git checkout main -- .`, counts as a change to the repository's baseline when the folder holds it, and to the policy and engine configs directly in that folder; a config in a package below it is not looked for. `git -C <path>` is read from that path. A write after a `cd` or `pushd` in the same command, as in `cd .pawl && printf '{}' > baseline.json`, is read from the folder it moved to.
  - The hook runs `npx --no pawl check --hook`, the stop hook's command: pawl reads which event it is from the hook's input. It loads no project and runs no engine, so a tool call that changes none of those files goes through at once.
  - Copilot and Cursor get no guard. Copilot refuses a tool when a hook before it fails, as `npx --no pawl` does in a clone before the install, so the guard would stop every tool there. Cursor has no hook before an edit that can ask. `pawl check --hook` still reads Copilot's own `preToolUse` input, for a hook you set up by hand.
  - `pawl check --since <ref>` also fails with `pawl/no-baseline-growth` when `.pawl/baseline.json` allows more than it does where the branch left `<ref>`: more findings or disable comments in a file, fewer assertions, more skipped tests or more retries, raised timeouts and fixed sleeps in a test file, or a test file it no longer counts. A branch that records its first baseline counts too. To accept it, a person adds a `Pawl-Baseline: accept` trailer to any commit on the branch. Set the rule to `off` in the policy to turn it off.

- The test ratchet also counts what can make a flaky test pass now and then instead of fixing it, so a test cannot be kept green with a retry or a longer wait:

  - a retry: `retry: 2`, `retries: 2`, `test.retry(2)`, `jest.retryTimes(2)`, `this.retries(2)`;
  - a raised timeout: a `timeout` option, `jest.setTimeout`, `test.setTimeout`, `test.slow()`, or a number after the test's function;
  - a fixed sleep: `waitForTimeout`, `cy.wait(500)`, `setTimeout(resolve, 500)`, `sleep(500)`.

  A test file with more of those lines than the baseline recorded fails as `pawl/no-weaker-tests`. A `timeout` on an assertion that retries, such as `expect(...).toBeVisible({ timeout })` or `waitFor(..., { timeout })`, is how to wait well and does not count. A baseline from an earlier version has no count for these yet: once `pawl check` passes, run `pawl baseline` and commit `.pawl/baseline.json` to start counting. In the API, `TestCounts` has an optional `masks`.

### Patch Changes

- `pawl upgrade` in a workspace moves each package by its own version. A package whose own copy of a tool is one pawl works with, such as ESLint 10 next to a root on ESLint 8, is left out of the install instead of being moved back to the root's major version. A package with an older copy of its own is moved even when the root's copy is one pawl works with.

- The test ratchet counts a `timeout` or a `retry` only where it configures the test runner. An object in a test's body that names one, such as test data for code with its own timeout, no longer counts as a mask and cannot fail `pawl/no-weaker-tests`. A number after a closing `}` counts as a raised timeout only after a call of the test runner, and as a fixed sleep after `setTimeout`, not after an object or a callback passed to other code. A `.retry(n)` or `.retries(n)` counts only on the test runner or Mocha's `this`, not on the code the test calls, such as SuperAgent's `request.get(url).retry(3)`.

- `pawl sync`, `pawl upgrade`, `pawl add` and `pawl doctor` started in a package of a monorepo, or in a folder such as `src`, now work on the root pawl was set up in, as `pawl check` does. Before, they could write a `biome.json` into the package, which Biome reads as a second root config, and install the tools there. Outside a git repository every command now stays in the folder it starts in, as the docs said; a config in a folder above it, such as the home folder, no longer counts.

- `pawl upgrade` puts a workspace package in the install command only when its name is one npm accepts and cannot be read as a flag, and a Bun folder only when it is a plain path, because the command runs in a shell on Windows. Any other package gets a note with what to install there.

- Where Biome or Oxlint is the linter and the policy names the `javascript` or `typescript` pack, as `pawl migrate` writes it, ESLint leaves off the rules the linter already enforces. It ran them at the level the plugin's preset gave them, so `pawl check` reported a `debugger` or an unused variable twice, and a rule the policy turned off, such as `@typescript-eslint/no-non-null-assertion` after a migration, still failed under ESLint.

- Where Biome is the linter, a duplicate key in a `.json` or `.jsonc` file is reported once, by Biome. The JSON pack reported it again as `jsonc/no-dupe-keys`; it still checks `.json5` files, which Biome does not read. The same goes for the rules of a plugin's own preset that Biome or Oxlint enforces, which the Vue, Svelte, Astro and format packs left on: a one-word Vue component name was reported by both Biome and `vue/multi-word-component-names`. A rule the standard holds back in the fast linter as unstable keeps the level the plugin's preset gives it. That includes the TypeScript preset's rules, such as `@typescript-eslint/no-floating-promises`, which Biome holds back as nursery rules: they still run in ESLint.

- A project that moves its linting or formatting back to Biome, from Oxlint, ESLint or Prettier, is checked again. Pawl had written `"enabled": false` for Biome's linter or formatter into biome.json, and kept it after the policy changed back, while `pawl doctor` said biome.json was in line with the policy: Biome then linted or formatted nothing, and the check passed. A biome.json that switches off what the policy has Biome do is now out of date, `biome-config-stale`, and `pawl sync` switches it on again.

- `pawl check`, `pawl fix` and `pawl baseline` work from a package folder of a monorepo, or from any folder below the root such as `src`. Pawl looked for its config in the folder it started in, so in a package it said "No biome.json found. Run pawl init" while the root had one, and `pawl baseline` would have written a second baseline there. It now runs from the nearest folder above, in the same git repository, that has pawl's policy, its baseline or an engine config, as at the root, and takes the files you name from the folder you are in: `pawl check .` checks that package only. The hooks of coding agents started in a package do the same.

- With ESLint as the linter, the standard's rules for scripts reach the scripts of `.vue`, `.svelte` and `.astro` files, through the parser the Vue, Svelte and Astro packs set up. A `debugger`, a `var` or an `==` in a `<script setup>` or an Astro frontmatter passed the check before. In a TypeScript project typescript-eslint's rules run there as in a `.ts` file, except the ones that need type information, since a component has no TypeScript program; policy overrides and locked rules reach those scripts the same way. Where Biome is the linter, the rules it enforces stay Biome's there too.

- `pawl sync --dry-run` with nothing to sync says "Config files are up to date." instead of printing two blank lines before "Dry run. Nothing was changed.". The dry runs of `sync`, `add` and `upgrade` no longer start with a blank line when they have nothing to list, nor print two in a row when there are no notes.

- The oldest versions pawl declares for ESLint, `typescript-eslint` and the pack plugins are now ones that work with it. Each was found by running every pack against its plugin at that version, with ESLint at its own floor. `pawl doctor` reports an installed version below its floor as a problem, which also fails the doctor step of the workflow `init --workflow` writes. Run `pawl upgrade` to move it.

  - ESLint is now `>=9.35.0`, up from `>=9.22.0`: the standard uses `no-unassigned-vars` and `preserve-caught-error`, which ESLint added in 9.27 and 9.35, so an older ESLint stopped because it could not find them.
  - `typescript-eslint` is now `>=8.15.0`, up from `>=8.0.0`: older versions crash in `no-unused-expressions` under ESLint 9.35.
  - Plugins that lacked rules the packs set, or did not load, have a higher floor: `@eslint-react/eslint-plugin` 4.2.1, `@darraghor/eslint-plugin-nestjs-typed` 7.4.0, `eslint-plugin-astro` 1.0.3 and `eslint-plugin-i18next` 6.1.0.
  - The nine plugins that took any version now have a floor: `eslint-plugin-solid` 0.14.1, `eslint-plugin-lit` 1.12.0, `@tanstack/eslint-plugin-query` 5.43.1, `eslint-plugin-compat` 6.0.0, `eslint-plugin-depend` 1.0.0, `eslint-plugin-toml` 0.10.0, `@html-eslint/eslint-plugin` 0.41.0, `eslint-plugin-hono` 1.0.0 and `@tanstack/eslint-plugin-router` 1.58.0.

- Two `pawl check --eslint-cache` runs that start at the same time in a project without an ESLint cache yet both run. The second one found the cache directory the first had just taken and stopped with "ESLint cache inputs or storage could not be read safely", a setup problem with exit code 2. It now checks that the directory is pawl's, as it does for any cache that exists, and goes on.

- `pawl init --engine eslint` installs every plugin the standard needs when ESLint is the linter, so `pawl doctor` finds none missing after it. It installed ESLint, `@eslint/js` and `typescript-eslint` only, and the doctor then exited with code 2 for the rules Biome would have run: those of `eslint-plugin-unicorn`, `eslint-plugin-promise`, `eslint-plugin-unused-imports`, `eslint-plugin-import`, `eslint-plugin-no-only-tests` and `@vitest/eslint-plugin`. `init`, and `pawl add` in a project that ESLint lints, now install each plugin the doctor would ask for, and with `--no-install` write them into `devDependencies`, a pack's plugin from its floor. Under npm they go in last, in a command of their own, so that a plugin whose peer range npm refuses, as `eslint-plugin-import`'s leaves out ESLint 10, does not stop pawl and ESLint from installing.

- A syntax error in a YAML or GraphQL file, or in some Vue files, no longer stops the ESLint part of the check with "Could not read ESLint's report". Those parsers count columns from 0, and pawl refused a report with a column of 0, so the check dropped every ESLint finding of the run and reported a setup problem instead. The syntax error is now a finding on its line, `eslint:parse`, beside the others.

- Installing a pinned tool keeps it pinned, and installing into a Yarn 1 workspace works.

  - Under npm, the exact versions pawl installs, Biome's in `pawl init`, and Biome's and Oxlint's in `pawl upgrade`, go in with `--save-exact`, in a command of their own before the rest. npm wrote `^` before the version it was given, so package.json allowed a newer Biome than the one pawl reads, and the next fresh install could bring one. pnpm, Yarn and Bun already keep an exact version exact.
  - At the root of a Yarn 1 workspace, `pawl upgrade`, `pawl init` and `pawl add` now pass `-W`, without which Yarn 1 refuses to add to the root, so the install failed. Yarn 2 and later, which refuse `-W`, still get none; pawl tells them apart by the `packageManager` field, `.yarnrc.yml` and the lockfile.

- The test ratchet counts a `retry`, `retries` or `timeout` option only where it raises them for a test: on `test`, `it`, `describe`, their hooks, `test.describe.configure` or `vi.setConfig`. A timeout on an assertion that retries or on `waitFor` no longer counts when the formatter puts it on a line of its own, nor does an option of the code a test calls, such as `createClient({ timeout: 100 })`, or one written in a string, a template or a comment. A fixed sleep on the same line as a retrying assertion now counts.

- The packs whose plugin ships its preset as a flat config of several blocks work again: Vue, Svelte, YAML, JSONC, TOML, Storybook and Astro 3. In 0.5.0, every check with one of them stopped with "Pawl cannot enforce requested ESLint rules".

  - Pawl looked for a rule's plugin only in the block that set the rule, and these presets register the plugin in an earlier block. It now looks in every block, as ESLint does.
  - A block of a pack's preset that names no files keeps to the pack's own files when it sets a parser, a language or a processor, so the HTML pack no longer parses scripts as HTML. A block with rules only keeps to the scripts and the pack's own files, so Vue's rules no longer reach the Markdown, JSON or YAML that another pack parses, where they crashed ESLint.
  - A pack registers the plugin object its preset registers, so a plugin whose ES module build exports another object than its presets use, such as `eslint-plugin-astro` 1.x, no longer stops ESLint with "Cannot redefine plugin".

- `pawl/no-baseline-growth` fails a branch whose baseline no longer counts the tests at all, or no longer counts the retries, raised timeouts and fixed sleeps of a test file. Both take a floor away, as a test file that is no longer counted does, and passed `check --since` without a word.

- The guard before each tool reads a shell command for what it runs and what it writes, instead of looking for words in its text. Codex no longer refuses a command that only reads the baseline, such as `cat .pawl/baseline.json 2>&1`, `jq … .pawl/baseline.json > out.json` or `cp .pawl/baseline.json /tmp/`, or one that only mentions pawl and its baseline in a string, such as a commit message or a search. It now catches what got past it: `sed --in-place` and `perl -pi`, `pawl baseline` inside `bash -c` or `$(…)`, a command split over lines, a Node or Python script that writes the baseline, an `apply_patch` run from the shell, a command that removes or restores the `.pawl` folder, and PowerShell's `Set-Content`, `Out-File`, `Copy-Item` and `Remove-Item` with Windows paths. Claude Code also asks before a command writes the policy or an engine config, as it does before an edit of one.

  The guard now covers the whole repository when the agent works in a package of a monorepo: an edit of the baseline or the policy at the top of the repository asked nobody when the hook started in the package's folder. `init --agents` also adds `PowerShell` to the tools the guard runs before in Claude Code, which on Windows runs its shell commands there, and without Git Bash only there.

- A check that did not run right can no longer pass as a clean one, and pawl reads the disk more carefully.

  - When Biome or Oxlint exits with a code above 1, prints a report entry pawl cannot read, or exits with a code its own report contradicts, the check stops with a setup problem and exit code 2. A Biome or Oxlint config that the engine cannot load is one such case.
  - A `.pawl/baseline.json` with a count that is not a whole number of zero or more cannot be read, like one with a merge conflict: the check stops with exit code 2 and says to run `pawl baseline`.
  - Pawl's own checks skip a folder that git lists as a file, such as a submodule. Symbolic links to files are still checked.
  - A project root given with a trailing slash, or through a symbolic link, names files the same way as any other root.
  - A JSON file pawl edits keeps a key such as `__proto__` or `constructor` as a plain key.
  - `--eslint-cache` reads the files it fingerprints in chunks, and refuses a cache folder or ownership file that is a broken symbolic link.
  - A check of the whole project lists the project's files once, not once for each of pawl's own checks.

- `check --help` says that `--hook` is also the stop hook and the guard before each tool, and that `pretty` is the default except for a coding agent, which gets `agent`, and in GitHub Actions, which gets `github`. `init --workflow` says the workflow runs `pawl check --ci --format github`, as the file it writes does. The skill `init --agents` writes, and the plugin's, say that Claude Code asks before `pawl baseline` and Codex refuses it, and that retries, raised timeouts and fixed sleeps in a test fail the check too.

- With ESLint as the linter, the standard's `import/*` rules run with `eslint-plugin-import-x` in a project that does not have `eslint-plugin-import`, and `init` and `add` install it. `eslint-plugin-import` leaves ESLint 10 out of its peer range, so under npm `pawl init --engine eslint` failed at its plugin install with ERESOLVE. A project that already has `eslint-plugin-import` keeps using it. Pawl checks that the plugin in use implements each rule it runs: a rule it lacks is listed by `pawl doctor` instead of stopping ESLint with "Could not find rule".

- Running `pawl init` again, as `pawl init --hooks` to add the pre-commit hook, keeps the linter and formatter the policy names. It chose Biome whenever no `--engine` was given, so in a project set up for Oxlint it printed "Lint: Biome", planned to rewrite biome.json for Biome as the linter, and told you to choose Oxlint. It now starts from the policy's `engine` and `formatter`, and an option still wins over them.

- The JSON pack no longer sorts keys. With `jsonc/sort-keys` on, `pawl fix` rewrote the keys of `package.json`, `tsconfig.json` and the `.vscode/tasks.json` pawl writes in alphabetical order, away from the order people and tools read them in. Turn the rule on in an override for the files where the order means nothing, such as `{ files: ['src/locales/**/*.json'], rules: { 'jsonc/sort-keys': 'warn' } }`.

- An engine older than this pawl works with is one setup problem, with exit code 2, instead of pages of the engine's own errors. With Biome 2.5.0, `pawl check` printed about 50 KB of Biome config errors, twice that with `--format github`, and with ESLint 9.30 it said "Could not find preserve-caught-error". Pawl now reads the version of Biome, Oxlint, ESLint and Prettier before it runs them, and one that is older than the versions it declares does not run: the problem names the installed version and the versions pawl works with, and says to run `pawl upgrade`. A version newer than the one pawl pins for Biome still runs, and `pawl doctor` still reports it.

- `pawl check` stops with a setup problem, exit code 2, when the plugin of a pack is installed but fails to load, for example because a peer it needs is missing. A pack the project's dependencies switch on was left out of the check without a word, so the check passed without its rules and only `pawl doctor` said why. A plugin that is not installed at all still only suggests its pack.

- The baseline never accepts a parse error. `pawl init` and `pawl baseline` recorded `eslint:parse`, `biome:parse` and the other engines' parse errors like any finding, so a file with a syntax error passed every check after that, and the engine never checked it again. Now they record the other findings, name each file that did not parse with its first error, and leave the parse errors to fail the check until the file parses; `pawl baseline` then exits with 1. A parse error that a baseline from an earlier pawl counts fails too. In the API, `createBaseline` leaves parse errors out, `applyBaseline` never allows one, and `check` with `updateBaseline` returns them in `findings`.

- The pre-commit hook `init --hooks` writes no longer fails a commit for a file that is not in it. `pawl check --changed` looks at the files changed against HEAD and the untracked ones, so an untracked file with a finding, even one only to format, stopped every commit until it was deleted or fixed. While git runs the hooks of a commit, `--changed` now takes the files the commit changes, from the index git commits; a change that is not staged is left out too. Hooks written by an earlier version get this without a change.

- In `--format sarif`, pawl's own line scans describe their rules as the catalog's rules are described: `pawl/no-hidden-characters`, the Docker and Compose checks and the Markdown checks now have their summary, how to fix what they find, and a link to their part of the docs, where they had only their name.

- The skill `init --agents` writes also tells agents not to widen the ignores in the policy or an engine config, and what the guard and `--since` do when an agent records findings in the baseline. Run `pawl init --agents` again to update a skill pawl wrote. The agent plugin's skill now comes from the same text, so it covers hidden characters and weaker tests too; the plugin is at version 0.1.1.

- The Svelte pack reads `.svelte.ts` modules in a TypeScript project. eslint-plugin-svelte hands those files to its own parser, which read their script as JavaScript, so every module with a type in it failed the check with "Parsing error: Unexpected token :". It now gets typescript-eslint's parser, as the `<script lang="ts">` of a component does, and keeps the rules that need type information.

- With ESLint as the linter in a TypeScript project, `pawl.config.ts` parses when the `tsconfig.json` leaves it out, as the Vite and Svelte templates do. typescript-eslint's project service could not find it, so the check reported `eslint:parse` on the file `init` had just written, and `init` recorded it in the baseline. The config files of pawl, ESLint and Oxlint written in TypeScript now get the standard's rules without type information, whether or not a tsconfig includes them.

- The Vue and Svelte packs read `<script lang="ts">` in a TypeScript project: they hand each component's script to typescript-eslint's parser. Their presets leave it to espree, so every component with a type in it failed the check with "Parsing error: Unexpected token".

- `pawl init` and `pawl add` install `typescript-eslint` in a TypeScript project also when ESLint runs next to Biome: for a Vue, Svelte or Astro project, which Biome does not fully lint, or for a pack. ESLint lints the scripts too, so without it every TypeScript file with a type in it failed with "Parsing error: Unexpected token": `init` recorded those in the baseline, a new typed file failed the check, and `pawl doctor` asked for `typescript-eslint` that nothing had installed.

- An `eslint-disable` or `eslint-enable` comment that switches off nothing is reported as `eslint:unused-disable-directive`. It was reported as `eslint:parse`, as if ESLint could not read the file, and `pawl explain` said to fix a syntax error. `pawl fix` removes the comment. A baseline that recorded one as `eslint:parse` no longer covers it: run `pawl fix`.

- With ESLint as the linter, the standard's `vitest/*` rules apply only in a project that tests with Vitest: one that depends on `vitest`, or whose policy declares it in `testRunners`. In a project that tests with Jest or `node:test`, they asked for `@vitest/eslint-plugin`, which `init` and `add` then installed, and under npm that install failed in a TypeScript 5 project, outside the plugin's peer range. A policy that names a `vitest/*` rule still gets it.

- The fix of a `pawl/no-weaker-tests` finding matches what the test file lost or gained. Every finding of the rule said "Put back the assertions with the values they pinned, or make the skipped test pass", also for a new retry, a raised timeout or a fixed sleep. A finding now names which of the three it found, and its fix, in `--format agent`, `github` and `sarif` and in the terminal, is the one for that: fix why the test fails now and then for a retry, wait for what the test waits for for a raised timeout, and wait with an assertion that retries for a fixed sleep. The rule's summary also names retries, raised timeouts and fixed sleeps.

- `pawl add` and `pawl init` with `--no-install` write a version range for the Solid, TOML and HTML plugins that a package manager can install. They wrote `^0.0.0`, from the major version of the plugin's floor, which no version of those plugins satisfies, so the next install failed. The range of a pack's plugin now starts at its floor, such as `^0.14.1` for `eslint-plugin-solid` and `^4.2.1` for `@eslint-react/eslint-plugin`, and `typescript-eslint` is written as `^8.15.0`, the floor pawl declares, instead of `^8.0.0`.

## 0.5.0

### Minor Changes

- Report known Astro virtual-import and scoped parser limitations in `pawl doctor`, including the separate Astro validators to retain. JSON doctor reports expose advisory `limitations` separately from setup problems. No rules are suppressed and existing configuration is preserved.

- Detect competing Biome and ESLint import-sort owners before applying fixes. The check resolves ESLint rules for the selected files, reports unknown custom ownership explicitly, and preserves semantic import checks.

- Migrate scoped ESLint rules onto policies that already contain file overrides. Explicit source scopes replay after parent scopes, while locked rule floors remain enforced. Parent exceptions remain where the source does not override them; unsafe inherited option combinations still stop before any writes.

- Add opt-in `pawl check --eslint-cache` and `check({ eslintCache: true })` with an explicit deterministic-input declaration. Whole-project, dependency, runtime and environment fingerprints guard native ESLint content caching; corrupt cache state reruns cold and failed or interrupted checks cannot publish reusable state. Fixes remain uncached. Also report signal-terminated engine processes as setup failures even if they printed a partial report.

- Add explicit `testRunners` file scopes for mixed Vitest, Jest, Playwright and Node test projects. Runner-specific assertion conventions stay in their declared scopes while shared focused/skipped-test checks retain their floors. Reject empty, unknown or exclusion-based scopes and attempts to narrow locked runner rules. Document the pinned engines' conditional Playwright and Node skip coverage boundaries.

- Compose existing framework ESLint configs through the public helpers, preserve host parsers, enforce locked rule floors after local exceptions, and route processor fragments without TypeScript project services. Add explicit pack file ownership and consume policy test-runner scopes. Correct literal-bracket workspace ownership and ordered exclusion/re-inclusion patterns at the ESLint boundary.

  Reject broad custom processor-output scopes and physical directory collisions so `untypedFiles` cannot silently disable locked type-aware rules on physical source. Verify each configuration snapshot with a bounded directory scan that fails closed on ambiguous links, cycles and exhausted limits.

- Add advisory root/workspace lint traversal diagnostics to doctor, with explicit unknown scopes and a documented recipe for removing duplicate work without losing engine coverage.

- Expose shared plugin resolution roots and explicit plugin namespace bindings through all ESLint helpers. Validate requested plugin rule implementations and reject missing requested rules or packs as setup failures instead of silently omitting them. Keep ordinary default coverage limitations in the planner report.

  Resolve import-only public package roots and concrete subpath exports in declaration order, including package self references. Denied exports no longer fall back to package main or private entries; unsupported pattern exports produce an actionable error.

- Add `pawl init --no-baseline` and the `planInit({ baseline: false })` option for adoption without accepting existing findings. Dry runs describe baseline handling, shared policy locks remain enforced, and existing baseline files are preserved.

- Add conservative task reachability diagnostics for literal package scripts and Turbo cache settings. Report cached, uncached, shared and unknown consumers without automatically exempting files from lint checks.

- Track generated Biome override ownership with versioned content fingerprints. Sync updates unchanged generated scopes, including removing obsolete scopes, while preserving unknown or edited arrays. Plans list recoverable backups and ownership writes; stale plans, symbolic links, unknown metadata files and conflicting backups are refused before configuration writes. Older configurations require explicit reviewed reconciliation rather than inferred ownership.

- Version JSON check reports with an additive `reportVersion: 1` field and export `readCheckReport` for consumers that validate captured output against the actual process exit code. The reader rejects malformed reports, unsupported versions, contradictory baseline metadata and false success after setup failures. Existing result fields stay at the top level.

- Hooks that fix each edit and hand what is left back to the agent, for more agents.

  - `pawl fix --hook` runs from a coding agent's post-edit hook. It reads the files the agent edited from the hook's input, fixes and checks only those files, and answers in the shape that agent reads back: `hookSpecificOutput.additionalContext` for Claude Code and Codex, `additionalContext` for Copilot, and nothing for Cursor, which reads nothing back. When the check cannot run, the problem goes to stderr with exit code 1, for the person and not the agent. `pawl check --hook` reports without fixing.
  - The Claude Code hook that `init --agents` writes now runs `npx --no pawl fix --hook`. The old hook ran `pawl check --changed --format agent`, and Claude Code does not show the model a hook's plain output, so Claude never saw the findings. The Cursor hook now fixes only the files the agent edited, not every changed file. Running `init --agents` again swaps the old commands for the new one in place.
  - `init --agents` adds a Codex hook to `.codex/hooks.json` in repos with a `.codex` folder, and a Copilot hook to `.github/hooks/pawl.json` in repos that use Copilot.
  - Claude Code reads `CLAUDE.md`, not `AGENTS.md`, so `init --agents` adds an `@AGENTS.md` import to `CLAUDE.md`, or writes a `CLAUDE.md` that has one. In a repo with a `.gemini` folder, it adds `AGENTS.md` to the files Gemini CLI reads.
  - `init --agents` writes a pawl skill to `.claude/skills/pawl/SKILL.md` and `.agents/skills/pawl/SKILL.md`: what to run after an edit, how to read the findings, and what not to do.
  - The `AGENTS.md` block also tells agents not to run `pawl baseline` to make findings go away.

- A check when the coding agent stops, which sends it back while new errors are left.

  - `init --agents` adds a stop hook next to each edit hook: `Stop` in `.claude/settings.json` and `.codex/hooks.json`, `agentStop` in `.github/hooks/pawl.json`, and `stop` in `.cursor/hooks.json`. It runs `npx --no pawl check --hook`.
  - `pawl check --hook` and `pawl fix --hook` read a stop event from the hook's input. They check every file the agent edited in the session, as the edit hook recorded them, and not the rest of the working tree. While new errors are left, they send the agent back with the list: `{ "decision": "block", "reason": ... }` for Claude Code, Codex and Copilot, and `followup_message` for Cursor. Warnings do not, unless there are more than the limit allows.
  - Pawl sends the agent back at most three times in a row, and not again when a round changed nothing. Then it lets the agent stop and tells the person how many problems are left: as a `systemMessage` for Claude Code, Codex and Copilot, and on stderr for Cursor. A turn the person cancelled in Cursor is not sent back.
  - Cursor reads nothing back from its edit hook, so the stop hook is how what is left reaches a Cursor agent at all.
  - The edit hook records the files of each session in a private per-user state directory, by the `session_id`, `sessionId` or `conversation_id` the hook's input carries. Once the agent is done, the session's edits are forgotten, so the next turn starts clean.
  - The pawl skill says what the stop hook asks of the agent: fix what it lists, or say so and stop when a problem needs the user.

- Output made for whoever runs pawl: people at a terminal, coding agents and code editors.

  - **People.** In a terminal, `pawl check` and `pawl fix` show each finding with the line of code it points at, a mark under the part it means and how to fix it, then a summary with a pass or fail badge, the baseline and the time the check took. A spinner names each engine while it runs. `pawl init` and `pawl migrate` draw each step on a rail, ask with arrow-key menus, show the plan with `+` for new files and `~` for changed ones, and install behind a spinner, showing the package manager's output only when it fails. `pawl doctor` puts its lines under Project, Tools, and Ratchet and guards, with a mark for each. `pawl explain`, `pawl sync`, `pawl add` and `pawl baseline` get colors and marks too. In a pipe or a log, every command prints the same plain lines as before.
  - **`init` asks what else to set up.** In a terminal, when no option says, `init` asks which of the editor, coding agents, a pre-commit hook and a GitHub workflow to add, with the editor and coding agents ticked.
  - **Coding agents.** Pawl knows Claude Code, Cursor, Codex, Gemini CLI, Amp, Qwen Code, Augment, Cline, OpenCode and Antigravity by the variables they set, and the shared `AGENT` and `AI_AGENT`. An agent that runs `pawl check` or `pawl fix` gets `--format agent` without asking, and no command shows an agent colors, spinners or a question: a question in a terminal an agent drives would wait forever. `init` and `add` show an agent the package manager's output only when an install fails. `PAWL_AGENT=0` says a person is running pawl, and `PAWL_AGENT=1` an agent.
  - **Code editors.** `--format editor` prints one `file:line:col: error: message [rule]` line per finding, which problem matchers, Vim's quickfix list and Emacs's compilation mode read. `init` writes `.vscode/tasks.json` with `pawl: check` and `pawl: fix` tasks whose problem matcher puts the findings in VS Code's Problems panel, and `.zed/tasks.json` in repos with a `.zed` folder. An existing tasks file gets only the tasks it does not have; one with comments is left alone, with a note. `formatEditor` is exported for the API.
  - **Help.** `pawl <command> --help` and `pawl help <command>` show that command's options and examples, and a person at a terminal gets the commands first. A mistyped command, option or format gets a suggestion, such as `Did you mean "pawl check"?`, and an option with no value says so.
  - **Programs that read pawl.** `PAWL_FORMAT` sets the format when `--format` is not given, for a program that runs pawl and reads what it prints, such as Quality with `editor`. The VS Code problem matcher also takes an `info` severity.
  - `NO_COLOR` turns colors off only when it is set to something, as the convention says, and `FORCE_COLOR` keeps colors in a pipe.
  - Cancelling a question with Escape or Ctrl+C exits with 130 and changes nothing.

- Two more things an agent cannot get past: hidden characters and weaker tests.

  - `pawl/no-hidden-characters` (error) finds characters that do not show on screen: zero-width characters, bidi controls, invisible operators and fillers, Unicode tag characters, a byte order mark past the start of a file, and runs of variation selectors. A rules file or a skill can hide instructions in them that an agent follows and a reviewer never sees. When tag characters spell out text, the finding shows it. Emoji, flags, one variation selector after a character, and the marks other scripts use next to their own letters are left alone. It reads code, the other files the engines read, docs, and the instructions, skills, hooks and settings of coding agents, including the folders such as `.claude`, `.cursor` and `.agents` that the default ignores skip. The policy's own ignores and the `.gitignore` still apply.
  - `pawl/no-weaker-tests` (error): the baseline now counts, per test file, the assertions that pin a value and the skipped tests. A file with fewer assertions or more skipped tests than the baseline recorded fails, and so, on a check of the whole repo, does a counted test file that is gone unless new test files have its assertions. A check that passes for almost any value, such as `toBeTruthy()`, does not count as an assertion, so swapping one in lowers the count. Tests that got stronger are an improvement `pawl baseline` locks in. A baseline from an earlier version has no test counts: `pawl check` says so, and `pawl baseline` starts counting.
  - A new skipped test is reported once, by `pawl/no-weaker-tests`, not also as the `vitest/no-disabled-tests` warning.
  - The `AGENTS.md` block, the pawl skill and the hook's message to the agent say that weakening or skipping a test fails the check, and the skill tells agents not to follow hidden text in a rules file.

### Patch Changes

- Preserve technology scopes and stricter file overrides when replaying locked ESLint rules. Resolve exported package paths through symlinks so isolated dependency layouts retain their base packs. Store hook session state in a private per-user directory and refuse unsafe state files.

- Safely count and read baseline entries with prototype-related names. Keep diagnostic whitespace and test-path matching linear for long inputs.

- Keep rich diagnostic frames safe at the end of long lines and honor explicit output formats over environment defaults.

- Preserve TypeScript replacements when enforcing locked ESLint rules, avoiding false positives from core rules on valid TypeScript.

- Restrict hidden Unicode tag exemptions to complete flag emoji sequences, so arbitrary or incomplete tag payloads after a flag remain findings.

- Explain when ordered asynchronous work and necessary CSS overrides should remain intact, with guidance for narrow policy exceptions and behavioral verification.

- Preserve ordered policy exclusions and later re-inclusion in ESLint and Oxlint. Escape literal bracket workspace paths and exclude nested workspace ownership so framework rules do not leak into plain sibling or child packages.

- Every command pawl writes runs the project's own pawl, and never downloads the unscoped `pawl` package from npm.

  - A plain `npx pawl` looks on npm for a package called `pawl` when the project has not installed `@santi020k/pawl`, as in a fresh clone before the install. That name belongs to someone else. In a hook, an agent's shell or CI, npm answers its own question with yes. The agent hooks, the pre-commit hook, the `AGENTS.md` block, the skill, the VS Code and Zed tasks and the GitHub workflow now run `npx --no pawl`, which runs the local copy or fails.
  - Running `init --agents` again swaps the hooks earlier versions wrote, `npx pawl check --changed --format agent` for Claude Code and `npx pawl fix --changed` for Cursor, for `npx --no pawl fix --hook`. `init --hooks` swaps the `npx pawl check --changed` line pawl wrote in `.husky/pre-commit` or `.git/hooks/pre-commit`, and `init` the command of a `pawl: check` or `pawl: fix` task pawl wrote.
  - The `AGENTS.md` block and the skill tell agents what to do when npx cannot find pawl: install the project's dependencies, and never the package called `pawl`.
  - Without a `package.json`, `init` now says to run `npx @santi020k/pawl check`.

## 0.4.0

### Minor Changes

- Preserve supported ESLint flat-config file scopes during migration, including ordered rule levels and options from shared configs. Test and workspace exceptions remain scoped and apply to future files. The migration report lists the preserved scopes.

  Migration now stops before writing when a scope cannot be represented safely. Convert legacy ESLint configurations to flat config with `@eslint/migrate-config` and review the result before running `pawl migrate`.

  Scoped ESLint linter options, including `noInlineConfig`, require manual migration and are rejected before writing so inline comments cannot silently weaken the original rules.

- Compile workspace framework rules into root-scoped Biome overrides so exact policy ignores and rule overrides retain their meaning. Existing nested workspace configurations now block checks and fixes until explicitly reviewed and migrated; originals are never silently modified or removed. See the upgrade guide for preserving customized settings and backups.

### Patch Changes

- Harden the prepared 0.4.0 workspace scope release: escape literal bracketed directories, retain template import safety when global engine-scoped rules are configured, and refuse ambiguous inline override replacement. Preserve original configurations and require explicit reconciliation before checks or fixes run.

## 0.3.0

### Minor Changes

- [`8c7ab24`](https://github.com/santi020k/pawl/commit/8c7ab24b15b09ac421d23f784f012b79233adce7) Thanks [@santi020k](https://github.com/santi020k)! - The Swift and Kotlin checks, run against the real SwiftLint, SwiftFormat, swift-format and ktlint.

  - ktlint's report is read after the log lines ktlint prints before it. A project where ktlint had something to fix used to stop with "ktlint exited with code 1".
  - SwiftFormat's findings are read when the project sits behind a link, as a temporary folder does on macOS. They used to be dropped, and the check stopped as failed.
  - `pawl fix` formats Kotlin with `ktlint --format` and then lints, so what is left is reported once, in the words `pawl check` uses. Before, a finding could appear twice, with "(cannot be auto-corrected)" added.
  - Files that the project's own `.swiftlint.yml` leaves out are no longer a failed check when they are the only ones asked for, as with `--changed`.
  - A `swiftlint lint --fix` that fails, as on a config it cannot read, stops the fix with the error, where it was hidden.
  - A file ktlint cannot parse is the finding `ktlint:parse`.
  - `pawl doctor` names the Swift formatter each project uses, SwiftFormat or swift-format, by the config it has, and lists a missing tool for every Swift project, not only the first.
  - A finding in a linked file keeps the name the repo has for it, and a non-zero exit with a report that names nothing in the repo is a failed check, not a clean one.
  - A `ktlint --format` that fails, as on a file it cannot write, stops the fix with the error.
  - SwiftLint, the Swift formatters and ktlint are stopped after ten minutes on one batch of files, so a tool that hangs cannot hang `pawl check`.

### Patch Changes

- [`5d3d48e`](https://github.com/santi020k/pawl/commit/5d3d48e13082ff43715359dd796cec1106c9c153) Thanks [@santi020k](https://github.com/santi020k)! - Run the engines of `pawl check` at the same time instead of one after another. Results are reported in the same order as before, and exit codes are unchanged. `pawl fix` keeps running engines one at a time, because they may edit the same files.

## 0.2.0

### Minor Changes

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - The API adds `loadProject`, which loads the policy, detects the project and works out its tools in one call, and `explainRule`, which returns what `pawl explain` prints for a rule.

  Breaking: `usesReact` and `BIOME_REACT_PRESET` are removed. Use `technologies(detection).includes('react')` and `biomeTechPreset('react')`.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - The policy takes `biomeOptions`: rule options in Biome's own shape, by the same names as `rules`, at the top level and in `overrides`. They replace the options the standard gives a rule, and reach `biome:group/name` rules too. Until now only ESLint and Oxlint took options from the policy.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - `pawl check --since <ref>` and `pawl fix --since <ref>` look only at the files the branch changed since it left `<ref>`, such as `origin/main`: its commits, what is not committed yet, and untracked files. It is the pull request mode for CI, and a way to bring a large repo under the standard one pull request at a time. When git does not know the ref, or the clone is too shallow to join it to the branch, the check stops with exit code 2 and the new `since-unresolved` setup problem. The library takes the same as `since` in the options of `check`.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - `pawl doctor` reports the same setup problems as `pawl check`. A package's `biome.json`, or one of pawl's own Biome rule files, that is missing or out of date now shows up in the doctor too, and a missing engine or a loosened locked rule reads the same in both. A project that uses Biome without having it installed gets the new blocking `biome-missing` setup problem instead of `engine-failed`. In `pawl doctor --format json`, ESLint now comes before Prettier, the order the engines run in.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - `pawl explain` knows the names pawl gives a finding: its own, such as `pawl/sort-package-json` and `eslint:parse`, and those of an engine's own rules, such as `biome:style/noDefaultExport`, which it links to the engine's page for. `pawl explain pawl/ai-keys` shows what a guard refuses, the level it runs at and whether it is on in the project, and `pawl explain pawl/sort-package-json` says how to fix that one. These names used to get "not in the pawl catalog" and exit code 1, though pawl's own output had printed them. The names the output prints for a rule of the catalog, such as `oxlint:typescript/no-floating-promises` or Oxlint's `typescript/no-floating-promises`, lead to that rule.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - The Zod guard also refuses `z.union()` of string `z.literal()` values in place of `z.enum()`, and a new opt-in guard, `zod-meta`, refuses `.describe()` in place of Zod 4's `.meta()`: `pawl add zod-meta`. It is not on by itself because Zod 3, and the tool schemas of the AI SDK, write `.describe()`. The Testing Library guard also refuses queries taken from `render()` in place of `screen`, and a new guard, `testing-library-find-by`, warns about `waitFor()` around a `getBy` or `queryBy` query. They need no plugin and run in Biome, Oxlint's imports aside, and in ESLint. The matching `eslint-plugin-zod` and `eslint-plugin-testing-library` rules are off in the packs, so nothing is reported twice.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - In a policy's `ignore` and in the `files` of an override, `[` and `]` are the characters themselves, so `src/app/[slug]` names that route folder in every engine. Before, Biome refused the whole config, and ESLint and Oxlint read the brackets as a character class.

  Breaking: a policy that used a class there, such as `**/*.min.[jc]s`, has to list the names now, as `**/*.min.js` and `**/*.min.cs`: `pawl doctor` names such a pattern when its brackets match no file, and `pawl migrate` lists out the classes of the ignore patterns it copies from ESLint.

  A `.gitignore` line with a leading slash, such as `/build`, skips only that path at the root, as git reads it; pawl's own checks and ESLint used to skip every `build` folder. Character classes in `.gitignore` lines, such as `*.py[cod]` and `[[:digit:]]`, are read as git reads them, and a line git cannot match anything with, such as one with a `[` that does not close, matches nothing. Braces in those patterns, as in `**/*.{gen,auto}.ts`, now work the same in every engine: pawl lists them out, where before Biome read them as a glob and ESLint as the characters themselves.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - A new Markdown check, `pawl/markdown-no-invalid-label-refs`, finds a reference with only whitespace between its second brackets, such as `[text][ ]`, which CommonMark does not read as a reference. It is an error by default, like the rule of the same name in `@eslint/markdown`, and skips code blocks, code spans, HTML comments and front matter. The rule is off in the `markdown` pack, so nothing is reported twice.

- [#8](https://github.com/santi020k/pawl/pull/8) [`3e131e1`](https://github.com/santi020k/pawl/commit/3e131e1e277bef680e40ad57f594ba3dad857741) Thanks [@santi020k](https://github.com/santi020k)! - `pawl migrate --extends <policy>` moves a repo onto a company policy: the new `pawl.config.ts` extends it, what your config has stricter than it is carried over, and a rule your config had looser stays at the policy's level and is listed in the report.

  `migrate` also writes much less for a project that lints through a shared config. It finds the plugins that config brings, so their rules are compared instead of all carried over; it drops default ignores repeated for each workspace, such as `packages/a/**/dist`; and it reads the ignores of an `eslint.config.ts`.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - An override sets the level of pawl's own Docker and Markdown checks for the files it names, as it does for the rules an engine runs. Those checks used to read only the top-level `rules`, so `pawl/markdown-no-duplicate-headings` could not be switched off for a changelog alone.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - `pawl init` adds `oxlint-tsgolint` to TypeScript projects that lint with Oxlint, so the rules of the standard that need type information run there too. Type-aware mode now follows `package.json`, as every other tool does, so `.oxlintrc.json` does not change when the install runs. When the package is declared but not installed, `pawl check` stops with the `tsgolint-missing` setup problem and exit code 2, and `pawl doctor` says to install the dependencies. Only the root `package.json` counts, because Oxlint runs at the root and looks for tsgolint from there: when only a workspace package declares it, `pawl doctor` says to add it to the root's devDependencies. `pawl doctor` also checks the installed version against the range pawl works with.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - With Oxlint as the linter, pawl now drives the rules that need type information, such as `@typescript-eslint/no-floating-promises`, when the project depends on `oxlint-tsgolint`. It writes those rules, for TypeScript files only as in ESLint, and `options.typeAware` into `.oxlintrc.json`, and `pawl sync` adds or removes them as the dependency comes and goes. Without the package, pawl leaves them out and `pawl doctor` asks for it. `oxlint-tsgolint` is a new optional peer dependency. ESLint beside Oxlint no longer takes a rule that Oxlint runs with it.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - Pawl checks the values of a policy, in every layer, as it already checked the names of its options. A level that is not `off`, `warn` or `error`, a string where a list belongs, an override without `files`, an unknown runtime or a pack name pawl does not have now stops the run with exit code 2, and the message names the place and what it takes: `"rules.no-console" is "warning". It must be "off", "warn" or "error".` Until now such a value passed in silence or failed later inside an engine. A policy that relied on a wrong value being ignored has to be corrected.

- [#8](https://github.com/santi020k/pawl/pull/8) [`3bc653b`](https://github.com/santi020k/pawl/commit/3bc653b08bd9e870680955660be8e540389a38e6) Thanks [@santi020k](https://github.com/santi020k)! - Rust, Swift and Kotlin, and monorepos that mix stacks.

  - Detection finds Cargo crates and workspaces, Swift packages, Xcode projects, and Gradle or Maven builds that use Kotlin, anywhere a few folders deep. `pawl doctor` lists each one and says whether pawl checks it, `init` says how to turn them on, and `detect.exclude` takes `rust`, `swift` and `kotlin`.
  - Biome, Oxlint, ESLint and pawl's own checks skip what those tools write: `target` next to each Rust or Maven project, `Cargo.lock`, `Package.resolved`, Xcode's bundles and asset catalogs, `Pods`, `.build`, `.swiftpm`, `.gradle` and others. They are part of `defaultIgnores`.
  - `languages` in the policy runs each language's own tools in its projects: Clippy and rustfmt, SwiftLint and SwiftFormat or swift-format, ktlint. Findings join the same report and baseline, with the tool's rule names (`clippy:needless_return`, `swiftlint:force_cast`), and `rules` and `overrides` set their levels. `pawl fix` runs their fixes. A missing tool is the new `language-tool-missing` setup problem, exit code 2.
  - Under Oxlint and ESLint, a technology's rules now run only in the packages that use it, as they already did under Biome. Oxlint gets an override per package with the plugins those rules need, and ESLint a block per package; a pack only some packages depend on runs in those packages. Run `pawl sync` to update `.oxlintrc.json`: in a monorepo for the overrides, and in any project on Oxlint for the new default ignores.
  - `pawl baseline` no longer records a baseline while part of the check did not run, and `pawl check` no longer suggests shrinking the baseline then.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - The ratchet on disable comments counts Oxlint's own, `oxlint-disable`, `oxlint-disable-line` and `oxlint-disable-next-line`, which got past it until now. It also reads the stylesheets, JSON and GraphQL files Biome lints, and the YAML and TOML files an ESLint pack lints, where a `biome-ignore` or `eslint-disable` comment switched a check off unseen. A repo that already has such comments sees them once as new: run `pawl baseline` after upgrading to record them.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - The setup API has one shape for every command. `planInit`, `planAdd`, the new `planSync` and `planMigrate` return plans of `SetupAction`s, and `applyPlan` writes any of them. `pawl sync` itself is built on `planSync`.

  Breaking: `applyInit` is now `applyPlan`, the `InitAction` type is now `SetupAction`, `planAdd` returns a `SetupPlan` (it no longer carries init's `mode`, `engines` and `formatter`), and `planPrettierConfig` is no longer exported: use `planSync`.

- [#8](https://github.com/santi020k/pawl/pull/8) [`3e131e1`](https://github.com/santi020k/pawl/commit/3e131e1e277bef680e40ad57f594ba3dad857741) Thanks [@santi020k](https://github.com/santi020k)! - The `typescript` pack now starts from typescript-eslint's `strictTypeChecked` and `stylisticTypeChecked` presets instead of `recommended`. Where ESLint lints TypeScript, promises nobody awaits, `any` that reaches typed code and assertions that change nothing are now errors. Rules the catalog holds back because Biome's version is unstable keep the level their ESLint preset gives them, unless the policy sets one. To go back to a rule's old level, set it in `rules`.

  The default ignores now also cover `.build`, `.swiftpm`, `.pnpm-store`, `next-env.d.ts`, `worker-configuration.d.ts`, `cloudflare-env.d.ts` and `CHANGELOG.md`. With Oxlint, run `pawl sync` after upgrading: `.oxlintrc.json` carries the list, and `pawl check --ci` stops on a config that is out of date.

### Patch Changes

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - `pawl baseline` leaves the baseline as it was when part of the check did not run, and `pawl init` no longer leaves a half-recorded one behind. A baseline written without the findings of an engine that failed made those findings fail later as new. A baseline that cannot be read, such as one with a merge conflict in it, now stops the check with exit code 2 and the new `baseline-unreadable` setup problem, where it used to report every old finding as new. `pawl doctor` lists it as a problem.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - `pawl check` and `pawl fix` take a file by any path: with a leading `./`, or absolute, as lint-staged passes it. Until now such a file missed its baseline, so its old findings and disable comments failed as new, and for an absolute path pawl's own Docker and Markdown checks and the ratchet on disable comments did not run at all. A folder now stands for every file in it in those checks too, and a path outside the project is left out.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - The package's build empties `dist` first, so a file from an earlier layout of the source can no longer be published by mistake.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - `pawl fix` reads every option before it runs, so a mistyped `--format` or `--max-warnings` no longer changes files first and then stops with an error. `--ci` is on for any value of the `CI` environment variable but an empty one, `0` and `false`: services that set `CI=1` used to run without it, so drift from the policy passed there. Outside a git repository, `--changed` checks every file instead of none; it used to print "No files to check" and pass.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - `pawl --help` says that `--dry-run` also works for `add` and `migrate`, `--yes` for `migrate` and `--no-install` for `add`, as they always did. An unknown value for a choice lists the others as "auto, keep or biome".

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - `pawl fix` no longer breaks Vue and Astro components. Biome reads the script of a `.vue`, `.svelte` or `.astro` file and not its template, so it took an import the template uses as a value for a type-only one, and its fix rewrote it to `import type`. It also reported names the template uses as unused. The standard now switches off the four rules that judge a name by the script alone in those files, as Biome's own guide does: `no-unused-vars`, `unused-imports/no-unused-imports`, `prefer-const` and `@typescript-eslint/consistent-type-imports`. A policy can switch them back on with an override. With Oxlint, the names a framework's compiler gives a component, such as `defineProps`, `$state` and `Astro`, are no longer reported by `no-undef`; run `pawl sync` to write them into `.oxlintrc.json`.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - The Docker checks no longer take a here-string (`<<<`) or a shift in shell arithmetic (`1 << 4`) for a heredoc. After one of those, the rest of the Dockerfile was skipped: later problems went unreported, and a `USER` line was missed, so the image was reported as running as root. An instruction with two heredocs is read to the end of both.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - `pawl doctor` names a missing ESLint plugin once, with the first rules that wait on it and a count of the rest. It printed one problem for every rule, so a project that lints with ESLint and has none of the plugins installed got some forty lines that hid the other problems. `--format json` still lists every rule under `engines.eslint.notEnforced`.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - `pawl doctor` now lists the rules of the standard that Oxlint does not enforce, in the text report and under `engines.oxlint.notEnforced` in the JSON report. Before, it said "No problems found." while those rules ran nowhere. The rules that need type information are a problem, with the package that brings them (`oxlint-tsgolint`). Rules Oxlint has no equivalent for are listed on their own line and do not fail the report. A rule that ESLint takes beside Oxlint is not listed.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - Pawl reads an engine's report when a config file or a plugin prints lines of its own before it. With ESLint, such output used to stop pawl with a JSON error in place of a result.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - Pawl starts every engine with colour switched off. Under a task runner that sets `FORCE_COLOR`, such as Turborepo, Prettier coloured its errors, so a file it could not parse was not recognised and the check stopped as a setup problem, and the message of every setup problem carried colour codes.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - Detection finds every config file name ESLint reads: `eslint.config.cts` and `.eslintrc.yaml` were missed, so a repo with one of them was not seen as using ESLint. When a repo has more than one, pawl now picks the one ESLint itself would read.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - Files with characters outside ASCII in their names, such as `café.ts`, are checked. Git quotes and escapes such a name when it lists files, so `--changed`, `--since`, pawl's own Docker and Markdown checks and the ratchet on disable comments never found the file.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - `pawl init` handles a repo whose only ESLint config is a legacy `.eslintrc`. With `--mode keep` or `--engine eslint` it now writes the `eslint.config.js` that ESLint needs; it used to pin ESLint as the linter with no flat config, so every check stopped with ESLint's "couldn't find an eslint.config file". In the default mode it no longer lists ESLint as a linter that runs, and its note points to `pawl migrate`, the way to carry that file's rules into a policy. `pawl add` writes the flat config in the same situation.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - The ratchet no longer counts a JSON string that shows a disable comment, such as a snippet in `.vscode/*.json`, as a comment that switches a check off. Real comments in JSONC files, such as `tsconfig.json`, still count.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - When pawl merges into a JSON file that has trailing commas, such as `.vscode/settings.json`, the strings in it stay as they are. A value such as `**/*.{js,}` or `[,]]` used to lose its comma when the file was written back.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - A `style.lineWidth` over 320 is refused when the policy loads, with a message that says the range. Biome refuses a config with a wider line, and pawl writes one for every project, so such a policy used to stop every check with Biome's own error. `pawl migrate` writes 320 for a wider `max-len` or `printWidth`, which usually means no limit.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - A locked Docker or Markdown check, or a locked guard, can no longer be switched off by a later layer. Its own level is the floor, as the default level is for a rule of the catalog, so `off` in `rules` or in an override is kept out and reported as a lock violation. Before, nothing counted as looser than such a check, so the lock did nothing. An opt-in guard counts as off until the policy switches it on, so locking one that is off holds nothing back.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - `pawl check --since`, `--changed` and a list of files work for a pull request that touches thousands of files. Pawl gave an engine every file on one command line, which the system refuses past a limit, about 32,000 characters on Windows, and the check crashed with a spawn error. A long list now goes to each engine in several runs, one after the other, and `--verbose` shows the command once with the number of files and runs. An engine that cannot be started at all is reported as the `engine-failed` setup problem with exit code 2, not as a crash.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - `pawl migrate` keeps the format of a project that uses Prettier. An option the Prettier config leaves out is read from `.editorconfig`, as Prettier's command line reads it, and otherwise counts as what Prettier does by itself: double quotes, semicolons, trailing commas, 80 columns and parentheses around a single arrow parameter. Until now only the options written down were carried over, so a project on Prettier's defaults was reformatted to the standard's style by its first `pawl fix`. A `.prettierrc` with comments is read, and a Prettier config pawl cannot read, such as `prettier.config.js`, is reported in a note.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - With Oxlint as the linter, pawl now keeps Oxlint out of `node_modules` in every project. Oxlint skips that folder only where a `.gitignore` lists it, so in a project without one, such as a folder that is not a git repository or a package whose `.gitignore` is further up, `pawl fix` rewrote the files of installed packages, and every check linted them. `.oxlintrc.json` now names `node_modules` and `.git` itself. Run `pawl sync` to update it.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - When Oxlint's tsgolint cannot read the project's `tsconfig.json`, as with a syntax error or an `extends` that names a missing file, `pawl check` stops with a setup problem and exit code 2 that names the file. Oxlint reports that as one diagnostic and runs none of the rules that need type information, so it used to be an ordinary finding, which `pawl baseline` could accept while those rules stayed off.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - When a project's `biome.json` extends `@santi020k/pawl/biome` and pawl is not in the project's `node_modules`, `pawl check` says so with the new `pawl-missing` setup problem, and `pawl doctor` lists it. Before, the check showed Biome's own "Failed to resolve the configuration" error and the doctor found no problem. This is what a run through `npx` alone, or a fresh clone before its install, looks like.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - A JS or TS policy can set an option to `undefined` again, as in `maxWarnings: ci ? 0 : undefined`. It counts as not set, at any depth, so `style: { quotes: undefined }` keeps the standard's quotes. The check of policy values added in this release refused it. The message for a pack name pawl does not know now lists the guards a policy switches on by name, such as `de-morgan`, with the packs.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - With Prettier as the formatter, `pawl fix` no longer rewrites the files pawl skips. Prettier reads only `.gitignore` and `.prettierignore`, so the policy's `ignore` and pawl's default ignores, such as `.changeset` and the build folders, never reached it: `pawl check` hid the findings, but `pawl fix` formatted those files anyway. Pawl now passes them to Prettier as negative patterns, and gives it a file that a `!` pattern takes back by name. With `gitignore: false` in the policy, Prettier no longer skips what the `.gitignore` lists either.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - When Prettier cannot load a plugin or a parser that its config names, the check stops with the `engine-failed` setup problem and exit code 2. Prettier reports that with exit code 1, the code it also uses for files that only need formatting, so pawl took it for a run with nothing to report, and the format check passed without looking at any file. A warning from Prettier, such as one about an option it does not know, still lets the run count.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - A file that Prettier cannot parse is now a finding on that file, `prettier:parse`, with the line and column Prettier names, instead of a setup problem that stopped the whole check. The other files are still checked, and the ones that are not formatted are still reported. A broken Prettier config, an unknown option or a crash of Prettier is still a setup problem. `pawl explain prettier:parse` says what it means.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - A rule the policy names for Oxlint only, such as `oxlint:no-foo`, no longer reaches ESLint's config, where ESLint refused it as a rule it does not know. ESLint already left `biome:` names alone; it now does the same for every engine's own names.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - Five rules of the standard are marked as needing type information, as typescript-eslint defines them: `consistent-type-exports`, `no-deprecated`, `no-unnecessary-type-assertion`, `no-unsafe-return` and `prefer-nullish-coalescing`. ESLint loads type information only when an active rule needs it, so a policy that switched `prefer-optional-chain` off while one of these stayed on gave ESLint a rule it cannot run without types. A test now checks the mark against the rule list of the pinned Oxlint.

- [#8](https://github.com/santi020k/pawl/pull/8) [`c216738`](https://github.com/santi020k/pawl/commit/c216738b4c8aca30d361e2e3af5855a59754c0f8) Thanks [@santi020k](https://github.com/santi020k)! - A pnpm workspace whose `packages` list has no indent, or is a flow list such as `[apps/*, packages/*]`, on one line or over several, is read as a monorepo. Pawl saw a single package there, so it missed the technologies of the packages and gave none of them a Biome config of its own. Workspace patterns with a wildcard inside a name, such as `plugins/plugin-*`, with `**` at any depth, with braces or classes, and with a leading `!` are followed as pnpm follows them. The root is never one of the packages, even when the list names `.`.

## 0.1.0

### Minor Changes

- First public release of pawl: one standard for Biome, Oxlint, ESLint and Prettier, with guards for AI SDKs, Docker and Markdown checks, optional packs, a ratchet baseline and agent-friendly output.
- Covers the rules of `@santi020k/eslint-config-basic` without a plugin wherever Biome or Oxlint has one, with guards for Zod, Testing Library and Nuxt, and Markdown checks of pawl's own.
- The standard has 200 rules, including the `jsx-a11y` and `promise` rules that Biome or Oxlint enforce without the plugin. The Stencil pack uses the official `@stencil/eslint-plugin`.
- The policy takes path-scoped `overrides`, a `runtime`, `detect`, `gitignore`, `defaultIgnores` and `maxWarnings`, and refuses unknown keys. A JSON schema ships as `@santi020k/pawl/schema.json`.
- Every engine and pawl's own checks share one ignore list and follow `.gitignore`.
- `pawl doctor --format json` reports the setup and checks Node, Biome and plugin versions; `pawl check --max-warnings <n>` fails on too many warnings.
