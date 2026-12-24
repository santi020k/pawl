---

title: Coming from ESLint
description: "Move to pawl from eslint-config-basic, eslint-config-santi020k or any other ESLint flat config, and keep the rules and file scopes you set."
head: [{ tag: title, content: "Migrate an ESLint config to pawl | pawl" }]
---

Which config does your project use?

- [`@santi020k/eslint-config-basic`](#from-eslint-config-basic)
- [`@santi020k/eslint-config-santi020k`](#from-eslint-config-santi020k)
- [Any other flat config](#from-any-other-flat-config), or [a legacy `.eslintrc`](#convert-a-legacy-config)

## From eslint-config-basic

Pawl replaces `@santi020k/eslint-config-basic` and the packages that extend it, such as `@santi020k/eslint-config-react`. If your `eslint.config.js` holds little more than their options, remove them all and start from the pawl standard:

```sh
npm uninstall eslint @santi020k/eslint-config-basic
rm eslint.config.js
npx @santi020k/pawl init
```

To keep rules of your own, run `migrate` before you remove anything. Pawl 1.1.0 has [known problems](#known-problems-in-pawl-110) there; later versions don't. The [full guide](/guide/from-eslint-config/#from-eslint-config-basic) has both routes step by step, and maps the options, the `basic-eslint` commands and the rules.

## From eslint-config-santi020k

Pawl replaces `@santi020k/eslint-config-santi020k` too, and the two routes are the same. To start from the standard:

```sh
npm uninstall eslint @santi020k/eslint-config-santi020k
rm eslint.config.js
npx @santi020k/pawl init
```

To keep rules of your own on pawl 1.1.0, read its [known problems](#known-problems-in-pawl-110) first: this config runs into most of them. The [full guide](/guide/from-eslint-config/#from-eslint-config-santi020k) has the steps, and what each `ConfigOption`, `OptionalOption` and `SettingOption` becomes.

## From any other flat config

```sh
npx @santi020k/pawl migrate
```

`migrate` reads your `eslint.config.js` the way ESLint resolves it, compares the result with the pawl standard, and writes down only the difference.

Print the complete proposed report without writing files with `pawl migrate --dry-run --format markdown`. You can redirect it to a file for review.

## Before you start

- Run it at the root of the repo, where the ESLint config is.
- Install or upgrade to **ESLint 9.35 or later** in the project before migrating. Install the plugins the config imports too. Pawl uses the project's own ESLint to resolve the rules.
- Use a flat config. If you have a legacy config, convert it first.
- The repo has no pawl config yet. `migrate` writes one, so it stops when one is already there.

### Convert a legacy config

Run the converter yourself before `pawl migrate`. This keeps file-specific rules that sampling a legacy config could miss. If `pawl init` already created `eslint.config.js` or `pawl.config.ts`, move those generated files aside first.

- For an `.eslintrc` file, run `npx @eslint/migrate-config .eslintrc.json` with your actual filename.
- For `eslintConfig` in `package.json`, run `npx @eslint/migrate-config package.json` and rename the generated `package.mjs` to `eslint.config.mjs` so ESLint and pawl can find it.

Review the flat config and install any packages the converter lists. Then run `npx @santi020k/pawl migrate`. It runs `init` for you.

## File-specific rules

For flat configs, migration also reads the ordered config entries, including entries imported from shared configs. It carries supported file patterns, rule levels and ESLint options into the policy's `overrides`. Test exceptions stay in tests, workspace rules stay in their workspace, and later matching entries still win. These patterns apply to future files too; migration does not replace them with a list of today's files.

The migration report lists the ordered scopes. Review them alongside the rule differences before accepting the migration. Options under `overrides` still use ESLint's shape; Biome needs its own `biomeOptions`.

An entry with a `basePath` is read from that folder: its `files` are written from the root, as in `apps/web/**/*.ts`, and an entry without `files` covers `apps/web/**`. When a later entry repeats what an earlier one already set for the same files, it is left out, so a workspace keeps only what it changes.

## Workspace projects

Configs built with `defineConfig({ projects })` from `@santi020k/eslint-config-basic` migrate too. Their ignores, including the `.gitignore` of a project folder, become `ignore` patterns written from the root, such as `apps/web/generated.js`. The root `.gitignore` is left out: pawl reads it itself.

## Large scoped configs

A config with more than 24 entries scoped to some files, such as one built with `projects`, repeats the same entries for every folder. Replayed one by one, they'd make a policy nobody could read. So `migrate` compares such a config by what it does instead:

1. It takes one file of each kind (TypeScript source and declarations, JavaScript, tests, config files, Astro, JSON, YAML, Markdown and so on) in each workspace package and in the rest of the repo, preferring source files. Files in folders such as `scripts`, `bin`, `tests`, `fixtures`, `e2e`, `examples` and `docs` get samples of their own, so their exceptions are compared too. So do files in a scope of the old config that their neighbours are not in, such as `src/generated/**/*.js`, or that the scope's own `ignores` skip, and a fix for them names that scope, with its exclusions, not the whole folder. A file pattern of the old config that no sample is in, such as `future/**/*.js` for a folder with no files yet, gets a made-up file, `future/x.js`, so what it sets is kept for the files it will have. Each alternative of a brace pattern, such as `{future,legacy}/**/*.js`, is checked and made up on its own. A pattern no file can stand for is listed under "Left out".
2. For each of those files, it asks ESLint what the old config runs and what pawl runs, with pawl's packs and the technologies it detects in each package.
3. Where they match, nothing is written. A framework a project turned on, such as Astro or Tailwind, is usually covered this way: pawl gives a technology's rules to the packages that use it.
4. Where they differ, the level most files want goes under `rules`. A kind of file most folders treat alike gets one override, such as `**/*.{test,spec}.*`. A folder that differs gets `apps/web/**`, and a single kind of file in it gets `apps/web/**/*.ts`.
5. It checks the policy against every sample again. Where a broad override came out looser than the old config, it adds an exact one. Under "Sampled rule differences to review", the report lists each remaining lower level or different option by file and rule, with both settings. Separate sections identify unavailable rules and options ESLint rejected.

The report's "Compared by effect" section counts what matched, what was kept, the overrides and the exact fixes. Rules the old config ran on files pawl doesn't run them on are left out with a note. Examples are type-aware rules inside `.astro` files, or a framework's rules in packages that don't use it.

A sample stands for its folder and kind, and for its `scripts`, `tests` or similar folder when it sits in one. Review the overrides for files unlike their sample. With `--extends`, `migrate` replays the entries instead.

For a preset with scopes for technologies your project may use later, preview a migration based on the files you have today:

```sh
npx @santi020k/pawl migrate --existing-files-only --dry-run
```

This compares the same representative files from your project and skips the made-up files. It can produce fewer overrides. When you add a new file kind or workspace, check the backed-up ESLint config for rules that applied only there. The default migration also compares those future scopes.

## Adopting the standard

```sh
npx @santi020k/pawl migrate --adopt-standard
```

By default, `migrate` keeps every level of the old config that differs from pawl's. With `--adopt-standard` it keeps only what pawl would not enforce: a rule the old config ran that pawl doesn't, or a rule pawl runs with other options. Everywhere else it takes pawl's standard:

- A rule both run at another level, such as `warn` against `error`, takes pawl's level.
- A rule the old config turned off that pawl runs stays on. Its existing findings go into the baseline.

Nothing the old config enforced is dropped on a file pawl runs the rule on. As in any comparison by effect, a rule pawl doesn't run on some files, such as a type-aware rule inside `.astro` files, is left out there; "Left out" in the report names those rules, so review them. The report lists the rules under "Adopted from the standard", with both levels, and names the ones that will now report findings and the ones that now run at pawl's lower level, such as `warn` where the old config had `error`. Without the flag, the stricter old level stays. The flag always compares by effect, as for a large scoped config, and doesn't work with `--extends`. The library option is `adoptStandard`.

## Partial migrations

Some parts of an ESLint config have no place in the policy. Migration carries everything else, lists each part it left out under "Left out" in `.pawl/migration.md`, and says what to do about it:

- Parser, globals, plugin settings, `language` and processors set for some files only. Pawl sets these from what it detects and from its packs. Set `runtime`, `packs` or `detect` in the policy, or `globals` in an override for that folder, if a folder needs something else.
- Local `ignores` that have no plain glob form, such as a `!` re-inclusion. Other local ignores become exclusions after the override's files, as in `['/apps/web/**/*.js', '!/apps/web/legacy/**']`, so the skipped files keep what they had. Where that can't be written, the entry's stricter levels cover the skipped files too, and its looser levels, and options that differ from what those files had, are left out. No file ends up looser than before. Add an override for the files that should be looser. Ignores that only name code blocks inside other files, such as `**/*.md/*.ts`, need nothing: pawl lints those blocks with its own packs.
- Formatting and import-ordering rules set for some files only. The formatter and import sorting apply one style everywhere; set `style` if the code follows another.
- A rule set under two names in one entry, such as `no-unused-vars` and `@typescript-eslint/no-unused-vars`. Pawl has one rule for both and keeps the stricter level.
- A rule whose level changes in an entry whose files had different options before it. The override takes the options set last; check them.
- A `basePath` outside the project.

Migration still stops before writing files for what it can't carry safely: AND-pattern arrays, patterns that differ across engines, scoped `linterOptions`, and severity-only rules that would inherit options from a pawl preset or a parent policy. The error says what needs manual attention. `--keep-config` doesn't bypass this check.

## What it writes

| File                 | Content                                                                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `pawl.config.ts`     | The rule levels and options that differ from the standard, the packs for the plugins you use, the style, and your ignores |
| `eslint.config.js`   | One line: `export default eslint({ root: import.meta.dirname })`. The old file is kept as `eslint.config.before-pawl.js`  |
| `.pawl/migration.md` | A full account of what was kept, what the formatter replaces, and what the standard adds                                  |

Then it runs `init`, which installs the tools and records the baseline.

## How rules are carried over

- A rule at the same level as the standard, or as a pack sets it, is not written down.
- A rule at a different level is kept at your level, under `rules`. Delete the line to take the standard.
- Options that differ go under `options`. ESLint and Oxlint take them. Biome keeps the standard's; set `biomeOptions` by hand where you need the same in Biome.
- Formatting rules are dropped: the formatter does their job. Their quotes, semicolons, indent and line width become the `style`.
- A Prettier config decides the `style` where there is one, in `.prettierrc`, `.prettierrc.json` or `package.json`. An option it leaves out is read from `.editorconfig`, as Prettier reads it (`indent_style`, `indent_size`, `tab_width`, `max_line_length` and `quote_type`), and otherwise counts as what Prettier does by itself, such as double quotes and 80 columns, so the code keeps the format it has. Pawl says so when the config is one it cannot read, such as `prettier.config.js`; set `style` by hand then.
- Import ordering rules are dropped: import sorting does their job.
- When your config follows a plugin's own recommended preset, the pack starts from it, as in `unicorn/recommended`.
- Rules the standard adds apply from now on. Their existing findings go into the baseline, so nothing fails on day one.

## Shared configs

When your config comes from a shared config package, the plugins are often that package's dependencies and not your project's. `migrate` looks for them there too, so a plugin rule at the level its pack sets is not written down.

The setup step adds the plugins required by the migrated rules and packs to your project’s dependencies, including plugins that npm made available through the old shared config. For packs, migration reuses the plugin version it compared when that version is supported. For Vue, setup also declares the parser so component checks keep working when the old package is removed. A plugin that is older than pawl works with, as an old shared config can bring, is installed at the oldest major version that works. After migration, remove the old package, reinstall from the lockfile and run `pawl check --ci`. The backup, `eslint.config.before-pawl.js`, still imports the old package, so the policy lists it under `ignore`. Delete both when you no longer need them.

## Known problems in pawl 1.1.0

Later versions fix all of these, and the workarounds do no harm there. `npx @santi020k/pawl --version` prints the version you'd run.

- **npm stops with `ERESOLVE` over `@vitest/eslint-plugin`, and pawl isn't installed.** This happens in projects on TypeScript 5, because version 1.6.28 of the plugin needs TypeScript 6. Install the last version for TypeScript 5 before you migrate, and pawl keeps it:

  ```sh
  npm install -D @vitest/eslint-plugin@1.6.27 eslint-plugin-n@18
  ```

- **npm keeps an old `eslint-plugin-n`**, such as 16, that the shared config brought. Pawl needs 18. Install it first as above, or run `npx --no pawl upgrade` after the migration.
- **`pawl check` exits with code 2 over a rule the old config turns off** and its plugin no longer has, such as `@typescript-eslint/indent`. Delete every line with that rule from `pawl.config.ts`, then run `npx --no pawl fix` and `npx --no pawl baseline`. In every version, a rule that is on and doesn't exist is still an error.
- **`pawl check` reports `eslint.config.before-pawl.js`** once the old package is gone. Delete the file. It's only a backup: neither ESLint nor pawl loads it as a config.
- **npm stops with `ERESOLVE` over `@eslint/js`** when you run `init --engine eslint` in a project on ESLint 9. Run `npm install -D @eslint/js@9` first.
- **`pawl check` runs Biome after `migrate --engine eslint`** or `--engine oxlint`, and reports `biome.json` as out of date. Add `engine: 'eslint'`, or the engine you chose, to `pawl.config.ts`. Do the same with `formatter` if you passed `--formatter`. Then run `npx --no pawl sync` and `npx --no pawl baseline`.

## Ignores

The ignore patterns of your config are carried over, from a JavaScript or a TypeScript config. A pattern pawl already skips by default is left out, also when it is repeated for each workspace, as in `packages/a/**/dist`. A path of your own, such as `apps/web/public/archive`, is kept.

A list with `!` patterns keeps its order and its patterns as written, so `generated/**/*` and then `!generated/keep.js` still checks `keep.js`. ESLint looks inside no folder it skips, so a re-inclusion after `vendor/**` or `vendor/` takes nothing back and is left out. One whose folders are a glob, such as `!**/keep.js`, is kept, and `migrate` says pawl may now check files ESLint didn't.

## Onto a company policy

```sh
npx @santi020k/pawl migrate --extends @acme/pawl-policy
```

With `--extends`, the new `pawl.config.ts` builds on that policy, and `migrate` compares your config with the standard plus the policy. Only what differs from the policy is written down: rule levels, style and ignores.

Explicit source rules take precedence over unlocked parent levels. Locked rules retain their policy floor; the report lists source settings raised to satisfy that floor. Parent rules and exceptions remain where the source says nothing.

Install the policy package first: `migrate` has to read it to compare. A relative path to a policy file works too.

Parent file overrides are supported with the precedence described below. Unsupported option inheritance or scope composition stops before any files are written.

## Options

| Option                  | Meaning                                                                                                   |
| ----------------------- | --------------------------------------------------------------------------------------------------------- |
| `--dry-run`             | Show the plan and change nothing                                                                          |
| `--keep-config`         | Write the policy and leave the ESLint config file alone                                                   |
| `--extends`             | Build on a policy and carry over only what differs                                                        |
| `--existing-files-only` | Compare rules on existing files. Skip stand-ins for scopes with no sample. Incompatible with `--extends`. |
| `--adopt-standard`      | Take pawl's levels where it runs the rule too; keep only what pawl would not enforce                      |
| `--yes`                 | Do not ask before writing                                                                                 |

## Extending a policy with file overrides

Migration replays explicit source rules in their original order after the shared
policy's overrides. Parent exceptions still apply where the source does not name
the rule. Source rules can replace unlocked parent levels; `locked` rules always
retain their policy floor, including in tests and scripts.

For example, a shared script exception for `no-console` remains when the source
only adds test-specific `no-debugger` settings. If the source explicitly enables
`no-console` in scripts, that explicit setting takes precedence. Migration reports
source levels that were raised to satisfy a locked floor.

Rule options retain ESLint's source inheritance. A severity-only rule that would
accidentally inherit different options from the parent or a preset is rejected
before writing the policy, backup or migration report. Set explicit source options
or compose that configuration manually. ESLint options are never translated into
Biome options: review the report's engine coverage and option differences.
