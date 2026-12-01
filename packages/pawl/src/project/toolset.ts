import { getPack } from '../catalog/packs.ts'
import { type EngineName, type FormatterName, type Policy, type SetupIssue } from '../types.ts'
import { ESLINT_CONFIG_FILES, hasAny, PRETTIER_CONFIG_FILES } from './config-files.ts'

/** Which tools do what in a project. Every one of them is the project's own choice. */
export interface Toolset {
  /** The engine that enforces the standard's lint rules. */
  linter: EngineName
  formatter: FormatterName
  /** Biome runs, as the linter, the formatter, or both. */
  biome: boolean
  /** ESLint runs: as the linter, or next to Biome for what only a plugin can check. */
  eslint: boolean
}

/**
 * Work out the tools from the policy and what the repo already has.
 * Left on auto, Biome lints and formats, and ESLint runs next to it when the repo has a flat config.
 */
export const toolset = (root: string, policy: Policy): Toolset => {
  const linter: EngineName = policy.engine === 'auto' ? 'biome' : policy.engine
  // Naming Biome in the policy means Biome only. With Oxlint, ESLint still hosts the packs.
  const eslint = linter === 'eslint' || (policy.engine !== 'biome' && hasAny(root, ESLINT_CONFIG_FILES))
  const onAuto: FormatterName = linter !== 'biome' && hasAny(root, PRETTIER_CONFIG_FILES) ? 'prettier' : 'biome'
  const formatter = policy.formatter === 'auto' ? onAuto : policy.formatter

  return { linter, formatter, eslint, biome: linter === 'biome' || formatter === 'biome' }
}

/**
 * The packs the policy names that do nothing, because ESLint does not run with these tools: packs
 * are ESLint plugins. An opt-in guard named in `packs` is not one of them, since any linter runs it.
 */
export const idlePacks = (policy: Pick<Policy, 'packs'>, tools: Pick<Toolset, 'eslint'>): string[] =>
  tools.eslint ? [] : policy.packs.filter(entry => getPack(entry) !== undefined)

/**
 * The setup problem for packs the policy names while ESLint does not run, or undefined. It does not
 * stop the check, since every engine that should run did; `--ci` fails on it as on any other drift.
 */
export const idlePacksIssue = (
  policy: Pick<Policy, 'packs' | 'engine'>,
  tools: Pick<Toolset, 'eslint'>
): SetupIssue | undefined => {
  const idle = idlePacks(policy, tools)

  if (idle.length === 0) return undefined

  const names = idle.join(', ')

  return policy.engine === 'biome'
    ? {
        code: 'packs-inactive',
        message: `The policy names packs (${names}), but its engine is "biome", which means Biome only: ESLint does not run, so the packs do nothing.`,
        fix: 'Remove "engine" from the policy and keep an eslint.config.js to run them next to Biome, or remove the packs.'
      }
    : {
        code: 'packs-inactive',
        message: `The policy names packs (${names}), but the project has no ESLint config: ESLint does not run, so the packs do nothing.`,
        fix: `Run "pawl add ${idle.join(' ')}" to write eslint.config.js, or remove the packs.`
      }
}
