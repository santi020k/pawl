import { importRestrictions, ruleFiles } from '../../catalog/guards.ts'
import { GATED_TAGS, getRule, isGated, type RuleTag, scopedRule, type Technology } from '../../catalog/rules.ts'
import { extraGlobals } from '../../catalog/runtimes.ts'
import { effectiveRules, overrideRules } from '../../policy/levels.ts'
import { defaultPolicy } from '../../policy/merge.ts'
import { testRunnerFiles } from '../../policy/test-runners.ts'
import { configIgnores, DEFAULT_IGNORES, literalBrackets, toBiomeIgnore, toEngineGlob } from '../../project/ignores.ts'
import type { Level, Policy, Runtime } from '../../types.ts'
import { isRecord, type Json, type JsonObject, sameJson, sortKeys } from '../../utils/json.ts'
import { mayOverlap, nestedPackageExclusions, packagePatterns } from './scopes.ts'

/** The Biome version this release of pawl is tested with. Kept in step with package.json by a test. */
export const BIOME_VERSION = '2.6.10'

/** What a project's biome.json extends to get the standard. */
export const BIOME_PRESET = '@santi020k/pawl/biome'

/**
 * The preset that holds one technology's rules, such as `@santi020k/pawl/biome/react`.
 * Inside pawl's own repo the standard is referred to by file, and so are these.
 */
export const biomeTechPreset = (technology: Technology, preset: string = BIOME_PRESET): string =>
  preset.endsWith('pawl.biome.json')
    ? preset.replace(/pawl\.biome\.json$/, `${technology}.biome.json`)
    : `${preset}/${technology}`

export interface BiomeContext {
  /** The technologies the project uses. Each adds its own preset. */
  technologies?: readonly Technology[]
  /** Technologies owned by individual workspace packages, scoped from the project root. */
  packages?: Readonly<Record<string, readonly Technology[]>>
  /** Biome lints. Off when ESLint is the linter and Biome only formats. */
  lint?: boolean
  /** Biome formats. Off when the project formats with Prettier. */
  format?: boolean
  /** Every dependency in the repo. Switches on the import guards for the libraries it uses. */
  dependencies?: readonly string[]
  /** Let Biome read the .gitignore. Only where there is one, or a git repo: Biome fails without either. */
  vcs?: boolean
  /** Where the code runs. Biome knows the Node and browser globals; the others are named for it. */
  runtimes?: readonly Runtime[]
  /** Patterns to skip that detection found, such as the target folder of a Rust project. */
  ignores?: readonly string[]
  /**
   * Root globals the project added to its biome.json itself, which sync keeps. Biome replaces the
   * root list in an override, so each override that names globals repeats these too.
   */
  projectGlobals?: readonly string[]
}

/**
 * Biome's git settings. Turning `gitignore` off says so, so that a biome.json pawl wrote before
 * stops reading the .gitignore once it is synced.
 */
const vcsConfig = (policy: Policy, vcs: boolean): JsonObject => {
  if (vcs) return { vcs: { enabled: true, clientKind: 'git', useIgnoreFile: true } }

  return policy.gitignore ? {} : { vcs: { useIgnoreFile: false } }
}

/** Keep the gated technologies in one fixed order, so generated files do not churn. */
const ordered = (technologies: readonly Technology[] = []): Technology[] =>
  GATED_TAGS.filter(technology => technologies.includes(technology))

/** Rules as Biome groups them: `{ group: { rule: value } }`, sorted so generated files do not churn. */
const toGroups = (entries: readonly [string, Json][]): JsonObject => {
  const groups: Record<string, Record<string, Json>> = {}

  for (const [biomeRule, value] of entries) {
    const [group, name] = biomeRule.split('/') as [string, string]

    groups[group] ??= {}
    groups[group][name] = value
  }

  const rules: JsonObject = {}

  for (const group of Object.keys(groups).sort()) {
    rules[group] = sortKeys(groups[group] ?? {})
  }

  return rules
}

/** The options the policy gives a rule for Biome, by the rule's neutral name. */
type OptionsFor = (name: string) => Record<string, unknown> | undefined

/**
 * A level as Biome takes it. `on` is Biome's own default severity for the rule: what a rule only
 * Biome has runs at when the policy gives it options but no level.
 */
type BiomeLevel = Level | 'on'

/**
 * Biome rules whose safe fix can break code, so pawl reports them but never applies their fix
 * (Biome 2.6.8). `style/noNegationElse` joins an unbraced `if (!a) b()` / `else c()` without
 * semicolons into one line that does not parse. `complexity/noUselessUndefined` deletes the
 * `undefined` of `return undefined`, which TypeScript's `noImplicitReturns` then refuses (TS7030).
 * The fix stays off in every project rather than only where a tsconfig sets that option: the
 * option can come from a tsconfig a project extends, and a fix that breaks a build is not safe.
 */
export const UNSAFE_BIOME_FIXES: ReadonlySet<string> = new Set([
  'style/noNegationElse',
  'complexity/noUselessUndefined'
])

/** One rule as Biome takes it, or undefined when Biome has no such rule or it is for another technology. */
const biomeEntry = (
  name: string,
  level: BiomeLevel,
  include: (tag: RuleTag) => boolean,
  optionsFor: OptionsFor,
  includeScoped = true
): [string, Json] | undefined => {
  const scoped = scopedRule(name, 'biome')
  if (scoped !== undefined && !includeScoped) return undefined

  const def = scoped === undefined ? getRule(name) : undefined
  const biomeRule = scoped ?? def?.biome

  if (!biomeRule || (def && !include(def.tag))) return undefined

  // The policy's options replace the standard's, as they do for ESLint.
  const options = level === 'off' ? undefined : ((optionsFor(name) ?? def?.options?.biome) as JsonObject | undefined)
  const noFix = level !== 'off' && UNSAFE_BIOME_FIXES.has(biomeRule)

  if (!options && !noFix) return [biomeRule, level]

  return [biomeRule, { level, ...(noFix ? { fix: 'none' } : {}), ...(options ? { options } : {}) }]
}

/**
 * The rules only Biome has that the policy gives options but no level anywhere: they run at
 * Biome's own default severity, so the options are not lost.
 */
const optionsOnlyLevels = (
  policy: Policy,
  biomeOptions: Readonly<Record<string, unknown>>,
  named: ReadonlySet<string>
): [string, BiomeLevel][] =>
  Object.keys(biomeOptions).flatMap((name): [string, BiomeLevel][] =>
    scopedRule(name, 'biome') !== undefined && !named.has(name) && !(name in policy.rules) ? [[name, 'on']] : []
  )

/** The Biome entries of a list of rule levels, leaving out what Biome does not have. */
const biomeEntries = (
  levels: Iterable<[string, BiomeLevel]>,
  include: (tag: RuleTag) => boolean,
  optionsFor: OptionsFor,
  includeScoped = true
): [string, Json][] =>
  [...levels].flatMap(([name, level]) => {
    const entry = biomeEntry(name, level, include, optionsFor, includeScoped)

    return entry ? [entry] : []
  })

const lintRules = (policy: Policy, include: (tag: RuleTag) => boolean, includeScoped = true): JsonObject => {
  const levels = effectiveRules(policy)
  const all = [...levels, ...optionsOnlyLevels(policy, policy.biomeOptions, new Set(levels.keys()))]

  return toGroups(biomeEntries(all, include, name => policy.biomeOptions[name], includeScoped))
}

/** The global variables Biome knows everywhere: those of the runtimes Biome does not know, then the policy's. */
const rootGlobals = (policy: Policy, runtimes: readonly Runtime[]): string[] => [
  ...new Set([...extraGlobals(runtimes), ...Object.keys(policy.globals)])
]

/**
 * The policy's overrides as Biome's: one per override that sets a rule Biome has, gives one options,
 * or names globals. Biome replaces the global list for the files of an override rather than adding
 * to it, so an override's list repeats the ones every file has, the project's own root names, and
 * those of earlier overrides it may share files with.
 */
const biomeOverrides = (
  policy: Policy,
  include: (tag: RuleTag) => boolean,
  packages: NonNullable<BiomeContext['packages']> = {},
  runtimes: readonly Runtime[] = [],
  projectGlobals: readonly string[] = []
): JsonObject[] =>
  policy.overrides.flatMap((override, index) => {
    const leveled = overrideRules(override, undefined, policy, override.biomeOptions)
    const levels: [string, BiomeLevel][] = [
      ...leveled,
      ...optionsOnlyLevels(policy, override.biomeOptions, new Set(leveled.map(([name]) => name)))
    ]
    const entries = (accept: (tag: RuleTag) => boolean, includeScoped = true): [string, Json][] =>
      biomeEntries(levels, accept, name => override.biomeOptions[name] ?? policy.biomeOptions[name], includeScoped)
    const shared = entries(include)
    const scoped = Object.entries(packages).flatMap(([dir, technologies]) => {
      const own = entries(tag => !include(tag) && isGated(tag) && technologies.includes(tag), false)
      const includes = packagePatterns(override.files, dir)

      if (own.length === 0 || !includes.some(pattern => !pattern.startsWith('!'))) return []

      return [
        {
          includes: [...includes, ...nestedPackageExclusions(dir, Object.keys(packages))],
          linter: { rules: toGroups(own) }
        }
      ]
    })

    const globals = Object.keys(override.globals)
    const files = override.files.map(toEngineGlob)
    // ESLint and Oxlint add up the globals of every override that matches a file. Biome takes the
    // last list, so this one also repeats the names of each earlier override whose files may be the
    // same. Those names reach every file this override covers, also ones the earlier override does
    // not match, which can only let more names through, never report one that should pass.
    const earlier = policy.overrides
      .slice(0, index)
      .filter(other => mayOverlap(other.files.map(toEngineGlob), files))
      .flatMap(other => Object.keys(other.globals))
    const javascript =
      globals.length > 0
        ? {
            javascript: {
              globals: [...new Set([...rootGlobals(policy, runtimes), ...projectGlobals, ...earlier, ...globals])]
            }
          }
        : {}

    return [
      ...(shared.length > 0 || globals.length > 0
        ? [
            {
              includes: files,
              ...javascript,
              ...(shared.length > 0 ? { linter: { rules: toGroups(shared) } } : {})
            }
          ]
        : []),
      ...scoped
    ]
  })

/** Final exclusions keep runner-specific assertions out of explicitly assigned other runners. */
const testRunnerOverrides = (policy: Policy): JsonObject[] => {
  const names = new Set([
    ...effectiveRules(policy).keys(),
    ...policy.overrides.flatMap(override => [...Object.keys(override.rules), ...Object.keys(override.options)])
  ])
  const overrides: JsonObject[] = []

  for (const name of names) {
    const files = testRunnerFiles(policy, name, true)
    const entry = biomeEntry(
      name,
      'off',
      () => true,
      () => undefined
    )

    if (files && entry)
      overrides.push({
        includes: ['**', ...files.map(file => `!${toEngineGlob(file)}`)],
        linter: { rules: toGroups([entry]) }
      })
  }

  if (policy.testRunners.playwright)
    overrides.push({
      includes: ['**', ...policy.testRunners.playwright.map(file => `!${toEngineGlob(file)}`)],
      linter: { domains: { playwright: 'none' } }
    })

  return overrides
}

/** Package domains and rules stay in the root config so policy globs keep their original base. */
const packageOverrides = (policy: Policy, packages: NonNullable<BiomeContext['packages']>, lint = true): JsonObject[] =>
  Object.entries(packages).flatMap(([dir, technologies]) =>
    ordered(technologies).flatMap(technology => {
      const { linter: _linter, ...parser } = biomeTechConfig(policy, technology)

      if (!lint && Object.keys(parser).length === 0) return []

      return [
        {
          ...parser,
          includes: [`${literalBrackets(dir)}/**`, ...nestedPackageExclusions(dir, Object.keys(packages))],
          ...(lint
            ? {
                linter: {
                  domains: { [BIOME_DOMAINS[technology]]: 'recommended' },
                  rules: lintRules(policy, tag => tag === technology, false)
                }
              }
            : {})
        }
      ]
    })
  )

/** Component files: a script Biome reads, and a template it does not unless its HTML support is switched on. */
export const TEMPLATE_FILES = ['**/*.vue', '**/*.svelte', '**/*.astro']

/**
 * Rules that judge a name by how the script uses it. In a component file the template uses names
 * too, and Biome does not read it, so these would report what the template needs as unused, and
 * the fix for a type-only import would turn one the template uses as a value into `import type`.
 * Biome's own guide switches the same four off for these files.
 */
export const TEMPLATE_BLIND_RULES = [
  'no-unused-vars',
  'unused-imports/no-unused-imports',
  'prefer-const',
  '@typescript-eslint/consistent-type-imports'
]

/**
 * The overrides the standard itself brings, ahead of the policy's own so that a policy can undo
 * them, for example once it has switched on Biome's full support for these files.
 */
const standardOverrides = (include: (tag: RuleTag) => boolean): JsonObject[] => {
  const entries = biomeEntries(
    TEMPLATE_BLIND_RULES.map((name): [string, Level] => [name, 'off']),
    include,
    () => undefined
  )

  return [{ includes: TEMPLATE_FILES, linter: { rules: toGroups(entries) } }]
}

/**
 * The standard's overrides for component files again, in the project's own biome.json, for the
 * template-blind rules the policy's root `rules` turn on. A root level the project states, as it
 * must to give a rule options, would otherwise win over the preset's off for these files, where
 * Biome cannot see what the template uses: `useImportType` then turns a value import the template
 * needs into `import type`. They go before the policy's own overrides, so only an override that
 * names these files can turn the rules back on there.
 */
const templateGuard = (delta: JsonObject, include: (tag: RuleTag) => boolean): JsonObject[] => {
  const linter = delta.linter
  const rules = isRecord(linter) && isRecord(linter.rules) ? linter.rules : {}
  const reenabled = (biomeRule: string): boolean => {
    const [group = '', name = ''] = biomeRule.split('/')
    const groupRules = rules[group]
    const value = isRecord(groupRules) ? groupRules[name] : undefined
    const level = isRecord(value) ? value.level : value

    return value !== undefined && level !== 'off'
  }
  const entries = biomeEntries(
    TEMPLATE_BLIND_RULES.map((name): [string, Level] => [name, 'off']),
    include,
    () => undefined
  ).filter(([biomeRule]) => reenabled(biomeRule))

  return entries.length > 0 ? [{ includes: TEMPLATE_FILES, linter: { rules: toGroups(entries) } }] : []
}

/**
 * The complete Biome configuration for a policy.
 * Rules for a technology are only included for projects that use it.
 */
export const biomeConfig = (
  policy: Policy,
  {
    technologies = [],
    packages = {},
    lint = true,
    format = true,
    dependencies = [],
    vcs = false,
    runtimes = [],
    ignores = []
  }: BiomeContext = {}
): JsonObject => {
  const { style } = policy
  const include = (tag: RuleTag): boolean => !isGated(tag) || technologies.includes(tag)
  const rules = lintRules(policy, include)
  const overrides = [
    ...(lint ? standardOverrides(include) : []),
    ...packageOverrides(policy, packages, lint),
    ...(lint ? [...biomeOverrides(policy, include, packages, runtimes), ...testRunnerOverrides(policy)] : [])
  ]
  const globals = rootGlobals(policy, runtimes)
  const restricted = lint ? importRestrictions(policy, dependencies) : undefined

  const plugins = lint ? ruleFiles(policy, dependencies).map(({ file }) => `./${file}`) : []

  if (restricted) {
    rules.style = {
      ...(rules.style as JsonObject | undefined),
      noRestrictedImports: { level: restricted.level, options: restricted.biome as unknown as JsonObject }
    }
  }

  return {
    $schema: `https://biomejs.dev/schemas/${BIOME_VERSION}/schema.json`,
    ...vcsConfig(policy, vcs),
    files: {
      includes: ['**', ...configIgnores(policy, ignores).map(toBiomeIgnore)]
    },
    formatter: {
      enabled: format,
      indentStyle: style.indent === 'tab' ? 'tab' : 'space',
      indentWidth: style.indent === 'tab' ? 2 : style.indent,
      lineWidth: style.lineWidth
    },
    javascript: {
      formatter: {
        quoteStyle: style.quotes,
        jsxQuoteStyle: 'double',
        semicolons: style.semicolons ? 'always' : 'asNeeded',
        trailingCommas: style.trailingCommas,
        arrowParentheses: style.arrowParens === 'always' ? 'always' : 'asNeeded'
      },
      ...(globals.length > 0 ? { globals } : {})
    },
    linter: {
      enabled: lint,
      rules: { preset: 'recommended', ...rules }
    },
    // package.json in the order the ecosystem expects. tsconfig has no such order, so it is left alone.
    assist: { actions: { source: { organizeImports: 'on', useSortedPackageJson: 'on' } } },
    ...(plugins.length > 0 ? { plugins } : {}),
    ...(overrides.length > 0 ? { overrides } : {})
  }
}

/**
 * Biome's own rule domain for each technology. Turning a domain on applies the rules Biome
 * recommends for it, so pawl covers a technology without listing every rule itself.
 */
export const BIOME_DOMAINS: Record<Technology, string> = {
  react: 'react',
  next: 'next',
  'react-native': 'reactNative',
  qwik: 'qwik',
  solid: 'solid',
  vue: 'vue',
  svelte: 'svelte',
  astro: 'astro',
  tailwind: 'tailwind',
  'tanstack-query': 'tanstackQuery',
  drizzle: 'drizzle',
  playwright: 'playwright',
  turbo: 'turborepo'
}

/**
 * One technology's part of the standard on its own, shipped as a separate preset:
 * Biome's recommended rules for it, then the levels the pawl catalog sets.
 */
export const biomeTechConfig = (policy: Policy, technology: Technology): JsonObject => {
  const rules = lintRules({ ...policy, rules: {}, biomeOptions: {} }, tag => tag === technology)

  return {
    // Tailwind's own at-rules, such as @apply and @theme, are errors to Biome's CSS parser otherwise.
    ...(technology === 'tailwind' ? { css: { parser: { tailwindDirectives: true } } } : {}),
    linter: {
      domains: { [BIOME_DOMAINS[technology]]: 'recommended' },
      ...(Object.keys(rules).length > 0 ? { rules } : {})
    }
  }
}

/** A rule set with options is one value: Biome does not merge half of it from a preset. */
export const isRuleValue = (value: Json | undefined): boolean => isRecord(value) && 'level' in value

/** The parts of `value` that differ from `base`. Arrays and rule values are compared whole. */
const diff = (value: JsonObject, base: JsonObject): JsonObject => {
  const out: JsonObject = {}

  for (const [key, entry] of Object.entries(value)) {
    const other = base[key]

    if (isRecord(entry) && isRecord(other) && !isRuleValue(entry) && !isRuleValue(other)) {
      const nested = diff(entry, other)

      if (Object.keys(nested).length > 0) out[key] = nested
    } else if (!sameJson(entry, other)) {
      out[key] = entry
    }
  }

  return out
}

/**
 * The biome.json a project should have: the presets, plus only what its policy changes.
 * Biome merges `files.includes` with the preset's list, so the project file only adds to it.
 * A project on the default standard gets a file with a single `extends` line.
 */
export const biomeProjectConfig = (
  policy: Policy,
  context: BiomeContext = {},
  preset: string = BIOME_PRESET
): JsonObject => {
  const {
    files: _files,
    overrides: _overrides,
    ...delta
  } = diff(biomeConfig(policy, context), biomeConfig(defaultPolicy(), { technologies: context.technologies ?? [] }))
  const include = (tag: RuleTag): boolean => !isGated(tag) || (context.technologies ?? []).includes(tag)
  // Biome adds a project's overrides after the preset's, so the standard's own are not repeated here,
  // except where the policy's root rules turn a template-blind rule back on: see templateGuard.
  const overrides = [
    ...packageOverrides(policy, context.packages ?? {}, context.lint !== false),
    ...(context.lint === false
      ? []
      : [
          ...templateGuard(delta, include),
          ...biomeOverrides(policy, include, context.packages, context.runtimes, context.projectGlobals),
          ...testRunnerOverrides(policy)
        ])
  ]
  // A later pattern wins in Biome, so the preset's ignores are undone by naming the folders again.
  // The build folders detection found, such as a Rust project's target, are the project's own.
  const includes = [
    ...(policy.defaultIgnores
      ? (context.ignores ?? []).map(toBiomeIgnore)
      : DEFAULT_IGNORES.map(pattern => toBiomeIgnore(`!${pattern}`))),
    ...policy.ignore.map(toBiomeIgnore)
  ]

  return {
    extends: [preset, ...ordered(context.technologies).map(technology => biomeTechPreset(technology, preset))],
    // Biome adds these to the preset's list, so only the project's own patterns go here.
    ...(includes.length > 0 ? { files: { includes } } : {}),
    ...delta,
    ...(overrides.length > 0 ? { overrides } : {})
  }
}

/**
 * The biome.json of one package in a monorepo that uses a technology the rest of the repo does not.
 * Legacy config shape, retained for callers inspecting old generated configs. Use biomeProjectConfig
 * with package scopes for new configs; nested inheritance
 * changes the base of policy globs in Biome 2.6.8 and is rejected by check and fix.
 */
export const biomePackageConfig = (
  packageDir: string,
  technologies: readonly Technology[],
  rootFile = 'biome.json',
  preset: string = BIOME_PRESET
): JsonObject => {
  const up = '../'.repeat(packageDir.split('/').length)
  // A preset referred to by file, as inside pawl's own repo, is reached from the package's folder.
  const reference = preset.startsWith('.') ? `${up}${preset.replace(/^\.\//, '')}` : preset

  return {
    root: false,
    extends: [`${up}${rootFile}`, ...ordered(technologies).map(technology => biomeTechPreset(technology, reference))]
  }
}
