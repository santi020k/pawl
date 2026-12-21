/** Carry flat-config rule scopes without inferring their meaning from today's files. */

import { dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { canonicalName, getRule } from '../../catalog/rules.ts'
import { IMPORT_SORTING } from '../../engines/eslint/format-ownership.ts'
import type { Level, OverrideInput } from '../../types.ts'
import { isRecord, sameJson } from '../../utils/json.ts'
import { plural } from '../../utils/text.ts'
import {
  basePathOf,
  type CoreRules,
  type EslintConfig,
  fromBase,
  isFormatting,
  listExtglobs,
  rank,
  type Side,
  toLevel
} from './read.ts'

interface Block {
  files: string[] | undefined
  rules: Record<string, unknown>
  config: EslintConfig
}

export interface MigrationScopes {
  names: Set<string>
  overrides: OverrideInput[]
  /** Raw names, including rules whose scopes have no files yet, used to find the required packs. */
  rules: Side['rules']
  /** What the scopes could not carry, each with what to do about it. The rest is migrated. */
  leftOut: string[]
  /** What only replaying the entries in order leaves out: a comparison by effect does not need these. */
  replayLeftOut: string[]
  /** How many entries are scoped to some files: a replay carries each one. */
  scopedEntries: number
}

const refuse = (reason: string): never => {
  throw new Error(
    `Cannot preserve ESLint file scopes: ${reason}. Simplify the config before migrating; no files were written.`
  )
}

/** Keep the core/type-aware names distinct when the catalog does not alias them. */
const policyName = (name: string): string => canonicalName(name)

/** A glob pawl reads the same way in every engine. Other forms differ across engines or mean something else in a policy. */
const isPortable = (pattern: string): boolean =>
  !/^[!/#]|\\|\[|\]|[()]|\{[^{}]*\.\./.test(pattern) && !pattern.split('/').includes('..')

/** ESLint's bare *.js is rooted; pawl's bare *.js matches at every depth. */
const rooted = (pattern: string): string => `/${pattern.replace(/^\.\//, '')}`

const patterns = (value: unknown): string[] => {
  if (!Array.isArray(value) || value.length === 0) return refuse('files must be a nonempty array of glob strings')

  return value.flatMap((pattern: unknown) => {
    if (typeof pattern !== 'string' || pattern.length === 0)
      return refuse('AND or function file matchers are not supported')

    const alternatives = listExtglobs(pattern)
    if (!alternatives?.every(isPortable)) return refuse(`the file pattern "${pattern}" is not a portable glob`)

    return alternatives.map(rooted)
  })
}

/**
 * An entry's own ignores as exclusions after its files, which pawl's overrides take in order as
 * ESLint does: `!/apps/web/legacy/**`. Undefined when one of them has no portable form, such as a
 * re-inclusion or a function.
 */
const exclusions = (ignores: readonly string[]): string[] | undefined => {
  const excluded: string[] = []

  for (const pattern of ignores) {
    if (pattern.length === 0) return undefined

    // An entry's ignores match files only, so a folder pattern such as `legacy/` skips nothing.
    if (pattern.endsWith('/')) continue

    if (!isPortable(pattern)) return undefined

    excluded.push(`!${rooted(pattern)}`)
  }

  return excluded
}

/** Keys of a scoped entry that set up how files are read. Pawl sets parsers, globals and plugin settings itself. */
const READING_KEYS = ['languageOptions', 'settings', 'processor', 'language'] as const

/** Extensions of files a processor lints code blocks inside, as `README.md/0.js`. */
const PROCESSED = new Set(['md', 'mdx', 'markdown', 'vue', 'svelte', 'astro', 'html', 'htm'])

/**
 * A path part that names a file rather than a folder: a glob with an extension, such as `*.md`, or
 * a name with a processor's extension, such as `README.md`. A folder such as `.config` or `v1.2` is not one.
 */
const isFilePart = (part: string): boolean => {
  const dot = part.lastIndexOf('.')
  const extension = part.slice(dot + 1)

  // A leading dot alone starts a folder name, not an extension.
  if (dot < 1 || !/^[a-z0-9]+$/i.test(extension)) return false

  return part.includes('*') || PROCESSED.has(extension.toLowerCase())
}

/**
 * An ignore pattern that only names code blocks inside other files, such as `**\/*.md/*.ts`: a
 * part followed by more of the path that names a file. Pawl lints those blocks with its own packs.
 */
const isVirtual = (pattern: string): boolean => pattern.replace(/^!/, '').split('/').slice(0, -1).some(isFilePart)

/** A folder name that is a plain path, so it can start a pawl glob as it is. */
const PLAIN_BASE = /^[\w@.+-]+(\/[\w@.+-]+)*$/

/** How an entry is named in what the migration tells people. */
const label = (config: Record<string, unknown>, index: number): string =>
  typeof config.name === 'string' && config.name.length > 0 ? `"${config.name}"` : `#${index + 1}`

/** At most a few names from a list, so a note stays one line. */
const some = (names: readonly string[]): string =>
  names.length > 4 ? `${names.slice(0, 4).join(', ')} and ${names.length - 4} more` : names.join(', ')

const flatten = (value: unknown): Record<string, unknown>[] => {
  if (Array.isArray(value)) return value.flatMap((item: unknown) => flatten(item))

  if (!isRecord(value)) return refuse('the flat config must export config objects')

  return [value]
}

const pluginContext = (configs: readonly Record<string, unknown>[]): EslintConfig => {
  const plugins: NonNullable<EslintConfig['plugins']> = {}

  for (const config of configs) {
    if (!isRecord(config.plugins)) continue

    for (const [name, plugin] of Object.entries(config.plugins)) {
      if (!isRecord(plugin) || !isRecord(plugin.rules)) continue

      const rules: NonNullable<NonNullable<EslintConfig['plugins']>[string]['rules']> = {}

      for (const [ruleName, rule] of Object.entries(plugin.rules)) {
        if (!isRecord(rule) || !isRecord(rule.meta) || typeof rule.meta.type !== 'string') continue

        rules[ruleName] = { meta: { type: rule.meta.type } }
      }

      plugins[name] = { rules }
    }
  }

  return { plugins }
}

/** Patterns that match every file. */
const EVERY_FILE = new Set(['**/*', '/**/*', '**', '/**'])

/**
 * Whether every file one pattern matches, the other matches too: the same pattern, one for every
 * file, or `/**\/*.ts` for any pattern that ends in `/*.ts`, such as one workspace's `/apps/web/**\/*.ts`.
 */
const coversPattern = (outer: string, inner: string): boolean => {
  if (inner.startsWith('!')) return false

  if (outer === inner || EVERY_FILE.has(outer)) return true

  const tail = outer.startsWith('/**/') ? outer.slice(4) : undefined

  return tail !== undefined && !tail.includes('/') && inner.endsWith(`/${tail}`)
}

/** Whether `outer` matches every file of `inner`. An exclusion in `outer` may skip some of them, so it never does. */
const covers = (outer: readonly string[], inner: readonly string[]): boolean =>
  !outer.some(pattern => pattern.startsWith('!')) &&
  inner.every(pattern => outer.some(candidate => coversPattern(candidate, pattern)))

const GLOB_PART = /[*?{}[\]]/

/** A file name pattern that is any name with one extension, such as `*.ts`. */
const EXTENSION = /^\*(\.[^*?{}[\]/]+)$/

/** Whether no file matches both patterns: they start in different folders, such as two workspaces. */
const apart = (one: string, other: string): boolean => {
  const first = one.split('/')
  const second = other.split('/')

  // The last part is a file name, which may be the same folder name the other has.
  for (let index = 0; index < Math.min(first.length, second.length) - 1; index++) {
    const a = first[index] ?? ''
    const b = second[index] ?? ''

    if (GLOB_PART.test(a) || GLOB_PART.test(b)) break

    if (a !== b) return true
  }

  // `*.vue` and `*.js` name different files; `*.js` and `*.test.js` do not.
  const firstExtension = EXTENSION.exec(first.at(-1) ?? '')?.[1]
  const secondExtension = EXTENSION.exec(second.at(-1) ?? '')?.[1]

  return (
    firstExtension !== undefined &&
    secondExtension !== undefined &&
    !firstExtension.endsWith(secondExtension) &&
    !secondExtension.endsWith(firstExtension)
  )
}

/** Whether no file matches both lists. Exclusions only take files away, so they are left out. */
const disjoint = (one: readonly string[], other: readonly string[]): boolean => {
  const positive = (patterns: readonly string[]): string[] => patterns.filter(pattern => !pattern.startsWith('!'))

  return positive(one).every(pattern => positive(other).every(candidate => apart(pattern, candidate)))
}

/**
 * The overrides without the rules that change nothing: a rule at the level and options the last
 * earlier override to set it gave every one of its files. A workspace that repeats the root's
 * entries, as `projects` in @santi020k/eslint-config-basic does, keeps only what it changes.
 */
const withoutRepeats = (overrides: readonly OverrideInput[]): OverrideInput[] => {
  /**
   * The earlier overrides that share a file with the pattern, latest first. It depends on the
   * blocks and not on the rule, so it is worked out once per pattern: a config with a block per
   * workspace package would otherwise compare every block with every earlier one for each rule.
   */
  const sharing = new Map<string, number[]>()
  const earlierSharing = (index: number, pattern: string): number[] => {
    const key = `${index}\0${pattern}`
    let found = sharing.get(key)

    if (!found) {
      found = []

      for (let at = index - 1; at >= 0; at--) {
        const candidate = overrides[at]

        if (candidate && !disjoint(candidate.files, [pattern])) found.push(at)
      }

      sharing.set(key, found)
    }

    return found
  }

  /** The last override before `index` that sets the rule for any file of the pattern. */
  const lastBefore = (name: string, index: number, pattern: string): OverrideInput | undefined => {
    for (const at of earlierSharing(index, pattern)) {
      const candidate = overrides[at]

      if (candidate?.rules?.[name] !== undefined) return candidate
    }

    return undefined
  }

  return overrides.flatMap((override, index) => {
    const rules = { ...override.rules }
    const options = { ...override.options }

    for (const [name, level] of Object.entries(override.rules ?? {})) {
      // For each pattern, the last earlier override that sets the rule for any of its files.
      const repeated = override.files.every(pattern => {
        const earlier = lastBefore(name, index, pattern)

        return (
          earlier !== undefined &&
          earlier.rules?.[name] === level &&
          covers(earlier.files, [pattern]) &&
          sameJson(earlier.options?.[name], override.options?.[name])
        )
      })

      if (repeated) {
        delete rules[name]
        delete options[name]
      }
    }

    return Object.keys(rules).length > 0 ? [{ files: override.files, rules, options }] : []
  })
}

/** Overrides next to each other with the same files are one: the later entry's settings win, as they did. */
const mergeAdjacent = (overrides: readonly OverrideInput[]): OverrideInput[] => {
  const merged: OverrideInput[] = []

  for (const override of overrides) {
    const last = merged.at(-1)

    if (last && sameJson(last.files, override.files)) {
      merged[merged.length - 1] = {
        files: last.files,
        rules: { ...last.rules, ...override.rules },
        options: { ...last.options, ...override.options }
      }
    } else merged.push(override)
  }

  return merged
}

/**
 * Only rules touched by a scope need ordered replay. Unrelated global rules retain the existing
 * minimal-difference migration. Source options are explicit, including [] to avoid catalog defaults.
 */
export const readMigrationScopes = async (
  path: string,
  legacy: string | undefined,
  core: CoreRules,
  parentScoped: readonly string[] = []
): Promise<MigrationScopes> => {
  if (legacy)
    return refuse(`legacy configuration ${legacy} must first be converted to flat config with @eslint/migrate-config`)

  const loaded: unknown = await import(pathToFileURL(path).href)

  if (!isRecord(loaded)) return refuse('the config module could not be read')

  const root = dirname(path)
  const configs = flatten(await loaded.default)
  const context = pluginContext(configs)
  const blocks: Block[] = []
  const names = new Set<string>()
  const rules: Side['rules'] = new Map()
  const leftOut: string[] = []
  const replayLeftOut: string[] = []
  let scopedEntries = 0
  /** Scoped entries whose parser, globals, settings or processor were not carried, by key. */
  const reading = new Map<string, string[]>()
  const scopedFormatting = new Set<string>()
  const virtualIgnores = new Set<string>()

  for (const [index, config] of configs.entries()) {
    if ('extends' in config) return refuse('unexpanded extends requires ESLint defineConfig()')

    const keys = Object.keys(config).filter(key => key !== 'name' && key !== 'basePath')

    // Global ignores, with or without a basePath, are read with the other ignores.
    if (keys.length === 1 && keys[0] === 'ignores') continue

    const base = 'basePath' in config ? basePathOf(root, config.basePath) : ''

    if (base === undefined || (base !== '' && !PLAIN_BASE.test(base))) {
      leftOut.push(
        `The entry ${label(config, index)} has a basePath pawl cannot write as a folder of this project (${String(config.basePath)}), so it was left out. Add its rules under "overrides" for the files it covers.`
      )

      continue
    }

    const ownRules = isRecord(config.rules) ? config.rules : {}
    const localIgnores = 'ignores' in config
    const scoped = 'files' in config || base !== '' || localIgnores

    if (scoped) scopedEntries += 1

    // An inline comment the old config refused could weaken a rule once that option is gone.
    if (scoped && 'linterOptions' in config) return refuse('scoped linterOptions need manual migration')

    if (scoped) {
      for (const key of READING_KEYS.filter(key => key in config)) {
        reading.set(key, [...(reading.get(key) ?? []), label(config, index)])
      }
    }

    // An entry with a basePath and no files covers that whole folder.
    const whole = base === '' ? undefined : [`/${base}/**`]
    const listed =
      'files' in config ? patterns(config.files).map(pattern => `/${fromBase(base, pattern.slice(1))}`) : whole
    // Ignores that only name code blocks inside other files make no difference to pawl. Any other
    // becomes an exclusion after the entry's files, so the override skips what the entry skipped.
    const ignored: unknown[] = Array.isArray(config.ignores) ? config.ignores : [config.ignores]
    const skipped = (localIgnores ? ignored : []).map(pattern =>
      typeof pattern === 'string' ? fromBase(base, pattern) : String(pattern)
    )

    for (const pattern of skipped.filter(isVirtual)) virtualIgnores.add(pattern)

    const realIgnores = skipped.filter(pattern => !isVirtual(pattern))
    const excluded = realIgnores.length > 0 ? exclusions(realIgnores) : []
    // Where an exclusion cannot be written, the override covers the skipped files too: its looser
    // levels, and options that differ from what those files had, are left out instead.
    const inexpressible = excluded === undefined ? realIgnores : []
    const files = excluded !== undefined && excluded.length > 0 ? [...(listed ?? ['**/*']), ...excluded] : listed
    const looser: string[] = []
    const otherOptions: string[] = []
    /** The strictest level an earlier entry gives a rule on any of these files. */
    const levelBefore = (name: string, scope: string[] | undefined): Level =>
      blocks.reduce<Level>((strictest, block) => {
        if (scope !== undefined && block.files !== undefined && disjoint(block.files, scope)) return strictest

        return Object.entries(block.rules).reduce<Level>(
          (level, [raw, value]) =>
            policyName(raw) === policyName(name) && rank(toLevel(value)) > rank(level) ? toLevel(value) : level,
          strictest
        )
      }, 'off')
    /**
     * Whether a rule's own options differ from those an earlier entry runs it with on any of these
     * files. A severity alone keeps the earlier options, as ESLint does.
     */
    const optionsDiffer = (name: string, value: unknown, scope: string[] | undefined): boolean => {
      if (!Array.isArray(value) || value.length < 2) return false

      const own = value.slice(1) as unknown[]

      return blocks.some(block => {
        if (scope !== undefined && block.files !== undefined && disjoint(block.files, scope)) return false

        return Object.entries(block.rules).some(
          ([earlierName, earlier]) =>
            policyName(earlierName) === policyName(name) &&
            toLevel(earlier) !== 'off' &&
            !sameJson(Array.isArray(earlier) ? earlier.slice(1) : [], own)
        )
      })
    }

    for (const [name, value] of Object.entries(ownRules)) {
      const formatting = isFormatting(name, context, core) || IMPORT_SORTING.has(name)

      if (listed && formatting) {
        if (toLevel(value) !== 'off') scopedFormatting.add(name)

        continue
      }

      if (formatting) continue

      // An override that cannot skip the ignored files covers them too. That is fine where the
      // entry raises the level, as from off to warn; where it lowers what an earlier entry set for
      // some of its files, it is left out, so no file gets looser. Still replayed in order.
      if (inexpressible.length > 0 && rank(toLevel(value)) < rank(levelBefore(name, files))) {
        looser.push(name)
        names.add(policyName(name))

        continue
      }

      // Other options are neither stricter nor looser, so the skipped files keep what they had.
      if (inexpressible.length > 0 && toLevel(value) !== 'off' && optionsDiffer(name, value, files)) {
        otherOptions.push(name)
        names.add(policyName(name))

        continue
      }

      const resolved = { level: toLevel(value), options: Array.isArray(value) ? (value.slice(1) as unknown[]) : [] }
      const previous = rules.get(name)

      if (!previous || rank(resolved.level) > rank(previous.level)) rules.set(name, resolved)

      if (scoped || parentScoped.includes(policyName(name))) names.add(policyName(name))
    }

    if (looser.length > 0)
      replayLeftOut.push(
        `The entry ${label(config, index)} skips ${some(inexpressible)}, which an override cannot. Its stricter levels now cover those files too, and its looser ones (${some(looser)}) were left out. Add an override for the files that should be looser.`
      )

    if (otherOptions.length > 0)
      replayLeftOut.push(
        `The entry ${label(config, index)} skips ${some(inexpressible)}, which an override cannot, and gives ${some(otherOptions)} other options than those files had, so ${otherOptions.length === 1 ? 'that rule was' : 'those rules were'} left out. Add an override with the options for the files that should have them.`
      )

    const kept = Object.fromEntries(
      Object.entries(ownRules).filter(([name]) => !looser.includes(name) && !otherOptions.includes(name))
    )

    blocks.push({ files, rules: kept, config: context })
  }

  for (const [key, entries] of reading)
    leftOut.push(
      `${entries.length} file-scoped ${entries.length === 1 ? 'entry' : 'entries'} set ${key} (${some([...new Set(entries)])}). Pawl sets parsers, globals and plugin settings from what it detects and its packs, so these were not carried. Set "runtime", "packs" or "detect" in the policy, or "globals" in an override for that folder, if a folder needs something else.`
    )

  if (scopedFormatting.size > 0)
    leftOut.push(
      `${plural(scopedFormatting.size, 'formatting or import ordering rule')} set for some files only (${some([...scopedFormatting].sort())}) were left out: the formatter and import sorting apply one style everywhere. Set "style" in the policy if the code follows another.`
    )

  if (virtualIgnores.size > 0)
    leftOut.push(
      `Scoped entries skipped code blocks inside other files (${some([...virtualIgnores])}). Pawl lints those blocks with its own packs, so these ignores were not needed.`
    )

  const overrides: OverrideInput[] = []
  /** The options each entry left a rule with, and whether they were a guess, as ESLint keeps them for the next. */
  const inherited = new Map<string, Array<{ files: string[] | undefined; options: unknown[]; guess: boolean }>>()
  const aliases = new Set<string>()
  const guessed = new Set<string>()

  for (const block of blocks) {
    const levels: NonNullable<OverrideInput['rules']> = {}
    const options: NonNullable<OverrideInput['options']> = {}

    // The policy has one rule for every name of it, such as a core rule and its typescript-eslint
    // twin. Where an entry sets several names of one rule, the strictest speaks for it.
    const chosen = new Map<string, [string, unknown]>()

    for (const [raw, value] of Object.entries(block.rules)) {
      const name = policyName(raw)

      if (!names.has(name)) continue

      const severity: unknown = Array.isArray(value) ? value[0] : value

      if (
        severity !== 0 &&
        severity !== 1 &&
        severity !== 2 &&
        severity !== 'off' &&
        severity !== 'warn' &&
        severity !== 'error'
      )
        return refuse(`the rule ${raw} has an invalid severity`)

      const other = chosen.get(name)

      if (other && toLevel(other[1]) !== toLevel(value)) aliases.add(name)

      if (!other || rank(toLevel(value)) >= rank(toLevel(other[1]))) chosen.set(name, [raw, value])
    }

    for (const [name, [raw, value]] of chosen) {
      if (isFormatting(raw, block.config, core) || IMPORT_SORTING.has(raw)) continue

      const previous = inherited.get(name) ?? []
      const explicit = Array.isArray(value) && value.length > 1
      let given: unknown[] = explicit && Array.isArray(value) ? (value.slice(1) as unknown[]) : []
      let guess = false

      // ESLint keeps the earlier options through a rule turned off, so turning it back on with only
      // a severity runs it with them again. The off entry carries them for the entries after it.
      if (!explicit && previous.length > 0) {
        const last = previous.at(-1)

        if (last) {
          const identical = previous.every(entry => sameJson(entry.options, last.options))
          const sameScope = sameJson(last.files, block.files)
          const globalOnly = previous.every(entry => entry.files === undefined)

          given = last.options
          // Which earlier options a file inherits depends on the file, or an earlier scoped value
          // would reach files outside its scope. The last options are a guess the report names.
          guess =
            last.guess ||
            (!identical && !sameScope && !globalOnly) ||
            (!sameScope && !globalOnly && !sameJson(given, []))

          // A rule that stays off runs with no options, so its guess matters only once it is on.
          if (guess && toLevel(value) !== 'off') guessed.add(raw)
        }
      }

      levels[name] = toLevel(value)
      options[name] = given

      const entry = { files: block.files, options: given, guess }
      inherited.set(name, block.files === undefined ? [entry] : [...previous, entry])
    }

    if (Object.keys(levels).length > 0) overrides.push({ files: block.files ?? ['**/*'], rules: levels, options })
  }

  if (guessed.size > 0)
    replayLeftOut.push(
      `${plural(guessed.size, 'rule')} (${some([...guessed].sort())}) changed only their level in an entry whose files had different options before it, so their options depend on the file. The overrides use the options set last. Check them, and set the options in each override where they should differ.`
    )

  if (aliases.size > 0)
    replayLeftOut.push(
      `${plural(aliases.size, 'rule')} (${some([...aliases].sort())}) had two names at different levels in one entry, such as a core rule and its typescript-eslint twin. Pawl has one rule for both, so the overrides keep the stricter level. Check them under "overrides".`
    )

  // A catalog rule's alias can otherwise be enabled globally when its scope was replayed above.
  for (const name of names) {
    const def = getRule(name)

    if (def) names.add(def.name)
  }

  return { names, overrides: mergeAdjacent(withoutRepeats(overrides)), rules, leftOut, replayLeftOut, scopedEntries }
}
