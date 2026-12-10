import { createHash } from 'node:crypto'
import { activeGuards } from '../catalog/guards.ts'
import type { Policy } from '../types.ts'
import { isRecord } from '../utils/json.ts'
import { satisfies } from '../utils/semver.ts'
import { VERSION } from '../version.ts'

/** Fingerprint the config and what selected it. Source paths vary between local and CI checkouts. */
export const engineInputs = (policy: Policy, context: { dependencies?: readonly string[] } | undefined) => {
  const { sources: _sources, ...settings } = policy
  const guards = activeGuards(context?.dependencies, policy.packs)
    .map(guard => guard.name)
    .sort()
  return [settings, { ...context, dependencies: guards }]
}

const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex')

export const configGeneration = (inputs: unknown, config: Record<string, unknown>) => ({
  version: VERSION,
  inputs: hash(inputs),
  config: hash(config)
})

export const matchesPreviousGeneration = (
  record: unknown,
  inputs: unknown,
  config: Record<string, unknown>
): boolean => {
  if (
    !isRecord(record) ||
    typeof record.version !== 'string' ||
    !/^\d+\.\d+\.\d+$/.test(record.version) ||
    !satisfies(VERSION, `>${record.version} ^${record.version}`)
  )
    return false

  const actual = configGeneration(inputs, config)
  return actual.inputs === record.inputs && actual.config === record.config
}
