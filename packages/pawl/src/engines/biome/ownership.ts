import { createHash } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { isRecord, type JsonRecord, readJson } from '../../utils/json.ts'

export const BIOME_OWNERSHIP_FILE = '.pawl/biome-overrides.json'

/** Hash exactly the generated array, including order and options; never infer ownership from its shape. */
export const overridesHash = (config: JsonRecord): string =>
  createHash('sha256')
    .update(JSON.stringify(config.overrides ?? []))
    .digest('hex')

/**
 * What pawl wrote into a biome.json: the hash of its override array, and the names of the policy's
 * own globals, so a later sync can tell a name the policy dropped from one the project added.
 */
export const biomeOwnership = (file: string, config: JsonRecord, globals: readonly string[] = []): JsonRecord => ({
  version: 1,
  config: file,
  overridesHash: overridesHash(config),
  globals: [...globals]
})

/** Missing, malformed and older metadata grant no permission to replace existing scopes. */
export const ownsBiomeOverrides = (root: string, file: string, config: JsonRecord): boolean => {
  const directory = lstatSync(join(root, '.pawl'), { throwIfNoEntry: false })
  if (!directory?.isDirectory() || directory.isSymbolicLink()) return false

  const metadata = lstatSync(join(root, BIOME_OWNERSHIP_FILE), { throwIfNoEntry: false })
  if (!metadata?.isFile() || metadata.isSymbolicLink() || metadata.nlink !== 1) return false

  const record = readJson<unknown>(join(root, BIOME_OWNERSHIP_FILE))

  return (
    isRecord(record) && record.version === 1 && record.config === file && record.overridesHash === overridesHash(config)
  )
}

/**
 * The policy globals pawl last wrote into this biome.json, from verified ownership metadata. Empty
 * when there is none: then a name the policy dropped looks like one the project added, and stays.
 */
export const recordedBiomeGlobals = (root: string, file: string, config: JsonRecord): string[] => {
  if (!ownsBiomeOverrides(root, file, config)) return []

  const record = readJson<unknown>(join(root, BIOME_OWNERSHIP_FILE))
  const globals = isRecord(record) ? record.globals : undefined

  return Array.isArray(globals) ? globals.filter((name): name is string => typeof name === 'string') : []
}
