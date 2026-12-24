# Comparing Pawl with eslint-config-basic

This snapshot records which checks projects could carry over from `@santi020k/eslint-config-basic` 3.6. The comparison began on November 18, 2026 with Biome 2.6.8 and ESLint 10. The counts below reflect the catalog at the time this comparison moved out of the [README](../README.md).

For a new migration, start with [Coming from our older ESLint configs](https://pawl.santi020k.com/guide/from-eslint-config/). The [rule catalog](https://pawl.santi020k.com/reference/rules/) and [pack guide](https://pawl.santi020k.com/guide/packs/) describe current coverage.

Pawl carries over the rules and levels without depending on the old config. It compiles the standard for Biome, Oxlint or ESLint. Optional packs use ESLint plugins for additional checks. A rule domain is Biome's group of rules for a technology. In the tables, “Biome's rules” means the recommended rules in that domain.

## Engines

| Engine       | eslint-config-basic                                                              | Pawl                                                                                            |
| ------------ | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| ESLint       | The engine                                                                       | A linter you can choose, and the host for every optional pack                                   |
| Biome        | Compatibility only: turns off overlapping ESLint rules                           | The default linter and formatter when you leave the choice to pawl                              |
| Oxlint       | Compatibility only: turns off overlapping ESLint rules                           | A linter you can choose. It enforces 167 of the 207 rules; ESLint can host the packs next to it |
| Prettier     | Compatibility only                                                               | A formatter you can choose                                                                      |
| TypeScript 7 | TypeScript files cannot be linted: typescript-eslint 8.73 does not load under it | Works through Biome, which does not use the compiler                                            |

## Rules

The old config set 260 rules itself. Rules it inherited from plugin presets are not counted here.

| Source in eslint-config-basic          | Rules it set | In pawl | In pawl, strict only | In pawl, by Oxlint or pawl itself | Replaced by the formatter | Not in pawl yet |
| -------------------------------------- | -----------: | ------: | -------------------: | --------------------------------: | ------------------------: | --------------: |
| Core (ESLint core, stylistic, imports) |           66 |      24 |                    3 |                                 4 |                        29 |               6 |
| TypeScript                             |           32 |      18 |                    7 |                                 0 |                         1 |               6 |
| Unicorn                                |           26 |      12 |                    4 |                                 8 |                         0 |               2 |
| Astro                                  |           11 |       3 |                    0 |                                 0 |                         6 |               2 |
| Qwik                                   |           12 |      10 |                    0 |                                 0 |                         1 |               1 |
| Markdown                               |           10 |       0 |                    2 |                                 4 |                         1 |               3 |
| Vue                                    |            9 |       2 |                    4 |                                 1 |                         1 |               1 |
| Vitest                                 |            9 |       6 |                    0 |                                 3 |                         0 |               0 |
| Stencil                                |           18 |       0 |                    0 |                                 0 |                         0 |              18 |
| Zod                                    |            9 |       0 |                    0 |                                 7 |                         0 |               2 |
| Testing Library                        |            7 |       0 |                    0 |                                 5 |                         0 |               2 |
| Angular                                |            6 |       0 |                    0 |                                 0 |                         0 |               6 |
| Everything else                        |           45 |      12 |                    6 |                                 1 |                         2 |              24 |
| **Total**                              |      **260** |  **87** |               **26** |                            **33** |                    **41** |          **73** |

- "In pawl" means Biome enforces it with no plugin, under its own name or as an alias.
- "Strict only" rules are ones Biome still marks as unstable.
- "By Oxlint or pawl itself" means Oxlint enforces it and Biome has no equivalent (16 rules), or a guard or a Markdown check of pawl's own does (17). Oxlint still marks one of the 16, `import/export`, as unstable, so it too is on only under strict.
- Of the 73 not in pawl yet, 18 were left out on purpose.

The rule-by-rule list is in [the rule mapping](rules-from-eslint-config-basic.md). Pawl also has rules the old config did not set: the catalog holds 207.

## Frameworks

| Framework             | eslint-config-basic | Pawl detects it | Pawl rules through Biome                         | Biome 2.6.8                                         | Through ESLint                                |
| --------------------- | ------------------- | --------------- | ------------------------------------------------ | --------------------------------------------------- | --------------------------------------------- |
| React                 | Package             | Yes             | 13, plus Biome's React rules                     | Rule domain                                         | Optional pack (`react-hooks`)                 |
| Next.js               | Package             | Yes             | The React rules, plus Biome's Next.js rules      | Rule domain                                         | Optional pack                                 |
| Expo and React Native | Package (Expo)      | Yes             | The React rules, plus Biome's React Native rules | Rule domain (React Native)                          | No                                            |
| Preact                | Package             | Yes             | None                                             | None                                                | Optional pack (`preact`)                      |
| React Router          | Package             | Yes             | The React rules                                  | None of its own                                     | No                                            |
| Remix                 | Package             | As React Router | The React rules                                  | None of its own                                     | No                                            |
| TanStack Start        | Package             | Yes             | None of its own                                  | None of its own                                     | No                                            |
| Qwik                  | Package             | Yes             | 9, plus Biome's Qwik rules                       | Rule domain                                         | No                                            |
| Solid                 | Package             | Yes             | Biome's Solid rules                              | Rule domain                                         | Optional pack                                 |
| Vue                   | Package             | Yes             | 5 (4 strict only), plus Biome's Vue rules        | Rule domain; full `.vue` support is experimental    | Optional pack                                 |
| Nuxt                  | Package             | Yes             | The Vue rules                                    | None for Nuxt itself                                | Optional pack (Vue)                           |
| Svelte                | Package             | Yes             | 2 (strict only), plus Biome's Svelte rules       | Rule domain; full `.svelte` support is experimental | Optional pack                                 |
| Astro                 | Package             | Yes             | Biome's Astro rules                              | Rule domain; full `.astro` support is experimental  | Optional pack                                 |
| Angular               | Package             | Yes             | None                                             | None                                                | Optional pack                                 |
| Lit                   | Package             | Yes             | None                                             | None                                                | Optional pack                                 |
| Nest                  | Package             | Yes             | None                                             | None                                                | Optional pack                                 |
| Hono                  | Package             | Yes             | Import guard                                     | Import guard                                        | Optional pack (`hono`) and code-pattern guard |
| Vite                  | Package             | Yes             | None                                             | None                                                | No pack: it only set file patterns            |
| Slidev                | Package             | No              | None                                             | None                                                | No pack: it only set file patterns            |

An optional pack runs through ESLint next to Biome, or with ESLint as the only linter. Biome keeps the rules it already enforces, so nothing is reported twice.

## Languages and formats

| Format                      | eslint-config-basic                | Pawl                                                        |
| --------------------------- | ---------------------------------- | ----------------------------------------------------------- |
| JavaScript, TypeScript, JSX | Lint, and style through lint rules | Lint and format                                             |
| JSON, JSONC, `package.json` | Lint                               | Lint and format through Biome; more with the optional pack  |
| CSS                         | Lint                               | Lint and format                                             |
| GraphQL                     | Lint                               | Lint and format                                             |
| YAML                        | Lint                               | Format through Biome; lint with the optional pack           |
| Markdown                    | Lint                               | Format through Biome; lint with the optional pack           |
| HTML                        | Lint                               | Experimental in Biome; lint with the optional pack          |
| MDX                         | Lint                               | Not verified                                                |
| TOML                        | Lint                               | Lint with the optional pack                                 |
| Rust                        | No                                 | Clippy and rustfmt, with `languages: ['rust']`              |
| Swift                       | No                                 | SwiftLint and SwiftFormat or swift-format, with `languages` |
| Kotlin                      | No                                 | ktlint, with `languages`                                    |

## Testing

| Tool            | eslint-config-basic | Pawl                                                    |
| --------------- | ------------------- | ------------------------------------------------------- |
| Vitest          | Yes                 | 7 test rules through Biome, more with the optional pack |
| Jest            | Yes                 | The same 7 test rules, more with the optional pack      |
| Playwright      | Yes                 | Biome's Playwright rules, more with the optional pack   |
| Testing Library | Yes                 | Optional pack                                           |
| jest-dom        | Yes                 | Optional pack                                           |
| Cypress         | Yes                 | Optional pack                                           |

## Rule packs

| Pack                     | eslint-config-basic | Pawl                                                                                         |
| ------------------------ | ------------------- | -------------------------------------------------------------------------------------------- |
| Accessibility            | Yes                 | Biome's recommended accessibility rules, more with the optional pack                         |
| Best practices           | Yes                 | Yes, 3 of 3 (1 strict only)                                                                  |
| No focused tests         | Yes                 | Yes                                                                                          |
| Unicorn                  | Yes                 | 16 of 26 through Biome (4 strict only) and 8 through Oxlint; the rest with the optional pack |
| Security                 | Yes                 | Biome's recommended security rules, more with the optional pack                              |
| Boundaries               | Yes                 | 1 of 3, strict only                                                                          |
| Node (`eslint-plugin-n`) | Yes                 | Optional pack                                                                                |
| Regexp                   | Yes                 | Optional pack                                                                                |
| Perfectionist            | Yes                 | Import sorting through Biome; the rest with the optional pack                                |
| SonarJS                  | Yes                 | Optional pack                                                                                |
| Compat (browserslist)    | Yes                 | Optional pack                                                                                |
| De Morgan                | Yes                 | Pawl's own rule, no plugin: `pawl add de-morgan`                                             |
| Depend                   | Yes                 | Optional pack. Pawl also flags undeclared dependencies itself                                |
| Astro Doctor             | Yes                 | Optional pack (`astro-doctor`)                                                               |

## Tools

| Tool           | eslint-config-basic | Pawl                                                                           |
| -------------- | ------------------- | ------------------------------------------------------------------------------ |
| Turborepo      | Yes                 | Detected, 1 rule, per-package configs                                          |
| Nx             | Yes                 | Detected                                                                       |
| pnpm           | Yes                 | Detected as the package manager. Optional pack (`pnpm`)                        |
| Prettier       | Compatibility       | A formatter you can choose                                                     |
| CSpell         | Yes                 | Optional pack                                                                  |
| JSDoc          | Yes                 | Optional pack                                                                  |
| Docker         | Yes                 | Pawl's own checks for Dockerfiles and Compose files (17), plus the `yaml` pack |
| GitHub Actions | Yes                 | No rules. `init --workflow` writes a workflow                                  |
| Swagger        | Yes                 | Optional pack (`swagger`), 9 rules                                             |

## Libraries

| Library                                                                          | eslint-config-basic | Pawl                                                                                            |
| -------------------------------------------------------------------------------- | ------------------- | ----------------------------------------------------------------------------------------------- |
| Tailwind CSS                                                                     | Yes                 | Biome's Tailwind rules, more with the optional pack (`tailwind`)                                |
| TanStack Query                                                                   | Yes                 | Biome's TanStack Query rules, more with the optional pack                                       |
| ORM                                                                              | Yes                 | Biome's Drizzle rules. Other ORMs are out of the goal                                           |
| Zod                                                                              | Yes                 | Optional pack                                                                                   |
| Stencil                                                                          | Yes                 | Optional pack                                                                                   |
| Storybook                                                                        | Yes                 | Optional pack                                                                                   |
| i18next                                                                          | Yes                 | Optional pack                                                                                   |
| AI SDK, LangChain, LlamaIndex, Mastra, MCP, OpenAI Agents, AutoGen, Google GenAI | Yes                 | Guards for each, with no plugin, plus OpenAI and Anthropic. Optional pack for the AI SDK (`ai`) |

## Commands and workflow

| Feature                          | eslint-config-basic      | Pawl                                                                                                      |
| -------------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------- |
| `init`                           | Writes the ESLint config | Writes config, scripts, editor settings and the baseline; optional CI, hooks and agent files              |
| `check` and `fix`                | Through `eslint`         | Yes, across engines                                                                                       |
| `explain`                        | Yes                      | Yes                                                                                                       |
| `doctor`                         | Yes, with `--fix`        | Yes. `sync` repairs the config                                                                            |
| `baseline`                       | Yes                      | Yes, plus a ratchet on disable comments and on tests getting weaker                                       |
| `profile` (time budgets)         | Yes                      | Not planned                                                                                               |
| `snapshot` and `diff`            | Yes                      | Not planned                                                                                               |
| `config-types`                   | Yes                      | Not needed                                                                                                |
| `migrate`                        | From its own v2          | From ESLint flat configs; lists what it leaves out, stops only on what it cannot carry safely             |
| Agent files                      | `generate-skill`         | `AGENTS.md` block, a skill, hooks for each edit and for when the agent stops, and a guard on the baseline |
| Output for agents                | No                       | Yes, `--format agent`, the default when an agent runs pawl                                                |
| ESLint MCP scaffold              | Yes                      | Not planned                                                                                               |
| GitHub Action                    | Yes                      | `init --workflow` writes a workflow                                                                       |
| Company policy with locked rules | No                       | Yes                                                                                                       |
| Per-package rules in a monorepo  | Not checked              | Yes, under Biome, Oxlint and ESLint                                                                       |

## Optional packs

51 packs, each checked against its real plugin:

| Kind                                   | Packs                                                                                                                             |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Base, on whenever ESLint is the linter | `javascript`, `typescript`                                                                                                        |
| Frameworks                             | `react-hooks`, `preact`, `next`, `angular`, `nest`, `hono`, `vue`, `svelte`, `astro`, `astro-doctor`, `solid`, `lit`, `stencil`   |
| Testing                                | `vitest`, `jest`, `jest-dom`, `testing-library`, `playwright`, `cypress`, `storybook`                                             |
| Libraries                              | `zod`, `tanstack-query`, `tanstack-router`, `i18next`, `ai`, `tailwind`, `graphql`, `graphql-schema`, `swagger`                   |
| Rule packs                             | `unicorn`, `regexp`, `node`, `promise`, `perfectionist`, `jsdoc`, `security`, `sonarjs`, `jsx-a11y`, `compat`, `depend`, `cspell` |
| Formats                                | `yaml`, `jsonc`, `markdown`, `mdx`, `toml`, `html`, `package-json`, `pnpm`                                                        |

A pack for something the project depends on is offered by `pawl init`. The others are opt-in: `pawl add unicorn`.

A pack can also start from the plugin's own preset: `unicorn/recommended` is the unicorn pack on top of everything the plugin recommends.

## Remaining work at the time of the comparison

1. Move the 27 strict-only rules into the default standard as Biome and Oxlint mark them stable: 26 in Biome and `import/export` in Oxlint.
2. Packs for Vite and Slidev. The old config only set file patterns for them.
3. `profile`, `snapshot` and `diff` are not planned unless you want them back.

## Limitations at the time of the comparison

- Code-pattern guards under Oxlint alone. They run in Biome and in ESLint. Oxlint's own plugin system is in alpha and crashed where pawl was built, so it is not used yet.
- Rewriting the larger plugins. Pawl's own rules match shapes of code; plugins such as unicorn, regexp or typescript-eslint analyse it, and stay optional packs.
- Linting an OpenAPI document itself. The `swagger` pack checks the NestJS decorators that produce it.
- A standard of pawl's own for Rust, Swift and Kotlin. Pawl runs their tools with the project's config; it does not compile its rules for them.
- Java, Go and Python. Pawl finds no project in them.
