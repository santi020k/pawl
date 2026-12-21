import type { Project } from '../../policy/project.ts'
import { policyListing } from '../../project/files.ts'
import { ignoreMatcher } from '../../project/ignores.ts'
import { toolkitDir, toolkitRoots } from '../../project/toolkit.ts'
import { unbuiltIssue as issueFor, workspaceUnbuilt } from '../../project/unbuilt.ts'
import type { SetupIssue } from '../../types.ts'
import { installedVersion } from '../../utils/semver.ts'
import { PEER_RANGES } from '../../version.ts'
import type { Engine, EngineState } from '../engine.ts'
import { outsideTsconfigSync, splitDefaultProject } from './default-project.ts'
import { isUntypedToolConfig, planNeedsTypes } from './plan.ts'
import { eslintInstalled, eslintVersion, runEslint } from './run.ts'

/**
 * ESLint runs rules that read type information, as its plan decides (see `planNeedsTypes`): a pack
 * that reads types, or a typescript-eslint rule the policy turns on that no fast linter runs.
 */
export const typedLinting = (project: Project): boolean =>
  project.tools.eslint &&
  project.detection.typescript &&
  planNeedsTypes(project) &&
  installedVersion(project.root, 'typescript-eslint', toolkitDir(project.root)) !== undefined

/**
 * The setup problem for workspace packages whose types are not built yet. Type-aware rules would
 * read each of them as `any` and report thousands of no-unsafe-* findings, so ESLint does not run.
 */
export const unbuiltIssue = (project: Project): SetupIssue | undefined => {
  if (project.detection.workspace.packages.length === 0 || !typedLinting(project)) return undefined

  const { root, policy, detection } = project
  const ignored = ignoreMatcher(root, policy, detection.ignores)
  // The root config files ESLint lints untyped: past the default project's limit, or not placed.
  const { untyped, undecided } = splitDefaultProject(outsideTsconfigSync(root, toolkitRoots(root)), ignored)
  const overflow = new Set([...untyped, ...undecided])

  return issueFor(
    'ESLint',
    workspaceUnbuilt(root, detection.workspace, 'ESLint', {
      ignored,
      // ESLint lints these without types, so their imports read no package's types.
      untyped: file => isUntypedToolConfig(file) || overflow.has(file),
      // Under `gitignore: false` ESLint checks what the .gitignore lists, so the scan reads it too.
      listing: policyListing(root, policy, detection.ignores)
    })
  )
}

const inspect = (project: Project, { runs }: { runs: boolean } = { runs: true }): EngineState => {
  // Whether the workspace is built only matters to a run: a skipped ESLint loads no TypeScript.
  if (!runs) return { runnable: false, issues: [] }

  const unbuilt = unbuiltIssue(project)

  return unbuilt ? { runnable: false, issues: [unbuilt] } : { runnable: true, issues: [] }
}

/**
 * ESLint lints, or runs next to Biome or Oxlint for what only a plugin can check.
 * Its flat config is built from the policy each time it starts, so there is no file to fall out of date.
 */
export const eslint: Engine = {
  name: 'eslint',
  packageName: 'eslint',
  range: PEER_RANGES.eslint,
  active: tools => tools.eslint,
  installed: eslintInstalled,
  version: eslintVersion,
  missing: {
    code: 'eslint-missing',
    message: 'This project is set up to run ESLint, but ESLint is not installed.',
    fix: 'Add @santi020k/pawl-eslint, which brings ESLint and the plugins of the packs, to devDependencies, or add eslint itself.'
  },
  inspect,
  run: runEslint
}
