---

title: API
description: "The @santi020k/pawl API: definePolicy and eslint() for config files, the policy helpers, check and the JSON report, and the internal entry the CLI is built from."
head: [{ tag: title, content: "API reference: @santi020k/pawl exports | pawl" }]
---

The package is ESM and has no runtime dependencies. The root and internal entries serve different callers.

- `@santi020k/pawl` is what config files, policy packages and tools that run pawl use. Semantic versioning covers it: from 1.0, only a major release changes or removes one of its exports. See [Versioning and support](/reference/versioning/).
- `@santi020k/pawl/internal` is what the CLI is built from. Any release may change it, a patch included.

The generated [`api.md`](https://github.com/santi020k/pawl/blob/main/packages/pawl/api.md) lists every export of the stable entry with its declaration, and the names of the internal one. No name is exported from both.

## In config files

These two are the ones most projects touch.

```ts title="pawl.config.ts"
import { definePolicy } from '@santi020k/pawl'

export default definePolicy({ rules: { 'no-console': 'off' } })
```

```js title="eslint.config.js"
import { eslint } from '@santi020k/pawl'

export default eslint({ root: import.meta.dirname })
```

## Exports

| Area        | Exports                                                                                         |
| ----------- | ----------------------------------------------------------------------------------------------- |
| Policy      | `definePolicy`, `defaultPolicy`, `loadPolicy`, `resolvePolicy`, `mergeLayers`, `effectiveRules` |
| ESLint      | `eslint`, `eslintPlan`, `eslintPlanFor`                                                         |
| Rules       | `RULES`, `getRule`, `findRule`, `canonicalName`, `GATED_TAGS`                                   |
| Check       | `check`, `exitCode`, `EXIT_OK`, `EXIT_FINDINGS`, `EXIT_SETUP`                                   |
| JSON report | `formatJson`, `readCheckReport`, `CHECK_REPORT_VERSION`                                         |
| Format      | `formatFile`, `formatFiles`                                                                     |
| Version     | `VERSION`                                                                                       |

Use `PolicyLayer` for the entries passed to `mergeLayers` and `CheckProgress` for the events delivered to `check({ root, progress })`. Both types are available from the root entry.

A policy package can test itself with these: resolve it with `resolvePolicy`, read the level of each rule with `effectiveRules`, check that it names only catalog rules with `getRule`, and check its locks with `mergeLayers`, which reports each `LockViolation`.

```ts
import { effectiveRules, resolvePolicy } from '@santi020k/pawl'

import policy from '../index.js'

const rules = effectiveRules(await resolvePolicy(policy, import.meta.filename), { typescript: true })
```

## Formatting generated code

A code generator that writes source into the repo can format it the way `pawl fix` would, so the files it writes pass `pawl check` without a formatting run after it. `formatFile(path, content, options?)` gives back the formatted text; `formatFiles(files, options?)` takes `{ path, content }` entries and gives them back in the same order.

```ts title="scripts/generate.ts"
import { writeFileSync } from 'node:fs'
import { formatFiles } from '@santi020k/pawl'

const files = await formatFiles(
  [
    { path: 'src/generated/tokens.ts', content: tokensSource },
    { path: 'src/generated/tokens.json', content: JSON.stringify(tokens) }
  ],
  { root: import.meta.dirname }
)

for (const { path, content } of files) writeFileSync(path, content)
```

- They run the project's own Biome with the `biome.json` pawl writes, so the policy's [style](/reference/config/#style) applies, and the path picks the language: JavaScript, TypeScript, JSON, CSS, GraphQL, HTML, and the scripts of Vue, Svelte and Astro files. Biome ships its HTML formatter switched off, and pawl's standard leaves it so: HTML comes back as it is unless `biome.json` sets `html.formatter.enabled`. Any other file, such as Markdown or Swift, comes back as it is.
- A relative `path` is from `root`. Without `root`, it is from the current folder, and each file is formatted by its own project: the nearest folder with a pawl config, else with a `package.json`. The files come back in the order given either way.
- They run the Biome each project installed. Install the version pawl pins, the `@biomejs/biome` peer version in its `package.json`, as `pawl upgrade` does: another version may format differently from the one `pawl check` runs. With another version they still format, and emit one `PAWL_BIOME_VERSION` process warning per project.
- `concurrency` sets how many Biome processes run at once; the number of CPUs by default. Pawl runs Biome's native binary when it can, so each file costs one process.
- They format a path the policy ignores too: the caller chose to write it.
- When Biome is not installed, they reject with what to install. When Biome cannot format a file, such as one that does not parse, they reject with an error that starts with `Biome could not format <path>:`, followed by what Biome said. A project that formats with Prettier has Biome's formatter switched off, so Biome refuses there too.

## Types

`PolicyInput`, `Policy`, `Level`, `Override`, `OverrideInput`, `StyleOptions`, `TestRunner`, `Detectable`, `Framework`, `Runtime`, `Language`, `GlobalAccess`, `GlobalsInput`, `LanguagesInput`, `LanguageTools`, `LanguageEngine`, `EngineChoice`, `EngineName`, `FormatterChoice`, `FormatterName`, `RuleDef`, `RuleTag`, `RuleContext`, `Technology`, `LockViolation`, `Finding`, `SetupIssue`, `CheckOptions`, `CheckResult`, `CheckReport`, `CheckReportRead`, `ReadCheckReportOptions`, `EslintOptions`, `EslintIntegrationOptions`, `EslintPlan`, `EslintPlanOptions`, `FlatConfig`, `PackageScope`, `FormatFileInput`, `FormatFileOptions`.

## Biome presets

A project's `biome.json` extends the standard through the package's Biome entry points:

```json title="biome.json"
{ "extends": ["@santi020k/pawl/biome"] }
```

The policy and baseline schemas are available at `@santi020k/pawl/schema.json` and `@santi020k/pawl/baseline.schema.json`. The composable [accessibility policy](/reference/config/#accessibility-policy) is the default export of `@santi020k/pawl/policies/accessibility`.

Technology presets live under `@santi020k/pawl/biome/<technology>`: `react`, `next`, `react-native`, `qwik`, `solid`, `vue`, `svelte`, `astro`, `tailwind`, `tanstack-query`, `drizzle`, `playwright` and `turbo`. See [Monorepos](/guide/monorepos/) for how `init` uses them.

## Integration options

`eslint(options)` and `eslintPlanFor(root, policy?, integration?)` share the `EslintIntegrationOptions` type for
plugin roots, explicit plugin bindings, shared base configuration, untyped processor
files and pack scopes. See [Shared ESLint configs](/guide/existing-eslint/#shared-eslint-plugins) for the
composition order and locked-floor guarantees.

`check({ root, eslintCache: true })` opts into the declared deterministic cache
contract; see [ESLint caching](/guide/speed/#cache-eslint-checks).

`formatJson` adds `reportVersion: 1` without moving existing result fields. Use
`readCheckReport(stdout, status, { ci })` at a subprocess boundary and treat
invalid output or operational failure as failure. See the
[JSON report contract](/reference/report/).

## The internal entry

`@santi020k/pawl/internal` exports the setup planners (`planInit`, `planAdd`, `planSync`, `planMigrate`, `applyPlan`), detection (`detect`, `loadProject`, `toolset`), the engine configs (`biomeConfig`, `oxlintConfig`, `prettierConfig` and their checks), the baseline functions, the doctor, `explainRule`, the pack catalog, the other output formats (`format`, `formatPretty`, `formatAgent`, `formatEditor`, `formatGithub`, `formatSarif`) and the diagnostics `analyzeLintTraversal` and `analyzeTaskReachability`.

Use the CLI where you can: its commands, flags, exit codes and output formats are covered by semantic versioning, and the functions behind them are not. If you import from the internal entry, pin an exact pawl version.

Every setup command works the same way: a `plan*` function reads the disk and returns a plan of `SetupAction`s and notes, and `applyPlan` writes them.

```ts
import { applyPlan, planSync } from '@santi020k/pawl/internal'

const plan = await planSync(process.cwd())

applyPlan(plan)
```

`planInit({ root, baseline: false })` omits automatic baseline creation.
