/**
 * What `pawl sync` last wrote: the pawl version and a hash of each config file it left in line
 * with the policy. The check reads it to tell a file pawl's own update made stale from one
 * someone edited.
 */

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SetupIssue } from '../types.ts'
import { isFile } from '../utils/fs.ts'
import { isRecord, readJson, readJsonc } from '../utils/json.ts'
import { VERSION } from '../version.ts'

/** Committed with the project, beside pawl's own Biome rules. */
export const GENERATED_FILE = '.pawl/generated.json'

export interface GeneratedRecord {
  version: 1
  /** The pawl that wrote the files. */
  pawl: string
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

/** The record on disk, or undefined when there is none or it is not one pawl wrote. */
export const readGenerated = (root: string): GeneratedRecord | undefined => {
  const value = readJson<unknown>(join(root, GENERATED_FILE))

  if (!isRecord(value) || value.version !== 1 || typeof value.pawl !== 'string' || !isRecord(value.files))
    return undefined

  const all = Object.entries(value.files)
  const entries = all.filter((entry): entry is [string, string] => typeof entry[1] === 'string' && HASH.test(entry[1]))

  if (entries.length !== all.length) return undefined

  return { version: 1, pawl: value.pawl, files: Object.fromEntries(entries) }
}

/** The record for these files as they are on disk, written by this pawl. Missing files are left out. */
export const generatedRecord = (root: string, files: readonly string[]): GeneratedRecord => {
  const hashes = [...new Set(files)].sort().flatMap(file => {
    const hash = generatedHash(root, file)

    return hash === undefined ? [] : [[file, hash] as const]
  })

  return { version: 1, pawl: VERSION, files: Object.fromEntries(hashes) }
}

/**
 * The setup problem for a config file that differs from what this pawl writes. When the record says
 * an older (or newer) pawl wrote the file and nobody changed it since, the update made it stale:
 * that is `config-outdated`. Otherwise someone edited it, or the policy changed, and `issue` stands.
 * Without a record, as in a project an older pawl synced, `issue` stands too.
 */
export const outdatedIssue = (root: string, file: string, issue: SetupIssue): SetupIssue => {
  const record = readGenerated(root)

  if (!record || record.pawl === VERSION) return issue

  const recorded = Object.hasOwn(record.files, file) ? record.files[file] : undefined
  const hash = generatedHash(root, file)

  // A file the record does not name is one the older pawl never wrote: it only counts while it is missing.
  if (recorded === undefined ? hash !== undefined : hash !== recorded) return issue

  return {
    code: 'config-outdated',
    message:
      recorded === undefined
        ? `${file} is missing: pawl ${VERSION} writes it, and pawl ${record.pawl}, which wrote the config files, did not.`
        : `${file} is as pawl ${record.pawl} wrote it, and pawl ${VERSION} writes it differently.`,
    fix: 'Run "pawl sync" and commit the result.'
  }
}
