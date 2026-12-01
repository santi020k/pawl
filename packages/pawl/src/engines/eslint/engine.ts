import { type Project } from '../../policy/project.ts'
import { describeUnbuilt, unbuiltWorkspacePackages } from '../../project/unbuilt.ts'
import { type SetupIssue } from '../../types.ts'
import { installedVersion } from '../../utils/semver.ts'
import { PEER_RANGES } from '../../version.ts'
import { type Engine, type EngineState } from '../engine.ts'
import { eslintInstalled, eslintVersion, runEslint } from './run.ts'

/**
 * ESLint runs the TypeScript pack, whose rules read type information: the policy names the pack,
 * or ESLint is the linter of a TypeScript project, which switches it on by itself.
 */
export const typedLinting = ({ root, policy, detection, tools }: Project): boolean =>
  tools.eslint &&
  detection.typescript &&
  (policy.packs.some(entry => entry === 'typescript' || entry.startsWith('typescript/')) ||
    tools.linter === 'eslint') &&
  installedVersion(root, 'typescript-eslint') !== undefined

/**
 * The setup problem for workspace packages whose types are not built yet. Type-aware rules would
 * read each of them as `any` and report thousands of no-unsafe-* findings, so ESLint does not run.
 */
export const unbuiltIssue = (project: Project): SetupIssue | undefined => {
  if (project.detection.workspace.packages.length === 0 || !typedLinting(project)) return undefined

  const unbuilt = unbuiltWorkspacePackages(project.root, project.detection.workspace.packages)

  if (unbuilt.length === 0) return undefined

  return {
    code: 'workspace-unbuilt',
    message: `ESLint did not run: its type-aware rules need the types of workspace packages that are not built yet, and would report every use of them as \`any\`. Missing: ${describeUnbuilt(unbuilt)}.`,
    fix: `Build these packages first (${unbuilt.map(({ name }) => name).join(', ')}), then check again.`
  }
}

const inspect = (project: Project): EngineState => {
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
    fix: 'Add eslint to devDependencies.'
  },
  inspect,
  run: runEslint
}
