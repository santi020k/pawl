// A check that will not run a typed engine must not load the project's TypeScript to inspect it.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { check } from '../src/check/check.ts'
import { outsideTsconfigSync } from '../src/engines/eslint/default-project.ts'
import { eslint as eslintEngine } from '../src/engines/eslint/engine.ts'
import { oxlint as oxlintEngine } from '../src/engines/oxlint/engine.ts'
import { loadPolicy } from '../src/policy/load.ts'
import { loadProject } from '../src/policy/project.ts'
import { detect } from '../src/project/detect.ts'
import { workspaceUnbuilt } from '../src/project/unbuilt.ts'
import { planOxlintConfig } from '../src/setup/engine-configs.ts'
import { applyPlan } from '../src/setup/plan.ts'
import { link, linkTypescript, project } from './helpers.ts'

vi.mock('../src/engines/eslint/default-project.ts', async importOriginal => {
  const real = await importOriginal<typeof import('../src/engines/eslint/default-project.ts')>()

  return { ...real, outsideTsconfigSync: vi.fn(real.outsideTsconfigSync) }
})

vi.mock('../src/project/unbuilt.ts', async importOriginal => {
  const real = await importOriginal<typeof import('../src/project/unbuilt.ts')>()

  return { ...real, workspaceUnbuilt: vi.fn(real.workspaceUnbuilt) }
})

/** A workspace whose app imports a package with no built types, and a root config no tsconfig includes. */
const workspace = (files: Record<string, string | object> = {}): string => {
  const root = project({
    'package.json': { name: 'repo', private: true, type: 'module' },
    'pnpm-workspace.yaml': 'packages:\n  - apps/*\n  - packages/*\n',
    'tsconfig.json': { compilerOptions: { strict: true, noEmit: true }, include: ['apps', 'packages'] },
    'pawl.config.json': { engine: 'eslint', formatter: 'biome' },
    // A config ESLint can load, so the check gets past formatter ownership to running ESLint.
    'eslint.config.js': 'export default []\n',
    'vite.config.ts': 'export default {}\n',
    'apps/web/package.json': { name: '@acme/web', private: true, dependencies: { '@acme/core': 'workspace:*' } },
    'apps/web/src/index.ts': "import { core } from '@acme/core'\n\nexport const value = core\n",
    'packages/core/package.json': { name: '@acme/core', types: './dist/index.d.ts', main: './dist/index.js' },
    'packages/core/src/index.ts': 'export const core = 1\n',
    ...files
  })

  linkTypescript(root)

  return root
}

const codes = (issues: readonly { code: string }[]): string[] => issues.map(issue => issue.code)

/** True when nothing loaded the project's TypeScript to place root configs or find unbuilt packages. */
const loadedNoTypescript = (): boolean =>
  vi.mocked(outsideTsconfigSync).mock.calls.length === 0 && vi.mocked(workspaceUnbuilt).mock.calls.length === 0

describe('the inspection of a typed engine in a workspace', { timeout: 60_000 }, () => {
  beforeEach(() => {
    vi.mocked(outsideTsconfigSync).mockClear()
    vi.mocked(workspaceUnbuilt).mockClear()
  })

  it('loads no TypeScript and reports nothing for ESLint when the caller will not run it', async () => {
    const root = workspace()

    link(root, { eslint: true })

    const loaded = await loadProject(root)

    expect(eslintEngine.inspect(loaded, { runs: false })).toEqual({ runnable: false, issues: [] })
    expect(loadedNoTypescript()).toBe(true)

    // When ESLint runs, the inspection places the root configs and stops it for the unbuilt package.
    expect(codes(eslintEngine.inspect(loaded, { runs: true }).issues)).toEqual(['workspace-unbuilt'])
    expect(codes(eslintEngine.inspect(loaded).issues)).toEqual(['workspace-unbuilt'])
    expect(outsideTsconfigSync).toHaveBeenCalled()
    expect(workspaceUnbuilt).toHaveBeenCalled()
  })

  it('is skipped by a check that stops before the engines, as when ESLint cannot load its config', async () => {
    const root = workspace({ 'eslint.config.js': 'export default [\n' })

    link(root, { eslint: true })

    const result = await check({ root })

    expect(codes(result.setup)).toContain('engine-failed')
    expect(codes(result.setup)).not.toContain('workspace-unbuilt')
    expect(loadedNoTypescript()).toBe(true)
  })

  it('is skipped by a check with no file for the engines', async () => {
    const root = workspace()

    link(root, { eslint: true })

    const result = await check({ root, files: [] })

    expect(codes(result.setup)).not.toContain('workspace-unbuilt')
    expect(loadedNoTypescript()).toBe(true)
  })

  it('still stops a check that runs ESLint', async () => {
    const root = workspace()

    link(root, { eslint: true })

    const result = await check({ root })

    expect(codes(result.setup)).toContain('workspace-unbuilt')
    expect(outsideTsconfigSync).toHaveBeenCalled()
  })

  it('loads no TypeScript for Oxlint without its config or when the caller will not run it', async () => {
    const root = workspace({ 'pawl.config.json': { engine: 'oxlint' } })

    link(root, { tsgolint: true })

    expect(codes(oxlintEngine.inspect(await loadProject(root)).issues)).toEqual(['oxlint-config-missing'])
    expect(loadedNoTypescript()).toBe(true)

    const action = planOxlintConfig(root, await loadPolicy(root), detect(root))

    if (action) applyPlan({ actions: [action] })

    const loaded = await loadProject(root)

    expect(codes(oxlintEngine.inspect(loaded, { runs: false }).issues)).toEqual([])
    expect(loadedNoTypescript()).toBe(true)

    expect(codes(oxlintEngine.inspect(loaded).issues)).toEqual(['workspace-unbuilt'])
    expect(workspaceUnbuilt).toHaveBeenCalled()
  })
})
