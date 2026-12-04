// The release steps that CI and the release workflow run. A release is prepared on a
// `release/v<version>` branch, merged into `main` through a pull request and published from there.
//
//   node scripts/release.ts check [branch] the release branch is ready to merge
//   node scripts/release.ts guard [base]   a branch that is not a release leaves the versions alone
//   node scripts/release.ts contract [base] [--release <branch>]
//                                          the release keeps what the last release promised
//   node scripts/release.ts plan           what the release workflow has to do, as step outputs
//   node scripts/release.ts publish        publish every package version npm does not have yet
//   node scripts/release.ts verify         the published packages install and run
//   node scripts/release.ts notes <file>   write the release notes from the changelogs
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

export interface ReleasePackage {
  name: string
  version: string
  dir: string
  changelog: string
}

/** What npm knows about one version of a package. */
export type NpmState = 'published' | 'unpublished' | 'unknown-package'

export interface SourceInput {
  branch: string
  packages: ReleasePackage[]
  pendingChangesets: string[]
  npmState: (pkg: ReleasePackage) => NpmState
  tagExists: (tag: string) => boolean
}

const root = fileURLToPath(new URL('..', import.meta.url))
const semver = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/
const branchPrefix = 'release/v'

/** The version a release branch names, or undefined when the name is not `release/v<semver>`. */
export const releaseBranchVersion = (branch: string): string | undefined => {
  if (!branch.startsWith(branchPrefix)) return undefined
  const version = branch.slice(branchPrefix.length)
  return semver.test(version) ? version : undefined
}

/** The body of one version's section in a changelog written by Changesets, or undefined without one. */
export const changelogSection = (changelog: string, version: string): string | undefined => {
  const lines = changelog.split('\n')
  const start = lines.findIndex(line => line.trim() === `## ${version}`)
  if (start === -1) return undefined
  const rest = lines.slice(start + 1)
  const end = rest.findIndex(line => line.startsWith('## '))
  return (end === -1 ? rest : rest.slice(0, end)).join('\n').trim()
}

/** What `npm view <name> versions --json` said: every version of the package, or E404 for none. */
export const npmStateFrom = (status: number | null, stdout: string, stderr: string, version: string): NpmState => {
  if (status === 0) {
    const versions: unknown = JSON.parse(stdout)
    if (!Array.isArray(versions)) throw new Error(`npm did not list the versions: ${stdout.trim()}`)
    return versions.includes(version) ? 'published' : 'unpublished'
  }
  if (/\bE404\b/.test(`${stderr}\n${stdout}`)) return 'unknown-package'
  throw new Error(`npm did not answer for version ${version}:\n${stderr.trim()}`)
}

/** Every reason the tree is not a prepared release of one version. Empty when it is. */
export const contentProblems = (packages: ReleasePackage[], version: string, pendingChangesets: string[]): string[] => {
  const problems: string[] = []
  if (packages.length === 0) problems.push('No publishable package was found under packages/.')
  for (const pkg of packages) {
    if (pkg.version !== version) {
      problems.push(`${pkg.name} is at ${pkg.version}, but the release is ${version}. Run \`pnpm version-packages\`.`)
    } else if (changelogSection(pkg.changelog, version) === undefined) {
      problems.push(`${pkg.dir}/CHANGELOG.md has no entry for ${version}. Run \`pnpm version-packages\`.`)
    }
  }
  if (pendingChangesets.length > 0) {
    problems.push(
      `Changesets are still pending: ${pendingChangesets.join(', ')}. Run \`pnpm version-packages\` and commit the result.`
    )
  }
  return problems
}

/** Every reason the release branch is not ready to merge. Empty when it is. */
export const sourceProblems = (input: SourceInput): string[] => {
  const version = releaseBranchVersion(input.branch)
  if (!version) {
    return [
      `The branch "${input.branch}" is not a release branch. Name it release/v<version>, for example release/v1.2.0.`
    ]
  }
  const problems = contentProblems(input.packages, version, input.pendingChangesets)
  for (const pkg of input.packages) {
    if (pkg.version === version && input.npmState(pkg) === 'published') {
      problems.push(
        `${pkg.name}@${version} is already on npm. A published version cannot be released again; bump the version.`
      )
    }
  }
  if (input.tagExists(`v${version}`))
    problems.push(`The tag v${version} already exists. Release a new version instead.`)
  return problems
}

/** The packages whose version differs from the base branch. Only a release branch may change one. */
export const versionChanges = (
  packages: ReleasePackage[],
  baseVersion: (pkg: ReleasePackage) => string | undefined
): string[] =>
  packages.flatMap(pkg => {
    const base = baseVersion(pkg)
    return base === undefined || base === pkg.version
      ? []
      : [
          `${pkg.name} goes from ${base} to ${pkg.version}. Versions change only on a release/v<version> branch; add a changeset instead.`
        ]
  })

/** The packages npm has never seen. Trusted publishing cannot create a package, so these stop a release. */
export const firstPublishProblem = (unknown: string[]): string | undefined =>
  unknown.length === 0
    ? undefined
    : `${unknown.join(' and ')} ${unknown.length === 1 ? 'is' : 'are'} not on npm yet. npm trusted publishing needs the package to exist: ` +
      'publish a 0.0.0 placeholder by hand, add release.yml as its trusted publisher, then re-run the failed jobs of this run. See CONTRIBUTING.md.'

/** The release notes: each package's changelog entry for its version. */
export const releaseNotes = (packages: ReleasePackage[]): string =>
  packages
    .map(
      pkg =>
        `## ${pkg.name}@${pkg.version}\n\n${changelogSection(pkg.changelog, pkg.version) || 'No changes recorded.'}`
    )
    .join('\n\n')

// The contract: what a release that is not a major one from 1.0 on keeps, as
// apps/docs/src/content/docs/reference/versioning.md promises it. Each part is read from one version
// of the repository, then compared with the same part of another.

export type Level = 'off' | 'warn' | 'error'

const LEVELS: readonly Level[] = ['off', 'warn', 'error']

const isLevel = (value: unknown): value is Level => LEVELS.some(level => level === value)

const rank = (level: Level): number => LEVELS.indexOf(level)

/** Where a rule a policy can name comes from: the catalog, one of pawl's own scans, or a guard. */
export type RuleKind = 'catalog' | 'own' | 'guard'

/** One rule a policy can name, with its level in the default standard and under `strict: true`. */
export interface RuleState {
  kind: RuleKind
  /** The other names a policy may give it. */
  aliases: readonly string[]
  level: Level
  strict: Level
}

/** When a pack is on, and what it turns on. */
export interface PackState {
  /** The npm package of its plugin, and the versions of it the pack takes. */
  plugin: string
  range: string
  /** On by itself whenever ESLint is the linter (`linter`), or in a TypeScript project (`linter-ts`). */
  auto: string | undefined
  /** Dependencies that switch it on where its plugin is installed. */
  when: readonly string[]
  /** The plugin's preset it starts from, and those it lays over it, as paths such as `configs.recommended`. */
  preset: string
  morePresets: readonly string[]
  /** The levels it sets on top of its presets. */
  rules: Readonly<Record<string, Level>>
}

/** The standard as a policy sees it: the rules it can name, by their own names, and the packs. */
export interface Standard {
  rules: ReadonlyMap<string, RuleState>
  /** Every name a policy can give under `packs`, the opt-in guards included. */
  packs: readonly string[]
  /** Each pack, by its name. */
  packStates: ReadonlyMap<string, PackState>
}

/** What `@santi020k/pawl-policy` gives a repo that extends it. */
export interface PolicyPackage {
  /** The level of every rule, outside the overrides. */
  levels: ReadonlyMap<string, Level>
  overrides: readonly { files: readonly string[]; rules: Readonly<Record<string, Level>> }[]
  locked: readonly string[]
}

export interface Flag {
  /** The kind of value it takes, as node:util's parseArgs names it. */
  type: string
  /** Its one-letter form. */
  short: string | undefined
}

export interface Cli {
  commands: readonly string[]
  /** Each flag, by its long name. */
  flags: ReadonlyMap<string, Flag>
  /** The values `--format` takes. */
  formats: readonly string[]
}

/** What one version of the repository promises. Undefined parts are not there to compare. */
export interface Contract {
  /** The version of @santi020k/pawl. */
  version: string
  standard: Standard
  policyPackage: PolicyPackage | undefined
  /** packages/pawl/api.md. */
  api: string | undefined
  /** packages/pawl/pawl.config.schema.json. */
  config: unknown
  /** packages/pawl/pawl.baseline.schema.json. */
  baseline: unknown
  reportVersion: number | undefined
  /** The `engines.node` range of each package, by its name. */
  node: ReadonlyMap<string, string>
  /** The `peerDependencies` of each package, by its name: each peer's range, by the peer's name. */
  peers: ReadonlyMap<string, ReadonlyMap<string, string>>
  /** The subpaths each package exports, such as `./biome/react`, by its name. */
  exports: ReadonlyMap<string, readonly string[]>
  cli: Cli | undefined
}

/** What a comparison found. Problems break the contract; notes are for the person releasing. */
export interface Changes {
  problems: string[]
  notes: string[]
}

const versionParts = (version: string): [number, number, number, string] | undefined => {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(version)
  return match ? [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ?? ''] : undefined
}

/** Negative when `a` comes before `b`, zero when they are the same version. A `v` in front is allowed. */
export const compareVersions = (a: string, b: string): number => {
  const left = versionParts(a)
  const right = versionParts(b)
  if (!left || !right) throw new Error(`"${left ? b : a}" is not a version.`)
  for (const index of [0, 1, 2] as const) {
    if (left[index] !== right[index]) return left[index] - right[index]
  }
  // A version comes after its own prereleases.
  if (left[3] === '' || right[3] === '') return Number(left[3] === '') - Number(right[3] === '')
  return left[3].localeCompare(right[3], 'en', { numeric: true })
}

/** The version a change is for: the version of the release branch it goes into, else the one in package.json. */
export const releaseVersion = (packageVersion: string, branch: string | undefined): string =>
  (branch === undefined ? undefined : releaseBranchVersion(branch)) ?? packageVersion

/** A release a change can be compared with: its tag, or its release branch while it has no tag. */
export interface Release {
  ref: string
  version: string
  /** True for a release branch, which still moves until the release is tagged. */
  branch: boolean
}

const FINAL_VERSION = /^\d+\.\d+\.\d+$/

/**
 * The release a change is compared with: the newest one before `version`, or the one at `version`
 * too when `orAt`. Releases are the `v<version>` tags and the `release/v<version>` branches, local
 * or on origin, of versions that have no tag yet; a tag wins over a branch, and a local branch over
 * its copy on origin. Prereleases do not count.
 */
export const contractBase = (
  tags: readonly string[],
  branches: readonly string[],
  version: string,
  orAt = false
): Release | undefined => {
  const releases = new Map<string, Release>()
  for (const tag of tags) {
    const found = tag.slice(1)
    if (tag.startsWith('v') && FINAL_VERSION.test(found))
      releases.set(found, { ref: tag, version: found, branch: false })
  }
  const localFirst = [...branches].sort((a, b) => Number(a.startsWith('origin/')) - Number(b.startsWith('origin/')))
  for (const branch of localFirst) {
    const found = releaseBranchVersion(branch.replace(/^origin\//, ''))
    if (found !== undefined && FINAL_VERSION.test(found) && !releases.has(found))
      releases.set(found, { ref: branch, version: found, branch: true })
  }
  return [...releases.values()]
    .filter(release => {
      const order = compareVersions(release.version, version)
      return orAt ? order <= 0 : order < 0
    })
    .sort((a, b) => compareVersions(a.version, b.version))
    .at(-1)
}

/** A release may break the contract only when it is a new major version, from 1.0 on. */
export const breakingAllowed = (baseVersion: string, version: string): boolean => {
  const base = versionParts(baseVersion)?.[0]
  const next = versionParts(version)?.[0]
  return base !== undefined && next !== undefined && base >= 1 && next > base
}

/** Each name a policy can use, a rule's own and its aliases, with the rule it names. */
const ruleNames = (standard: Standard): Map<string, { name: string; state: RuleState }> => {
  const names = new Map<string, { name: string; state: RuleState }>()
  for (const [name, state] of standard.rules) {
    for (const each of [name, ...state.aliases]) names.set(each, { name, state })
  }
  return names
}

/**
 * The standard keeps its names and gets no stricter: no rule turns on or rises in level, in the
 * default standard or under `strict: true`, and a new rule starts off in both. A new guard is a
 * note: a minor release may add what a library retired.
 */
export const standardChanges = (base: Standard, head: Standard): Changes => {
  const problems: string[] = []
  const notes: string[] = []
  const before = ruleNames(base)
  const after = ruleNames(head)
  for (const name of before.keys()) {
    if (!after.has(name)) {
      problems.push(
        `The rule name "${name}" is gone, so a policy that names it breaks. A rule that is renamed keeps its old name as an alias.`
      )
    }
  }
  for (const [name, state] of head.rules) {
    const was = [name, ...state.aliases].map(each => before.get(each)).find(found => found !== undefined)
    const levels = [
      ['in the standard', was?.state.level, state.level],
      ['under strict: true', was?.state.strict, state.strict]
    ] as const
    if (was === undefined && state.kind === 'guard') {
      if (state.level !== 'off' || state.strict !== 'off') {
        notes.push(
          `"${name}" is a new guard, at ${state.level} where a project uses its library. Check that it refuses only what its library retired, and name it in the release notes.`
        )
      }
      continue
    }
    const label = was === undefined || was.name === name ? `"${name}"` : `"${name}" (was "${was.name}")`
    for (const [where, from, to] of levels) {
      if (from === undefined && to !== 'off')
        problems.push(`${label} is new and at ${to} ${where}. A new rule starts off until a major release.`)
      else if (from !== undefined && rank(to) > rank(from))
        problems.push(`${label} goes from ${from} to ${to} ${where}. A stricter level waits for a major release.`)
    }
  }
  for (const pack of base.packs) {
    if (!head.packs.includes(pack))
      problems.push(`The pack "${pack}" is gone, so a policy that names it under "packs" breaks.`)
  }
  return { problems, notes }
}

/** The rules of a policy's overrides, by the files they are for, the later override winning. */
const overridesByFiles = (policy: PolicyPackage): Map<string, Readonly<Record<string, Level>>> => {
  const merged = new Map<string, Readonly<Record<string, Level>>>()
  for (const override of policy.overrides) {
    const files = override.files.join(', ')
    merged.set(files, { ...merged.get(files), ...override.rules })
  }
  return merged
}

/** `@santi020k/pawl-policy` turns no rule on, raises no level and locks no rule. */
export const policyPackageChanges = (base: PolicyPackage, head: PolicyPackage): string[] => {
  const problems: string[] = []
  const was = (name: string): Level => base.levels.get(name) ?? 'off'
  for (const [name, level] of head.levels) {
    if (rank(level) > rank(was(name)))
      problems.push(`@santi020k/pawl-policy takes "${name}" from ${was(name)} to ${level}.`)
  }
  const before = overridesByFiles(base)
  const after = overridesByFiles(head)
  for (const [files, rules] of after) {
    for (const [name, level] of Object.entries(rules)) {
      const from = before.get(files)?.[name] ?? was(name)
      if (rank(level) > rank(from))
        problems.push(`@santi020k/pawl-policy takes "${name}" from ${from} to ${level} for ${files}.`)
    }
  }
  for (const [files, rules] of before) {
    for (const [name, from] of Object.entries(rules)) {
      const level = head.levels.get(name) ?? 'off'
      if (after.get(files)?.[name] === undefined && rank(level) > rank(from))
        problems.push(
          `@santi020k/pawl-policy no longer sets "${name}" to ${from} for ${files}, so those files get ${level}.`
        )
    }
  }
  for (const name of head.locked) {
    if (!base.locked.includes(name))
      problems.push(`@santi020k/pawl-policy locks "${name}", so a repo that extends it can no longer loosen it.`)
  }
  return problems
}

interface ApiEntry {
  typeOnly: boolean
  declaration: string
}

/** The entries of one `## ` section of api.md, by name. */
const apiSection = (markdown: string, title: string): Map<string, ApiEntry> => {
  const section = markdown.split(/^## /m).find(part => part.startsWith(`${title}\n`)) ?? ''
  const entries = new Map<string, ApiEntry>()
  for (const part of section.split(/^### /m).slice(1)) {
    const [heading = '', ...body] = part.split('\n')
    const match = /^`([^`]+)`( \(type\))?$/.exec(heading)
    const text = body.join('\n')
    if (match?.[1])
      entries.set(match[1], {
        typeOnly: match[2] !== undefined,
        declaration: /```ts\n([\s\S]*?)\n```/.exec(text)?.[1] ?? text.trim()
      })
  }
  return entries
}

/**
 * Every export of `@santi020k/pawl` that api.md lists is still exported, and as a value when it
 * was one. A declaration that changed is a note: whether it still accepts what it did needs a person.
 */
export const apiChanges = (base: string, head: string): Changes => {
  const problems: string[] = []
  const notes: string[] = []
  const after = apiSection(head, 'Exports')
  for (const [name, entry] of apiSection(base, 'Exports')) {
    const now = after.get(name)
    if (now === undefined) problems.push(`The export "${name}" of @santi020k/pawl is gone.`)
    else if (now.typeOnly && !entry.typeOnly)
      problems.push(`"${name}" is now exported as a type only, so code that uses its value breaks.`)
    else if (now.declaration !== entry.declaration)
      notes.push(`The declaration of "${name}" changed. Check that it still takes what it took and gives what it gave.`)
  }
  const types = apiSection(head, 'Types the exports refer to')
  for (const [name, entry] of apiSection(base, 'Types the exports refer to')) {
    const now = types.get(name)
    if (now !== undefined && now.declaration !== entry.declaration)
      notes.push(`"${name}", a type the exports refer to, changed. Check that it still takes what it took.`)
  }
  return { problems, notes }
}

interface SchemaShape {
  /** Every key, as a path such as `style.indent`: `[]` is an item of a list, `*` any key of a map. */
  keys: Set<string>
  /** The paths of the objects that have keys of their own. */
  objects: Set<string>
  /** The values each path allows, as JSON. */
  enums: Map<string, Set<string>>
  /** The keys each object requires. */
  required: Map<string, Set<string>>
  /** The paths of the objects that take no key they do not name: `additionalProperties: false`. */
  closed: Set<string>
  /** The JSON types each path takes, or `any` where some branch does not say. */
  types: Map<string, Set<string> | 'any'>
}

const keyPath = (path: string, key: string): string => (path === '' ? key : `${path}.${key}`)

const addTo = (map: Map<string, Set<string>>, path: string, values: readonly string[]): void => {
  map.set(path, new Set([...(map.get(path) ?? []), ...values]))
}

/** Record the types a node allows. A node that names none and leaves it to no choice takes any. */
const addTypes = (node: Readonly<Record<string, unknown>>, path: string, shape: SchemaShape): void => {
  const named = typeof node.type === 'string' ? [node.type] : strings(node.type)
  const known = shape.types.get(path)
  if (named.length > 0) {
    if (known !== 'any') shape.types.set(path, new Set([...(known ?? []), ...named]))
  } else if (![node.anyOf, node.oneOf, node.allOf].some(Array.isArray)) shape.types.set(path, 'any')
}

const walkSchema = (node: unknown, path: string, shape: SchemaShape): void => {
  if (!isRecord(node)) return
  addTypes(node, path, shape)
  if (node.additionalProperties === false) shape.closed.add(path)
  if (isRecord(node.properties)) {
    shape.objects.add(path)
    for (const [key, child] of Object.entries(node.properties)) {
      shape.keys.add(keyPath(path, key))
      walkSchema(child, keyPath(path, key), shape)
    }
  }
  if (Array.isArray(node.enum))
    addTo(
      shape.enums,
      path,
      node.enum.map(value => JSON.stringify(value))
    )
  addTo(shape.required, path, strings(node.required))
  walkSchema(node.items, `${path}[]`, shape)
  walkSchema(node.additionalProperties, keyPath(path, '*'), shape)
  // The branches of a choice describe the same place. A `$ref` is not followed: it points back at the root.
  for (const branch of [node.anyOf, node.oneOf, node.allOf]) {
    for (const each of Array.isArray(branch) ? branch : []) walkSchema(each, path, shape)
  }
}

const schemaShape = (schema: unknown): SchemaShape => {
  const shape: SchemaShape = {
    keys: new Set(),
    objects: new Set(),
    enums: new Map(),
    required: new Map(),
    closed: new Set(),
    types: new Map()
  }
  walkSchema(schema, '', shape)
  return shape
}

/** The types `before` took that `after` does not, a whole number counting as a number. */
const lostTypes = (before: Set<string> | 'any' | undefined, after: Set<string> | 'any' | undefined): string[] =>
  // Where either side takes any type, the enum and key checks are what can tell.
  before === undefined || before === 'any' || after === undefined || after === 'any'
    ? []
    : [...before].filter(type => !after.has(type) && !(type === 'integer' && after.has('number')))

/**
 * A JSON schema of a file pawl reads loses no key, no allowed value and no type, requires no key it
 * did not, and closes no object to keys it does not name.
 */
export const schemaChanges = (file: string, base: unknown, head: unknown): string[] => {
  const before = schemaShape(base)
  const after = schemaShape(head)
  const problems: string[] = []
  for (const key of before.keys) {
    if (!after.keys.has(key)) problems.push(`${file}: the key "${key}" is gone.`)
  }
  for (const [path, values] of before.enums) {
    const kept = after.enums.get(path)
    // A place that no longer lists its values takes any value.
    const lost = kept === undefined ? [] : [...values].filter(value => !kept.has(value))
    if (lost.length > 0) problems.push(`${file}: "${path || '(the file)'}" no longer takes ${lost.join(', ')}.`)
  }
  for (const [path, keys] of after.required) {
    const was = before.required.get(path)
    for (const key of before.objects.has(path) ? keys : []) {
      if (!was?.has(key)) problems.push(`${file}: "${keyPath(path, key)}" is now required.`)
    }
  }
  for (const path of after.closed) {
    const existed = path === '' || before.objects.has(path) || before.keys.has(path)
    if (existed && !before.closed.has(path))
      problems.push(`${file}: "${path || '(the file)'}" no longer takes keys it does not name.`)
  }
  for (const [path, types] of before.types) {
    const lost = lostTypes(types, after.types.get(path))
    if (lost.length > 0)
      problems.push(`${file}: "${path || '(the file)'}" no longer takes a value of type ${lost.join(', ')}.`)
  }
  return problems
}

/** The JSON report keeps its version, which readers check before they read it. */
export const reportVersionChanges = (base: number | undefined, head: number | undefined): string[] => {
  if (base === undefined || base === head) return []
  if (head === undefined)
    return ['CHECK_REPORT_VERSION is gone from packages/pawl/src/check/report-contract.ts. Update scripts/release.ts.']
  return [
    `The JSON report goes from reportVersion ${base} to ${head}. Add fields to version ${base} instead: a reader that checks the version stops at a new one.`
  ]
}

/** The oldest version a range allows, such as 20.19.0 for `^20.19.0 || >=22.12.0`, or undefined when it cannot tell. */
export const rangeFloor = (range: string): string | undefined => {
  const floors = range.split('||').map(part => {
    const alternative = part.trim()
    if (alternative === '' || alternative === '*') return '0.0.0'
    const match = /^(?:>=|\^|~)?\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\s|$)/.exec(alternative)
    return match ? `${match[1]}.${match[2] ?? 0}.${match[3] ?? 0}` : undefined
  })
  const known = floors.filter((floor): floor is string => floor !== undefined)
  return known.length === floors.length ? known.sort(compareVersions)[0] : undefined
}

/** How to say that the range of one thing rose, or changed in a way this check cannot read. */
interface FloorWords {
  rose: (name: string, from: string, to: string) => string
  unreadable: (name: string, before: string, range: string) => string
}

/** Each range of `head` whose oldest version is above that of the same range in `base`. */
const raisedFloors = (
  base: ReadonlyMap<string, string>,
  head: ReadonlyMap<string, string>,
  words: FloorWords
): string[] =>
  [...head].flatMap(([name, range]) => {
    const before = base.get(name)
    if (before === undefined || before === range) return []
    const from = rangeFloor(before)
    const to = rangeFloor(range)
    // A range this cannot read must not hide a raised floor.
    if (from === undefined || to === undefined) return [words.unreadable(name, before, range)]
    return compareVersions(to, from) > 0 ? [words.rose(name, from, to)] : []
  })

/** No package raises the oldest Node.js version it runs on. */
export const nodeChanges = (base: ReadonlyMap<string, string>, head: ReadonlyMap<string, string>): string[] =>
  raisedFloors(base, head, {
    rose: (name, from, to) =>
      `${name} raises its Node.js floor from ${from} to ${to}. Dropping a Node.js version waits for a major release.`,
    unreadable: (name, before, range) =>
      `${name} changes engines.node from "${before}" to "${range}", which this check cannot compare. Write it as >=<version>.`
  })

/** Biome and Oxlint are pinned exactly, because pawl reads their reports, and a minor release may move a pin. */
const PINNED = new Set(['@biomejs/biome', 'oxlint', 'oxlint-tsgolint'])

/**
 * No package raises the oldest version of a peer it works with: ESLint, typescript-eslint, Prettier
 * or a pack's plugin. The pinned engines aside.
 */
export const peerChanges = (
  base: ReadonlyMap<string, ReadonlyMap<string, string>>,
  head: ReadonlyMap<string, ReadonlyMap<string, string>>
): string[] =>
  [...head].flatMap(([name, peers]) =>
    raisedFloors(new Map([...(base.get(name) ?? [])].filter(([peer]) => !PINNED.has(peer))), peers, {
      rose: (peer, from, to) =>
        `${name} raises the oldest ${peer} it works with from ${from} to ${to}. A floor rises only in a major release, or as the fix of a floor that never worked.`,
      unreadable: (peer, before, range) =>
        `${name} changes its range for ${peer} from "${before}" to "${range}", which this check cannot compare. Write it as >=<version>.`
    })
  )

/** How far a pack's `auto` reaches: nowhere, TypeScript projects that lint with ESLint, or every one. */
const autoReach = (auto: string | undefined): number => ['linter-ts', 'linter'].indexOf(auto ?? '') + 1

/**
 * A pack turns on nowhere it did not, and turns on no rule or preset it did not, and takes the same
 * oldest plugin version. A new pack is fine unless it turns on by itself.
 */
export const packChanges = (base: ReadonlyMap<string, PackState>, head: ReadonlyMap<string, PackState>): Changes => {
  const problems: string[] = []
  const notes: string[] = []
  for (const [name, pack] of head) {
    const was = base.get(name)
    if (was === undefined) {
      if (pack.auto !== undefined)
        problems.push(
          `The ${name} pack is new and turns on by itself (auto: ${pack.auto}). A new pack starts named-only.`
        )
      else if (pack.when.length > 0)
        notes.push(
          `The ${name} pack is new. It turns on where a project depends on ${pack.when.join(', ')} and has ${pack.plugin} installed: name it in the release notes.`
        )
      continue
    }
    if (autoReach(pack.auto) > autoReach(was.auto))
      problems.push(`The ${name} pack now turns on by itself (auto: ${pack.auto}).`)
    const triggers = pack.when.filter(dependency => !was.when.includes(dependency))
    if (triggers.length > 0)
      problems.push(
        `The ${name} pack now turns on where a project depends on ${triggers.join(', ')} and has ${pack.plugin} installed.`
      )
    if (pack.preset !== was.preset)
      notes.push(
        `The ${name} pack starts from ${pack.preset || 'no preset'} of ${pack.plugin}, not ${was.preset || 'no preset'}. Check that it turns no rule on or up.`
      )
    for (const preset of pack.morePresets.filter(each => !was.morePresets.includes(each)))
      problems.push(`The ${name} pack lays ${preset} of ${pack.plugin} over its preset.`)
    for (const [rule, level] of Object.entries(pack.rules)) {
      const from = was.rules[rule]
      if (from !== undefined && rank(level) > rank(from))
        problems.push(`The ${name} pack takes "${rule}" from ${from} to ${level}.`)
      else if (from === undefined && level !== 'off')
        notes.push(
          `The ${name} pack sets "${rule}" to ${level}. Check that ${pack.plugin}'s preset had it at least as high.`
        )
    }
    for (const [rule, from] of Object.entries(was.rules)) {
      if (pack.rules[rule] === undefined && from !== 'error')
        problems.push(
          `The ${name} pack no longer sets "${rule}" to ${from}, so ${pack.plugin}'s preset decides its level.`
        )
    }
  }
  const ranges = (packs: ReadonlyMap<string, PackState>): Map<string, string> =>
    new Map([...packs].map(([name, pack]) => [name, pack.range]))
  problems.push(
    ...raisedFloors(ranges(base), ranges(head), {
      rose: (name, from, to) =>
        `The ${name} pack raises the oldest ${head.get(name)?.plugin ?? 'plugin'} it works with from ${from} to ${to}.`,
      unreadable: (name, before, range) =>
        `The ${name} pack changes its range from "${before}" to "${range}", which this check cannot compare. Write it as >=<version>.`
    })
  )
  return { problems, notes }
}

/** No command, flag, one-letter flag or `--format` value goes away, and no flag changes the kind of value it takes. */
export const cliChanges = (base: Cli, head: Cli): string[] => {
  const problems = base.commands
    .filter(command => !head.commands.includes(command))
    .map(command => `The command "pawl ${command}" is gone.`)
  for (const [name, flag] of base.flags) {
    const now = head.flags.get(name)
    if (now === undefined) problems.push(`The flag --${name} is gone.`)
    else if (now.type !== flag.type) problems.push(`--${name} was a ${flag.type} flag and is now a ${now.type} one.`)
    if (now !== undefined && flag.short !== undefined && now.short !== flag.short)
      problems.push(`-${flag.short} no longer stands for --${name}.`)
  }
  for (const format of base.formats) {
    if (!head.formats.includes(format)) problems.push(`--format ${format} is gone.`)
  }
  return problems
}

/**
 * No subpath a package exports goes away, such as a Biome preset or `./schema.json`. `./internal`
 * is not covered: any release may change it.
 */
export const exportsChanges = (
  base: ReadonlyMap<string, readonly string[]>,
  head: ReadonlyMap<string, readonly string[]>
): string[] =>
  [...base].flatMap(([name, subpaths]) => {
    const kept = head.get(name)
    return kept === undefined
      ? []
      : subpaths
          .filter(subpath => subpath !== './internal' && !kept.includes(subpath))
          .map(subpath => `${name} no longer exports "${subpath === '.' ? name : `${name}/${subpath.slice(2)}`}".`)
  })

/** Everything the head breaks of what the base promised, and what a person should look at. */
export const contractChanges = (base: Contract, head: Contract): Changes => {
  const { problems, notes } = standardChanges(base.standard, head.standard)
  const packs = packChanges(base.standard.packStates, head.standard.packStates)
  problems.push(...packs.problems)
  notes.push(...packs.notes)
  if (base.policyPackage && head.policyPackage)
    problems.push(...policyPackageChanges(base.policyPackage, head.policyPackage))
  if (base.api === undefined) notes.push('The base has no packages/pawl/api.md, so the API was not compared.')
  else if (head.api === undefined)
    problems.push('packages/pawl/api.md is gone. Run "pnpm --filter @santi020k/pawl run api" and commit it.')
  else {
    const api = apiChanges(base.api, head.api)
    problems.push(...api.problems)
    notes.push(...api.notes)
  }
  const schemas = [
    ['pawl.config.schema.json', base.config, head.config],
    ['pawl.baseline.schema.json', base.baseline, head.baseline]
  ] as const
  for (const [file, before, after] of schemas) {
    if (before !== undefined && after === undefined) problems.push(`packages/pawl/${file} is gone.`)
    else if (before !== undefined) problems.push(...schemaChanges(file, before, after))
  }
  problems.push(
    ...exportsChanges(base.exports, head.exports),
    ...reportVersionChanges(base.reportVersion, head.reportVersion),
    ...nodeChanges(base.node, head.node),
    ...peerChanges(base.peers, head.peers)
  )
  if (base.cli === undefined)
    notes.push('The base has no commands and flags to read as data, so the CLI was not compared.')
  else if (head.cli === undefined)
    problems.push(
      'The commands and flags could not be read from packages/pawl/src/cli/args.ts. Update scripts/release.ts.'
    )
  else problems.push(...cliChanges(base.cli, head.cli))
  return { problems, notes }
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

/** The entries of a record whose values are levels. */
const levelsIn = (value: unknown): Record<string, Level> =>
  Object.fromEntries(
    Object.entries(isRecord(value) ? value : {}).filter((entry): entry is [string, Level] => isLevel(entry[1]))
  )

/** The entries of a record whose values are strings, as a map. */
const stringsIn = (value: unknown): Map<string, string> =>
  new Map(
    Object.entries(isRecord(value) ? value : {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string'
    )
  )

/**
 * A line for GitHub Actions to show as an annotation of the run, such as `::notice::`, with what the
 * runner would otherwise read as the end of the command escaped.
 */
export const workflowCommand = (kind: 'notice' | 'error', text: string): string =>
  `::${kind} title=Release contract::${text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')}`

const manifestField = (manifest: string, key: string): unknown => {
  const parsed: unknown = JSON.parse(manifest)
  return typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, key) : undefined
}

const readPackages = (): ReleasePackage[] => {
  const packagesDir = join(root, 'packages')
  const found: ReleasePackage[] = []
  for (const entry of readdirSync(packagesDir).sort()) {
    const manifestPath = join(packagesDir, entry, 'package.json')
    if (!existsSync(manifestPath)) continue
    const manifest = readFileSync(manifestPath, 'utf8')
    const name = manifestField(manifest, 'name')
    const version = manifestField(manifest, 'version')
    if (manifestField(manifest, 'private') === true || typeof name !== 'string' || typeof version !== 'string') continue
    const changelogPath = join(packagesDir, entry, 'CHANGELOG.md')
    found.push({
      name,
      version,
      dir: `packages/${entry}`,
      changelog: existsSync(changelogPath) ? readFileSync(changelogPath, 'utf8') : ''
    })
  }
  // The library goes first: the other packages depend on it.
  return found.sort((a, b) => Number(b.name === '@santi020k/pawl') - Number(a.name === '@santi020k/pawl'))
}

const pendingChangesets = (): string[] =>
  readdirSync(join(root, '.changeset')).filter(name => name.endsWith('.md') && name !== 'README.md')

const run = (command: string, args: string[], cwd = root, env = process.env): string =>
  execFileSync(command, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim()

const npmState = (pkg: ReleasePackage): NpmState => {
  const result = spawnSync('npm', ['view', pkg.name, 'versions', '--json'], { cwd: root, encoding: 'utf8' })
  if (result.error) throw result.error
  return npmStateFrom(result.status, result.stdout, result.stderr, pkg.version)
}

const tagExists = (tag: string): boolean => run('git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`]) !== ''

const say = (message: string): void => {
  process.stdout.write(`${message}\n`)
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

const check = (branch = run('git', ['rev-parse', '--abbrev-ref', 'HEAD'])): void => {
  const problems = sourceProblems({
    branch,
    packages: readPackages(),
    pendingChangesets: pendingChangesets(),
    npmState,
    tagExists
  })
  if (problems.length > 0)
    throw new Error(`The release branch is not ready:\n${problems.map(problem => `- ${problem}`).join('\n')}`)
  say(`${branch} is ready to merge.`)
}

const guard = (base = 'origin/main'): void => {
  const baseVersion = (pkg: ReleasePackage): string | undefined => {
    const shown = spawnSync('git', ['show', `${base}:${pkg.dir}/package.json`], { cwd: root, encoding: 'utf8' })
    // The package is new on this branch when the base does not have it.
    if (shown.status !== 0) return undefined
    const version = manifestField(shown.stdout, 'version')
    return typeof version === 'string' ? version : undefined
  }
  run('git', ['rev-parse', '--verify', '--quiet', `${base}^{commit}`])
  const problems = versionChanges(readPackages(), baseVersion)
  if (problems.length > 0) throw new Error(problems.map(problem => `- ${problem}`).join('\n'))
  say(`No package version differs from ${base}.`)
}

type Call = (...args: readonly unknown[]) => unknown

const isCall = (value: unknown): value is Call => typeof value === 'function'

type Module = Readonly<Record<string, unknown>>

/** One version of pawl, imported from its source, for the parts of the contract only its code can tell. */
interface Pawl {
  standard: Standard
  /** The level of every rule a policy can name, outside the overrides, under a merged policy. */
  levels: (policy: unknown) => Map<string, Level>
  /** The merged policy of a repo whose policy extends the file at `file`. */
  extend: (file: string) => Promise<unknown>
  reportVersion: number | undefined
  cli: Cli | undefined
}

const SOURCE_FILES = [
  'catalog/rules.ts',
  'catalog/guards.ts',
  'catalog/packs.ts',
  'scans/scan.ts',
  'scans/registry.ts',
  'policy/merge.ts',
  'policy/levels.ts',
  'policy/load.ts',
  'cli/args.ts',
  'check/output.ts',
  'check/report-contract.ts'
] as const

type SourceFile = (typeof SOURCE_FILES)[number]

/**
 * Import pawl's own modules from `src`, as they are: Node strips the types. The levels are worked
 * out by that version's code, so the guard never repeats how `level`, `strict`, nursery rules,
 * technologies and guards combine.
 */
const loadPawl = async (src: string, where: string): Promise<Pawl> => {
  const modules = new Map<SourceFile, Module>()
  for (const file of SOURCE_FILES) {
    const path = join(src, file)
    const loaded: unknown = existsSync(path) ? await import(pathToFileURL(path).href) : undefined
    if (isRecord(loaded)) modules.set(file, loaded)
  }
  const exported = (file: SourceFile, name: string): unknown => {
    const value = modules.get(file)?.[name]
    if (value === undefined)
      throw new Error(`${where} has no ${name} in packages/pawl/src/${file}, which scripts/release.ts reads.`)
    return value
  }
  const call = (file: SourceFile, name: string): Call => {
    const value = exported(file, name)
    if (!isCall(value)) throw new Error(`${name} in packages/pawl/src/${file} at ${where} is not a function.`)
    return value
  }
  const records = (file: SourceFile, name: string): Readonly<Record<string, unknown>>[] => {
    const value = exported(file, name)
    return Array.isArray(value) ? value.filter(isRecord) : []
  }
  const level = (value: unknown, rule: string): Level => {
    if (!isLevel(value)) throw new Error(`pawl at ${where} gives "${rule}" the level ${JSON.stringify(value)}.`)
    return value
  }
  const mergeLayers = call('policy/merge.ts', 'mergeLayers')
  const effectiveRules = call('policy/levels.ts', 'effectiveRules')
  const resolvePolicy = call('policy/load.ts', 'resolvePolicy')
  const levelForFile = call('scans/scan.ts', 'levelForFile')
  const activeGuards = call('catalog/guards.ts', 'activeGuards')
  const guardLevel = call('catalog/guards.ts', 'guardLevel')
  const catalog = records('catalog/rules.ts', 'RULES')
  const own = records('scans/registry.ts', 'SCANS').flatMap(scan =>
    Array.isArray(scan.rules) ? scan.rules.filter(isRecord) : []
  )
  const guards = records('catalog/guards.ts', 'GUARDS')
  // Every library a guard is for, so that every guard that is not opt-in is on.
  const libraries = guards.flatMap(guard => strings(guard.when))

  const levels = (policy: unknown): Map<string, Level> => {
    const effective = effectiveRules(policy)
    if (!(effective instanceof Map)) throw new Error(`effectiveRules at ${where} did not return a Map.`)
    const result = new Map<string, Level>()
    for (const [name, value] of new Map<unknown, unknown>(effective)) {
      if (typeof name === 'string') result.set(name, level(value, name))
    }
    const outside = isRecord(policy) ? { ...policy, overrides: [] } : policy
    for (const rule of own) {
      if (typeof rule.name === 'string')
        result.set(rule.name, level(levelForFile(outside, rule.name, '', rule.level), rule.name))
    }
    const on = activeGuards(libraries, isRecord(policy) ? strings(policy.packs) : [])
    const active = new Set(Array.isArray(on) ? on.filter(isRecord).map(guard => guard.name) : [])
    for (const guard of guards) {
      if (typeof guard.name !== 'string') continue
      const name = `pawl/${guard.name}`
      result.set(name, active.has(guard.name) ? level(guardLevel(policy, guard), name) : 'off')
    }
    return result
  }

  const merge = (input: Readonly<Record<string, unknown>>): unknown =>
    mergeLayers([{ input, source: 'scripts/release.ts' }])
  const standardLevels = levels(merge({}))
  const strictLevels = levels(merge({ strict: true }))
  const rules = new Map<string, RuleState>()
  const add = (name: unknown, kind: RuleKind, aliases: readonly string[]): void => {
    if (typeof name !== 'string') return
    rules.set(name, {
      kind,
      aliases,
      level: standardLevels.get(name) ?? 'off',
      strict: strictLevels.get(name) ?? 'off'
    })
  }
  for (const rule of catalog) add(rule.name, 'catalog', strings(rule.aliases))
  for (const rule of own) add(rule.name, 'own', [])
  for (const guard of guards) add(typeof guard.name === 'string' ? `pawl/${guard.name}` : undefined, 'guard', [])
  const packList = records('catalog/packs.ts', 'PACKS')
  const packs = [
    ...packList.map(pack => pack.name),
    ...guards.filter(guard => guard.optIn === true).map(guard => guard.name)
  ]
  // A preset is a path into the plugin, such as ['configs', 'recommended'].
  const presetPath = (path: unknown): string => strings(path).join('.')
  const packStates = new Map<string, PackState>()
  for (const pack of packList) {
    if (typeof pack.name !== 'string') continue
    packStates.set(pack.name, {
      plugin: typeof pack.plugin === 'string' ? pack.plugin : '',
      range: typeof pack.range === 'string' ? pack.range : '',
      auto: typeof pack.auto === 'string' ? pack.auto : undefined,
      when: strings(pack.when),
      preset: presetPath(pack.preset),
      morePresets: Array.isArray(pack.morePresets) ? pack.morePresets.map(presetPath) : [],
      rules: levelsIn(pack.rules)
    })
  }

  const args = modules.get('cli/args.ts')
  const commands = args?.COMMAND_NAMES
  const options = args?.OPTIONS
  const flags = new Map(
    Object.entries(isRecord(options) ? options : {}).map(([name, option]): [string, Flag] => [
      name,
      {
        type: isRecord(option) && typeof option.type === 'string' ? option.type : 'unknown',
        short: isRecord(option) && typeof option.short === 'string' ? option.short : undefined
      }
    ])
  )
  const reportVersion = modules.get('check/report-contract.ts')?.CHECK_REPORT_VERSION

  return {
    standard: { rules, packs: strings(packs), packStates },
    levels,
    extend: async file => {
      const policy: unknown = await resolvePolicy(
        { extends: file },
        join(dirname(file), 'pawl.config.json'),
        'scripts/release.ts'
      )
      return policy
    },
    reportVersion: typeof reportVersion === 'number' ? reportVersion : undefined,
    cli:
      Array.isArray(commands) && isRecord(options)
        ? {
            commands: strings(commands),
            flags,
            formats: strings(modules.get('check/output.ts')?.OUTPUT_FORMATS)
          }
        : undefined
  }
}

/** What a repo that extends `@santi020k/pawl-policy` gets, worked out by `pawl`. */
const policyPackageOf = (policy: unknown, pawl: Pawl): PolicyPackage => {
  if (!isRecord(policy)) throw new Error('resolvePolicy did not return a policy.')
  const overrides = Array.isArray(policy.overrides) ? policy.overrides.filter(isRecord) : []
  return {
    levels: pawl.levels(policy),
    overrides: overrides.map(override => ({ files: strings(override.files), rules: levelsIn(override.rules) })),
    locked: strings(policy.locked)
  }
}

const readJsonFile = (file: string): unknown => {
  if (!existsSync(file)) return undefined
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
  return parsed
}

/**
 * The contract of the repository at `dir`. `pawl` is that version's own code; `current` is the
 * working tree's, which reads both versions of @santi020k/pawl-policy so that only the policy's own
 * changes count, not the standard's.
 */
const readContract = async (dir: string, pawl: Pawl, current: Pawl): Promise<Contract> => {
  const pawlDir = join(dir, 'packages/pawl')
  const version = manifestField(readFileSync(join(pawlDir, 'package.json'), 'utf8'), 'version')
  if (typeof version !== 'string') throw new Error(`${pawlDir}/package.json has no version.`)
  const node = new Map<string, string>()
  const peers = new Map<string, ReadonlyMap<string, string>>()
  const exported = new Map<string, readonly string[]>()
  for (const entry of ['pawl', 'pawl-policy']) {
    const file = join(dir, 'packages', entry, 'package.json')
    const manifest = existsSync(file) ? readFileSync(file, 'utf8') : '{}'
    const name = manifestField(manifest, 'name')
    const engines = manifestField(manifest, 'engines')
    const range = isRecord(engines) ? engines.node : undefined
    const subpaths = manifestField(manifest, 'exports')
    if (typeof name !== 'string') continue
    if (typeof range === 'string') node.set(name, range)
    peers.set(name, stringsIn(manifestField(manifest, 'peerDependencies')))
    // An object of subpaths names each one; a string or an object of conditions is the one entry.
    const keys = isRecord(subpaths) ? Object.keys(subpaths).filter(key => key.startsWith('.')) : []
    if (keys.length > 0) exported.set(name, keys)
    else if (subpaths !== undefined) exported.set(name, ['.'])
  }
  const policyFile = join(dir, 'packages/pawl-policy/index.js')
  const apiFile = join(pawlDir, 'api.md')
  return {
    version,
    standard: pawl.standard,
    policyPackage: existsSync(policyFile) ? policyPackageOf(await current.extend(policyFile), current) : undefined,
    api: existsSync(apiFile) ? readFileSync(apiFile, 'utf8') : undefined,
    config: readJsonFile(join(pawlDir, 'pawl.config.schema.json')),
    baseline: readJsonFile(join(pawlDir, 'pawl.baseline.schema.json')),
    reportVersion: pawl.reportVersion,
    node,
    peers,
    exports: exported,
    cli: pawl.cli
  }
}

/** The files the contract is read from. */
const CONTRACT_PATHS = [
  'packages/pawl/package.json',
  'packages/pawl/src',
  'packages/pawl/api.md',
  'packages/pawl/pawl.config.schema.json',
  'packages/pawl/pawl.baseline.schema.json',
  'packages/pawl-policy/package.json',
  'packages/pawl-policy/index.js'
]

/** The files of the contract as `ref` has them, in a new directory. */
const extract = (ref: string): string => {
  // git archive refuses a path the ref does not have, such as a file added since.
  const present = run('git', ['ls-tree', '--name-only', ref, '--', ...CONTRACT_PATHS])
    .split('\n')
    .filter(Boolean)
  if (!present.includes('packages/pawl/src')) throw new Error(`${ref} has no packages/pawl/src to compare with.`)
  const archive = execFileSync('git', ['archive', '--format=tar', ref, '--', ...present], {
    cwd: root,
    maxBuffer: 512 * 1024 * 1024
  })
  const dir = mkdtempSync(join(tmpdir(), 'pawl-contract-'))
  const unpacked = spawnSync('tar', ['-x', '-f', '-', '-C', dir], { input: archive })
  if (unpacked.status !== 0) {
    rmSync(dir, { recursive: true, force: true })
    throw new Error(`tar could not unpack ${ref}: ${unpacked.stderr.toString().trim()}`)
  }
  return dir
}

const contract = async (args: string[]): Promise<void> => {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { release: { type: 'string' } } })
  if (positionals.length > 1) throw new Error('Usage: node scripts/release.ts contract [base] [--release <branch>]')
  const current = await loadPawl(join(root, 'packages/pawl/src'), 'The working tree')
  const head = await readContract(root, current, current)
  // The release the change is for: the release branch it goes into, or the one checked out.
  const branch = values.release ?? run('git', ['rev-parse', '--abbrev-ref', 'HEAD'])
  const version = releaseVersion(head.version, branch)
  // Outside a release branch, the version in package.json is released, or on its way, once it has a
  // tag or a release branch: the change is for the release after it, so that release is the base.
  const release =
    positionals[0] === undefined
      ? contractBase(
          run('git', ['tag', '--list', 'v*']).split('\n'),
          run('git', [
            'for-each-ref',
            '--format=%(refname:short)',
            'refs/heads/release/',
            'refs/remotes/origin/release/'
          ]).split('\n'),
          version,
          releaseBranchVersion(branch) === undefined
        )
      : undefined
  const base = positionals[0] ?? release?.ref
  if (base === undefined) {
    throw new Error(
      `No release comes before ${version}: no v<version> tag and no release/v<version> branch. Fetch them with "git fetch --tags origin", or name the base: node scripts/release.ts contract <ref>.`
    )
  }
  if (spawnSync('git', ['rev-parse', '--verify', '--quiet', `${base}^{commit}`], { cwd: root }).status !== 0)
    throw new Error(`"${base}" is not a commit here. Fetch it, or name another base.`)
  const dir = extract(base)
  try {
    const before = await readContract(dir, await loadPawl(join(dir, 'packages/pawl/src'), base), current)
    const { problems, notes } = contractChanges(before, head)
    const target = release?.version === version ? `for the release after ${version}` : `released as ${version}`
    const moving = release?.branch === true ? `, the release branch of ${release.version}, which has no tag yet` : ''
    say(`Comparing the working tree, ${target}, with ${base} (${before.version})${moving}.`)
    // In GitHub Actions, notes and problems are annotations too, so a passing run still shows them.
    const annotate = process.env.GITHUB_ACTIONS === 'true'
    for (const note of notes) say(annotate ? workflowCommand('notice', note) : `Note: ${note}`)
    if (problems.length === 0) {
      say(`Nothing that ${before.version} promised is gone or stricter.`)
      return
    }
    const list = problems.map(problem => `- ${problem}`).join('\n')
    const allowed = breakingAllowed(before.version, version)
    for (const problem of annotate ? problems : []) say(workflowCommand(allowed ? 'notice' : 'error', problem))
    if (allowed) {
      say(
        `${version} is a major release, so it may break what ${before.version} promised. Name each change in the release notes and in the upgrade guide:\n${list}`
      )
      return
    }
    throw new Error(
      `${version} must keep what ${before.version} promised, and it does not:\n${list}\n` +
        'Only a major release from 1.0 on may do this. See apps/docs/src/content/docs/reference/versioning.md.'
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const packageStates = (packages: ReleasePackage[]): { pkg: ReleasePackage; state: NpmState }[] => {
  const states = packages.map(pkg => ({ pkg, state: npmState(pkg) }))
  const problem = firstPublishProblem(
    states.filter(({ state }) => state === 'unknown-package').map(({ pkg }) => pkg.name)
  )
  if (problem) throw new Error(problem)
  return states
}

const plan = (): void => {
  const packages = readPackages()
  const version = packages[0]?.version
  if (!version) throw new Error('No publishable package was found under packages/.')
  const publish = packageStates(packages).some(({ state }) => state !== 'published')
  // A version that is not released yet must be a prepared release: a commit that lands on main
  // after a failed release run must not be published in its place.
  if (publish || !tagExists(`v${version}`)) {
    const problems = contentProblems(packages, version, pendingChangesets())
    if (problems.length > 0) {
      throw new Error(
        `${version} is not released, and this commit is not a prepared release. Re-run the failed jobs of the release commit's run instead.\n` +
          problems.map(problem => `- ${problem}`).join('\n')
      )
    }
  }
  // The workflow appends these lines to GITHUB_OUTPUT.
  say(`version=${version}`)
  say(`publish=${publish}`)
}

const publish = (): void => {
  const states = packageStates(readPackages())
  // Publish with npm's trusted publishing only: a stored token must never be the credential.
  const { NODE_AUTH_TOKEN: _nodeAuthToken, NPM_TOKEN: _npmToken, ...env } = process.env
  const work = mkdtempSync(join(tmpdir(), 'pawl-release-'))
  try {
    for (const { pkg, state } of states) {
      if (state === 'published') {
        say(`${pkg.name}@${pkg.version} is already on npm.`)
        continue
      }
      const destination = join(work, pkg.dir.replaceAll('/', '-'))
      mkdirSync(destination)
      // pnpm writes the real versions in place of `workspace:` and `catalog:`.
      run('pnpm', ['--filter', pkg.name, 'pack', '--pack-destination', destination])
      const tarball = readdirSync(destination).find(name => name.endsWith('.tgz'))
      if (!tarball) throw new Error(`pnpm pack did not produce a tarball for ${pkg.name}`)
      const tag = pkg.version.includes('-') ? ['--tag', 'next'] : []
      run('npm', ['publish', join(destination, tarball), '--access', 'public', '--provenance', ...tag], root, env)
      say(`Published ${pkg.name}@${pkg.version}.`)
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

const verify = async (): Promise<void> => {
  const packages = readPackages()
  // The registry can take a moment to serve a version it has just accepted.
  for (const pkg of packages) {
    let state = npmState(pkg)
    for (let attempt = 1; state !== 'published' && attempt < 30; attempt += 1) {
      await sleep(10_000)
      state = npmState(pkg)
    }
    if (state !== 'published') throw new Error(`${pkg.name}@${pkg.version} is not on npm.`)
  }
  const project = mkdtempSync(join(tmpdir(), 'pawl-published-'))
  try {
    writeFileSync(
      join(project, 'package.json'),
      `${JSON.stringify({ name: 'consumer', private: true, type: 'module' })}\n`
    )
    run(
      'npm',
      ['install', '--no-audit', '--no-fund', '--ignore-scripts', ...packages.map(pkg => `${pkg.name}@${pkg.version}`)],
      project
    )
    const pawl = packages.find(pkg => pkg.name === '@santi020k/pawl')
    if (pawl) {
      const cliVersion = run(join(project, 'node_modules/.bin/pawl'), ['--version'], project)
      if (cliVersion !== pawl.version)
        throw new Error(`Expected pawl ${pawl.version}, the published CLI printed ${cliVersion}`)
    }
  } finally {
    rmSync(project, { recursive: true, force: true })
  }
  say(`${packages.map(pkg => `${pkg.name}@${pkg.version}`).join(' and ')} install from npm and run.`)
}

const notes = (file: string | undefined): void => {
  if (!file) throw new Error('Usage: node scripts/release.ts notes <file>')
  writeFileSync(file, `${releaseNotes(readPackages())}\n`)
}

const main = async (): Promise<void> => {
  const [command, argument] = process.argv.slice(2)
  if (command === 'check') check(argument)
  else if (command === 'guard') guard(argument)
  else if (command === 'contract') await contract(process.argv.slice(3))
  else if (command === 'plan') plan()
  else if (command === 'publish') publish()
  else if (command === 'verify') await verify()
  else if (command === 'notes') notes(argument)
  else throw new Error('Usage: node scripts/release.ts <check|guard|contract|plan|publish|verify|notes>')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
