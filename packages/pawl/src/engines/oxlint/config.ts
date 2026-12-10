import { existsSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { IMPORTS_RULE, importRestrictions } from '../../catalog/guards.ts'
import { getRule, isGated, isLanguageRule, scopedRule, type Technology } from '../../catalog/rules.ts'
import { extraGlobals, oxlintEnv, RUNTIMES } from '../../catalog/runtimes.ts'
import { effectiveRules, overrideRules, type RuleContext } from '../../policy/levels.ts'
import { testRunnerExclusions, testRunnerFiles } from '../../policy/test-runners.ts'
import { OXLINT_CONFIG_FILE } from '../../project/config-files.ts'
import { type Detection, packageTechnologies, technologies as repoTechnologies } from '../../project/detect.ts'
import {
  ALWAYS_IGNORED,
  configIgnores,
  literalBrackets,
  orderedEngineScopes,
  toEngineGlob
} from '../../project/ignores.ts'
import type { Level, Policy, Runtime, SetupIssue } from '../../types.ts'
import { ancestors, unsafePawlDirectory } from '../../utils/fs.ts'
import { isRecord, readJson, readJsonc, sameJson, sortKeys } from '../../utils/json.ts'
import { plural } from '../../utils/text.ts'
import { engineInputs, matchesPreviousGeneration } from '../generation.ts'
import { OXLINT_RULES, OXLINT_TYPE_AWARE_RULES } from './rules.ts'

/** Oxlint's own name back to the neutral one, for reading its report. */
const NEUTRAL = new Map(
  [...Object.entries(OXLINT_RULES), ...Object.entries(OXLINT_TYPE_AWARE_RULES)].map(([name, rule]) => [rule, name])
)

/** The rule of the standard an Oxlint rule enforces, such as `no-floating-promises` for `typescript/no-floating-promises`. */
export const oxlintCatalogName = (engineRule: string): string | undefined => NEUTRAL.get(engineRule)

/**
 * True when Oxlint enforces this rule of the standard. A rule that needs type information counts
 * only when `typeAware` says oxlint-tsgolint is there to run it.
 */
export const oxlintCovers = (name: string, typeAware = false): boolean =>
  OXLINT_RULES[name] !== undefined || (typeAware && OXLINT_TYPE_AWARE_RULES[name] !== undefined)

/** What a rule Oxlint has no equivalent for waits on: nothing a person can install. */
export const NO_OXLINT_EQUIVALENT = 'no Oxlint equivalent'

/** The package that gives Oxlint the rules that need type information. */
export const TYPE_AWARE_PACKAGE = 'oxlint-tsgolint'

/**
 * The rules of the standard that are on and that Oxlint does not enforce, each with what would
 * close the gap: the package that brings the rule, or that Oxlint has no equivalent. Pawl's own
 * rules and the other engines' rules are not Oxlint's to enforce, so they are left out.
 */
export const oxlintGaps = (policy: Policy, context?: OxlintContext): Array<{ rule: string; needs: string }> =>
  [...effectiveRules(policy, everywhere(context))]
    .filter(
      ([name, level]) =>
        level !== 'off' &&
        !name.startsWith('pawl/') &&
        !name.startsWith('biome:') &&
        !name.startsWith('oxlint:') &&
        !isLanguageRule(name) &&
        !oxlintCovers(name, context?.typeAware)
    )
    .map(([rule]) => ({ rule, needs: OXLINT_TYPE_AWARE_RULES[rule] ? TYPE_AWARE_PACKAGE : NO_OXLINT_EQUIVALENT }))
    .sort((a, b) => a.rule.localeCompare(b.rule))

export interface OxlintContext extends RuleContext {
  /** Where the code runs, for the globals Oxlint knows. Node and the browser when not given. */
  runtimes?: readonly Runtime[]
  /**
   * The project has oxlint-tsgolint, so the rules that need type information are written and switched
   * on. Declared counts as having it, as for every other tool: the config follows package.json, not
   * whether the install has run yet, and a check says so when it has not.
   */
  typeAware?: boolean
  /** Patterns to skip that detection found, such as the target folder of a Rust project. */
  ignores?: readonly string[]
  /**
   * For a monorepo: the technologies each package uses beyond `technologies`, by package
   * directory. Their rules, and the plugins those rules need, apply in that package only.
   */
  packages?: Record<string, readonly Technology[]>
}

/** The technologies used anywhere in the repo: the repo-wide ones, then each package's own. */
const everyTechnology = (context?: OxlintContext): Technology[] => [
  ...new Set([...(context?.technologies ?? []), ...Object.values(context?.packages ?? {}).flat()])
]

/** The context with every technology in the repo, for what is not tied to one package. */
const everywhere = (context?: OxlintContext): OxlintContext | undefined =>
  context && { ...context, technologies: everyTechnology(context) }

/**
 * True when the root package.json has oxlint-tsgolint in its dependencies or devDependencies. Oxlint
 * runs at the root and looks for tsgolint from there, so a workspace package's copy, or a peer that
 * nothing installs, does not count.
 */
export const rootDeclaresTsgolint = (root: string): boolean => {
  const manifest = readJson<{ dependencies?: object; devDependencies?: object }>(join(root, 'package.json'))

  return TYPE_AWARE_PACKAGE in { ...manifest?.dependencies, ...manifest?.devDependencies }
}

/**
 * The Oxlint context for a project. One Oxlint config covers the whole repo: what the whole repo
 * uses goes at the top, and what only some packages use goes in an override for each of them.
 * `adding` is what `pawl init` is about to add to the root package.json.
 */
export const oxlintContextFor = (
  detection: Detection,
  root?: string,
  adding: readonly string[] = []
): OxlintContext => {
  const packages = packageTechnologies(detection)

  return {
    typescript: true,
    technologies: repoTechnologies(detection),
    packages: Object.fromEntries(detection.workspace.packages.map(dir => [dir, packages[dir] ?? []])),
    dependencies: detection.dependencies,
    runtimes: detection.runtimes,
    ignores: detection.ignores,
    typeAware:
      adding.includes(TYPE_AWARE_PACKAGE) ||
      (root === undefined
        ? detection.dependencies.includes(TYPE_AWARE_PACKAGE)
        : rootDeclaresTsgolint(root) || tsgolintInstalled(root))
  }
}

/** Oxlint's name for a rule of the standard, or undefined when Oxlint does not have it. */
const oxlintRule = (name: string, typeAware = false): string | undefined =>
  scopedRule(name, 'oxlint') ?? OXLINT_RULES[name] ?? (typeAware ? OXLINT_TYPE_AWARE_RULES[name] : undefined)

/** Every rule the policy names or the standard has: the ones a test runner's scope can apply to. */
const runnerRuleNames = (policy: Policy): Set<string> =>
  new Set([
    ...effectiveRules(policy).keys(),
    ...policy.overrides.flatMap(override => [...Object.keys(override.rules), ...Object.keys(override.options)])
  ])

/**
 * Vitest's and Jest's rules Oxlint runs, each with the files it keeps them from: the policy's
 * `testRunners.node`, else `nodeTests`. The config passes no `nodeTests`, the doctor's hint does.
 */
const nodeTestExclusions = (
  policy: Policy,
  context?: OxlintContext,
  nodeTests: readonly string[] = []
): { name: string; rule: string; excluded: string[] }[] =>
  [...runnerRuleNames(policy)].flatMap(name => {
    const excluded = testRunnerExclusions(policy, name, nodeTests)
    const rule = oxlintRule(name, context?.typeAware)

    return excluded.length > 0 && rule ? [{ name, rule, excluded }] : []
  })

/** Whether a rule is on anywhere the policy puts it: its own level, or one of its overrides. */
const ruleIsOn = (policy: Policy, name: string, context?: OxlintContext): boolean =>
  (effectiveRules(policy, everywhere(context)).get(name) ?? 'off') !== 'off' ||
  policy.overrides.some(override => override.rules[name] !== undefined && override.rules[name] !== 'off')

/**
 * The node:test suites Oxlint gives Vitest's or Jest's rules: those detection found, when the policy
 * has no `testRunners.node` and the config Oxlint runs switches on a rule of a runner the policy does
 * not scope itself. The config keeps to the policy's globs, so these are reported, not written into it.
 */
export const oxlintNodeTestHint = (
  policy: Policy,
  detection: Detection,
  context: OxlintContext = oxlintContextFor(detection)
): string | undefined => {
  if (policy.testRunners.node || detection.nodeTests.length === 0) return undefined

  const runs = nodeTestExclusions(policy, context, detection.nodeTests).some(({ name }) =>
    ruleIsOn(policy, name, context)
  )

  return runs
    ? `Oxlint applies Vitest/Jest rules to ${plural(detection.nodeTests.length, 'node:test file')}; set testRunners.node to keep them out.`
    : undefined
}

/**
 * Names a framework's compiler hands a component file, which no import declares. Oxlint reads the
 * script alone, so without these it reports each of them as undefined.
 */
const COMPONENT_GLOBALS: Partial<Record<Technology, { files: string[]; globals: string[] }>> = {
  vue: {
    files: ['**/*.vue'],
    globals: [
      'defineEmits',
      'defineExpose',
      'defineModel',
      'defineOptions',
      'defineProps',
      'defineSlots',
      'withDefaults'
    ]
  },
  svelte: {
    files: ['**/*.svelte', '**/*.svelte.js', '**/*.svelte.ts'],
    globals: ['$bindable', '$derived', '$effect', '$host', '$inspect', '$props', '$state']
  },
  astro: { files: ['**/*.astro'], globals: ['Astro', 'Fragment'] }
}

/** The TypeScript files, which the rules that need type information are for. */
const TYPESCRIPT_FILES = ['**/*.ts', '**/*.tsx', '**/*.mts', '**/*.cts']

/** The overrides the standard itself brings, ahead of the policy's own: the globals of the component files in use. */
const standardOverrides = (technologies: readonly Technology[] = []): Record<string, unknown>[] =>
  technologies.flatMap(technology => {
    const component = COMPONENT_GLOBALS[technology]

    return component
      ? [{ files: component.files, globals: Object.fromEntries(component.globals.map(name => [name, 'readonly'])) }]
      : []
  })

/**
 * The Oxlint configuration for a policy. Oxlint refuses a rule it does not know, so only the
 * rules in `OXLINT_RULES` are written; the rest are left to ESLint or reported by `pawl doctor`.
 * Oxlint reads the .gitignore itself, so it is not repeated here.
 */
export const oxlintConfig = (policy: Policy, context?: OxlintContext): Record<string, unknown> => {
  const plugins = new Set<string>()
  const toRules = (
    levels: Iterable<[string, Level]>,
    options: (name: string) => unknown[] | undefined,
    used: Set<string> = plugins
  ) => {
    const rules: Record<string, unknown> = {}

    for (const [name, level] of levels) {
      const rule = oxlintRule(name, context?.typeAware)

      if (!rule) continue

      const ruleOptions = level === 'off' ? undefined : options(name)

      rules[rule] = ruleOptions ? [level, ...ruleOptions] : level

      if (rule.includes('/')) used.add(rule.slice(0, rule.indexOf('/')))
    }

    return rules
  }
  const baseOptions = (name: string): unknown[] | undefined => policy.options[name] ?? getRule(name)?.options?.eslint
  const all = toRules(effectiveRules(policy, context), baseOptions)
  // As in ESLint, the rules that need type information are for TypeScript files only: tsgolint
  // would check a JavaScript file too, with the types it can infer. They are off for the rest,
  // since Oxlint has some of them, such as no-floating-promises, on by itself.
  const typed = new Set(Object.values(OXLINT_TYPE_AWARE_RULES))
  const rules = Object.fromEntries(Object.entries(all).map(([rule, value]) => [rule, typed.has(rule) ? 'off' : value]))
  const typeAware = Object.fromEntries(
    Object.entries(all).filter(([rule, value]) => typed.has(rule) && value !== 'off')
  )
  const restricted = importRestrictions(policy, context?.dependencies)

  if (restricted) rules[IMPORTS_RULE] = [restricted.level, restricted.eslint]

  // What a technology only some packages use applies there. A plugin switched on at the top would
  // run its default rules everywhere, so the override switches it on for the package alone.
  const shared = context?.technologies ?? []
  const packages = Object.entries(context?.packages ?? {}).filter(([, technologies]) => technologies.length > 0)
  const forPackages = packages.flatMap(([dir, technologies]) => {
    const used = new Set<string>()
    const levels = [...effectiveRules(policy, { ...context, technologies: [...shared, ...technologies] })].filter(
      ([name]) => {
        const tag = getRule(name)?.tag

        return tag !== undefined && isGated(tag) && technologies.includes(tag)
      }
    )
    const scoped = toRules(levels, baseOptions, used)
    const extra = [...used].filter(plugin => !plugins.has(plugin)).sort()
    const excludeFiles = Object.keys(context?.packages ?? {})
      .filter(candidate => candidate.startsWith(`${dir}/`))
      .map(candidate => `${literalBrackets(candidate)}/**`)

    return Object.keys(scoped).length > 0
      ? [
          {
            files: [`${literalBrackets(dir)}/**`],
            ...(excludeFiles.length > 0 ? { excludeFiles } : {}),
            ...(extra.length > 0 ? { plugins: extra } : {}),
            rules: sortKeys(scoped)
          }
        ]
      : []
  })
  // The policy's own overrides may name a rule for any technology in the repo.
  const own = policy.overrides.flatMap(override => {
    const overridden = toRules(
      overrideRules(override, everywhere(context), policy),
      name => override.options[name] ?? baseOptions(name)
    )

    const globals = Object.keys(override.globals).length > 0 ? { globals: sortKeys(override.globals) } : {}

    return Object.keys(overridden).length > 0 || 'globals' in globals
      ? orderedEngineScopes(override.files).map(({ files, excluded }) => ({
          files,
          ...(excluded.length > 0 ? { excludeFiles: excluded } : {}),
          ...globals,
          ...(Object.keys(overridden).length > 0 ? { rules: sortKeys(overridden) } : {})
        }))
      : []
  })
  const runnerRules = runnerRuleNames(policy)
  const runnerOverrides = [...runnerRules].flatMap(name => {
    const files = testRunnerFiles(policy, name)
    const rule = oxlintRule(name, context?.typeAware)

    return files && rule ? [{ files: ['**/*'], excludeFiles: files.map(toEngineGlob), rules: { [rule]: 'off' } }] : []
  })
  // Vitest's and Jest's rules, such as expect-expect, misread a node:test suite. Only the policy's
  // testRunners.node globs: .oxlintrc.json is committed, and the files detection finds would make it
  // stale whenever a suite is added; `pawl doctor` points at those instead. Before the policy's own
  // overrides, so one that turns such a rule on for those files still does.
  const nodeTestOverrides = nodeTestExclusions(policy, context).map(({ rule, excluded }) => ({
    files: excluded.map(toEngineGlob),
    rules: { [rule]: 'off' }
  }))
  const overrides = [
    ...standardOverrides(everyTechnology(context)),
    ...(Object.keys(typeAware).length > 0 ? [{ files: TYPESCRIPT_FILES, rules: sortKeys(typeAware) }] : []),
    ...forPackages,
    ...nodeTestOverrides,
    ...own,
    ...runnerOverrides
  ]
  const runtimes = context?.runtimes ?? ['node', 'browser']
  // The runtimes' globals Oxlint does not know, then the policy's own.
  const globals = { ...Object.fromEntries(extraGlobals(runtimes).map(name => [name, 'readonly'])), ...policy.globals }

  return {
    $schema: './node_modules/oxlint/configuration_schema.json',
    plugins: [...plugins].sort(),
    env: oxlintEnv(runtimes),
    ...(Object.keys(globals).length > 0 ? { globals } : {}),
    // Oxlint skips node_modules only where a .gitignore lists it, so without one "oxlint --fix" would
    // rewrite the project's dependencies. Pawl never checks these folders, and says so to Oxlint itself.
    ignorePatterns: [...new Set([...ALWAYS_IGNORED, ...configIgnores(policy, context?.ignores)])].map(toEngineGlob),
    rules: sortKeys(rules),
    ...(overrides.length > 0 ? { overrides } : {}),
    // Oxlint runs the rules that need type information only with this option, and fails without oxlint-tsgolint.
    ...(context?.typeAware ? { options: { typeAware: true } } : {})
  }
}

/** The keys pawl writes in full into .oxlintrc.json. Any other key is the project's own. */
export const OXLINT_MANAGED_KEYS = ['plugins', 'ignorePatterns', 'rules', 'overrides']

/** The options pawl sets in the project's own `options`, which holds more of the project's choices, such as typeCheck. */
export const OXLINT_MANAGED_OPTIONS = ['typeAware']

/** Keys pawl adds entries to, keeping the ones the project added itself, such as a test framework's globals. */
export const OXLINT_MERGED_KEYS = ['env', 'globals']

/** Where pawl records the policy globals it last wrote into .oxlintrc.json. */
export const OXLINT_OWNERSHIP_FILE = '.pawl/oxlint-globals.json'

/**
 * What `OXLINT_OWNERSHIP_FILE` holds for the policy's root globals. `also` names more globals to
 * keep owning: before a write, the ones recorded so far, so no name the config holds is ever unowned.
 */
export const oxlintOwnership = (
  policy: Pick<Policy, 'globals'>,
  also: readonly string[] = []
): Record<string, unknown> => ({
  version: 1,
  globals: [...new Set([...Object.keys(policy.globals), ...also])]
})

/**
 * The policy globals pawl last wrote into .oxlintrc.json. Empty without a plain, readable record:
 * then a name the policy dropped looks like one the project added, and stays.
 */
const oxlintRecord = (root: string): Record<string, unknown> | undefined => {
  const path = join(root, OXLINT_OWNERSHIP_FILE)

  if (unsafePawlDirectory(root)) return undefined

  const stat = lstatSync(path, { throwIfNoEntry: false })

  if (!stat?.isFile() || stat.isSymbolicLink()) return undefined

  const record = readJson<unknown>(path)
  return isRecord(record) && record.version === 1 ? record : undefined
}

export const recordedOxlintGlobals = (root: string): string[] => {
  const globals = oxlintRecord(root)?.globals

  return Array.isArray(globals) ? globals.filter((name): name is string => typeof name === 'string') : []
}

/**
 * True when the record names exactly the policy's root globals. A write that stopped before the
 * record was brought up to date leaves it short or long, and the config then counts as stale, so
 * the next sync repairs the record even when the config itself is current.
 */
export const oxlintRecordCurrent = (root: string, policy: Pick<Policy, 'globals'>): boolean =>
  sameJson([...new Set(recordedOxlintGlobals(root))].sort(), Object.keys(policy.globals).sort())

/**
 * The root globals in .oxlintrc.json that pawl owns: those of every runtime, the policy's own, and
 * the policy's own when pawl last wrote the file. Any other name is the project's, and stays.
 */
export const oxlintOwnedGlobals = (root: string, policy: Pick<Policy, 'globals'>): ReadonlySet<string> =>
  new Set([...extraGlobals(RUNTIMES), ...Object.keys(policy.globals), ...recordedOxlintGlobals(root)])

/**
 * The .oxlintrc.json to write: the project's file with pawl's part brought up to date. A global
 * in `owned` that the policy no longer gives goes; the project's own globals stay.
 */
export const mergeOxlintConfig = (
  current: Record<string, unknown>,
  expected: Record<string, unknown>,
  owned: ReadonlySet<string> = new Set()
): Record<string, unknown> => {
  const merged: Record<string, unknown> = { ...current }

  for (const key of OXLINT_MANAGED_KEYS) {
    if (expected[key] === undefined) delete merged[key]
    else merged[key] = expected[key]
  }

  for (const key of OXLINT_MERGED_KEYS) {
    const all = isRecord(current[key]) ? current[key] : {}
    const own = key === 'globals' ? Object.fromEntries(Object.entries(all).filter(([name]) => !owned.has(name))) : all
    const wanted = isRecord(expected[key]) ? expected[key] : {}

    if (Object.keys({ ...own, ...wanted }).length > 0) merged[key] = { ...own, ...wanted }
    else delete merged[key]
  }

  // `options` is the project's, except the keys pawl manages, which are set or removed as the policy calls for.
  const ownOptions = isRecord(current.options) ? current.options : {}
  const wantedOptions = isRecord(expected.options) ? expected.options : {}
  const options = {
    ...Object.fromEntries(Object.entries(ownOptions).filter(([key]) => !OXLINT_MANAGED_OPTIONS.includes(key))),
    ...wantedOptions
  }

  if (Object.keys(options).length > 0) merged.options = options
  else delete merged.options

  return { ...expected, ...merged }
}

export interface OxlintConfigCheck {
  status: 'ok' | 'missing' | 'stale'
  issue?: SetupIssue
}

/** Compare the project's .oxlintrc.json with what the policy calls for. */
export const checkOxlintConfig = (
  root: string,
  policy: Policy,
  context?: OxlintContext,
  forSync = false
): OxlintConfigCheck => {
  const path = join(root, OXLINT_CONFIG_FILE)

  if (!existsSync(path)) {
    return {
      status: 'missing',
      issue: { code: 'oxlint-config-missing', message: `No ${OXLINT_CONFIG_FILE} found.`, fix: 'Run "pawl sync".' }
    }
  }

  const current = readJsonc<Record<string, unknown>>(path).value
  const expected = oxlintConfig(policy, context)
  const same = (key: string): boolean => sameJson(current?.[key], expected[key])
  const covers = (key: string): boolean => {
    const own = isRecord(current?.[key]) ? (current[key] as Record<string, unknown>) : {}
    const wanted = isRecord(expected[key]) ? expected[key] : {}

    return Object.entries(wanted).every(([name, value]) => own[name] === value)
  }

  // The globals pawl owns must be exactly the ones the policy gives: one it dropped is stale too.
  const owned = oxlintOwnedGlobals(root, policy)
  const globalsSame = (): boolean => {
    const own = isRecord(current?.globals) ? current.globals : {}
    const wanted = isRecord(expected.globals) ? expected.globals : {}

    return [...owned].every(name => own[name] === wanted[name])
  }

  const optionsSame = (): boolean => {
    const own = isRecord(current?.options) ? current.options : {}
    const wanted = isRecord(expected.options) ? expected.options : {}

    return OXLINT_MANAGED_OPTIONS.every(key => own[key] === wanted[key])
  }

  if (
    current &&
    OXLINT_MANAGED_KEYS.every(same) &&
    OXLINT_MERGED_KEYS.every(covers) &&
    globalsSame() &&
    optionsSame() &&
    oxlintRecordCurrent(root, policy)
  ) {
    return { status: 'ok' }
  }

  // A compatible upgrade may render the same policy differently. Sync can still refresh the file.
  if (
    !forSync &&
    current &&
    oxlintRecordCurrent(root, policy) &&
    matchesPreviousGeneration(oxlintRecord(root)?.generation, engineInputs(policy, context), current)
  )
    return { status: 'ok' }

  return {
    status: 'stale',
    issue: {
      code: 'oxlint-config-stale',
      message: `${OXLINT_CONFIG_FILE} is out of date with the policy.`,
      fix: 'Run "pawl sync".'
    }
  }
}

/**
 * The command oxlint-tsgolint installs, looked for in the node_modules folders from the project up,
 * as Oxlint looks. Only the project's own copy counts: adding it is the project's choice.
 */
export const resolveTsgolint = (root: string): string | undefined => {
  for (const dir of ancestors(root)) {
    const folder = join(dir, 'node_modules', TYPE_AWARE_PACKAGE)
    const bin = readJson<{ bin?: string | Record<string, string> }>(join(folder, 'package.json'))?.bin
    const entry = typeof bin === 'string' ? bin : bin?.tsgolint

    if (entry) return join(folder, entry)
  }

  return undefined
}

/** True when oxlint-tsgolint can run for this project, so Oxlint can enforce the rules that need type information. */
export const tsgolintInstalled = (root: string): boolean =>
  process.env.OXLINT_TSGOLINT_PATH !== undefined || resolveTsgolint(root) !== undefined
