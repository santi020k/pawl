import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { loadProject } from '../policy/project.ts'
import { idlePacksIssue, type Toolset } from '../project/toolset.ts'
import { planEngineConfigs } from './engine-configs.ts'
import { planRecord } from './generated.ts'
import { BACKUPS_IGNORE, type PlannedWrite, planBackupsIgnore, type SetupPlan } from './plan.ts'

export interface SyncPlan extends SetupPlan {
  /** The tools the config files were planned for. */
  tools: Toolset
  /**
   * How `.pawl/generated.json`, the record of what sync wrote, changes after the writes, or
   * undefined when it stays as it is. `recordGenerated` writes it, after the config files.
   */
  record: PlannedWrite | undefined
}

/**
 * Work out what `pawl sync` rewrites: the engine config files that are missing or out of date
 * with the policy. ESLint reads the policy each time it starts, so it has no file to sync. When
 * sync keeps backups, the .gitignore gets a line for them.
 */
export const planSync = async (root: string): Promise<SyncPlan> => {
  const project = await loadProject(root)
  const { policy, detection, tools } = project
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
    tools,
    record: planRecord(project, actions, ignore ? [ignore] : [])
  }
}
