import { getGuard } from '../catalog/guards.ts'
import { canonicalName, defaultLevel, getRule, scopedRule } from '../catalog/rules.ts'
import { TEST_RUNNERS } from '../catalog/test-runners.ts'
import { expandBraces, literalBrackets } from '../project/ignores.ts'
import type { Language } from '../project/languages.ts'
import { findOwnRule } from '../scans/registry.ts'
import type {
  GlobalAccess,
  GlobalsInput,
  LanguageTools,
  Level,
  Override,
  Policy,
  PolicyInput,
  SetupIssue,
  StyleOptions,
  TestRunner
} from '../types.ts'
import { isRecord } from '../utils/json.ts'
import { toList } from '../utils/list.ts'
import { testRunnerFiles } from './test-runners.ts'

export const DEFAULT_STYLE: StyleOptions = {
  indent: 2,
  lineWidth: 120,
  quotes: 'single',
  semicolons: false,
  trailingCommas: 'none',
  arrowParens: 'as-needed'
}

const ORDER: Record<Level, number> = { off: 0, warn: 1, error: 2 }

/** Identity helper that gives `pawl.config.ts` and policy packages their types. */
export const definePolicy = (policy: PolicyInput): PolicyInput => policy

export interface PolicyLayer {
  input: PolicyInput
  source: string
}

const emptyPolicy = (): Policy => ({
  engine: 'auto',
  formatter: 'auto',
  packs: [],
  strict: false,
  style: { ...DEFAULT_STYLE },
  rules: {},
  options: {},
  biomeOptions: {},
  globals: {},
  overrides: [],
  testRunners: {},
  locked: [],
  ignore: [],
  gitignore: true,
  defaultIgnores: true,
  runtime: undefined,
  detect: { enabled: true, exclude: [] },
  languages: {},
  maxWarnings: undefined,
  lockViolations: [],
  sources: ['pawl defaults']
})

/** Merge policy layers in order, preserving the minimum level of each locked rule. */
export const mergeLayers = (layers: readonly PolicyLayer[]): Policy => {
  const policy = emptyPolicy()

  for (const { input, source } of layers) {
    policy.sources.push(source)

    if (input.engine) policy.engine = input.engine

    if (input.formatter) policy.formatter = input.formatter

    for (const pack of input.packs ?? []) {
      if (!policy.packs.includes(pack)) policy.packs.push(pack)
    }

    if (policy.strict && input.strict === false) {
      // Preserve locks whose level came from the strict catalog rather than an explicit rule.
      for (const name of policy.locked) {
        const strictLevel = defaultLevel(name, true)
        if (ORDER[strictLevel] > ORDER[defaultLevel(name, false)]) policy.rules[name] ??= strictLevel
      }
    }

    if (input.strict !== undefined) policy.strict = input.strict

    if (input.style) policy.style = { ...policy.style, ...input.style }

    if (input.maxWarnings !== undefined) policy.maxWarnings = input.maxWarnings

    for (const [given, level] of Object.entries(input.rules ?? {})) {
      const name = canonicalName(given)
      const kept = lockedLevel(policy, name, level)

      if (kept === undefined) policy.rules[name] = level
      else policy.lockViolations.push({ rule: name, wanted: level, kept, source })
    }

    for (const [given, value] of Object.entries(input.options ?? {})) policy.options[canonicalName(given)] = [...value]

    Object.assign(policy.biomeOptions, biomeOptionsOf(input.biomeOptions, source))
    Object.assign(policy.globals, globalsOf(input.globals, source))

    for (const given of input.locked ?? []) {
      const name = canonicalName(given)

      if (!policy.locked.includes(name)) policy.locked.push(name)
    }

    for (const pattern of (input.ignore ?? []).flatMap(expandBraces).map(literalBrackets)) {
      // Ignores are ordered when `!` re-includes a path, so a repeated pattern moves to its latest position.
      const earlier = policy.ignore.indexOf(pattern)

      if (earlier !== -1) policy.ignore.splice(earlier, 1)

      policy.ignore.push(pattern)
    }

    for (const override of input.overrides ?? []) policy.overrides.push(mergeOverride(policy, override, source))

    if (input.gitignore !== undefined) policy.gitignore = input.gitignore

    if (input.defaultIgnores !== undefined) policy.defaultIgnores = input.defaultIgnores

    if (input.runtime !== undefined) policy.runtime = [...new Set(toList(input.runtime))]

    mergeLanguages(policy, input.languages)
    mergeTestRunners(policy, input.testRunners, source)

    if (input.detect === false || input.detect === true) policy.detect = { ...policy.detect, enabled: input.detect }
    else if (input.detect) {
      policy.detect = {
        enabled: true,
        exclude: [...new Set([...policy.detect.exclude, ...(input.detect.exclude ?? [])])]
      }
    }
  }

  for (const name of policy.locked) {
    if (testRunnerFiles(policy, name, true) && policy.rules[name] !== 'off')
      throw new Error(
        `testRunners cannot narrow locked rule "${name}". Keep its existing scope or revise the owning policy explicitly.`
      )
  }

  return policy
}

/** Explicit scopes replace that runner's previous declaration, never another runner's. */
const mergeTestRunners = (policy: Policy, input: PolicyInput['testRunners'], source: string): void => {
  if (input === undefined) return

  if (!isRecord(input) || Object.keys(input).length === 0)
    throw new Error(`${source}: testRunners must name at least one runner and its files.`)

  for (const [runner, patterns] of Object.entries(input)) {
    if (!TEST_RUNNERS.includes(runner as TestRunner)) throw new Error(`${source}: unknown test runner "${runner}".`)

    if (
      !Array.isArray(patterns) ||
      patterns.length === 0 ||
      patterns.some(
        pattern =>
          typeof pattern !== 'string' || pattern.trim() !== pattern || pattern === '' || pattern.startsWith('!')
      )
    )
      throw new Error(
        `${source}: testRunners.${runner} needs nonempty positive file globs; exclusions are not supported.`
      )

    policy.testRunners[runner as TestRunner] = [...new Set(patterns.flatMap(expandBraces).map(literalBrackets))]
  }
}

const BOTH_TOOLS: LanguageTools = { lint: true, format: true }

/**
 * A layer's languages over the ones before it. A name in a list switches the language on and
 * keeps the tools an earlier layer chose; `false` switches it off; an object picks the tools.
 */
const mergeLanguages = (policy: Policy, input: PolicyInput['languages']): void => {
  if (Array.isArray(input)) {
    for (const language of input as readonly Language[]) policy.languages[language] ??= { ...BOTH_TOOLS }

    return
  }

  for (const [language, value] of Object.entries(input ?? {}) as [Language, boolean | Partial<LanguageTools>][]) {
    const tools = typeof value === 'boolean' ? { lint: value, format: value } : { ...BOTH_TOOLS, ...value }

    if (tools.lint || tools.format) policy.languages[language] = tools
    else delete policy.languages[language]
  }
}

/**
 * Options for Biome by canonical rule name. Biome refuses options for a rule it does not have,
 * so a name without a Biome rule is refused here, where the message can say which policy named it.
 */
const biomeOptionsOf = (
  input: Record<string, Record<string, unknown>> | undefined,
  source: string
): Record<string, Record<string, unknown>> => {
  const out: Record<string, Record<string, unknown>> = {}

  for (const [given, value] of Object.entries(input ?? {})) {
    const name = canonicalName(given)

    if (!isRecord(value)) {
      throw new Error(
        `${source} gives "${given}" Biome options that are not an object. Use Biome's own shape: { ... }.`
      )
    }

    if (scopedRule(name, 'biome') === undefined && !getRule(name)?.biome) {
      throw new Error(
        `${source} gives Biome options to "${given}", which Biome does not enforce. Use \`options\` for ESLint and Oxlint, or name Biome's rule as biome:group/name.`
      )
    }

    out[name] = { ...value }
  }

  return out
}

/** A name a global variable can have: a JavaScript identifier, as the engines read it. */
const GLOBAL_NAME = /^[\p{ID_Start}$_][\p{ID_Continue}$\u200C\u200D]*$/u

/** Names that are part of every object rather than keys of it. */
const RESERVED_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

/** The globals a layer names, each mapped to how the code may use it. A bare list is read-only. */
const globalsOf = (input: GlobalsInput | undefined, source: string): Record<string, GlobalAccess> => {
  if (input === undefined) return {}

  const entries: [string, GlobalAccess][] = Array.isArray(input)
    ? (input as readonly string[]).map(name => [name, 'readonly'])
    : Object.entries(input as Readonly<Record<string, GlobalAccess>>)

  for (const [name, access] of entries) {
    if (typeof name !== 'string' || !GLOBAL_NAME.test(name)) {
      throw new Error(`${source} names the global ${JSON.stringify(name)}, which is not a JavaScript identifier.`)
    }

    // An object's own machinery: as a key it would reach the prototype of the map, not name a global.
    if (RESERVED_KEYS.has(name)) throw new Error(`${source} names the global "${name}", which pawl cannot take.`)

    if (access !== 'readonly' && access !== 'writable') {
      throw new Error(`${source} gives the global "${name}" ${JSON.stringify(access)}. Use "readonly" or "writable".`)
    }
  }

  return Object.fromEntries(entries)
}

/**
 * The level of one of pawl's own checks that are not in the rule catalog: the Docker and Markdown
 * checks and the guards. A lock keeps them at it, as it keeps a catalog rule at its default.
 */
const ownLevel = (policy: Policy, name: string): Level | undefined => {
  // Only the full name is one of pawl's own: without `pawl/` it names nothing, so there is nothing to keep.
  if (!name.startsWith('pawl/')) return undefined

  const guard = getGuard(name.slice('pawl/'.length))
  // An opt-in guard the policy has not switched on is off, so there is nothing to keep.
  const guardOn = guard !== undefined && (!guard.optIn || policy.packs.includes(guard.name))

  return findOwnRule(name)?.rule.level ?? (guardOn ? (guard.level ?? 'error') : undefined)
}

/**
 * The level a locked rule keeps when a layer asks for a looser one, or undefined when the
 * asked-for level is allowed. The rule's own default, or the level a layer set, is the floor.
 */
const lockedLevel = (policy: Policy, name: string, wanted: Level): Level | undefined => {
  const current = policy.rules[name] ?? ownLevel(policy, name) ?? defaultLevel(name, policy.strict)

  return policy.locked.includes(name) && ORDER[wanted] < ORDER[current] ? current : undefined
}

/** An override with rule names made canonical. A locked rule cannot be loosened for some files either. */
const mergeOverride = (
  policy: Policy,
  override: NonNullable<PolicyInput['overrides']>[number],
  source: string
): Override => {
  const rules: Record<string, Level> = {}

  for (const [given, level] of Object.entries(override.rules ?? {})) {
    const name = canonicalName(given)
    const kept = lockedLevel(policy, name, level)

    rules[name] = kept ?? level

    if (kept !== undefined)
      policy.lockViolations.push({ rule: name, wanted: level, kept, source: `${source} (overrides)` })
  }

  const options = Object.fromEntries(
    Object.entries(override.options ?? {}).map(([given, value]) => [canonicalName(given), [...value]])
  )

  return {
    files: override.files.flatMap(expandBraces).map(literalBrackets),
    rules,
    options,
    biomeOptions: biomeOptionsOf(override.biomeOptions, `${source} (overrides)`),
    globals: globalsOf(override.globals, `${source} (overrides)`)
  }
}

/** A setup problem for each time a layer tried to loosen a rule a policy it extends had locked. */
export const lockIssues = (policy: Pick<Policy, 'lockViolations'>): SetupIssue[] =>
  policy.lockViolations.map(violation => ({
    code: 'locked-rule',
    message: `"${violation.rule}" is locked at "${violation.kept}" by the policy this repo extends. ${violation.source} tried to set it to "${violation.wanted}".`,
    fix: `Remove the "${violation.rule}" override from ${violation.source}.`
  }))

/** The policy with no config at all. */
export const defaultPolicy = (): Policy => mergeLayers([])
