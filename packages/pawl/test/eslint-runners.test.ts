import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'
import { eslintPlan, eslintPlanFor, mergeLayers } from '../src/index.ts'
import { playwright, pluginRoot, vitest } from './fixtures/eslint/plugins.ts'
import { project } from './helpers.ts'

const prepare = async () => {
  const root = project({ 'package.json': { name: 'mixed-runners', type: 'module' } })
  const policy = mergeLayers([
    {
      source: 'repo',
      input: {
        packs: ['vitest', 'playwright'],
        testRunners: { vitest: ['tests/unit/**'], playwright: ['tests/browser/**'], node: ['tests/node/**'] },
        rules: { 'vitest/expect-expect': 'error', 'playwright/no-skipped-test': 'error' },
        options: { 'playwright/no-skipped-test': [{ allowConditional: { skip: true } }] },
        overrides: [
          {
            files: ['tests/browser/**'],
            rules: { 'no-restricted-syntax': 'error' },
            options: {
              'no-restricted-syntax': [
                {
                  selector:
                    "CallExpression[callee.object.name='test'][callee.property.name='skip'][arguments.0.value=true]",
                  message: 'Use a project condition instead of permanently skipping this test.'
                }
              ]
            }
          }
        ]
      }
    }
  ])
  const plan = await eslintPlan({
    root,
    policy,
    biomeActive: false,
    typescript: false,
    pluginRoots: [pluginRoot],
    plugins: { vitest, playwright }
  })
  return { root, plan, runner: new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: plan.config }) }
}

describe('explicit ESLint test runner ownership', () => {
  it('keeps Vitest assertion rules out of node:test files', async () => {
    const { runner } = await prepare()
    const node = await runner.lintText(
      "import { test } from 'node:test'; import assert from 'node:assert/strict'; test('works', () => assert.equal(1, 1));",
      { filePath: 'tests/node/example.js' }
    )
    const missing = await runner.lintText("import { test } from 'vitest'; test('missing assertion', () => {});", {
      filePath: 'tests/unit/example.js'
    })
    expect(
      node.flatMap(report => report.messages).filter(message => message.ruleId === 'vitest/expect-expect')
    ).toEqual([])
    expect(missing.flatMap(report => report.messages).some(message => message.ruleId === 'vitest/expect-expect')).toBe(
      true
    )
  })

  it('permits explicit conditional Playwright project selection while detecting skipped tests', async () => {
    const { runner } = await prepare()
    const conditional = await runner.lintText(
      "import { test } from '@playwright/test'; test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium project');",
      { filePath: 'tests/browser/selection.js' }
    )
    const disabled = await runner.lintText(
      "import { test } from '@playwright/test'; test.skip('disabled case', async () => {});",
      { filePath: 'tests/browser/disabled.js' }
    )
    expect(
      conditional
        .flatMap(report => report.messages)
        .filter(message => message.ruleId?.includes('skip') || message.ruleId?.includes('disabled'))
    ).toEqual([])
    expect(
      disabled.flatMap(report => report.messages).some(message => message.ruleId === 'playwright/no-skipped-test')
    ).toBe(true)
  })

  it('retains an explicit safeguard against permanently true Playwright skip conditions', async () => {
    const { runner } = await prepare()
    const reports = await runner.lintText("import { test } from '@playwright/test'; test.skip(true, 'disabled');", {
      filePath: 'tests/browser/disabled.js'
    })
    expect(reports.flatMap(report => report.messages).some(message => message.ruleId === 'no-restricted-syntax')).toBe(
      true
    )
  })

  it('rejects unknown or empty pack file ownership', async () => {
    const root = project()
    const options = { root, policy: mergeLayers([]), biomeActive: false, typescript: false }
    await expect(eslintPlan({ ...options, packFiles: { nonexistent: ['tests/**'] } })).rejects.toThrow(
      'Unknown packFiles'
    )
    await expect(eslintPlan({ ...options, packFiles: { vitest: [] } })).rejects.toThrow('nonempty')
  })
})

describe('node:test suites without declared test runners', () => {
  const NODE_SUITE =
    "import { test } from 'node:test'\nimport assert from 'node:assert/strict'\n\ntest('works', () => assert.equal(1, 1))\n"
  const VITEST_SUITE = "import { test } from 'vitest'\n\ntest('missing assertion', () => {})\n"

  const lint = async (input: Parameters<typeof mergeLayers>[0][number]['input']) => {
    const root = project({
      'package.json': { name: 'detected-runners', type: 'module', devDependencies: { vitest: '^4.0.0' } },
      'scripts/build.test.mjs': NODE_SUITE,
      'src/sum.test.js': VITEST_SUITE
    })
    const plan = await eslintPlanFor(root, mergeLayers([{ source: 'repo', input: { engine: 'eslint', ...input } }]), {
      pluginRoots: [pluginRoot],
      plugins: { vitest }
    })
    const runner = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: plan.config })
    const ruleIds = async (filePath: string, source: string): Promise<(string | null)[]> =>
      (await runner.lintText(source, { filePath })).flatMap(report => report.messages.map(message => message.ruleId))

    return {
      node: await ruleIds('scripts/build.test.mjs', NODE_SUITE),
      vitest: await ruleIds('src/sum.test.js', VITEST_SUITE)
    }
  }

  it('keeps Vitest rules out of files that import node:test, and on the Vitest suites', async () => {
    const { node, vitest: suite } = await lint({ packs: ['vitest'] })

    expect(node).not.toContain('vitest/no-import-node-test')
    expect(node).not.toContain('vitest/expect-expect')
    expect(suite).toContain('vitest/expect-expect')
  })

  it('keeps Vitest rules on a Vitest suite whose fixture holds a node:test file in a template', async () => {
    const suite =
      "import { test } from 'vitest'\n\nconst fixture = `\nimport { test } from 'node:test'\n`\n\ntest('missing assertion', () => { void fixture })\n"
    const root = project({
      'package.json': { name: 'fixture-runners', type: 'module', devDependencies: { vitest: '^4.0.0' } },
      'src/fixture.test.js': suite
    })
    const plan = await eslintPlanFor(
      root,
      mergeLayers([{ source: 'repo', input: { engine: 'eslint', packs: ['vitest'] } }]),
      { pluginRoots: [pluginRoot], plugins: { vitest } }
    )
    const runner = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: plan.config })
    const reports = await runner.lintText(suite, { filePath: 'src/fixture.test.js' })

    expect(reports.flatMap(report => report.messages.map(message => message.ruleId))).toContain('vitest/expect-expect')
  })

  it('lets an explicit testRunners entry decide over detection', async () => {
    // Vitest declared for every test file: the policy owns the scope, and the node:test file is Vitest's.
    const declared = await lint({ packs: ['vitest'], testRunners: { vitest: ['**/*.test.{js,mjs}'] } })

    expect(declared.node).toContain('vitest/no-import-node-test')

    // node declared for other files only: those files, not the detected ones, are kept from Vitest.
    const node = await lint({ packs: ['vitest'], testRunners: { node: ['tools/**'] } })

    expect(node.node).toContain('vitest/no-import-node-test')
    expect(node.vitest).toContain('vitest/expect-expect')
  })
})
