/** What a migration is asked to do and what it found, shared by the planner and the report. */

import type { Level, PolicyInput } from '../../types.ts'
import type { SetupAction } from '../plan.ts'
import type { Adopted, EffectiveResult } from './effective.ts'

/** Where the full account of a migration is written. */
export const MIGRATION_REPORT = '.pawl/migration.md'

export interface MigrateOptions {
  root: string
  /** Leave the ESLint config file as it is and only write the policy. */
  keepConfig?: boolean
  /** A policy to build on: a package name or a relative path. Only what differs from it is carried over. */
  extends?: string
  /**
   * Take pawl's standard instead of the old levels wherever pawl runs the rule too, and where the
   * old config turned off a rule pawl runs. Only what pawl would not enforce is kept. The config
   * is compared by its effect on sample files. Not with `extends`.
   */
  adoptStandard?: boolean
  /** Compare only files present in the project. Future-only scopes are not sampled. */
  existingFilesOnly?: boolean
}

export interface RuleChange {
  rule: string
  /** The level the pawl standard and its packs would set. */
  standard: Level
  /** The level the old config set, which the policy keeps. */
  kept: Level
}

export interface MigratePlan {
  /** The ESLint config that was read, relative to the root. */
  source: string
  /** The files whose resolved configuration was compared. */
  samples: string[]
  policy: PolicyInput
  actions: SetupAction[]
  notes: string[]
  /** Rules that are on in the old config. */
  total: number
  /** Rules the pawl standard and its packs already set to the same level. */
  same: number
  /** Rules whose level the policy carries over because it differs from the standard. */
  changed: RuleChange[]
  /**
   * Rules the old config had looser than the policy this one extends. Moving onto a policy means
   * taking its levels, so they stay at the policy's level (`standard`) and the old level (`kept`)
   * is not written. A stricter level is still carried over.
   */
  policyKept: RuleChange[]
  /** The package of the policy this one extends, for the install. Not set for a path. */
  policyPackage?: string
  /** Rules that are on in the standard and its packs and were not in the old config. */
  added: string[]
  /** Formatting rules. The formatter does their job. */
  formatting: string[]
  /** Import ordering rules. Import sorting does their job. */
  importSorting: string[]
  packs: string[]
  /** Rules whose options the policy carries, that Biome enforces with its own options when it is the linter. */
  biomeOptions: string[]
  /** Rules the policy names that cannot run, and what each one needs. */
  notEnforced: Array<{ rule: string; needs: string }>
  /**
   * Parts of the old config the policy cannot say, each with what to do about it. The migration
   * carries the rest, so it is partial when this is not empty.
   */
  leftOut: string[]
  /**
   * Set when the old config was too scoped to replay entry by entry, as `defineConfig({ projects })`
   * from @santi020k/eslint-config-basic is: it was compared with pawl by its effect on sample files.
   */
  effective?: EffectiveSummary
}

/** How a comparison by effect went, for the report. */
export interface EffectiveSummary {
  /** The file-scoped entries of the old config, which a replay would have carried one by one. */
  entries: number
  samples: number
  folders: number
  /** Rules that already matched pawl for every sampled file. */
  same: number
  /** Rules whose old levels or options the policy carries. */
  carried: number
  rootRules: number
  overrides: number
  /** Exact overrides added where the compact ones were looser than before. */
  fixes: number
  /** Rules pawl now runs stricter than the old config did for some sampled file. */
  stricter: string[]
  /** Rules the old config ran on some sampled file that pawl does not run there, such as type-aware rules inside .astro files. */
  elsewhere: string[]
  /** With `adoptStandard`: rules that take pawl's level instead of the old one, with both levels. */
  adopted: Adopted[]
  /** Unresolved sampled levels and options, including differences omitted from the terminal summary. */
  differences: EffectiveResult['differences']
  rejectedOptions: string[]
}
