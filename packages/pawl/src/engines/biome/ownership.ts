import { createHash } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { unsafePawlDirectory } from '../../utils/fs.ts'
import { isRecord, type JsonRecord, readJson, sameJson } from '../../utils/json.ts'

export const BIOME_OWNERSHIP_FILE = '.pawl/biome-overrides.json'

/** Hash exactly the generated array, including order and options; never infer ownership from its shape. */
export const overridesHash = (config: JsonRecord): string =>
  createHash('sha256')
    .update(JSON.stringify(config.overrides ?? []))
    .digest('hex')

/**
 * What pawl wrote into a biome.json: the hash of its override array, and the names of the policy's
 * own globals, so a later sync can tell a name the policy dropped from one the project added.
 *
 * Before a write, pawl records its intent first: `previous` is the file as it stands, whose hash
 * stays accepted until the write finishes, and `globals` holds the names recorded so far as well. A
 * write that stops at any point then leaves every generated name owned, and the file verified.
 */
export const biomeOwnership = (
  file: string,
  config: JsonRecord,
  globals: readonly string[] = [],
  previous?: JsonRecord
): JsonRecord => {
  const hash = overridesHash(config)
  const previousHash = previous ? overridesHash(previous) : undefined

  return {
    version: 1,
    config: file,
    overridesHash: hash,
    ...(previousHash !== undefined && previousHash !== hash ? { previousOverridesHash: previousHash } : {}),
    globals: [...new Set(globals)]
  }
}

/** The ownership record, when it is a plain file in a plain .pawl folder inside the project. */
export const biomeOwnershipRecord = (root: string): JsonRecord | undefined => {
  if (unsafePawlDirectory(root)) return undefined

  const metadata = lstatSync(join(root, BIOME_OWNERSHIP_FILE), { throwIfNoEntry: false })
  if (!metadata?.isFile() || metadata.isSymbolicLink() || metadata.nlink !== 1) return undefined

  const record = readJson<unknown>(join(root, BIOME_OWNERSHIP_FILE))

  return isRecord(record) && record.version === 1 ? record : undefined
}

/** True when `text` is a well-formed ownership record for `file`, as one pawl wrote. */
export const isBiomeOwnershipFor = (text: string, file: string): boolean => {
  try {
    const record: unknown = JSON.parse(text)

    return (
      isRecord(record) && record.version === 1 && record.config === file && typeof record.overridesHash === 'string'
    )
  } catch {
    return false
  }
}

/** Missing, malformed and older metadata grant no permission to replace existing scopes. */
export const ownsBiomeOverrides = (root: string, file: string, config: JsonRecord): boolean => {
  const record = biomeOwnershipRecord(root)
  const hash = overridesHash(config)

  return record?.config === file && (record.overridesHash === hash || record.previousOverridesHash === hash)
}

const recordGlobals = (record: JsonRecord | undefined): string[] => {
  const globals = record?.globals

  return Array.isArray(globals) ? globals.filter((name): name is string => typeof name === 'string') : []
}

/**
 * The policy globals pawl last wrote into this biome.json, from verified ownership metadata. Empty
 * when there is none: then a name the policy dropped looks like one the project added, and stays.
 */
export const recordedBiomeGlobals = (root: string, file: string, config: JsonRecord): string[] =>
  ownsBiomeOverrides(root, file, config) ? recordGlobals(biomeOwnershipRecord(root)) : []

/**
 * True when the verified record matches this biome.json exactly: it holds no unfinished write and
 * names exactly the policy's globals. The override hash cannot see a change to the root globals
 * alone, so this is what catches a record left behind by a write that stopped part way.
 */
export const biomeRecordCurrent = (
  root: string,
  file: string,
  config: JsonRecord,
  globals: readonly string[]
): boolean => {
  const record = biomeOwnershipRecord(root)

  return (
    record?.config === file &&
    record.overridesHash === overridesHash(config) &&
    record.previousOverridesHash === undefined &&
    sameJson([...new Set(recordGlobals(record))].sort(), [...new Set(globals)].sort())
  )
}
