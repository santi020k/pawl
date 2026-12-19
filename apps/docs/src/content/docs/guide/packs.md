---

title: Packs
description: "51 optional packs of ESLint plugin rules, for Vitest, Testing Library, Zod, unicorn and more. Pawl holds the rules; the plugin comes from your project or the ESLint toolkit."
head: [{ tag: title, content: "Packs: optional ESLint plugin rules | pawl" }]
---

A pack is a set of ESLint rules for one plugin. For libraries that need no plugin, see [Guards](/guide/guards/). Pawl ships each pack as data, its rules and levels. The plugin comes from your project, or from the ESLint toolkit, `@santi020k/pawl-eslint`, which brings the plugins of most packs in one install; see [The ESLint toolkit](/guide/install/#the-eslint-toolkit). There are 51, each checked against its real plugin.

```sh
pawl add zod testing-library   # installs eslint and the plugins, writes eslint.config.js if needed
pawl doctor                    # shows which packs are active
```

## The packs

| Kind                                   | Packs                                                                                                                             |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Base, on whenever ESLint is the linter | `javascript`, `typescript`                                                                                                        |
| Frameworks                             | `react-hooks`, `preact`, `next`, `angular`, `nest`, `hono`, `vue`, `svelte`, `astro`, `astro-doctor`, `solid`, `lit`, `stencil`   |
| Testing                                | `vitest`, `jest`, `jest-dom`, `testing-library`, `playwright`, `cypress`, `storybook`                                             |
| Libraries                              | `zod`, `tanstack-query`, `tanstack-router`, `i18next`, `ai`, `tailwind`, `graphql`, `graphql-schema`, `swagger`                   |
| Rule packs                             | `unicorn`, `regexp`, `node`, `promise`, `perfectionist`, `jsdoc`, `security`, `sonarjs`, `jsx-a11y`, `compat`, `depend`, `cspell` |
| Formats                                | `yaml`, `jsonc`, `markdown`, `mdx`, `toml`, `html`, `package-json`, `pnpm`                                                        |

## How packs switch on

- A pack for something your project depends on switches on as soon as its plugin is installed, by the project or through the ESLint toolkit. `init` tells you which ones fit.
- The rule packs and formats are opt-in: `pawl add` records them under `packs` in the policy.
- A pack starts from the plugin's own recommended rules, then applies the standard's levels, then your policy's `rules`.
- The `typescript` pack starts from typescript-eslint's `strictTypeChecked` and `stylisticTypeChecked` presets, so it needs type information: promises that nobody awaits, values of type `any` that reach typed code and assertions that change nothing are errors. The config files of pawl and of ESLint and Oxlint, such as `pawl.config.ts`, get its other rules without type information, so they parse when the `tsconfig.json` leaves them out, as Vite's and Svelte's templates do. Other config files at the root that no tsconfig includes, such as `vitest.config.ts`, go to typescript-eslint's default project, up to 8 of them. The pack leaves `@typescript-eslint/no-unsafe-class-instance-assignment` off: from typescript-eslint 8.73.0 it can overflow the stack and stop ESLint. See [Troubleshooting](/guide/troubleshooting/#eslint-fails-with-maximum-call-stack-size-exceeded).
- Where Biome is the linter, it keeps the rules it already enforces, so nothing is reported twice. That goes for the rules of a plugin's own preset too: Vue's multi-word component names, and the JSON pack's duplicate keys in the `.json` and `.jsonc` files Biome reads. A rule the standard holds back in Biome as unstable stays the plugin's.
- The `vue`, `svelte` and `astro` packs carry the standard's rules for scripts into the components they read, through the framework's parser: a `debugger`, a `var` or an `==` in a `<script setup>` fails as it does in a `.ts` file, and in a TypeScript project typescript-eslint's rules run there too. A component has no TypeScript program, so the rules that need type information stay on the `.ts` files. Where Biome is the linter, those rules stay Biome's.
- The `jsx-a11y` standard is in the catalog, so Biome and Oxlint enforce it without the plugin. Under ESLint its rules come with the pack, and are not reported as missing while the pack is off.
- A rule the installed plugin does not have is left out and listed by `pawl doctor`, so an older plugin does not break the run.

## Key order in data files

The `jsonc` pack leaves the order of keys alone. `package.json`, `tsconfig.json` and editor files such as `.vscode/tasks.json` are written in an order people read them in, and `jsonc/sort-keys` would make `pawl fix` rewrite it. The `yaml` and `toml` packs do not sort keys either. Turn sorting on in an override, for the files where the order means nothing:

```ts title="pawl.config.ts"
import { definePolicy } from '@santi020k/pawl'

export default definePolicy({
  packs: ['jsonc'],
  overrides: [{ files: ['src/locales/**/*.json'], rules: { 'jsonc/sort-keys': 'warn' } }]
})
```

## Starting from a plugin's preset

`unicorn/recommended` in `packs` starts the unicorn pack from the plugin's own recommended preset. Any pack takes a preset name this way.

```ts title="pawl.config.ts"
import { definePolicy } from '@santi020k/pawl'

export default definePolicy({
  packs: ['unicorn/recommended', 'regexp']
})
```

## Running next to Biome

An optional pack runs through ESLint next to Biome, or with ESLint as the only linter. The ESLint config stays one line:

```js title="eslint.config.js"
import { eslint } from '@santi020k/pawl'

export default eslint({ root: import.meta.dirname })
```
