import { ESLint, type Rule } from 'eslint'
import { describe, expect, it } from 'vitest'
import { eslintPlan, mergeLayers } from '../src/index.ts'
import { pluginRoot } from './fixtures/eslint/plugins.ts'
import { project } from './helpers.ts'

const locked = mergeLayers([
  {
    source: '@santi020k/pawl-policy',
    input: {
      rules: { 'unused-imports/no-unused-imports': 'error', 'no-only-tests/no-only-tests': 'error' },
      locked: ['unused-imports/no-unused-imports', 'no-only-tests/no-only-tests', 'no-debugger']
    }
  }
])

const astroProject = (): string =>
  project({
    'package.json': { name: 'astro-fixture', type: 'module', dependencies: { astro: '7.0.0' } },
    'src/index.js': 'import { unused } from "./value.js"\nexport const value = 1\n',
    'src/value.js': 'export const unused = 1\n'
  })

describe('locked rules a fast linter enforces', () => {
  it('leaves them to Biome when the project has no ESLint plugin for them', async () => {
    const plan = await eslintPlan({
      root: astroProject(),
      policy: locked,
      biomeActive: true,
      typescript: false,
      technologies: ['astro'],
      dependencies: ['astro'],
      pluginRoots: [pluginRoot]
    })

    expect(plan.notEnforced.filter(item => item.required)).toEqual([])
    expect(plan.coveredByBiome).toEqual(
      expect.arrayContaining(['unused-imports/no-unused-imports', 'no-only-tests/no-only-tests'])
    )
  })

  it('holds the floor on the files only ESLint reads, and leaves the scripts to Biome', async () => {
    const root = astroProject()
    const rule: Rule.RuleModule = {
      create: context => ({ Program: node => context.report({ node, message: 'Locked floor ran.' }) })
    }
    const plan = await eslintPlan({
      root,
      policy: locked,
      biomeActive: true,
      typescript: false,
      technologies: ['astro'],
      dependencies: ['astro'],
      pluginRoots: [pluginRoot],
      baseConfig: [{ rules: { 'no-debugger': 'off' } }],
      plugins: { 'unused-imports': { rules: { 'no-unused-imports': rule } } }
    })
    const floor = plan.config.find(block => block.name === 'pawl/locked/hosts')

    expect(plan.notEnforced.filter(item => item.required)).toEqual([])
    // A shared config cannot loosen them in Astro components, which Biome does not fully lint.
    expect(floor?.files).toEqual(['**/*.astro'])
    expect(floor?.rules).toMatchObject({ 'unused-imports/no-unused-imports': 'error', 'no-debugger': 'error' })

    // Biome reports them in the scripts, so ESLint does not report them a second time.
    const reports = await new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: plan.config }).lintFiles([
      'src/index.js'
    ])

    expect(reports.flatMap(report => report.messages).map(message => message.ruleId)).not.toContain(
      'unused-imports/no-unused-imports'
    )
  })
})
