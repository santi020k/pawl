import { existsSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { getGuard } from '../catalog/guards.ts'
import { getPack, PACKS } from '../catalog/packs.ts'
import { findConfigFile } from '../policy/load.ts'
import type { Detection } from '../project/detect.ts'
import { gitignoreMatcher, gitignorePatterns } from '../project/ignores.ts'
import type { Policy, PolicyInput } from '../types.ts'
import { toPosix, writeText } from '../utils/fs.ts'
import { type JsonRecord, mergeDeep, readJsonc, sameJson, writeJson } from '../utils/json.ts'
import { toList } from '../utils/list.ts'
import { policyFile } from './templates.ts'

/** One file a setup command writes. Planning only reads the disk; `apply` writes. */
export interface SetupAction {
  /** Relative to the project root. */
  path: string
  kind: 'create' | 'update'
  summary: string
  apply: () => void
}

/** What a setup command (`init`, `add`, `sync`, `migrate`) would do. Nothing is written until it is applied. */
export interface SetupPlan {
  detection: Detection
  actions: SetupAction[]
  /** Things the user should know or do by hand. */
  notes: string[]
  /** The command that installs what is missing, when something is. */
  install: string | undefined
  /** The packages that command installs. */
  packages: string[]
  /** The policy the plan was made for, with what the plan pins in it. */
  policy: Policy
}

/** Write every file in the plan. */
export const applyPlan = (plan: Pick<SetupPlan, 'actions'>): void => {
  for (const action of plan.actions) action.apply()
}

/** One line per action, for people. */
export const describeActions = (actions: readonly SetupAction[]): string[] =>
  actions.map(action => `${action.kind === 'create' ? 'Write ' : 'Update'} ${action.path}  (${action.summary})`)

/** Refuse names that are neither a pack nor an opt-in guard, which are asked for the same way. */
export const assertPacks = (names: readonly string[], { required = false }: { required?: boolean } = {}): void => {
  const unknown = names.filter(name => !getPack(name) && !getGuard(name)?.optIn)

  if (unknown.length === 0 && !(required && names.length === 0)) return

  const problem =
    unknown.length === 0 ? 'Which pack?' : `Unknown pack${unknown.length === 1 ? '' : 's'}: ${unknown.join(', ')}.`

  throw new Error(`${problem} Packs: ${PACKS.map(pack => pack.name).join(', ')}.`)
}

/**
 * Pin what a plan chose in a new pawl.config.ts. A policy file the user wrote is never edited:
 * a note says what to add to it instead. `written` is the content of one a migration has just
 * written, which takes the choice like a new file does.
 */
export const planPolicyFile = (
  root: string,
  pinned: PolicyInput,
  notes: string[],
  written?: PolicyInput
): SetupAction | undefined => {
  if (Object.keys(pinned).length === 0) return undefined

  const file = written ? undefined : findConfigFile(root)

  if (file) {
    notes.push(
      `Add ${JSON.stringify(pinned)} to ${toPosix(relative(root, file))}. Pawl does not edit a policy file you wrote.`
    )

    return undefined
  }

  return {
    path: 'pawl.config.ts',
    kind: written ? 'update' : 'create',
    summary: Object.entries(pinned)
      .map(([key, value]) => `${key}: ${toList(value as string | string[]).join(', ')}`)
      .join('; '),
    apply: () => writeText(join(root, 'pawl.config.ts'), policyFile({ ...written, ...pinned }))
  }
}

/** Merge settings into a JSON file, creating it when it is missing. A file with comments is left alone. */
export const planJsonMerge = (
  root: string,
  file: string,
  patch: JsonRecord,
  summary: string,
  notes: string[]
): SetupAction | undefined => {
  const path = join(root, file)

  if (!existsSync(path)) return { path: file, kind: 'create', summary, apply: () => writeJson(path, patch) }

  const { value, hasComments } = readJsonc<JsonRecord>(path)

  if (!value || hasComments) {
    notes.push(`${file} has comments or could not be read, so pawl left it alone.`)

    return undefined
  }

  const merged = mergeDeep(value, patch)

  return sameJson(merged, value)
    ? undefined
    : { path: file, kind: 'update', summary, apply: () => writeJson(path, merged) }
}

/**
 * What to say about an .eslintrc file. ESLint 9 and later read flat config only, and `pawl migrate`
 * reads flat config only, so the file's rules reach pawl through @eslint/migrate-config and then
 * `pawl migrate`, or not at all.
 */
export const legacyNote = (file: string, replaced: boolean, migrated: boolean): string => {
  if (migrated)
    return `${file} is a legacy ESLint config. Its rules are in the policy now, so you can remove the file when you are ready.`

  return replaced
    ? `${file} is a legacy ESLint config, which ESLint no longer reads now that eslint.config.js is there. Its rules were not carried over. To keep them, move the generated eslint.config.js and any generated pawl.config.ts aside. Run "npx @eslint/migrate-config ${file}", review the flat config, then run "pawl migrate".`
    : `${file} is a legacy ESLint config, which pawl does not run. To carry its rules into the policy, convert it with "npx @eslint/migrate-config ${file}" and run "pawl migrate" in place of "pawl init", or remove ESLint and the file when you are ready.`
}

/**
 * Where setup keeps a copy of a config file before it rewrites one. The copies belong to one clone,
 * never to the repository. The engines skip them with the rest of `.pawl`.
 */
export const BACKUPS_IGNORE = '.pawl/backups/'

/**
 * Names in the backups folder to ask the .gitignore about: one as pawl writes them
 * (`biome-<sha256>.json`, see `biomeWrite`), and one no line names, with no extension, so only a
 * line for the folder or for every file in it covers both. A line such as `biome.json` or
 * `*.json` covers some backups at most, not the folder, so it does not count.
 */
const BACKUP_PROBES = [`.pawl/backups/biome-${'0'.repeat(64)}.json`, '.pawl/backups/pawl-backup-probe']

/**
 * True when git keeps the whole backups folder out: the folder itself or `.pawl` is ignored, which
 * git never looks inside again, or every file in it is, as with `.pawl/backups/**`. The last line
 * that matches decides, and a `!` line takes a path back in.
 */
const backupsIgnored = (root: string): boolean => {
  // One read of the .gitignore for every path asked about; no git process runs.
  const listed = gitignoreMatcher(root)

  return listed('.pawl') || listed('.pawl/backups') || BACKUP_PROBES.every(probe => listed(probe))
}

/**
 * Add `.pawl/backups/` to the root .gitignore when no line there covers it yet. Pawl appends the one
 * line and leaves every other line as it is. A .gitignore that takes `.pawl` back in with a `!`
 * line is the user's choice, and is left alone with a note. Outside a git repository, with no
 * .gitignore, nothing is planned.
 */
export const planBackupsIgnore = (root: string, git: boolean, notes: string[]): SetupAction | undefined => {
  const path = join(root, '.gitignore')
  const exists = existsSync(path)

  if ((!exists && !git) || backupsIgnored(root)) return undefined

  if (gitignorePatterns(root).some(pattern => pattern.startsWith('!') && pattern.includes('.pawl'))) {
    notes.push(
      `.gitignore takes .pawl back in, so pawl left it alone. Add ${BACKUPS_IGNORE} to it to keep config backups out of git.`
    )

    return undefined
  }

  return {
    path: '.gitignore',
    kind: exists ? 'update' : 'create',
    summary: 'keep config backups out of git',
    apply: () => {
      // Read again: the file may have changed since the plan was made.
      if (backupsIgnored(root)) return

      const text = existsSync(path) ? readFileSync(path, 'utf8') : ''
      const eol = text.includes('\r\n') ? '\r\n' : '\n'
      const gap = text === '' || text.endsWith('\n') ? '' : eol

      writeText(path, `${text}${gap}${BACKUPS_IGNORE}${eol}`)
    }
  }
}
