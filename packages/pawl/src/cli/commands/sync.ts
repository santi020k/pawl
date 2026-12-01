/** `pawl sync`: rewrite the engine config files after the policy changed. */

import { EXIT_OK } from '../../check/result.ts'
import { GENERATED_FILE } from '../../engines/generated.ts'
import { recordGenerated } from '../../setup/generated.ts'
import { formatWritten } from '../../setup/init.ts'
import { describeActions } from '../../setup/plan.ts'
import { planSync } from '../../setup/sync.ts'
import type { Flags } from '../args.ts'
import { terminal } from '../audience.ts'
import { endDryRun, out } from '../io.ts'

export const runSync = async (root: string, flags: Pick<Flags, 'dry-run'> = {}): Promise<number> => {
  const { actions, notes, tools, record } = await planSync(root)
  const { rich, style, sym } = terminal()
  const done = (text: string): string => (rich ? `${style.accent(sym.tick)} ${text}` : text)
  const upToDate =
    tools.biome || tools.formatter === 'prettier'
      ? 'Config files are up to date.'
      : 'ESLint reads the policy live, so there is nothing to sync.'

  if (flags['dry-run']) {
    // The record comes last, as sync writes it after the files it describes.
    const writes = record ? [...actions, record] : actions

    for (const line of describeActions(writes)) out(line)

    if (writes.length === 0 && notes.length === 0) out(done(upToDate))

    endDryRun(notes, writes.length > 0 || notes.length === 0)

    return EXIT_OK
  }

  for (const action of actions) {
    action.apply()
    out(done(`${action.kind === 'create' ? 'Wrote' : 'Updated'} ${action.path}`))
  }

  if (tools.biome) {
    await formatWritten(
      root,
      actions.map(action => action.path)
    )
  }

  const recorded = await recordGenerated(root)

  if (recorded) out(done(`${recorded === 'create' ? 'Wrote' : 'Updated'} ${GENERATED_FILE}`))

  if (actions.length === 0 && notes.length === 0) out(done(upToDate))

  for (const note of notes) out(rich ? `${style.cyan(sym.info)} ${note}` : `Note: ${note}`)

  return EXIT_OK
}
