/**
 * Writing `.pawl/generated.json`, the record of what `sync` and `init` wrote, after they have
 * written the config files. See `engines/generated.ts` for what it holds and how the check reads it.
 */

import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { biomeContextFor, checkBiomeConfig, checkRuleFiles } from '../engines/biome/state.ts'
import { GENERATED_FILE, generatedRecord } from '../engines/generated.ts'
import { checkOxlintConfig, oxlintContextFor } from '../engines/oxlint/config.ts'
import { checkPrettierConfig } from '../engines/prettier/config.ts'
import { loadProject, type Project } from '../policy/project.ts'
import { OXLINT_CONFIG_FILE } from '../project/config-files.ts'
import { unsafePawlDirectory, writeText } from '../utils/fs.ts'
import type { PlannedWrite } from './plan.ts'

/** What a dry run says the record is for. */
const SUMMARY = 'which pawl wrote the config files, and from what, so a later pawl can tell its update from an edit'

/** The engine config files pawl writes that are in line with the policy now. */
const generatedFiles = ({ root, policy, detection, tools }: Project): string[] => {
  const files: string[] = []

  if (tools.biome) {
    const context = biomeContextFor(root, policy, detection, tools)
    const config = checkBiomeConfig(root, policy, context)

    if (config.status === 'ok' && config.file) files.push(config.file)

    files.push(...checkRuleFiles(root, policy, context).flatMap(state => (state.status === 'ok' ? [state.file] : [])))
  }

  if (tools.linter === 'oxlint' && checkOxlintConfig(root, policy, oxlintContextFor(detection, root)).status === 'ok')
    files.push(OXLINT_CONFIG_FILE)

  if (tools.formatter === 'prettier') {
    const prettier = checkPrettierConfig(root, policy)

    if (prettier.status === 'ok' && prettier.file) files.push(prettier.file)
  }

  return files
}

/**
 * Refuse to write the record anywhere but a plain file in a plain `.pawl` folder inside the
 * project, as for pawl's other records: a link there could make the write land outside it.
 */
const assertDestination = (root: string): void => {
  if (unsafePawlDirectory(root))
    throw new Error(`.pawl is not a plain folder inside the project. Pawl left ${GENERATED_FILE} unwritten.`)

  const stat = lstatSync(join(root, GENERATED_FILE), { throwIfNoEntry: false })

  if (stat && (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1))
    throw new Error(`${GENERATED_FILE} is not a plain file. Pawl left it unchanged.`)
}

const recordExists = (root: string): boolean =>
  lstatSync(join(root, GENERATED_FILE), { throwIfNoEntry: false }) !== undefined

/** The record as pawl writes it: sorted file names and no dates, so it does not churn. */
const recordText = (project: Project, files: readonly string[]): string =>
  `${JSON.stringify(generatedRecord(project, files), null, 2)}\n`

/**
 * What `--dry-run` lists for the record: written, updated, or left alone. `configs` are the config
 * writes of the plan, and `others` its other writes that can change what the record holds, such as
 * the policy file `init` writes or the .gitignore. When the plan writes any of them the record is
 * rewritten after them; when it writes none, the record is compared with the files as they are.
 * Throws, as the write would, when the record cannot be written safely.
 */
export const planRecord = (
  project: Project,
  configs: readonly PlannedWrite[],
  others: readonly PlannedWrite[] = []
): PlannedWrite | undefined => {
  const { root } = project
  const files = generatedFiles(project)
  const exists = recordExists(root)

  // A project with no config file to record, such as one ESLint lints alone, gets no record.
  if (files.length === 0 && configs.length === 0 && !exists) return undefined

  assertDestination(root)

  const planned: PlannedWrite = { path: GENERATED_FILE, kind: exists ? 'update' : 'create', summary: SUMMARY }

  if (!exists || configs.length > 0 || others.length > 0) return planned

  return recordText(project, files) === readFileSync(join(root, GENERATED_FILE), 'utf8') ? undefined : planned
}

/**
 * Record which pawl wrote the config files, from what, and what they hold, in `.pawl/generated.json`,
 * so a check after a pawl update can tell the files the update made stale from the ones someone
 * edited or a policy change left behind. Run after `sync` or `init` has written and formatted them.
 * Only files in line with the policy are recorded. The record is written when it changes. Returns
 * how the file was written, or undefined when it was left as it was. Throws when `.pawl` or the
 * record is not a plain folder and file inside the project.
 */
export const recordGenerated = async (root: string): Promise<'create' | 'update' | undefined> => {
  const project = await loadProject(root)
  const files = generatedFiles(project)

  if (files.length === 0 && !recordExists(root)) return undefined

  assertDestination(root)

  const path = join(root, GENERATED_FILE)
  const before = existsSync(path) ? readFileSync(path, 'utf8') : undefined
  const text = recordText(project, files)

  if (text === before) return undefined

  writeText(path, text)

  return before === undefined ? 'create' : 'update'
}
