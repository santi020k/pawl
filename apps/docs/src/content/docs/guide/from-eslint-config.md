---

title: Coming from our older ESLint configs
description: "Move a project from @santi020k/eslint-config-basic or @santi020k/eslint-config-santi020k to pawl: packages, options, rules and commands."
head: [{ tag: title, content: "Move from eslint-config-basic or santi020k | pawl" }]
---

Pawl replaces `@santi020k/eslint-config-basic` and `@santi020k/eslint-config-santi020k`. Both stay on npm and keep working at the versions you have, and new work goes into pawl.

What changes: Biome lints and formats most files by itself, ESLint runs only for the [packs](/guide/packs/) that need it, and what the code already has goes into a [baseline](/guide/ratchet/) instead of blocking you.

## Pick a route

| Your ESLint config                                       | Route                                               |
| -------------------------------------------------------- | --------------------------------------------------- |
| Little more than the shared config and its options       | [Start from the standard](#start-from-the-standard) |
| Rules, overrides or ignores of your own you want to keep | [Keep your rules](#keep-your-rules)                 |

Commit your work first, so you can review or undo every step. The commands below use npm; pawl uses your project's own package manager when it installs something.

## Start from the standard

1. Remove the old config, and ESLint with it. Pawl installs ESLint again if you add a pack that needs it.

   ```sh
   npm uninstall eslint @santi020k/eslint-config-basic
   rm eslint.config.js
   ```

   Uninstall every other `@santi020k/eslint-config-*` package in your `package.json` too, or `@santi020k/eslint-config-santi020k` if that is the one you use.

2. Set up pawl. It writes `biome.json`, adds the `check` and `fix` scripts, installs the tools and records the baseline.

   ```sh
   npx @santi020k/pawl init
   ```

3. Check the project, and add the packs `init` suggested if you want them.

   ```sh
   npx --no pawl check
   npx --no pawl add vitest react-hooks
   ```

   A new pack reports what it finds in the code you have. `npx --no pawl fix` fixes what it safely can, and `npx --no pawl baseline` accepts the rest.

4. [Clean up](#clean-up).

## Keep your rules

`pawl migrate` reads the resolved config, compares it with the pawl standard and writes only the difference. It works for both packages.

1. Leave the old packages installed for now: `migrate` has to load them. On pawl 1.1.0, a project with TypeScript 5 and Vitest needs [one command first](/guide/migrate/#known-problems-in-pawl-110).

2. Preview the result, then run it:

   ```sh
   npx @santi020k/pawl migrate --adopt-standard --existing-files-only --dry-run
   npx @santi020k/pawl migrate --adopt-standard --existing-files-only
   ```

   Use both flags. The old configs carry settings for every framework and file type they support, and without the flags the policy repeats those scopes, which is thousands of lines even in a small project. `--adopt-standard` takes pawl's level where pawl runs the same rule, and `--existing-files-only` compares only the kinds of file you have. See [Adopting the standard](/guide/migrate/#adopting-the-standard).

3. Read `.pawl/migration.md`. "Left out" lists what has no place in the policy and what to do about it. Then trim `pawl.config.ts`: any line you delete goes back to the standard.

4. Remove the old packages and the backup of the old config, which imports them. If `ignore` in `pawl.config.ts` lists the backup, delete that entry too:

   ```sh
   npm uninstall @santi020k/eslint-config-basic
   rm eslint.config.before-pawl.js
   ```

5. Bring the ESLint plugins that came with the old config up to the versions pawl works with, and check:

   ```sh
   npx --no pawl upgrade
   npx --no pawl check
   ```

   `npx --no pawl doctor` should end with "No problems found."

6. [Clean up](#clean-up).

## Clean up

- Point your scripts at pawl: `lint` becomes `pawl check` and `lint:fix` becomes `pawl fix`. In CI, run `pawl check --ci`.
- Delete `eslint-suppressions.json` if `basic-eslint baseline` made one. `.pawl/baseline.json` takes its place; commit it.
- Biome doesn't read `eslint-disable` comments. What they hid counts as an existing finding and is in the baseline. The comments themselves are counted too, so a file can lose them but not gain more.
- If editors format on save with ESLint, switch them to Biome. `init` and `migrate` write the settings for VS Code. See [Editors](/guide/editors/).

## From eslint-config-basic

**Remove** `@santi020k/eslint-config-basic` and every package of the family you added, such as `@santi020k/eslint-config-react` or `@santi020k/eslint-config-testing`. **Install** `@santi020k/pawl`; `init` and `migrate` do it for you.

| In `defineConfig`                                                    | In pawl                                                                                                             |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `frameworks`, `autoFrameworks`                                       | Nothing to set: frameworks are detected from `package.json`. `detect: { exclude: ['next'] }` leaves one out         |
| `features`, `extensions`, `formats`, `libraries`, `testing`, `tools` | The [pack](/guide/packs/) of the same tool: `pawl add vitest yaml`                                                  |
| `strict: 'ci'`                                                       | `maxWarnings: 0`, so a new warning fails the check                                                                  |
| `strict: 'pedantic'`                                                 | `strict: true` and `maxWarnings: 0`                                                                                 |
| `typescript: 'strict'`                                               | `pawl add typescript`, which runs typescript-eslint's type-checked presets                                          |
| `formatting`                                                         | [`style`](/reference/config/#style): `quotes`, `semicolons`, `trailingCommas`, `arrowParens`, `indent`, `lineWidth` |
| `projects`, `projectDefaults`                                        | Nothing to set: pawl [runs once from the root](/guide/monorepos/). Use `overrides` for a folder that differs        |
| `ignores`                                                            | `ignore`. `.gitignore` is read by default                                                                           |
| `runtime`                                                            | `runtime`                                                                                                           |
| `detection`                                                          | `detect`                                                                                                            |
| `preset`                                                             | [A policy package](/guide/policy/#a-shared-policy) in `extends`, if several repos share one                         |
| Flat config objects after the options                                | `rules`, `options` and `overrides`                                                                                  |

### Commands

| `basic-eslint`                  | Pawl                                                                       |
| ------------------------------- | -------------------------------------------------------------------------- |
| `init`                          | `pawl init`                                                                |
| `update`                        | `pawl sync` rewrites the config files, `pawl upgrade` also moves the tools |
| `install`                       | `pawl add <pack>`                                                          |
| `explain`, `inspect`            | `pawl doctor` for the project, `pawl explain <rule>` for one rule          |
| `doctor`, `compatibility`       | `pawl doctor`. For `--fix`, run `pawl sync` or `pawl upgrade`              |
| `baseline`, with `--prune`      | `pawl baseline`, run again after you fix findings                          |
| `migrate`                       | `pawl migrate`                                                             |
| `generate-skill`                | `pawl init --agents`                                                       |
| `eslint .` and `eslint . --fix` | `pawl check` and `pawl fix`                                                |

`explain-preset`, `profile`, `snapshot`, `diff`, `config-types`, `docs` and the ESLint MCP scaffold have no equivalent.

## From eslint-config-santi020k

**Remove** `@santi020k/eslint-config-santi020k`. **Install** `@santi020k/pawl`; `init` and `migrate` do it for you. The old config stays on ESLint 9. Pawl works with ESLint 9.35 or later and with ESLint 10, so you can upgrade it once the old package is gone.

| In `eslintConfig`                                                   | In pawl                                                                                                     |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `ConfigOption.Ts`                                                   | Nothing to set: TypeScript is detected. `pawl add typescript` adds typescript-eslint's type-checked presets |
| `ConfigOption.React`, `Next`, `Astro`, `Expo`                       | Nothing to set: they are detected. The `react-hooks`, `next` and `astro` packs add their ESLint plugins     |
| `OptionalOption.Vitest`, `Tailwind`, `Stencil`, `Cspell`, `I18next` | `pawl add` with `vitest`, `tailwind`, `stencil`, `cspell` or `i18next`                                      |
| `OptionalOption.Mdx`, `Markdown`                                    | `pawl add` with `mdx` or `markdown`. Pawl also has Markdown checks that need no plugin                      |
| `SettingOption.Gitignore`                                           | On by default. `gitignore: false` turns it off                                                              |
| Flat config objects next to `eslintConfig()`                        | `rules`, `options` and `overrides`                                                                          |

This package had no commands of its own. `eslint .` becomes `pawl check`, and `eslint . --fix` becomes `pawl fix`.

## How the rules map

Rules keep their ESLint names, so `no-console` or `@typescript-eslint/no-explicit-any` in your policy sets the check whichever engine runs it. `npx --no pawl explain <rule>` shows what enforces a rule and its level in your project.

Of the 260 rules `eslint-config-basic` set itself:

| Outcome                                          | Rules |
| ------------------------------------------------ | ----: |
| Enforced by Biome with no plugin                 |    86 |
| Enforced by Biome with `strict: true`            |    26 |
| Enforced by Oxlint, or by ESLint with its plugin |    17 |
| Checked by pawl itself                           |    17 |
| Replaced by the formatter or import sorting      |    41 |
| Only through ESLint, with the plugin's pack      |    54 |
| Left out on purpose                              |    19 |

The [rule by rule list](https://github.com/santi020k/pawl/blob/main/docs/rules-from-eslint-config-basic.md) names each one, and the [comparison](https://github.com/santi020k/pawl/blob/main/docs/eslint-config-basic-comparison.md) covers frameworks, formats and tools. The [rules reference](/reference/rules/) has what pawl enforces today.

There is no such list for `eslint-config-santi020k`. For either package, `npx @santi020k/pawl migrate --adopt-standard --existing-files-only --dry-run --format markdown` prints how each rule of your own config maps, without writing a file.

## What has no equivalent

- **Style rules the formatter doesn't cover**, such as blank lines between statements. The formatter sets one layout and has no option for them.
- **Framework packages that only set file patterns**: Vite and Slidev. Pawl needs none for them.
- **Qwik's `no-async-prevent-default`** and **TSDoc's `syntax`**: pawl has no pack for these plugins. The rest of the Qwik rules run through Biome.
- **GitHub Actions rules**. `pawl init --workflow` writes a workflow, but pawl doesn't lint the ones you have.
- **Rule timing and config snapshots**, the `profile`, `snapshot` and `diff` commands.

If you need one of these, keep ESLint as the linter and compose the plugin with pawl: see [Existing ESLint setups](/guide/existing-eslint/).

## Stay on ESLint

To keep ESLint as the only linter, pass `--engine eslint` to `init` or `migrate`. Pawl then builds `eslint.config.js` from the policy, and Biome only formats. With pawl 1.1.0, two of the [known problems](/guide/migrate/#known-problems-in-pawl-110) are about this option.

npm may refuse the plugins, the last step of the install, because `eslint-plugin-unicorn` needs ESLint 10.4 and `eslint-plugin-react` doesn't take ESLint 10. Pawl itself is installed by then. Install [the ESLint toolkit](/guide/install/#the-eslint-toolkit), which brings the plugins at versions that work together, then finish the setup:

```sh
npm install -D @santi020k/pawl-eslint
npx --no pawl fix
npx --no pawl baseline
```

On ESLint 10, the rules that only `eslint-plugin-react` has, such as `react/jsx-key`, stay off until that plugin supports it. `npx --no pawl doctor` lists them.

If something in the move doesn't work, [open an issue](https://github.com/santi020k/pawl/issues) with your old `eslint.config.js`.
