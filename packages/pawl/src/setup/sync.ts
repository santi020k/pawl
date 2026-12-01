import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { biomeContextFor, checkBiomeConfig, checkRuleFiles } from '../engines/biome/state.ts'
import { GENERATED_FILE, generatedRecord } from '../engines/generated.ts'
import { checkOxlintConfig, oxlintContextFor } from '../engines/oxlint/config.ts'
import { checkPrettierConfig } from '../engines/prettier/config.ts'
import { loadProject, type Project } from '../policy/project.ts'
import { OXLINT_CONFIG_FILE } from '../project/config-files.ts'
import { idlePacksIssue, type Toolset } from '../project/toolset.ts'
import { writeText } from '../utils/fs.ts'
import { planEngineConfigs } from './engine-configs.ts'
import { BACKUPS_IGNORE, planBackupsIgnore, type SetupPlan } from './plan.ts'

export interface SyncPlan extends SetupPlan {
  /** The tools the config files were planned for. */
  tools: Toolset
}

/**
 * Work out what `pawl sync` rewrites: the engine config files that are missing or out of date
 * with the policy. ESLint reads the policy each time it starts, so it has no file to sync. When
 * sync keeps backups, the .gitignore gets a line for them.
 */
export const planSync = async (root: string): Promise<SyncPlan> => {
  const { policy, detection, tools } = await loadProject(root)
  const notes: string[] = []
  const actions = planEngineConfigs(root, policy, detection, tools, notes, { updatePrettier: true })
  const backups =
    existsSync(join(root, BACKUPS_IGNORE)) || actions.some(action => action.path.startsWith(BACKUPS_IGNORE))
  const ignore = backups ? planBackupsIgnore(root, detection.git, notes) : undefined
  const idle = idlePacksIssue(policy, tools)

  if (idle) notes.push(`${idle.message} ${idle.fix ?? ''}`.trim())

  return {
    detection,
    actions: ignore ? [...actions, ignore] : actions,
    notes,
    install: undefined,
    packages: [],
    policy,
    tools
  }
}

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
 * Record which pawl wrote the config files, and what they hold, in `.pawl/generated.json`, so a
 * check after a pawl update can tell the files the update made stale from the ones someone edited.
 * Run after `sync` or `init` has written them. Only files in line with the policy are recorded. The
 * record is written when it changes, with sorted keys and no dates, so it does not churn.
 * Returns how the file was written, or undefined when it was left as it was.
 */
export const recordGenerated = async (root: string): Promise<'create' | 'update' | undefined> => {
  const project = await loadProject(root)
  const files = generatedFiles(project)
  const path = join(root, GENERATED_FILE)
  const before = existsSync(path) ? readFileSync(path, 'utf8') : undefined

  // A project with no config file to record, such as one ESLint lints alone, gets no record.
  if (files.length === 0 && before === undefined) return undefined

  const text = `${JSON.stringify(generatedRecord(root, files), null, 2)}\n`

  if (text === before) return undefined

  writeText(path, text)

  return before === undefined ? 'create' : 'update'
}
