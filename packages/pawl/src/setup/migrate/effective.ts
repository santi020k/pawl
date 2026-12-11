/**
 * Migrating a large scoped config by what it does, not by how it is written. A config such as
 * `defineConfig({ projects })` from @santi020k/eslint-config-basic repeats hundreds of entries for
 * each folder. Replayed one by one they would make a policy nobody could read. Instead, one file of
 * each kind in each folder is linted both ways, and only where the old config and pawl differ does
 * the policy say anything, in as few places as the samples allow.
 */

import { matchesGlob } from 'node:path'
import { getRule } from '../../catalog/rules.ts'
import { IMPORT_SORTING } from '../../engines/eslint/format-ownership.ts'
import { listFiles } from '../../project/files.ts'
import { expandBraces, makeIgnore, toEngineGlob, WALK_SKIP } from '../../project/ignores.ts'
import type { Level, OverrideInput, PolicyInput } from '../../types.ts'
import { sameJson } from '../../utils/json.ts'
import { type CoreRules, type EslintApi, type EslintConfig, isFormatting, rank, toLevel } from './read.ts'

/** A rule as one config sets it for one file. */
interface Value {
  level: Level
  options: unknown[]
}

type Values = Map<string, Value>

/** One kind of file, and the globs that name it. Later kinds are more specific: a test file is TypeScript too. */
interface Kind {
  test: RegExp
  globs: readonly string[]
}

const KINDS: readonly Kind[] = [
  { test: /(?<!\.d)\.(ts|mts|cts)$/, globs: ['*.ts', '*.mts', '*.cts'] },
  { test: /\.tsx$/, globs: ['*.tsx'] },
  { test: /\.(js|mjs|cjs)$/, globs: ['*.js', '*.mjs', '*.cjs'] },
  { test: /\.jsx$/, globs: ['*.jsx'] },
  { test: /\.(test|spec)\.[cm]?[jt]sx?$/, globs: ['*.{test,spec}.{js,jsx,ts,tsx,mjs,cjs,mts,cts}'] },
  { test: /\.config\.[cm]?[jt]s$/, globs: ['*.config.{js,mjs,cjs,ts,mts,cts}'] },
  { test: /\.vue$/, globs: ['*.vue'] },
  { test: /\.svelte$/, globs: ['*.svelte'] },
  { test: /\.astro$/, globs: ['*.astro'] },
  { test: /\.jsonc$/, globs: ['*.jsonc'] },
  { test: /\.json5$/, globs: ['*.json5'] },
  { test: /\.mdx$/, globs: ['*.mdx'] },
  { test: /\.(graphql|gql)$/, globs: ['*.graphql', '*.gql'] },
  {
    test: /(?:^|[/.])schema\.(graphql|gql)$/,
    globs: ['schema.graphql', 'schema.gql', '*.schema.graphql', '*.schema.gql']
  },
  { test: /\.json$/, globs: ['*.json'] },
  { test: /\.ya?ml$/, globs: ['*.yaml', '*.yml'] },
  { test: /\.md$/, globs: ['*.md'] },
  { test: /\.toml$/, globs: ['*.toml'] },
  { test: /\.html$/, globs: ['*.html'] },
  { test: /\.d\.[cm]?ts$/, globs: ['*.d.ts', '*.d.mts', '*.d.cts'] }
]

const kindOf = (file: string): number => KINDS.findLastIndex(kind => kind.test.test(file))

/** One file that stands for its folder and kind. The folder is '' for the files of no project. */
export interface Sample {
  file: string
  dir: string
  kind: number
  /**
   * The path inside `dir` up to and including a folder such as `scripts` the file sits in, like
   * `tools/scripts`, whose files often have exceptions of their own.
   */
  special?: string
  /**
   * The file patterns of the old config's scopes this file is in and others of its folder and kind
   * are not, such as `/src/generated/**\/*.js`. An exact fix for it names these, not its whole folder.
   */
  scope?: string[]
}

/** Folders whose files a config often treats apart from the rest of their project. */
const SPECIAL = /^(scripts?|bin|fixtures?|__fixtures__|tests?|__tests__|e2e|examples?|docs)$/

/** Where a file sits: its kind, its project folder, the special folder it is in, and its top folder outside any project. */
interface Located {
  file: string
  kind: number
  dir: string
  special: string | undefined
  top: string | undefined
}

const locate = (file: string, deepest: readonly string[]): Located | undefined => {
  const kind = kindOf(file)

  if (kind === -1) return undefined

  const dir = deepest.find(candidate => file.startsWith(`${candidate}/`)) ?? ''
  const inside = (dir === '' ? file : file.slice(dir.length + 1)).split('/').slice(0, -1)
  const at = inside.findIndex(part => SPECIAL.test(part))
  // The whole path to the folder, so `scripts` and `tools/scripts` are sampled apart.
  const special = at === -1 ? undefined : inside.slice(0, at + 1).join('/')

  return { file, kind, dir, special, top: dir === '' && inside.length > 0 ? inside[0] : undefined }
}

/** Project folders, deepest first, so a file belongs to the innermost one. */
const deepestFirst = (dirs: readonly string[]): string[] =>
  [...new Set(dirs)].filter(dir => dir !== '').sort((a, b) => b.length - a.length)

/**
 * How many files of one folder and kind to try before treating the group as ignored. The old config
 * enforces nothing on the files tried, and trying every file of a large ignored folder is slow.
 */
export const SAMPLE_TRIES = 50

/** Whether the old config sets rules for a file: one it ignores, or sets nothing for, says nothing about it. */
export const readsFile =
  (old: EslintApi) =>
  async (file: string): Promise<boolean> =>
    (await old.calculateConfigForFile(file))?.rules !== undefined

export interface GroupSamples {
  samples: Sample[]
  /** The globs of each group given up on after SAMPLE_TRIES files the old config ignores. */
  unsampled: string[]
}

/** Each scope once, by its patterns. */
const uniqueScopes = (scopes: ReadonlyArray<readonly string[]>): Array<readonly string[]> => [
  ...new Map(scopes.map(files => [JSON.stringify(files), files])).values()
]

/** Whether a file is in a scope: a pattern matches it, and no exclusion after that pattern skips it. */
const inScope = (files: readonly string[]): ((file: string) => boolean) => makeIgnore(files.flatMap(expandBraces))

/**
 * One file of each kind in each folder: every project folder, and the rest of the repo, with the
 * special folders inside each sampled apart. Within each, the files in a scope of the old config
 * that some of their neighbours are not in, such as `src/generated/**\/*.js`, are sampled apart
 * from those neighbours too. Files git does not see, folders nothing is checked in, and files the
 * old config ignores are not sampled.
 */
export const pickGroupSamples = async (
  root: string,
  dirs: readonly string[],
  reads: (file: string) => Promise<boolean>,
  scopes: ReadonlyArray<readonly string[]> = []
): Promise<GroupSamples> => {
  const deepest = deepestFirst(dirs)
  // Source files speak for a folder best; scripts and fixtures often have exceptions of their own.
  const typical = (file: string): number => {
    if (/(^|\/)(scripts?|fixtures?|__fixtures__|bin)\//.test(file)) return 2

    return /(^|\/)src\//.test(file) ? 0 : 1
  }
  const files = listFiles(root)
    .filter(file => !file.split('/').some(part => WALK_SKIP.has(part)))
    .sort((a, b) => typical(a) - typical(b))
  const seen = new Set<string>()
  const tries = new Map<string, { count: number; group: Sample }>()
  /** Groups sampled only to check a special folder's neighbours, which need no note when given up on. */
  const neighbours = new Set<string>()
  const samples: Sample[] = []
  const placed = files.flatMap(file => {
    const found = locate(file, deepest)

    return found ? [found] : []
  })
  // Top folders outside any project with a special folder below them, such as `tools` for
  // `tools/scripts`: their other files are sampled too, so an exception for the special folder that
  // reached its neighbours would be seen.
  const nested = new Set(
    placed.flatMap(({ special, top }) => (special?.includes('/') && top !== undefined ? [top] : []))
  )

  const matchers = uniqueScopes(scopes).map(files => ({ files, id: JSON.stringify(files), matches: inScope(files) }))
  /** The group of a file before scopes: its folder and kind, and its special folder. */
  const groupOf = ({ kind, dir, special, top }: Located): string => {
    const neighbour = special === undefined && top !== undefined && nested.has(top)

    return `${dir}\0${kind}\0${special ?? ''}${neighbour ? `\0${top}` : ''}`
  }
  const scopesOf = new Map(placed.map(found => [found.file, matchers.filter(({ matches }) => matches(found.file))]))
  /** For each group, the scopes every one of its files is in, which tell none of them apart. */
  const shared = new Map<string, Set<string>>()

  for (const found of placed) {
    const own = new Set((scopesOf.get(found.file) ?? []).map(({ id }) => id))
    const group = groupOf(found)
    const common = shared.get(group)

    shared.set(group, common ? new Set([...common].filter(id => own.has(id))) : own)
  }

  // The scopes that tell a file from others of its group. A file a scope's exclusions skip, such
  // as `src/generated/a.js` for `src/**\/*.js` without `src/generated/**`, is not in it.
  const apartOf = (found: Located) =>
    (scopesOf.get(found.file) ?? []).filter(({ id }) => !shared.get(groupOf(found))?.has(id))
  // A group of the files of no project that scopes split is sampled in each top folder, since an
  // exact fix for a file outside every scope names only its own top folder.
  const split = new Set(placed.flatMap(found => (apartOf(found).length > 0 ? [groupOf(found)] : [])))

  for (const found of placed) {
    const { file, kind, dir, special, top } = found
    const group = groupOf(found)
    const neighbour = special === undefined && top !== undefined && nested.has(top)
    const apart = apartOf(found)
    // An exact fix names the last of them, the one the old config set last, with its exclusions.
    const scope = apart.at(-1)?.files ?? []
    // A special folder is sampled on its own, or its files would share the folder's sample and
    // the exceptions a config makes for them would never be compared. So is a scope only some
    // files of a group are in, or one of them would speak for the others.
    const key = `${group}\0${split.has(group) && dir === '' ? (top ?? '') : ''}\0${apart.map(({ id }) => id).join('\0')}`

    if (neighbour) neighbours.add(key)

    // A scope of the old config the old config ignores needs no note when given up on.
    if (scope.length > 0) neighbours.add(key)

    const sample: Sample = {
      file,
      dir,
      kind,
      ...(special ? { special } : {}),
      ...(scope.length > 0 ? { scope: [...scope] } : {})
    }
    const tried = tries.get(key) ?? { count: 0, group: sample }

    if (seen.has(key) || tried.count >= SAMPLE_TRIES) continue

    tries.set(key, { count: tried.count + 1, group: tried.group })

    // An ignored file cannot speak for its group, so the next file of the group is tried.
    if (!(await reads(file))) continue

    seen.add(key)
    samples.push(sample)
  }

  const unsampled = [
    ...new Set(
      [...tries]
        .filter(([key, { count }]) => count >= SAMPLE_TRIES && !seen.has(key) && !neighbours.has(key))
        .map(([, { group }]) => sampleGlobs(group).join(', '))
    )
  ]

  return { samples, unsampled }
}

/**
 * A file an engine glob with no braces names, made up from it: `future/**\/*.js` gives `future/x.js`, and `legacy/**`
 * gives `legacy/x.js`. Undefined for a pattern no file of a known kind can stand for.
 */
const standIn = (glob: string): string | undefined => {
  const parts = glob.split('/')

  // A pattern for code blocks inside other files, such as `**\/*.md/*.js`, names no file on disk.
  if (parts.slice(0, -1).some(part => part.includes('*') && part.includes('.'))) return undefined

  const made = parts
    .filter(part => part !== '**')
    .map(part => part.replaceAll('*', 'x').replaceAll('?', 'x'))
    .join('/')

  for (const file of [made, `${made}/x.js`]) {
    if (file !== '' && !file.startsWith('/') && kindOf(file) !== -1 && matchesGlob(file, glob)) return file
  }

  return undefined
}

export interface StandIns {
  /** A made-up file for each scope of the old config that no sample is in, such as `future/x.js`. */
  samples: Sample[]
  /** The scopes no sample is in that no made-up file could stand for. */
  unmatched: string[]
}

/**
 * Files to compare for the scopes of the old config that no sample is in: one made up from each
 * pattern, such as `future/x.js` for `future/**\/*.js`. A scope for files that do not exist yet
 * still says what they get, and is kept. ESLint and pawl work out a file's rules from its path alone.
 */
export const standInSamples = async (
  scopes: ReadonlyArray<readonly string[]>,
  dirs: readonly string[],
  sampled: readonly Sample[],
  reads: (file: string) => Promise<boolean>
): Promise<StandIns> => {
  const deepest = deepestFirst(dirs)
  const files = new Set(sampled.map(sample => sample.file))
  const samples: Sample[] = []
  const unmatched: string[] = []

  for (const scope of uniqueScopes(scopes)) {
    const within = inScope(scope)
    const exclusions = scope.filter(pattern => pattern.startsWith('!'))

    for (const pattern of scope) {
      if (pattern.startsWith('!')) continue

      // Each alternative of a brace pattern, such as `{future,legacy}/**\/*.js`, names files of its
      // own, so each one no sample is in gets its own made-up file. A sample the scope's exclusions
      // skip is not in it.
      for (const glob of new Set(expandBraces(toEngineGlob(pattern)))) {
        if ([...files].some(file => matchesGlob(file, glob) && within(file))) continue

        const file = standIn(glob)
        const found = file === undefined || !within(file) ? undefined : locate(file, deepest)

        if (!found) {
          if (!unmatched.includes(pattern)) unmatched.push(pattern)
          continue
        }

        // A made-up file the old config ignores says nothing about it.
        if (!(await reads(found.file))) continue

        files.add(found.file)
        samples.push({
          file: found.file,
          dir: found.dir,
          kind: found.kind,
          ...(found.special ? { special: found.special } : {}),
          scope: [glob, ...exclusions]
        })
      }
    }
  }

  return { samples, unmatched }
}

const TS_TWIN = '@typescript-eslint/'

/** The name the policy uses: a catalog rule's own name, which its typescript-eslint twin stands for too. */
export const policyRule = (raw: string): string =>
  (getRule(raw) ?? (raw.startsWith(TS_TWIN) ? getRule(raw.slice(TS_TWIN.length)) : undefined))?.name ?? raw

/** Options worth comparing: more than the empty ones ESLint fills in. */
const hasOptions = (options: readonly unknown[]): boolean => !['[]', '[{}]'].includes(JSON.stringify(options))

const OFF: Value = { level: 'off', options: [] }

/** A value with its object keys in order, so options compare by what they say, not how ESLint ordered them. */
const sortedKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortedKeys)

  if (typeof value !== 'object' || value === null) return value

  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [key, sortedKeys(item)])
  )
}

const sameOptions = (one: readonly unknown[], other: readonly unknown[]): boolean =>
  sameJson(sortedKeys(one), sortedKeys(other)) || (!hasOptions(one) && !hasOptions(other))

const same = (one: Value, other: Value): boolean =>
  one.level === other.level && (one.level === 'off' || sameOptions(one.options, other.options))

/** Rank a value so the strictest of a rule's names speaks for it. */
const stricter = (one: Value, other: Value): boolean => rank(one.level) > rank(other.level)

interface Read {
  values: Values
  formatting: Set<string>
  importSorting: Set<string>
}

/** The rules a config sets for one file, by policy name, without formatting and import ordering. */
const readValues = (config: EslintConfig, core: CoreRules): Read => {
  const read: Read = { values: new Map(), formatting: new Set(), importSorting: new Set() }

  for (const [raw, entry] of Object.entries(config.rules ?? {})) {
    const value: Value = { level: toLevel(entry), options: Array.isArray(entry) ? (entry.slice(1) as unknown[]) : [] }

    if (isFormatting(raw, config, core)) {
      if (value.level !== 'off') read.formatting.add(raw)

      continue
    }

    if (IMPORT_SORTING.has(raw)) {
      if (value.level !== 'off') read.importSorting.add(raw)

      continue
    }

    const name = policyRule(raw)
    const seen = read.values.get(name)

    if (!seen || stricter(value, seen)) read.values.set(name, value)
  }

  return read
}

const valuesFor = async (
  engine: EslintApi,
  samples: readonly Sample[],
  core: CoreRules
): Promise<Array<Values | undefined>> =>
  Promise.all(
    samples.map(async sample => {
      const config = await engine.calculateConfigForFile(sample.file)

      return config?.rules ? readValues(config, core).values : undefined
    })
  )

const globsIn = (dir: string, kind: number): string[] =>
  (KINDS[kind]?.globs ?? []).map(glob => (dir === '' ? `**/${glob}` : `${dir}/**/${glob}`))

/** The globs a sample stands for: its folder and kind, inside its special folder when it has one, and no other. */
const sampleGlobs = (sample: Sample): string[] =>
  sample.special === undefined
    ? globsIn(sample.dir, sample.kind)
    : (KINDS[sample.kind]?.globs ?? []).map(glob =>
        sample.dir === '' ? `${sample.special}/**/${glob}` : `${sample.dir}/${sample.special}/**/${glob}`
      )

/**
 * The globs of one sample alone, for an exact fix. A file in a special folder is named from that
 * folder. Any other file of no project is named from its own top folder, or from the root when it
 * sits there, so the fix does not reach into any project.
 */
const exactGlobs = (sample: Sample): string[] => {
  if (sample.scope !== undefined && sample.scope.length > 0) {
    // A scope for every folder, such as `**/generated/**`, is named from the sample's own folder.
    const top = sample.file.includes('/') ? sample.file.slice(0, sample.file.indexOf('/')) : ''
    const base = sample.dir === '' ? top : sample.dir

    return sample.scope.map(pattern => {
      const negated = pattern.startsWith('!') ? '!' : ''
      const body = pattern.slice(negated.length).replace(/^\//, '')

      if (!body.startsWith('**/')) return pattern

      return base === '' ? `${negated}/${body.slice(3)}` : `${negated}${base}/${body}`
    })
  }

  if (sample.dir !== '' || sample.special !== undefined) return sampleGlobs(sample)

  const slash = sample.file.indexOf('/')
  const globs = KINDS[sample.kind]?.globs ?? []

  return slash === -1 ? globs.map(glob => `/${glob}`) : globs.map(glob => `${sample.file.slice(0, slash)}/**/${glob}`)
}

/** A fix for a scope comes after the fixes of its tier for whole folders, which it is narrower than. */
const scoped = (sample: Sample): number => (sample.scope !== undefined && sample.scope.length > 0 ? 0.5 : 0)

/** How broad an override is, so broad ones come first and narrower ones win where they overlap. */
interface Placed {
  files: string[]
  tier: number
  kind: number
  rules: Record<string, Level>
  options: Record<string, unknown[]>
}

/** A rule that takes pawl's level with `adoptStandard`. */
export interface Adopted {
  rule: string
  /** The strictest level the old config gave it on a sample that takes pawl's level. */
  old: Level
  /** Pawl's level on that sample. */
  standard: Level
  /** Whether the old config had it off on some sample, so it now reports findings there. */
  off: boolean
}

export interface EffectiveResult {
  rules: Record<string, Level>
  options: Record<string, unknown[]>
  overrides: OverrideInput[]
  /** The files compared, one for each folder and kind. */
  samples: string[]
  folders: number
  /** Rules the old config sets that match what pawl sets for every sampled file. */
  same: number
  /** Rules whose old levels or options the policy carries, at the root or in an override. */
  carried: number
  /** Rules pawl runs at a stricter level than the old config for some sampled file. */
  stricter: string[]
  /** Exact overrides added where the compact ones were not enough. */
  fixes: number
  /** Rules the old config ran on some sampled file that pawl does not run there, whatever the policy says. */
  cannotRun: string[]
  /** A sampled rule and file with a lower level or different options after the final comparison. */
  differences: Array<{ file: string; rule: string; wanted: Value; actual: Value }>
  /** Rules whose old options pawl's plugin for them refuses, so they keep pawl's options. */
  rejectedOptions: string[]
  /** Rules whose override changed nothing, because pawl turns them off or renames them after the policy. */
  ineffective: string[]
  /** With `adoptStandard`: rules that take pawl's level. */
  adopted: Adopted[]
  formatting: string[]
  importSorting: string[]
  /** For the report: root rules that differ from what pawl set before, with both levels. */
  changed: Array<{ rule: string; standard: Level; kept: Level }>
}

interface CompareOptions {
  /**
   * Take pawl's standard wherever pawl runs a rule the old config ran too, or one the old config
   * turned off. Only what pawl would not enforce, or enforces with other options, is kept.
   */
  adoptStandard?: boolean
  samples: readonly Sample[]
  /** The old config. */
  old: EslintApi
  /** Pawl's ESLint for the policy with these rule levels, options and overrides. */
  engineFor: (patch: Pick<PolicyInput, 'rules' | 'options' | 'overrides'>) => Promise<EslintApi>
  core: CoreRules
}

/** How many rounds of exact fixes to try before naming what is left. */
const FIX_ROUNDS = 4

export const compareEffective = async ({
  adoptStandard = false,
  samples: all,
  old,
  engineFor,
  core
}: CompareOptions): Promise<EffectiveResult> => {
  const formatting = new Set<string>()
  const importSorting = new Set<string>()
  const oldValues: Values[] = []
  const samples: Sample[] = []

  for (const sample of all) {
    const config = await old.calculateConfigForFile(sample.file)

    // A file the old config ignores, or sets nothing for, says nothing about it.
    if (!config?.rules) continue

    const read = readValues(config, core)

    for (const name of read.formatting) formatting.add(name)
    for (const name of read.importSorting) importSorting.add(name)

    samples.push(sample)
    oldValues.push(read.values)
  }

  /** Rules whose old options the plugin pawl loads does not accept, as when it is another version. */
  const rejected = new Set<string>()
  const rules: Record<string, Level> = {}
  const options: Record<string, unknown[]> = {}
  const placed = new Map<string, Placed>()
  const ordered = (): OverrideInput[] =>
    [...placed.values()]
      .sort((a, b) => a.tier - b.tier || a.kind - b.kind || a.files.join().localeCompare(b.files.join()))
      .map(entry => ({
        files: entry.files,
        rules: entry.rules,
        ...(Object.keys(entry.options).length > 0 ? { options: entry.options } : {})
      }))
  /** Pawl's values for every sample, leaving out options its plugin refuses, and naming them. */
  const pawlValues = async (): Promise<Array<Values | undefined>> => {
    for (;;) {
      try {
        return await valuesFor(await engineFor({ rules, options, overrides: ordered() }), samples, core)
      } catch (error) {
        const raw = /Key "rules": Key "([^"]+)"/.exec(error instanceof Error ? error.message : '')?.[1]
        const name = raw === undefined ? undefined : policyRule(raw)

        if (name === undefined || rejected.has(name)) throw error

        rejected.add(name)
        delete options[name]

        for (const entry of placed.values()) delete entry.options[name]
      }
    }
  }
  const before = await pawlValues()
  const adopted = new Map<string, Adopted>()
  /**
   * What a sample should end up with for a rule: the old config's value, or with `adoptStandard`
   * pawl's own where pawl runs the rule and the old config enforced nothing more.
   */
  const wantedValue = (index: number, name: string): Value | undefined => {
    const wanted = oldValues[index]?.get(name)
    const now = before[index]?.get(name)

    if (!adoptStandard || !wanted || !now || now.level === 'off') return wanted

    if (same(wanted, now) || (wanted.level !== 'off' && !sameOptions(wanted.options, now.options))) return wanted

    // Every sample counts, whatever the order: the strictest old level, with pawl's level there,
    // and apart from it whether some sample had the rule off.
    const seen = adopted.get(name)
    const off = (seen?.off ?? false) || wanted.level === 'off'

    if (!seen || rank(wanted.level) > rank(seen.old))
      adopted.set(name, { rule: name, old: wanted.level, standard: now.level, off })
    else seen.off = off

    return now
  }
  /**
   * What a sample should end up with for a rule: what `wantedValue` says, or pawl's own value where
   * the old config sets nothing for the rule on that file, which is off where pawl sets nothing
   * either. Nothing for a file pawl does not lint. A level the policy writes for other files must not reach this one, so it is compared too.
   */
  const targetValue = (index: number, name: string): Value | undefined => {
    if (oldValues[index]?.has(name)) return wantedValue(index, name)

    const pawl = before[index]

    return pawl && (pawl.get(name) ?? OFF)
  }
  const names = [...new Set(oldValues.flatMap(values => [...values.keys()]))].sort()
  let changed: EffectiveResult['changed'] = []
  let sameCount = 0
  let carried = 0

  const place = (files: string[], tier: number, kind: number, name: string, value: Value): void => {
    const key = `${tier}:${JSON.stringify(files)}`
    const entry = placed.get(key) ?? { files, tier, kind, rules: {}, options: {} }

    entry.rules[name] = value.level

    if (value.level !== 'off' && hasOptions(value.options) && !rejected.has(name)) entry.options[name] = value.options

    placed.set(key, entry)
  }

  /** Work out the root rules and overrides, leaving out samples where pawl never runs a rule. */
  const groupAll = (absent: ReadonlyMap<string, ReadonlySet<number>>): void => {
    for (const name of Object.keys(rules)) delete rules[name]
    for (const name of Object.keys(options)) delete options[name]
    placed.clear()
    changed = []
    sameCount = 0
    carried = 0

    for (const name of names) {
      const target = oldValues.map((_, index) => (absent.get(name)?.has(index) ? undefined : targetValue(index, name)))
      const base = before.map(values => values?.get(name) ?? OFF)
      const differs = (index: number): boolean => {
        const wanted = target[index]
        const now = base[index] ?? OFF

        return wanted !== undefined && !same(wanted, now) && !(rejected.has(name) && wanted.level === now.level)
      }
      const differing = samples.flatMap((_, index) => (differs(index) ? [index] : []))

      if (differing.length === 0) {
        if (samples.some((_, index) => oldValues[index]?.has(name) && target[index]?.level !== 'off')) sameCount += 1

        continue
      }

      carried += 1

      // The value most samples want can be the root level, and the rest exceptions to it, unless
      // that takes more exceptions than leaving pawl's level at the root.
      const defined = samples.flatMap((_, index) => (target[index] ? [index] : []))
      const counts = new Map<string, { value: Value; count: number }>()

      for (const index of defined) {
        const value = target[index] as Value
        const key = JSON.stringify(sortedKeys(value))
        const seen = counts.get(key)

        counts.set(key, { value, count: (seen?.count ?? 0) + 1 })
      }

      const common = [...counts.values()].sort((a, b) => b.count - a.count)[0]?.value as Value
      const withRoot = defined.filter(index => !same(target[index] as Value, common))
      const useRoot = withRoot.length < differing.length
      const exceptions = useRoot ? withRoot : differing
      if (useRoot) {
        rules[name] = common.level

        if (common.level !== 'off' && hasOptions(common.options) && !rejected.has(name)) options[name] = common.options

        const first = differing[0] ?? 0

        changed.push({ rule: name, standard: (base[first] ?? OFF).level, kept: common.level })
      }

      // What a file gets before any override of this rule: the root level, or pawl's own.
      const fallback = samples.map((_, index) => (useRoot ? common : (base[index] ?? OFF)))
      const wrong = (index: number): boolean => {
        const wanted = target[index]

        return wanted !== undefined && !same(wanted, fallback[index] ?? OFF)
      }
      /** The value most of these samples want, and how many of them would still need more. */
      const majority = (indexes: readonly number[]): { value: Value; left: number } | undefined => {
        const tally = new Map<string, { value: Value; count: number }>()

        for (const index of indexes) {
          const value = target[index] as Value
          const key = JSON.stringify(sortedKeys(value))

          tally.set(key, { value, count: (tally.get(key)?.count ?? 0) + 1 })
        }

        const best = [...tally.values()].sort((a, b) => b.count - a.count)[0]

        return best && { value: best.value, left: indexes.length - best.count }
      }

      // A kind of file most folders treat alike, such as tests, gets one override, and the folders
      // that differ get their own after it.
      for (const kind of [...new Set(exceptions.map(index => samples[index]?.kind ?? 0))]) {
        const ofKind = defined.filter(index => samples[index]?.kind === kind)
        const pick = majority(ofKind)

        if (!pick || new Set(ofKind.map(index => samples[index]?.dir)).size < 2) continue

        if (pick.left >= ofKind.filter(wrong).length) continue

        place(globsIn('', kind), 1, kind, name, pick.value)

        for (const index of ofKind) fallback[index] = pick.value
      }

      // A folder most of whose files want one value gets one override, and its files that differ
      // get their own after it. A folder speaks for itself only through a file outside its scripts.
      for (const dir of [...new Set(defined.filter(wrong).map(index => samples[index]?.dir ?? ''))]) {
        const inDir = defined.filter(index => samples[index]?.dir === dir)
        const pick = majority(inDir)

        if (
          dir === '' ||
          !pick ||
          !inDir.some(index => samples[index]?.special === undefined) ||
          pick.left >= inDir.filter(wrong).length
        )
          continue

        place([`${dir}/**`], 2, 0, name, pick.value)

        for (const index of inDir) fallback[index] = pick.value
      }

      for (const index of defined.filter(wrong)) {
        const sample = samples[index]

        if (sample) place(exactGlobs(sample), 3 + scoped(sample), sample.kind, name, target[index] as Value)
      }
    }
  }

  groupAll(new Map())

  // Pawl runs some rules only on some files, such as type-aware rules on TypeScript and not inside
  // .astro files. Where it never runs one even when the policy sets it, setting it changes nothing.
  const absent = new Map<string, Set<number>>()
  const probe = await pawlValues()

  for (const [index] of samples.entries()) {
    for (const name of oldValues[index]?.keys() ?? []) {
      if (probe[index]?.get(name) === undefined) absent.set(name, (absent.get(name) ?? new Set()).add(index))
    }
  }

  groupAll(absent)

  // Check the result for every sample, and fix exactly what came out looser than before.
  const stricterRules = new Set<string>()
  const cannotRun = new Set<string>()
  const differences: EffectiveResult['differences'] = []
  let fixes = 0
  const tried = new Set<string>()

  const ineffective = new Set<string>()
  /** The fixes of the last round, to take back the ones that changed nothing. */
  let lastFixes: Array<{ key: string; name: string; indexes: number[] }> = []
  type Wrong = { index: number; name: string; value: Value; actual: Value }
  const evaluate = async (): Promise<Wrong[]> => {
    const after = await pawlValues()
    const wrong: Wrong[] = []

    cannotRun.clear()

    for (const [index] of samples.entries()) {
      for (const name of names) {
        const value = targetValue(index, name)
        const now = after[index]?.get(name)

        if (!value) continue

        if (now === undefined) {
          if (value.level !== 'off' && oldValues[index]?.has(name)) cannotRun.add(name)

          continue
        }

        if (same(now, value) || (rejected.has(name) && now.level === value.level)) continue

        wrong.push({ index, name, value, actual: now })
      }
    }

    return wrong
  }
  const classify = (wrong: readonly Wrong[]): void => {
    stricterRules.clear()
    differences.length = 0

    for (const { index, name, value, actual } of wrong) {
      if (rank(actual.level) > rank(value.level)) stricterRules.add(name)
      if (rank(actual.level) <= rank(value.level) || !sameOptions(value.options, actual.options))
        differences.push({ file: samples[index]?.file ?? '', rule: name, wanted: value, actual })
    }
  }
  let classified = false

  for (let round = 0; round <= FIX_ROUNDS; round++) {
    const wrong = await evaluate()
    const stillWrong = new Set(wrong.map(({ index, name }) => `${name}\0${index}`))
    let pruned = 0

    // A fix whose files are all still wrong changed nothing: pawl turns the rule off, or runs it
    // under another name, after the policy. Take it back so the policy does not carry it.
    for (const { key, name, indexes } of lastFixes) {
      if (!indexes.every(index => stillWrong.has(`${name}\0${index}`))) continue

      const entry = placed.get(key)

      if (!entry) continue

      delete entry.rules[name]
      delete entry.options[name]

      if (Object.keys(entry.rules).length === 0) placed.delete(key)

      ineffective.add(name)
      fixes -= 1
      pruned += 1
    }

    lastFixes = []

    if (pruned > 0) continue

    if (round === FIX_ROUNDS) {
      classify(wrong)
      classified = true
      break
    }

    let fixed = 0
    // Something pawl's packs set after the policy's root level, or a broader override, can leave a
    // kind of file differing from what it was. Where most samples of that kind want one value, one
    // override for the kind fixes them, and the next round fixes the samples that want another.
    const groups = new Map<string, Array<{ index: number; value: Value }>>()

    for (const { index, name, value } of wrong) {
      const key = `${name}\0${samples[index]?.kind ?? 0}`

      groups.set(key, [...(groups.get(key) ?? []), { index, value }])
    }

    for (const [key, items] of groups) {
      const name = key.slice(0, key.indexOf('\0'))
      const kind = samples[items[0]?.index ?? 0]?.kind ?? 0
      const ofKind = samples.flatMap((sample, other) =>
        sample.kind === kind && targetValue(other, name) && !absent.get(name)?.has(other) ? [other] : []
      )
      const tally = new Map<string, { value: Value; count: number }>()

      for (const other of ofKind) {
        const value = targetValue(other, name) as Value
        const id = JSON.stringify(sortedKeys(value))

        tally.set(id, { value, count: (tally.get(id)?.count ?? 0) + 1 })
      }

      const best = [...tally.values()].sort((one, two) => two.count - one.count)[0]
      const left = best ? ofKind.length - best.count : Number.POSITIVE_INFINITY

      /** Place a fix once: one that changed nothing the first time will not the second. */
      const fix = (files: string[], tier: number, value: Value, indexes: number[]): boolean => {
        const id = `${JSON.stringify(files)}\0${name}\0${JSON.stringify(sortedKeys(value))}`

        if (tried.has(id)) return false

        tried.add(id)
        place(files, tier, kind, name, value)
        lastFixes.push({ key: `${tier}:${JSON.stringify(files)}`, name, indexes })
        fixed += 1

        return true
      }

      // The tier keeps each fix after every compact override, in the order it was found.
      if (best && new Set(ofKind.map(other => samples[other]?.dir)).size > 1 && left < items.length) {
        const added = fix(
          globsIn('', kind),
          4 + round * 2,
          best.value,
          items.filter(item => same(item.value, best.value)).map(item => item.index)
        )

        if (added) continue
      }

      for (const { index, value } of items) {
        const sample = samples[index]

        if (sample) fix(exactGlobs(sample), 5 + round * 2 + scoped(sample), value, [index])
      }
    }

    fixes += fixed

    if (fixed === 0) {
      classify(wrong)
      classified = true
      break
    }
  }

  if (!classified) classify(await evaluate())

  // A rule a fix was taken back for, but that came out right in the end, needs no mention.
  for (const name of [...ineffective]) {
    if (!differences.some(item => item.rule === name)) ineffective.delete(name)
  }

  return {
    rules,
    options,
    overrides: ordered(),
    samples: samples.map(sample => sample.file),
    folders: new Set(samples.map(sample => sample.dir)).size,
    same: sameCount,
    carried,
    stricter: [...stricterRules].sort(),
    fixes,
    cannotRun: [...cannotRun].sort(),
    differences,
    rejectedOptions: [...rejected].sort(),
    ineffective: [...ineffective].sort(),
    adopted: [...adopted.values()].sort((a, b) => a.rule.localeCompare(b.rule)),
    formatting: [...formatting].sort(),
    importSorting: [...importSorting].sort(),
    changed: changed.sort((a, b) => a.rule.localeCompare(b.rule))
  }
}
