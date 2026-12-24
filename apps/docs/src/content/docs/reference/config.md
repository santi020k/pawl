---

title: Configuration
description: "Every option of pawl.config.ts: engine, formatter, packs, strict, rules, overrides, locked rules, ignores and more, with types, defaults, and how layers merge."
head: [{ tag: title, content: "Configuration reference: pawl.config.ts | pawl" }]
---

This page lists every option. For what a policy is and how a company shares one, see [The policy](/guide/policy/).

## The config file

Pawl looks for one of these files in the directory it runs from, in this order, and uses the first it finds:

1. `pawl.config.ts`
2. `pawl.config.mts`
3. `pawl.config.js`
4. `pawl.config.mjs`
5. `pawl.config.json`

With none of them, the repo uses the default standard. Pawl reads no other place, such as a key in `package.json`.

A `.ts` or `.js` file must have a default export. `definePolicy` gives it types and returns the policy unchanged:

```ts title="pawl.config.ts"
import { definePolicy } from '@santi020k/pawl'

export default definePolicy({
  rules: { 'no-console': 'off' }
})
```

A `.json` file holds the same object, as plain JSON. It may name the schema pawl ships, so an editor completes and checks it:

```json title="pawl.config.json"
{
  "$schema": "./node_modules/@santi020k/pawl/pawl.config.schema.json",
  "rules": { "no-console": "off" }
}
```

The schema is also exported as `@santi020k/pawl/schema.json`. Pawl ignores `$schema` and refuses any other key it does not know, in this file and in every policy it extends, so a typo such as `ignores` stops the run with exit code 2 instead of passing in silence. Pawl checks the values against the same schema: a level that is not `off`, `warn` or `error`, a string where a list belongs, or a pack name it does not have stops the run too, with the place and what it takes.

ESLint runs from wherever an editor starts it, so `eslint.config.js` passes its own folder as the root: `eslint({ root: import.meta.dirname })`. Without a root, pawl looks up from the working directory for the nearest folder with a pawl config, then the nearest with an ESLint flat config, then the nearest with a `package.json`.

After changing the policy, run `pawl sync` to rewrite the Biome, Oxlint and Prettier config files. ESLint reads the policy live, so it needs no sync.

## Options

| Option           | Type                                                               | Default   |
| ---------------- | ------------------------------------------------------------------ | --------- |
| `extends`        | `string`, a policy, or a list of them                              | none      |
| `engine`         | `'auto'`, `'biome'`, `'oxlint'` or `'eslint'`                      | `'auto'`  |
| `formatter`      | `'auto'`, `'biome'` or `'prettier'`                                | `'auto'`  |
| `packs`          | `string[]`                                                         | `[]`      |
| `strict`         | `boolean`                                                          | `false`   |
| `maxWarnings`    | `number`, 0 or more                                                | none      |
| `style`          | Part of [the style](#style)                                        | See below |
| `rules`          | `Record<string, 'off' \| 'warn' \| 'error'>`                       | `{}`      |
| `options`        | `Record<string, unknown[]>`                                        | `{}`      |
| `biomeOptions`   | `Record<string, Record<string, unknown>>`                          | `{}`      |
| `globals`        | `string[]` or `Record<string, 'readonly' \| 'writable'>`           | `{}`      |
| `overrides`      | `{ files: string[], rules?, options?, biomeOptions?, globals? }[]` | `[]`      |
| `testRunners`    | File globs by [test runner](#testrunners)                          | `{}`      |
| `locked`         | `string[]`                                                         | `[]`      |
| `ignore`         | `string[]`                                                         | `[]`      |
| `gitignore`      | `boolean`                                                          | `true`    |
| `defaultIgnores` | `boolean`                                                          | `true`    |
| `runtime`        | `'node'`, `'browser'`, `'bun'`, `'deno'`, `'worker'`, or a list    | detected  |
| `detect`         | `boolean` or `{ exclude: string[] }`                               | `true`    |
| `languages`      | A list of languages, or [their tools](#languages)                  | none      |

### extends

Policies to build on. Each entry is a package name, a path relative to the config file, or an inline policy. They apply in order, and this file applies last.

A policy package must have a default export that is a policy, and must ship JavaScript. An `extends` chain more than 10 levels deep is an error, which usually means a cycle.

#### Accessibility policy

Add `@santi020k/pawl/policies/accessibility` to a project's `extends` to check React web interfaces for keyboard access, accessible names, descriptive links, language tags and ARIA usage. For example, a team can keep its shared policy and adjust one accessibility rule locally in `pawl.config.json`:

```json
{
  "extends": ["./team-policy.json", "@santi020k/pawl/policies/accessibility"],
  "rules": { "jsx-a11y/anchor-ambiguous-text": "warn" }
}
```

For the accessibility policy alone, set `extends` to the package subpath as a string. Run `pawl sync` and then `pawl check`. The preset sets rule levels only and respects the usual merge order and rule locks.

Biome and Oxlint provide native checks. Biome also checks inline SVG titles, flags viewport settings that disable zoom, and requires a generic fallback in CSS font lists. The viewport check also works in plain HTML. All three engines check controls for an accessible name with `jsx-a11y/control-has-associated-label`. When ESLint runs these rules, install `eslint-plugin-jsx-a11y` as a dev dependency. JSX rules follow Pawl's React project detection.

Linting checks source code. Use keyboard and screen reader testing on the rendered interface to assess focus order, announcements and interactions.

### engine

The linter. On `auto`, Biome lints, and ESLint runs next to it when the repo has a flat ESLint config (`eslint.config.js`, `.mjs`, `.ts`, `.mts` or `.cjs`).

`'biome'` means Biome only: ESLint does not run, even with a flat config, so `packs` do nothing; the check warns when the policy names them. With `'oxlint'`, ESLint still runs next to Oxlint for the packs when the repo has a flat config. `'eslint'` makes ESLint the linter.

### formatter

The formatter. On `auto` it is Biome, unless the linter is not Biome and the repo has a Prettier config file; then it is Prettier.

### packs

Optional [packs](/guide/packs/) to switch on by name. Packs for what the project depends on switch on by themselves. A name such as `unicorn/recommended` starts the pack from the plugin's own preset.

### strict

Use the stricter level of every rule that has one. The last layer that sets `strict` chooses the mode. Setting it to `false` restores ordinary defaults for unlocked rules. Locked rules keep their protected levels, including levels inherited from strict mode.

### maxWarnings

Fail the check, with exit code 1, when there are more new warnings than this. Warnings the baseline allows do not count. Without it, warnings never fail the check. The last layer that specifies a limit can raise or lower it. If the command also supplies `--max-warnings`, Pawl uses the smaller of the command-line and merged policy limits.

### style

| Key              | Type                        | Default       |
| ---------------- | --------------------------- | ------------- |
| `indent`         | `2`, `4` or `'tab'`         | `2`           |
| `lineWidth`      | `number`, 1 to 320          | `120`         |
| `quotes`         | `'single'` or `'double'`    | `'single'`    |
| `semicolons`     | `boolean`                   | `false`       |
| `trailingCommas` | `'none'` or `'all'`         | `'none'`      |
| `arrowParens`    | `'as-needed'` or `'always'` | `'as-needed'` |

Set only the keys you want to change. The formatter in use applies the style.

### rules

Levels by rule name: `'off'`, `'warn'` or `'error'`.

- Names are ESLint's names, as in the [rules reference](/reference/rules/).
- An old name for the same check sets that check: `@typescript-eslint/no-unused-vars` sets `no-unused-vars`.
- `biome:group/name` reaches a rule only Biome has.
- `pawl/` names reach pawl's own checks, such as `pawl/docker-no-root` and the [guards](/guide/guards/).
- Any other name is passed to ESLint as it is.

### options

Rule options in ESLint's shape, by the same names as `rules`. ESLint and Oxlint take them. Biome has its own option shapes, so it takes `biomeOptions` instead.

```ts
export default definePolicy({
  rules: { 'no-restricted-syntax': 'error' },
  options: { 'no-restricted-syntax': ['WithStatement'] }
})
```

### biomeOptions

Rule options in Biome's shape, by the same names as `rules`. Only Biome takes them.

```ts
export default definePolicy({
  rules: { 'biome:complexity/noExcessiveCognitiveComplexity': 'error' },
  biomeOptions: {
    'no-unused-vars': { ignoreRestSiblings: false },
    'biome:complexity/noExcessiveCognitiveComplexity': { maxAllowedComplexity: 20 }
  }
})
```

- The options replace the ones the standard gives the rule; they are not merged with them. A later layer replaces an earlier one's in the same way.
- A rule that is off gets no options.
- A `biome:group/name` rule that no layer gives a level runs at Biome's own default severity for it (`on` in `biome.json`), as Biome's recommended set or a rule domain would run it. Give it a level in `rules` to choose one. Pawl does not report Biome's `info` diagnostics, so a rule whose default severity is `info` needs a level to show anything.
- Two of Biome's safe fixes can break code, so the standard reports those rules but never applies their fixes: `style/noNegationElse` (`unicorn/no-negated-condition`) can break an `if`/`else` without braces, and `complexity/noUselessUndefined` (`unicorn/no-useless-undefined`) deletes the `undefined` of `return undefined`, which TypeScript's `noImplicitReturns` needs.
- A name Biome does not enforce is refused. Use `options` for it.
- Biome checks the options itself. Options it does not accept stop the check as a setup problem.

### globals

Global variables the code may use that no runtime defines, such as the `figma` and `__html__` a Figma plugin gets from its host. A list of names makes them read-only; a map says `'readonly'` or `'writable'` for each.

```ts
export default definePolicy({
  overrides: [{ files: ['apps/figma-plugin/src/**'], globals: ['figma', '__html__'] }]
})
```

- Biome gets the names in `javascript.globals`, Oxlint and ESLint the map in their `globals`. Biome does not tell a writable global from a read-only one.
- In an override they add to the globals of the runtimes and the top level, for those files only. Where two overrides cover the same file, its globals add up, as in ESLint and Oxlint. Biome replaces its list for the files of an override, so pawl repeats in each one the top level's names, the ones you added to `javascript.globals` in `biome.json` yourself, and those of every earlier override that may share files with it. Pawl tells that from the start of the patterns, so an override such as `*.worker.js`, which matches at any depth, also gets the names of earlier overrides for its own files when no file is in both.
- A later layer adds to the globals of an earlier one, and wins for a name both give.
- Run `pawl sync` after changing them: until then the check reports `biome.json` as out of date. A name you added yourself, to `javascript.globals` in `biome.json` or to `globals` in `.oxlintrc.json`, stays there. Pawl records the names it wrote in `.pawl/`, so a name the policy drops goes at the next sync.

### overrides

Levels and options for some files only. Each entry has `files`, a list of glob patterns, and `rules`, `options`, `biomeOptions` and `globals` in the same shape as the top level.

```ts
export default definePolicy({
  overrides: [{ files: ['*.test.ts'], rules: { '@typescript-eslint/no-explicit-any': 'off' } }]
})
```

- A `files` pattern that starts with `!` takes files back out of the entry, in order: `files: ['apps/web/**/*.js', '!apps/web/legacy/**']`.
- Biome gets an entry in its `overrides`, Oxlint one in its `overrides`, and ESLint a config entry after the base and the packs.
- In TypeScript files, a core rule's typescript-eslint twin follows it, as at the top level.
- An entry with `options` or `biomeOptions` but no level for a rule gives the options to the rule at the level it has. A `biome:group/name` rule with no level anywhere runs at Biome's own default severity, for those files only.
- In Biome, an entry that changes only a rule's level keeps the options the top level gives it.
- The standard turns off the rules Biome gets wrong in Vue, Svelte and Astro files, where it cannot see what the template uses, such as `useImportType` and `noUnusedVariables`. A level in the top-level `rules`, or `biomeOptions` for one of them, does not turn them back on there; only an override whose `files` name those files does.
- Rules for a technology the project does not use are left out, as at the top level.
- A locked rule keeps its stricter level in an override too, and the attempt is reported.
- Pawl's own Docker and Markdown checks follow an override too: `{ files: ['CHANGELOG.md'], rules: { 'pawl/markdown-no-duplicate-headings': 'off' } }`. A [guard](/guide/guards/) and the ratchet's `pawl/no-new-disable` keep one level for the whole repo.

### testRunners

Scope runner-specific rules in projects that mix Vitest, Jest, Playwright and Node’s test runner. Each named runner takes a nonempty list of positive globs relative to the project root. A later policy layer replaces the list for each runner it names.

```ts
testRunners: {
  vitest: ['packages/**/*.test.ts'],
  playwright: ['e2e/**/*.spec.ts'],
  node: ['scripts/**/*.test.mjs']
}
```

Use the `jest` key for Jest suites. The [mixed-runner guide](/guide/existing-eslint/#mixed-test-runners) explains how ESLint, Oxlint and Biome handle unscoped tests and shared assertions.

### locked

Rules that later layers may tighten but never loosen. Pawl's own checks can be locked too: a Docker or Markdown check, or a guard as `pawl/<guard>`, keeps at least its own level, so a later layer cannot switch it off, for some files or for all.

### ignore

Extra glob patterns to skip, on top of the defaults and the `.gitignore`. They apply at once, even before `pawl sync` has run. A pattern without a slash matches at any depth, as in `.gitignore`: `vendor` skips every folder named `vendor`, and `src/vendor` only that one.

A pattern takes `**`, `*`, `?` and braces, as in `**/*.{gen,auto}.ts`, which pawl lists out for every engine. `[` and `]` are the characters themselves, here and in the `files` of an override, so the route folders of Next.js, SvelteKit and Astro are named as they are on disk: `src/app/[slug]`. To match one of several characters, list the patterns: `**/*.min.js` and `**/*.min.cs`, not `**/*.min.[jc]s`. `pawl doctor` names a pattern whose brackets match no file but would as a character class. Pawl escapes them for each engine. Prettier has no setting for them, so pawl gives them to it as negative patterns on its command line, and `pawl fix` does not rewrite a file pawl skips. A file that a `!` pattern takes back goes to Prettier by name, in a run of its own, so it is still checked.

The patterns apply in order, so a `!` pattern takes back a file that an earlier pattern skipped. When layers repeat a pattern, it keeps its latest place in the list.

### gitignore

Skip what the root `.gitignore` lists, including its `!` lines, its character classes such as `*.py[cod]`, and lines that start with a slash, which name a path at the root only. Biome reads the file through its git integration, which pawl turns on in `biome.json` when there is a `.gitignore` or a git repo. Pawl turns the lines into ESLint's ignore patterns. Prettier reads it by itself too, and with `gitignore: false` pawl tells it to read only `.prettierignore`. Oxlint reads the file by itself, whatever this option says.

### defaultIgnores

Skip what no project wants checked: build output and caches (`dist`, `build`, `coverage`, `.turbo`, `.next`, `.open-next`, `.astro`, `.nuxt`, `.svelte-kit`, `.output`, `.vercel`, `.wrangler`, `.pnpm-store`), test reports (`playwright-report`, `test-results`), `*.tsbuildinfo`, lockfiles, `.changeset`, the folders of AI coding tools (`.agent`, `.agents`, `.aider*`, `.claude`, `.clinerules`, `.codex`, `.copilot`, `.cursor`, `.gemini`, `.kiro`, `.opencode`, `.roo`, `.windsurf`), generated code (`__generated__`, `*.generated.*`, `*.gen.*`, `.prisma`, `next-env.d.ts`, `worker-configuration.d.ts`, `cloudflare-env.d.ts`), `CHANGELOG.md`, which the release tool writes, `eslint.config.before-pawl.*`, the backup `pawl migrate` keeps, and what the tools of other languages write: `Cargo.lock`, `Package.resolved`, `.build`, `.swiftpm`, `DerivedData`, `xcuserdata`, `Pods`, `*.xcassets`, `*.xcodeproj`, `*.xcworkspace`, `.gradle`, `.kotlin`, `.cxx`, and the `target` folder next to each Rust or Maven project. `false` checks them. `node_modules`, `.git` and `.pawl` are always skipped.

### runtime

Where the code runs, instead of what pawl detects. Each runtime brings its global variables:

| Runtime   | Detected from                                                                                                       | Globals                                                |
| --------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `node`    | Any project, but a Deno project without a `package.json`                                                            | Node's                                                 |
| `browser` | A frontend framework, or no sign of any runtime                                                                     | The browser's                                          |
| `bun`     | `bun-types`, `@types/bun` or `bunfig.toml`                                                                          | Node's and `Bun`                                       |
| `deno`    | `deno.json` or `deno.jsonc`                                                                                         | The web platform's and `Deno`                          |
| `worker`  | `wrangler`, `@cloudflare/workers-types`, `@cloudflare/vitest-pool-workers`, or `wrangler.toml`, `.json` or `.jsonc` | A service worker's, `HTMLRewriter` and `WebSocketPair` |

Biome knows the Node and browser globals by itself, so `biome.json` names only the rest in `javascript.globals`. Oxlint gets its own `env`, and ESLint the lists of the `globals` package when the project has it, else pawl's own.

### detect

Detection works out the frameworks and technologies from the dependencies and a shallow look at the files, and with them which technology rules apply. `false` turns it off: no technology rules apply and the runtimes are Node and the browser. `{ exclude: [...] }` leaves some out: any framework pawl detects, such as `'tailwind'` or `'next'`, `'turbo'` for the Turborepo rules, or `'rust'`, `'swift'` or `'kotlin'` for the projects in those languages. Packs and guards still follow the dependencies either way.

### languages

Other languages to check with their own tools, in the projects detection finds: `'rust'` with Clippy and rustfmt, `'swift'` with SwiftLint and SwiftFormat or swift-format, `'kotlin'` with ktlint. None is checked unless the policy names it, so a repo that checks them another way, such as with Quality, does not check them twice.

```ts title="pawl.config.ts"
export default definePolicy({
  languages: ['rust', 'kotlin']
})
```

An object picks the tools: `true` runs both, `false` neither, and `{ lint, format }` one of them. Kotlin has one tool, ktlint, which runs when either is on.

```ts
languages: { rust: true, swift: { format: false } }
```

Each tool runs with the project's own config. `rules` and `overrides` set the level of a tool's rule by the name pawl reports it under, such as `'clippy:unwrap_used'` or `'swiftlint:force_cast'`. See [Rust, Swift and Kotlin](/guide/languages/).

## How layers merge

Pawl starts with its defaults, applies each `extends` entry from left to right, then applies the project config. For example, if a team policy sets `strict: true` and `maxWarnings: 0`, a later policy with only `maxWarnings: 5` keeps strict mode and permits five new warnings. The project can set `strict: false` and inherit that limit.

| Option                                         | When two layers set it                                                |
| ---------------------------------------------- | --------------------------------------------------------------------- |
| `engine`, `formatter`, `strict`, `maxWarnings` | The last layer that sets the option wins                              |
| `style`                                        | Keys merge; a later key wins                                          |
| `rules`                                        | A later level wins, unless the rule is locked and it is looser        |
| `options`, `biomeOptions`                      | A later entry replaces the earlier one for that rule                  |
| `globals`                                      | The names add up; a later access wins for a name                      |
| `gitignore`, `defaultIgnores`, `runtime`       | The later one wins                                                    |
| `detect`                                       | A later `true` or `false` wins; the exclusions add up                 |
| `languages`                                    | A name adds a language; `false` removes it; an object picks its tools |
| `packs`, `locked`, `ignore`, `overrides`       | The lists add up                                                      |

A looser level for a locked rule is ignored. The stricter level is kept, and `pawl check` and `pawl doctor` report the attempt. With `--ci`, that fails the check with exit code 2.
