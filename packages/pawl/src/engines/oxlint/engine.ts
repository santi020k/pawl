import { OXLINT_CONFIG_FILE } from '../../project/config-files.ts'
import { policyListing } from '../../project/files.ts'
import { ignoreMatcher } from '../../project/ignores.ts'
import { unbuiltIssue, workspaceUnbuilt } from '../../project/unbuilt.ts'
import { PEER_RANGES } from '../../version.ts'
import type { Engine } from '../engine.ts'
import { outdatedIssue } from '../generated.ts'
import { checkOxlintConfig, oxlintContextFor, TYPE_AWARE_PACKAGE, tsgolintInstalled } from './config.ts'
import { oxlintInstalled, oxlintVersion, runOxlint } from './run.ts'

/** Oxlint lints, when the policy names it. */
export const oxlint: Engine = {
  name: 'oxlint',
  packageName: 'oxlint',
  range: PEER_RANGES.oxlint,
  active: tools => tools.linter === 'oxlint',
  installed: oxlintInstalled,
  version: oxlintVersion,
  missing: {
    code: 'oxlint-missing',
    message: 'This project lints with Oxlint, but Oxlint is not installed.',
    fix: 'Add oxlint to devDependencies.'
  },
  inspect: (project, { runs, changed } = { runs: true }) => {
    const { root, policy, detection } = project
    const context = oxlintContextFor(detection, root)
    const config = checkOxlintConfig(root, policy, context)
    // The config asks Oxlint for type information, which it cannot get without the package.
    const tsgolintMissing = context.typeAware === true && !tsgolintInstalled(root)
    const issues = config.issue ? [config.issue] : []

    if (config.issue?.code === 'oxlint-config-stale')
      issues[0] = outdatedIssue(project, OXLINT_CONFIG_FILE, config.issue, changed)

    if (tsgolintMissing) {
      issues.push({
        code: 'tsgolint-missing',
        message: `This project depends on ${TYPE_AWARE_PACKAGE}, but it is not installed, so Oxlint cannot run the rules that need type information.`,
        fix: 'Install the dependencies.'
      })
    }

    // With oxlint-tsgolint, Oxlint's type-aware rules read unbuilt workspace packages as `any`, as
    // ESLint's do, so it does not run either. Like the language service, oxlint-tsgolint reads the
    // sources of referenced projects, so the same packages count for both. Only for a run: a skipped
    // Oxlint, or one without its config, loads no TypeScript to find them.
    const unbuilt =
      runs &&
      config.status !== 'missing' &&
      context.typeAware === true &&
      !tsgolintMissing &&
      detection.workspace.packages.length > 0
        ? unbuiltIssue(
            'Oxlint',
            workspaceUnbuilt(root, detection.workspace, 'Oxlint', {
              // oxlint-tsgolint type-checks tool config files too, so only the ignores apply.
              ignored: ignoreMatcher(root, policy, detection.ignores),
              // Under `gitignore: false` Oxlint checks what the .gitignore lists, so the scan reads it too.
              listing: policyListing(root, policy, detection.ignores)
            })
          )
        : undefined

    if (unbuilt) issues.push(unbuilt)

    return {
      config: OXLINT_CONFIG_FILE,
      status: config.status,
      runnable: !tsgolintMissing && !unbuilt && config.status !== 'missing',
      issues
    }
  },
  run: runOxlint
}
