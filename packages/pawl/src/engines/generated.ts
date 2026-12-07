/**
 * What `pawl sync` last wrote, in `.pawl/generated.json`: the pawl that wrote the config files, what
 * it wrote them from, and a hash of each file it left in line with the policy. The check reads it to
 * tell a config file a pawl update made stale from one someone edited, or one an unsynced change to
 * the policy or the project left behind.
 *
 * The format is part of what a later pawl reads: `test/generated.test.ts` pins it, so a change to
 * how the record is computed is a decision, made with how earlier records are then read.
 */

import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { activeGuards } from '../catalog/guards.ts'
import { defaultPolicy } from '../policy/merge.ts'
import type { Project } from '../policy/project.ts'
import { DETECTION_FILES, detectsDependency } from '../project/detect.ts'
import { type Language, LANGUAGES, languageIgnores } from '../project/languages.ts'
import type { Policy, SetupIssue } from '../types.ts'
import { isFile, unsafePawlDirectory } from '../utils/fs.ts'
import { isRecord, readJson, readJsonc } from '../utils/json.ts'
import { olderThan } from '../utils/semver.ts'
import { VERSION } from '../version.ts'
import { BIOME_OWNERSHIP_FILE } from './biome/ownership.ts'
import { biomeVcs } from './biome/state.ts'
import { OXLINT_OWNERSHIP_FILE, oxlintContextFor } from './oxlint/config.ts'

/** Committed with the project, beside pawl's own Biome rules. */
export const GENERATED_FILE = '.pawl/generated.json'

/** A project in another language, as the record keeps it. */
interface LanguageEntry {
  dir: string
  manifest: string
}

/**
 * What pawl found in the project when it wrote the config files, as it read it, so that a later
 * pawl can compare it with the project then through its own eyes. See `sameProject`.
 */
export interface ProjectInputs {
  linter: string
  formatter: string
  /** Biome reads the .gitignore. */
  vcs: boolean
  /** Oxlint gets the rules that need type information. */
  typeAware: boolean
  /** The dependency names each package.json names, sorted, by folder: `''` for the root's. */
  dependencies: Record<string, string[]>
  /** Whether each file detection looks for at the root is there, by name. */
  markers: Record<string, boolean>
  /** Astro components in the files, whatever the dependencies say. */
  astro: boolean
  /** The projects in each other language detection looks for, by language. */
  languages: Record<string, LanguageEntry[]>
}

/** What the config files were written from, other than pawl's own code. */
export interface GeneratedInputs {
  /** A hash of what the policy says beyond pawl's defaults. */
  policy: string
  project: ProjectInputs
  /** A hash of pawl's records of the globals and overrides it wrote into biome.json and .oxlintrc.json. */
  records: string
}

export interface GeneratedRecord {
  version: 1
  /** The pawl that wrote the files. */
  pawl: string
  inputs: GeneratedInputs
  /** Each file, relative to the root, and the hash of its content. */
  files: Record<string, string>
}

const JSON_FILE = /(?:\.jsonc?|(?:^|\/)\.prettierrc)$/

const HASH = /^[0-9a-f]{64}$/

/** A version as semantic versioning writes it, nothing looser. */
const SEMVER = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

/** The value with every object's keys sorted, so the hash does not depend on their order. */
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical)

  if (!isRecord(value)) return value

  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map(key => [key, canonical(value[key])])
  )
}

const hashOf = (value: object): string =>
  createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex')

const same = (a: unknown, b: unknown): boolean => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))

/**
 * The hash of a file's content, or undefined when there is no such file. A JSON file is hashed by
 * its value, so formatting it, as `pawl fix` may, does not count as an edit; any other file by its
 * text, with Windows line endings read as `\n`.
 */
export const generatedHash = (root: string, file: string): string | undefined => {
  const path = join(root, file)

  if (!isFile(path)) return undefined

  const value = JSON_FILE.test(file) ? readJsonc<unknown>(path).value : undefined
  const text =
    value === undefined ? readFileSync(path, 'utf8').replaceAll('\r\n', '\n') : JSON.stringify(canonical(value))

  return createHash('sha256').update(text).digest('hex')
}

/**
 * What `value` holds beyond `base`: each key of a plain object whose value differs, at any depth,
 * and `null` for a key `base` has and `value` does not. Undefined when nothing differs.
 */
const beyond = (value: unknown, base: unknown): unknown => {
  if (!isRecord(value) || !isRecord(base)) return same(value, base) ? undefined : canonical(value)

  const keys = [...new Set([...Object.keys(value), ...Object.keys(base)])].sort()
  const entries = keys.flatMap(key => {
    if (!Object.hasOwn(value, key)) return base[key] === undefined ? [] : [[key, null] as const]

    const rest = Object.hasOwn(base, key) ? beyond(value[key], base[key]) : canonical(value[key])

    return rest === undefined ? [] : [[key, rest] as const]
  })

  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

/** What the policy holds that no config file is written from: where its layers came from, and the warning limit. */
const NOT_WRITTEN = new Set<string>(['sources', 'lockViolations', 'maxWarnings'] satisfies (keyof Policy)[])

const written = (policy: Policy): Record<string, unknown> =>
  Object.fromEntries(Object.entries(policy).filter(([key]) => !NOT_WRITTEN.has(key)))

/** Pawl's records of what it wrote into a config, which the check reads to tell it from what the project added. */
const RECORD_FILES = [BIOME_OWNERSHIP_FILE, OXLINT_OWNERSHIP_FILE]

/**
 * What pawl finds in the project, as it reads it: the dependencies of every package.json and the
 * marker files themselves, not the frameworks, guards or runtimes this pawl makes of them, which a
 * later pawl may make more of. The linter, the formatter, the .gitignore and oxlint-tsgolint stay
 * as decided, since no release changes what they mean.
 */
export const projectInputs = ({ root, policy, detection, tools }: Project): ProjectInputs => ({
  linter: tools.linter,
  formatter: tools.formatter,
  vcs: biomeVcs(root, policy),
  typeAware: oxlintContextFor(detection, root).typeAware === true,
  dependencies: {
    ...(existsSync(join(root, 'package.json')) ? { '': detection.rootDependencies } : {}),
    ...detection.workspace.dependencies
  },
  markers: Object.fromEntries(DETECTION_FILES.map(file => [file, existsSync(join(root, file))])),
  astro: detection.astroFiles,
  languages: Object.fromEntries(
    LANGUAGES.map(language => [
      language,
      detection.languages
        .filter(entry => entry.language === language)
        .map(({ dir, manifest }): LanguageEntry => ({ dir, manifest }))
    ])
  )
})

/**
 * What the config files are written from, other than pawl's own code:
 *
 * - `policy`: a hash of what the policy says beyond pawl's defaults, so a release that adds a
 *   policy key or changes a default does not count as a change to the policy.
 * - `project`: what pawl found in the project, as it read it. See `projectInputs`.
 * - `records`: a hash of pawl's records of the globals and overrides it wrote into biome.json and
 *   .oxlintrc.json.
 */
export const generatedInputs = (project: Project): GeneratedInputs => ({
  policy: hashOf(beyond(written(project.policy), written(defaultPolicy())) ?? {}),
  project: projectInputs(project),
  records: hashOf(Object.fromEntries(RECORD_FILES.map(file => [file, generatedHash(project.root, file) ?? null])))
})

/**
 * A dependency the config files depend on, as this pawl sees it: one detection makes a framework or
 * a runtime of, or one a guard watches.
 */
const counts = (name: string): boolean => detectsDependency(name) || activeGuards([name]).length > 0

const counted = (dependencies: Readonly<Record<string, readonly string[]>>): Record<string, string[]> =>
  Object.fromEntries(Object.entries(dependencies).map(([dir, names]) => [dir, names.filter(counts).sort()]))

const ignoresOf = (inputs: ProjectInputs, language: Language): string[] =>
  languageIgnores((inputs.languages[language] ?? []).map(({ dir, manifest }) => ({ dir, language, manifest })))

/**
 * True when the project is the same as the record says, as far as this pawl writes config files
 * from it, compared through this pawl's eyes:
 *
 * - The same package folders, and in each the same dependencies of those this pawl makes something
 *   of. A dependency the project had all along counts on both sides, so a release that adds a guard
 *   or a technology for it does not make the project differ; one nothing watches is left out.
 * - The marker files and the other languages that the recorded pawl looked for too. One it did not
 *   look for could not change what it wrote, so this pawl does not compare it.
 * - What this pawl makes of the projects in other languages: the build folders the config skips.
 */
const sameProject = (recorded: ProjectInputs, current: ProjectInputs): boolean =>
  recorded.linter === current.linter &&
  recorded.formatter === current.formatter &&
  recorded.vcs === current.vcs &&
  recorded.typeAware === current.typeAware &&
  recorded.astro === current.astro &&
  same(counted(recorded.dependencies), counted(current.dependencies)) &&
  DETECTION_FILES.every(
    file => !Object.hasOwn(recorded.markers, file) || recorded.markers[file] === current.markers[file]
  ) &&
  LANGUAGES.every(
    language =>
      !Object.hasOwn(recorded.languages, language) || same(ignoresOf(recorded, language), ignoresOf(current, language))
  )

const sameInputs = (recorded: GeneratedInputs, current: GeneratedInputs): boolean =>
  recorded.policy === current.policy &&
  recorded.records === current.records &&
  sameProject(recorded.project, current.project)

/** An object whose every value passes `check`, or undefined. */
const recordOf = <T>(value: unknown, check: (item: unknown) => item is T): Record<string, T> | undefined => {
  if (!isRecord(value)) return undefined

  const all = Object.entries(value)
  const entries = all.filter((entry): entry is [string, T] => check(entry[1]))

  return entries.length === all.length ? Object.fromEntries(entries) : undefined
}

const isHash = (item: unknown): item is string => typeof item === 'string' && HASH.test(item)

const isBoolean = (item: unknown): item is boolean => typeof item === 'boolean'

const isNames = (item: unknown): item is string[] =>
  Array.isArray(item) && item.every((name: unknown) => typeof name === 'string')

const isEntries = (item: unknown): item is LanguageEntry[] =>
  Array.isArray(item) &&
  item.every((entry: unknown) => isRecord(entry) && typeof entry.dir === 'string' && typeof entry.manifest === 'string')

const readProjectInputs = (value: unknown): ProjectInputs | undefined => {
  if (!isRecord(value)) return undefined

  const { linter, formatter, vcs, typeAware, astro } = value
  const dependencies = recordOf(value.dependencies, isNames)
  const markers = recordOf(value.markers, isBoolean)
  const languages = recordOf(value.languages, isEntries)

  if (
    typeof linter !== 'string' ||
    typeof formatter !== 'string' ||
    typeof vcs !== 'boolean' ||
    typeof typeAware !== 'boolean' ||
    typeof astro !== 'boolean' ||
    !dependencies ||
    !markers ||
    !languages
  )
    return undefined

  return { linter, formatter, vcs, typeAware, dependencies, markers, astro, languages }
}

/** The inputs as this pawl writes them: exactly these three, as a record with more came from a pawl that reads more. */
const readInputs = (value: unknown): GeneratedInputs | undefined => {
  if (!isRecord(value) || !same(Object.keys(value).sort(), ['policy', 'project', 'records'])) return undefined

  const project = readProjectInputs(value.project)

  if (!isHash(value.policy) || !isHash(value.records) || !project) return undefined

  return { policy: value.policy, project, records: value.records }
}

/**
 * The record on disk, or undefined when there is none, it is not one pawl wrote, or it is not a plain
 * file in a plain `.pawl` folder inside the project. Without a record the check treats every config
 * file that differs from what this pawl writes as edited, as it did before there were records.
 */
export const readGenerated = (root: string): GeneratedRecord | undefined => {
  if (unsafePawlDirectory(root)) return undefined

  const path = join(root, GENERATED_FILE)
  const stat = lstatSync(path, { throwIfNoEntry: false })

  if (!stat?.isFile() || stat.isSymbolicLink()) return undefined

  const value = readJson<unknown>(path)

  if (!isRecord(value) || value.version !== 1 || typeof value.pawl !== 'string' || !SEMVER.test(value.pawl))
    return undefined

  const inputs = readInputs(value.inputs)
  const files = recordOf(value.files, isHash)

  if (!inputs || !files) return undefined

  return { version: 1, pawl: value.pawl, inputs, files }
}

/** The record for these files as they are on disk, written by this pawl. Missing files are left out. */
export const generatedRecord = (project: Project, files: readonly string[]): GeneratedRecord => {
  const entries = [...new Set(files)].sort().flatMap(file => {
    const hash = generatedHash(project.root, file)

    return hash === undefined ? [] : [[file, hash] as const]
  })

  return { version: 1, pawl: VERSION, inputs: generatedInputs(project), files: Object.fromEntries(entries) }
}

/** The record as pawl writes it: sorted file names and no dates, so it does not churn. */
export const formatGenerated = (record: GeneratedRecord): string => `${JSON.stringify(record, null, 2)}\n`

/**
 * The setup problem for a config file that differs from what this pawl writes. It is
 * `config-outdated` only when all of these hold: the record says an older pawl wrote the files; the
 * file is as that pawl wrote it, or missing where that pawl wrote no such file; and the policy, the
 * project and pawl's records are as they were when it wrote them. Then the update alone made the
 * file stale. Otherwise someone edited the file, or a change to the policy or the project has not
 * been synced, and `issue` stands. Without a usable record, `issue` stands too.
 *
 * The record vouches for the files only as far as the repository's history does: whoever can edit
 * a config file can edit the record too. `changed`, the files a branch changed since `--since`
 * left its ref, closes that on a pull request: a file the branch changed, or a record it changed,
 * is the branch's doing, not an update's, and `issue` stands.
 */
export const outdatedIssue = (
  project: Project,
  file: string,
  issue: SetupIssue,
  changed?: ReadonlySet<string>
): SetupIssue => {
  const record = readGenerated(project.root)

  // A record from this pawl, a newer one, or one whose version does not read as older, is not an update's.
  if (!record || !olderThan(record.pawl, VERSION)) return issue

  if (changed?.has(file) || changed?.has(GENERATED_FILE)) return issue

  const recorded = Object.hasOwn(record.files, file) ? record.files[file] : undefined
  const hash = generatedHash(project.root, file)

  // A file the record does not name is one the older pawl never wrote: it only counts while it is missing.
  if (recorded === undefined ? hash !== undefined : hash !== recorded) return issue

  if (!sameInputs(record.inputs, generatedInputs(project))) return issue

  return {
    code: 'config-outdated',
    message:
      recorded === undefined
        ? `${file} is missing: pawl ${VERSION} writes it, and pawl ${record.pawl}, which wrote the config files, did not.`
        : `${file} is as pawl ${record.pawl} wrote it, and pawl ${VERSION} writes it differently.`,
    fix: 'Run "pawl sync" and commit the result.'
  }
}
