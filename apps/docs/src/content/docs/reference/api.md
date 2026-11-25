---

title: API
description: "The @santi020k/pawl API: definePolicy and eslint() for config files, the policy helpers, check and the JSON report, and the internal entry the CLI is built from."
head: [{ tag: title, content: "API reference: @santi020k/pawl exports | pawl" }]
---

The package has two entries. It is ESM and has no dependencies.

- `@santi020k/pawl` is what config files, policy packages and tools that run pawl use. Semantic versioning covers it: from 1.0, only a major release changes or removes one of its exports. See [Versioning and support](/reference/versioning/).
- `@santi020k/pawl/internal` is what the CLI is built from. Any release may change it, a patch included.

The generated [`api.md`](https://github.com/santi020k/pawl/blob/main/packages/pawl/api.md) lists every export of the stable entry with its declaration, and the names of the internal one. No name is exported from both.

:::caution[Before 1.0]
Until 1.0, a minor release may change the stable entry too; the [changelog](/changelog/) says what changed.
:::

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
| Version     | `VERSION`                                                                                       |

A policy package can test itself with these: resolve it with `resolvePolicy`, read the level of each rule with `effectiveRules`, check that it names only catalog rules with `getRule`, and check its locks with `mergeLayers`, which reports each `LockViolation`.

```ts
import { effectiveRules, resolvePolicy } from '@santi020k/pawl'

import policy from '../index.js'

const rules = effectiveRules(await resolvePolicy(policy, import.meta.filename), { typescript: true })
```

## Types

`PolicyInput`, `Policy`, `Level`, `Override`, `OverrideInput`, `StyleOptions`, `TestRunner`, `Detectable`, `Framework`, `Runtime`, `Language`, `LanguagesInput`, `LanguageTools`, `LanguageEngine`, `EngineChoice`, `EngineName`, `FormatterChoice`, `FormatterName`, `RuleDef`, `RuleTag`, `RuleContext`, `Technology`, `LockViolation`, `Finding`, `SetupIssue`, `CheckOptions`, `CheckResult`, `CheckReport`, `CheckReportRead`, `ReadCheckReportOptions`, `EslintOptions`, `EslintIntegrationOptions`, `EslintPlan`, `EslintPlanOptions`, `FlatConfig`, `PackageScope`.

## Biome presets

A project's `biome.json` extends the standard through the package's Biome entry points:

```json title="biome.json"
{ "extends": ["@santi020k/pawl/biome"] }
```

The policy's JSON schema is `@santi020k/pawl/schema.json`.

Technology presets live under `@santi020k/pawl/biome/<technology>`: `react`, `next`, `react-native`, `qwik`, `solid`, `vue`, `svelte`, `astro`, `tailwind`, `tanstack-query`, `drizzle`, `playwright` and `turbo`. See [Monorepos](/guide/monorepos/) for how `init` uses them.

## Integration options

`eslint(options)` and `eslintPlanFor(root, policy?, integration?)` accept public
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
