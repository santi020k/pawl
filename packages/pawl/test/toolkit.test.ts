import { mkdirSync, realpathSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { eslintPlanFor } from '../src/engines/eslint/plan.ts'
import { eslintInstalled, eslintVersion } from '../src/engines/eslint/run.ts'
import { TOOLKIT_PACKAGE, toolkitDir, toolkitPackages } from '../src/project/toolkit.ts'
import { doctor } from '../src/report/doctor.ts'
import { planInit } from '../src/setup/init.ts'
import { planUpgrade } from '../src/setup/upgrade.ts'
import { pluginRoot } from './fixtures/eslint/plugins.ts'
import { link, PACKAGE_ROOT, project, write } from './helpers.ts'

/**
 * A project laid out the way pnpm installs it: the project lists only its policy, and the policy's
 * dependency, the ESLint toolkit, sits in the store with ESLint and a plugin beside it.
 */
const throughPolicy = (): string => {
  const root = project({
    'package.json': { name: 'consumer', type: 'module', devDependencies: { '@acme/pawl-policy': '1.0.0' } },
    'pawl.config.json': { extends: '@acme/pawl-policy', packs: ['jsonc'] },
    'eslint.config.js':
      "import { eslint } from '@santi020k/pawl'\nexport default eslint({ root: import.meta.dirname })\n",
    'data.json': '{ "a": 1 }\n',
    'store/node_modules/@acme/pawl-policy/package.json': {
      name: '@acme/pawl-policy',
      version: '1.0.0',
      type: 'module',
      exports: './index.js',
      dependencies: { [TOOLKIT_PACKAGE]: '1.0.0' }
    },
    'store/node_modules/@acme/pawl-policy/index.js': "export default { rules: { 'no-debugger': 'error' } }\n",
    [`store/node_modules/${TOOLKIT_PACKAGE}/package.json`]: {
      name: TOOLKIT_PACKAGE,
      version: '1.0.0',
      dependencies: { eslint: '*', 'eslint-plugin-jsonc': '*' }
    }
  })

  link(root)
  mkdirSync(join(root, 'node_modules/@acme'), { recursive: true })
  symlinkSync(join(root, 'store/node_modules/@acme/pawl-policy'), join(root, 'node_modules/@acme/pawl-policy'))
  symlinkSync(join(PACKAGE_ROOT, 'node_modules/eslint'), join(root, 'store/node_modules/eslint'))
  symlinkSync(
    join(pluginRoot, 'node_modules/eslint-plugin-jsonc'),
    join(root, 'store/node_modules/eslint-plugin-jsonc')
  )

  return root
}

describe('the ESLint toolkit', () => {
  it('is found through the policy package that depends on it', () => {
    const root = throughPolicy()

    expect(toolkitDir(root)).toBe(realpathSync(join(root, 'store/node_modules', TOOLKIT_PACKAGE)))
    expect([...toolkitPackages(root)].sort()).toEqual([TOOLKIT_PACKAGE, 'eslint', 'eslint-plugin-jsonc'].sort())
  })

  it('gives ESLint and the plugins of the packs to a project that lists neither', async () => {
    const root = throughPolicy()

    expect(eslintInstalled(root)).toBe(true)
    expect(eslintVersion(root)).toMatch(/^\d+\./)

    const plan = await eslintPlanFor(root)

    expect(plan.activePacks).toContain('jsonc')
    expect(plan.notEnforced).toEqual([])
  })

  it('is not there for a project without it', () => {
    const root = project({ 'package.json': { name: 'plain' } })

    expect(toolkitDir(root)).toBeUndefined()
    expect([...toolkitPackages(root)]).toEqual([])
  })

  it('checks the version of the ESLint executable selected through the toolkit', async () => {
    const root = throughPolicy()
    const report = await doctor(root)

    expect(report.engines.eslint?.installed).toBe(true)
    expect(report.compatibility.find(entry => entry.name === 'eslint')).toMatchObject({
      installed: eslintVersion(root),
      ok: true
    })
  })

  it('reports an outdated toolkit ESLint until the project installs a compatible version', async () => {
    const root = project({
      'package.json': { name: 'consumer' },
      'pawl.config.json': { engine: 'eslint' },
      [`node_modules/${TOOLKIT_PACKAGE}/package.json`]: { name: TOOLKIT_PACKAGE, dependencies: { eslint: '*' } },
      [`node_modules/${TOOLKIT_PACKAGE}/node_modules/eslint/package.json`]: {
        name: 'eslint',
        version: '8.57.0',
        bin: 'bin.js'
      },
      [`node_modules/${TOOLKIT_PACKAGE}/node_modules/eslint/bin.js`]: ''
    })

    expect((await doctor(root)).problems.join('\n')).toContain('eslint 8.57.0 is not a version pawl works with')
    expect((await planUpgrade(root)).upgrades).toContainEqual(
      expect.objectContaining({ name: 'eslint', installed: '8.57.0', spec: 'eslint@9' })
    )

    link(root, { eslint: true })
    expect((await doctor(root)).compatibility.find(entry => entry.name === 'eslint')).toMatchObject({
      installed: eslintVersion(root),
      ok: true
    })
    expect((await planUpgrade(root)).upgrades.some(entry => entry.name === 'eslint')).toBe(false)
  })

  it('is what init installs in place of the plugins of the packs, once', async () => {
    const root = project({ 'package.json': { name: 'fresh', type: 'module' }, 'index.js': 'export const a = 1\n' })

    link(root)
    const plan = await planInit({ root, packs: ['astro', 'vitest'] })

    expect(plan.packages).toContain(TOOLKIT_PACKAGE)
    expect(plan.packages).not.toContain('eslint-plugin-astro')
    expect(plan.packages).not.toContain('@vitest/eslint-plugin')
  })

  it('counts as installed when init looks at what the project has', async () => {
    const root = throughPolicy()

    write(root, { 'index.js': 'export const a = 1\n' })
    const plan = await planInit({ root, packs: ['jsonc'] })

    expect(plan.packages).not.toContain('eslint')
    expect(plan.packages).not.toContain('eslint-plugin-jsonc')
    expect(plan.packages).not.toContain(TOOLKIT_PACKAGE)
  })
})
