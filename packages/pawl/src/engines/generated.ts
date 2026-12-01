/**
 * What `pawl sync` last wrote, in `.pawl/generated.json`: the pawl that wrote the config files, a
 * fingerprint of what it wrote them from, and a hash of each file it left in line with the policy.
 * The check reads it to tell a config file a pawl update made stale from one someone edited, or one
 * an unsynced change to the policy or the project left behind.
 */

import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { activeGuards } from '../catalog/guards.ts'
import { defaultPolicy } from '../policy/merge.ts'
import type { Project } from '../policy/project.ts'
import type { Policy, SetupIssue } from '../types.ts'
import { isFile, unsafePawlDirectory } from '../utils/fs.ts'
import { isRecord, readJson, readJsonc } from '../utils/json.ts'
import { VERSION } from '../version.ts'
import { BIOME_OWNERSHIP_FILE } from './biome/ownership.ts'
import { biomeContextFor } from './biome/state.ts'
import { OXLINT_OWNERSHIP_FILE, oxlintContextFor } from './oxlint/config.ts'

/** Committed with the project, beside pawl's own Biome rules. */
export const GENERATED_FILE = '.pawl/generated.json'

export interface GeneratedRecord {
  version: 1
  /** The pawl that wrote the files. */
  pawl: string
  /** A hash of each kind of input the files were written from, by name: see `generatedInputs`. */
  inputs: Record<string, string>
  /** Each file, relative to the root, and the hash of its content. */
  files: Record<string, string>
}

const JSON_FILE = /(?:\.jsonc?|(?:^|\/)\.prettierrc)$/

const HASH = /^[0-9a-f]{64}$/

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

const sorted = (list: readonly string[] = []): string[] => [...list].sort()

/** Pawl's records of what it wrote into a config, which the check reads to tell it from what the project added. */
const RECORD_FILES = [BIOME_OWNERSHIP_FILE, OXLINT_OWNERSHIP_FILE]

/**
 * A fingerprint of everything the config files are written from other than pawl's own code, one
 * hash for each kind:
 *
 * - `policy`: what the policy says beyond pawl's defaults, so a release that adds a policy key or
 *   changes a default does not count as a change to the policy.
 * - `project`: what pawl found in the project, as the config writers take it: the linter and the
 *   formatter, the technologies, by package too, the guards its dependencies switch on, the
 *   runtimes, the folders detection skips, whether Biome reads the .gitignore, and whether Oxlint
 *   gets the type-aware rules. A dependency no guard watches is left out, as it changes no file.
 * - `records`: pawl's records of the globals and overrides it wrote into biome.json and .oxlintrc.json.
 *
 * A later pawl compares these with what it computes for the project then, so keep how each is
 * computed: a change reads as a change to every project, whose files are then stale, not outdated.
 */
export const generatedInputs = (project: Project): Record<string, string> => {
  const { root, policy, detection, tools } = project
  const biome = biomeContextFor(root, policy, detection, tools)

  return {
    policy: hashOf(beyond(written(policy), written(defaultPolicy())) ?? {}),
    project: hashOf({
      linter: tools.linter,
      formatter: tools.formatter,
      technologies: sorted(biome.technologies),
      packages: Object.fromEntries(Object.entries(biome.packages ?? {}).map(([dir, list]) => [dir, sorted(list)])),
      guards: sorted(activeGuards(detection.dependencies, policy.packs).map(guard => guard.name)),
      runtimes: sorted(detection.runtimes),
      ignores: sorted(detection.ignores),
      vcs: biome.vcs === true,
      typeAware: oxlintContextFor(detection, root).typeAware === true
    }),
    records: hashOf(Object.fromEntries(RECORD_FILES.map(file => [file, generatedHash(root, file) ?? null])))
  }
}

/** A map of file or input names to hashes, as pawl writes them, or undefined. */
const hashes = (value: unknown): Record<string, string> | undefined => {
  if (!isRecord(value)) return undefined

  const all = Object.entries(value)
  const entries = all.filter((entry): entry is [string, string] => typeof entry[1] === 'string' && HASH.test(entry[1]))

  return entries.length === all.length ? Object.fromEntries(entries) : undefined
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

  if (!isRecord(value) || value.version !== 1 || typeof value.pawl !== 'string' || value.pawl === '') return undefined

  const inputs = hashes(value.inputs)
  const files = hashes(value.files)

  if (!inputs || Object.keys(inputs).length === 0 || !files) return undefined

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

/**
 * The setup problem for a config file that differs from what this pawl writes. It is
 * `config-outdated` only when all of these hold: the record says another pawl wrote the files; the
 * file is as that pawl wrote it, or missing where that pawl wrote no such file; and the policy, the
 * project and pawl's records are as they were when it wrote them. Then the update alone made the
 * file stale. Otherwise someone edited the file, or a change to the policy or the project has not
 * been synced, and `issue` stands. Without a usable record, `issue` stands too.
 */
export const outdatedIssue = (project: Project, file: string, issue: SetupIssue): SetupIssue => {
  const record = readGenerated(project.root)

  if (!record || record.pawl === VERSION) return issue

  const recorded = Object.hasOwn(record.files, file) ? record.files[file] : undefined
  const hash = generatedHash(project.root, file)

  // A file the record does not name is one the older pawl never wrote: it only counts while it is missing.
  if (recorded === undefined ? hash !== undefined : hash !== recorded) return issue

  if (!same(record.inputs, generatedInputs(project))) return issue

  return {
    code: 'config-outdated',
    message:
      recorded === undefined
        ? `${file} is missing: pawl ${VERSION} writes it, and pawl ${record.pawl}, which wrote the config files, did not.`
        : `${file} is as pawl ${record.pawl} wrote it, and pawl ${VERSION} writes it differently.`,
    fix: 'Run "pawl sync" and commit the result.'
  }
}
