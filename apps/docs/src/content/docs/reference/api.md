---

title: API
description: "The @santi020k/pawl API: definePolicy and the eslint() config for config files, and everything else the CLI does, exported for tools that build on pawl."
head: [{ tag: title, content: "API reference: @santi020k/pawl exports | pawl" }]
---

Everything the CLI does is exported, so other tools can build on it. The package is ESM and has no dependencies.

:::caution[Before 1.0]
Until 1.0, a minor release may change the API; the [changelog](/changelog/) says what changed. The source of truth is [`src/index.ts`](https://github.com/santi020k/pawl/blob/main/packages/pawl/src/index.ts).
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

| Area      | Exports                                                                                                                                              |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Check     | `check`, `exitCode`, `EXIT_OK`, `EXIT_FINDINGS`, `EXIT_SETUP`                                                                                        |
| Project   | `loadProject`, `toolset`, `findProjectRoot`, `analyzeLintTraversal`, `analyzeTaskReachability`                                                       |
| Setup     | `planInit`, `planAdd`, `planSync`, `applyPlan`, `recordBaseline`, `formatWritten`                                                                    |
| Migrate   | `planMigrate`, `describeMigration`, `MIGRATION_REPORT`                                                                                               |
| Detect    | `detect`, `describe`, `technologies`, `allTechnologies`, `packageTechnologies`, `needsEslint`, `filePacks`, `DETECTABLE`                             |
| Policy    | `definePolicy`, `loadPolicy`, `resolvePolicy`, `mergeLayers`, `effectiveRules`, `defaultPolicy`, `DEFAULT_STYLE`, `POLICY_KEYS`, `POLICY_SCHEMA`     |
| Rules     | `RULES`, `getRule`, `findRule`, `canonicalName`, `GATED_TAGS`, `RUNTIMES`, `explainRule`                                                             |
| Packs     | `PACKS`, `getPack`, `suggestedPacks`                                                                                                                 |
| Ignores   | `ALWAYS_IGNORED`, `DEFAULT_IGNORES`                                                                                                                  |
| Baseline  | `createBaseline`, `readBaseline`, `applyBaseline`, `scanSuppressions`, `BASELINE_FILE`                                                               |
| Output    | `format`, `formatPretty`, `formatAgent`, `formatEditor`, `formatGithub`, `formatSarif`, `formatJson`, `CHECK_REPORT_VERSION`, `readCheckReport`      |
| Biome     | `biomeConfig`, `biomeProjectConfig`, `biomePackageConfig`, `biomeTechConfig`, `biomeTechPreset`, `checkBiomeConfig`, `BIOME_PRESET`, `BIOME_VERSION` |
| Format    | `formatFile`, `formatFiles`                                                                                                                          |
| ESLint    | `eslint`, `eslintPlan`, `eslintPlanFor`                                                                                                              |
| Oxlint    | `oxlintConfig`, `oxlintCovers`, `checkOxlintConfig`, `OXLINT_RULES`, `OXLINT_VERSION`                                                                |
| Prettier  | `prettierConfig`, `checkPrettierConfig`                                                                                                              |
| Languages | `checkLanguages`, `LANGUAGES`, `LANGUAGE_INFO`                                                                                                       |
| Doctor    | `doctor`, `formatDoctor`, `satisfies`                                                                                                                |
| Version   | `VERSION`                                                                                                                                            |

Every setup command works the same way: a `plan*` function reads the disk and returns a plan of `SetupAction`s and notes, and `applyPlan` writes them.

```ts
import { applyPlan, planSync } from '@santi020k/pawl'

const plan = await planSync(process.cwd())

applyPlan(plan)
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

- They run the project's own Biome with the `biome.json` pawl writes, so the policy's [style](/reference/config/#style) applies, and the path picks the language: JavaScript, TypeScript, JSON, CSS, GraphQL, and the scripts of Vue, Svelte and Astro files. Any other file, such as Markdown or Swift, comes back as it is.
- A relative `path` is from `root`. Without `root`, it is from the current folder, and the root is the project of the first path: the nearest folder with a pawl config, else with a `package.json`.
- `concurrency` sets how many Biome processes run at once; the number of CPUs by default. Pawl runs Biome's native binary when it can, so each file costs one process.
- They format a path the policy ignores too: the caller chose to write it.
- When Biome is not installed, they reject with what to install. When Biome cannot format a file, such as one that does not parse, they reject with an error that starts with `Biome could not format <path>:`, followed by what Biome said. A project that formats with Prettier has Biome's formatter switched off, so Biome refuses there too.

## Types

`Policy`, `PolicyInput`, `TestRunner`, `StyleOptions`, `Level`, `Finding`, `SetupIssue`, `LockViolation`, `EngineChoice`, `EngineName`, `FormatterChoice`, `FormatterName`, `CheckOptions`, `CheckResult`, `CheckReport`, `CheckReportRead`, `ReadCheckReportOptions`, `Project`, `Baseline`, `BaselineResult`, `Suppression`, `Detection`, `DetectOptions`, `Detectable`, `FileFormat`, `Framework`, `Runtime`, `Override`, `OverrideInput`, `GlobalAccess`, `GlobalsInput`, `FormatFileInput`, `FormatFileOptions`, `DoctorReport`, `Compatibility`, `JsonSchema`, `OxlintContext`, `PackageManager`, `WorkspaceTool`, `SetupAction`, `SetupPlan`, `SyncPlan`, `InitOptions`, `InitPlan`, `InitMode`, `MigrateOptions`, `MigratePlan`, `RuleChange`, `OutputFormat`, `Pack`, `RuleDef`, `RuleTag`, `RuleContext`, `Technology`, `Toolset`, `BiomeContext`, `EslintIntegrationOptions`, `EslintOptions`, `EslintPlan`, `EslintPlanOptions`, `FlatConfig`, `PackageScope`, `Language`, `LanguageInfo`, `LanguageProject`, `LanguageEngine`, `LanguagesInput`, `LanguageTools`, `LanguageCheckOptions`, `LanguageCheckResult`.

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

`planInit({ root, baseline: false })` omits automatic baseline creation.
`check({ root, eslintCache: true })` opts into the declared deterministic cache
contract; see [ESLint caching](/guide/speed/#cache-eslint-checks).

`formatJson` adds `reportVersion: 1` without moving existing result fields. Use
`readCheckReport(stdout, status, { ci })` at a subprocess boundary and treat
invalid output or operational failure as failure. See the
[JSON report contract](/reference/report/).
