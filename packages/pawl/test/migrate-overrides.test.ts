import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'
import { eslintPlan } from '../src/engines/eslint/plan.ts'
import { resolvePolicy } from '../src/policy/load.ts'
import { detect } from '../src/project/detect.ts'
import { expandBraces, makeIgnore } from '../src/project/ignores.ts'
import { MIGRATION_REPORT } from '../src/setup/migrate/migration.ts'
import { planMigrate } from '../src/setup/migrate/plan.ts'
import { testEnvironments } from '../src/setup/migrate/test-environments.ts'
import { applyPlan } from '../src/setup/plan.ts'
import { isRecord } from '../src/utils/json.ts'
import { link, project } from './helpers.ts'

const fixture = (config: string, files: Record<string, string | object> = {}): string => {
  const root = project({
    'package.json': { name: 'migration-scopes', type: 'module' },
    'eslint.config.js': config,
    'src/index.js': 'export const value = 1\n',
    ...files
  })

  link(root, { eslint: true })

  return root
}

/** Compare the engine's resolved values, including defaulted options, rather than policy layout. */
const resolvedRule = async (engine: ESLint, file: string, rule: string): Promise<unknown> => {
  const config: unknown = await engine.calculateConfigForFile(file)

  if (!isRecord(config)) throw new Error(`No configuration resolved for ${file}`)

  const value = isRecord(config.rules) ? config.rules[rule] : undefined

  // An explicit off and an absent rule have the same effect.
  return value === undefined || (Array.isArray(value) && value[0] === 0) ? [0] : value
}

const migrate = async (root: string, parent?: string) => {
  const before = new ESLint({ cwd: root })
  const migration = await planMigrate({ root, ...(parent === undefined ? {} : { extends: parent }) })
  const policy = await resolvePolicy(migration.policy, join(root, 'pawl.config.ts'))
  const plan = await eslintPlan({ root, policy, biomeActive: false, typescript: false })
  const after = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: plan.config })

  return { before, after, migration }
}

const expectSame = async (before: ESLint, after: ESLint, files: readonly string[], rules: readonly string[]) => {
  for (const file of files) {
    for (const rule of rules) {
      expect(await resolvedRule(after, file, rule), `${file}: ${rule}`).toEqual(await resolvedRule(before, file, rule))
    }
  }
}

describe('migration preserves ESLint file scopes', { timeout: 60_000 }, () => {
  it('keeps test exceptions without weakening source files, including files created later', async () => {
    const root = fixture(
      `export default [
  { rules: { 'no-debugger': 'error' } },
  { files: ['**/*.test.js'], rules: { 'no-debugger': 'off' } }
]\n`,
      { 'src/index.test.js': 'debugger\n' }
    )
    const { before, after, migration } = await migrate(root)

    await expectSame(
      before,
      after,
      ['src/index.js', 'src/index.test.js', 'new/feature.js', 'new/feature.test.js'],
      ['no-debugger']
    )
    applyPlan(migration)
    expect(readFileSync(join(root, MIGRATION_REPORT), 'utf8')).toContain('**/*.test.js')
    expect(readFileSync(join(root, 'eslint.config.before-pawl.js'), 'utf8')).toContain("'no-debugger': 'off'")
  })

  it('keeps runner globals in their workspace and excludes node:test suites', () => {
    const root = project({
      'package.json': { workspaces: ['packages/*'], devDependencies: { jest: '30' } },
      'src/native.test.ts': "import { test } from 'node:test'\ntest('native', () => {})\n",
      'packages/browser/package.json': { devDependencies: { cypress: '15' } },
      'packages/mixed/package.json': { devDependencies: { jest: '30', vitest: '5' } }
    })
    const scopes = testEnvironments(detect(root), ['jest', 'cypress'], true)
    const globals = (file: string) =>
      scopes
        .filter(scope => makeIgnore(scope.files.flatMap(expandBraces))(file))
        .flatMap(scope => (Array.isArray(scope.globals) ? scope.globals : Object.keys(scope.globals ?? {})))
    expect(globals('src/math.test.ts')).toContain('jest')
    expect(globals('packages/browser/src/example.cy.ts')).toContain('cy')
    for (const file of ['src/math.ts', 'src/native.test.ts', 'packages/mixed/a.test.ts', 'packages/browser/a.test.ts'])
      expect(globals(file)).toEqual([])
  })

  it('keeps Storybook extension alternatives scoped to story files', async () => {
    expect.hasAssertions()
    const { before, after } = await migrate(
      fixture(`export default [{ files: ['**/*.stories.@(js|mjs|cjs)'], rules: { 'no-alert': 'error' } }]`, {
        'src/button.stories.js': 'export const story = {}\n'
      })
    )
    await expectSame(before, after, ['src/index.js', 'src/button.stories.js', 'new/menu.stories.mjs'], ['no-alert'])
  })

  it('keeps workspace rules separate even when every package uses the same extension', async () => {
    expect.hasAssertions()

    const { before, after } = await migrate(
      fixture(
        `export default [
  { files: ['packages/a/**/*.js'], rules: { 'no-alert': 'error' } },
  { files: ['packages/b/**/*.js'], rules: { 'no-alert': 'warn' } }
]\n`,
        { 'packages/a/index.js': 'alert(1)\n', 'packages/b/index.js': 'alert(2)\n' }
      )
    )

    await expectSame(
      before,
      after,
      ['packages/a/future.js', 'packages/b/future.js', 'packages/c/future.js', 'src/index.js'],
      ['no-alert']
    )
  })

  it('preserves different options at the same severity and an explicit empty-object reset', async () => {
    expect.hasAssertions()

    const { before, after } = await migrate(
      fixture(`export default [
  { rules: { 'no-console': ['error', { allow: ['warn'] }] } },
  { files: ['scripts/**/*.js'], rules: { 'no-console': ['error', { allow: ['log'] }] } },
  { files: ['scripts/strict/**/*.js'], rules: { 'no-console': ['error', {}] } }
]\n`)
    )

    await expectSame(before, after, ['src/index.js', 'scripts/future.js', 'scripts/strict/future.js'], ['no-console'])
  })

  it('preserves the last global level when there are no scoped blocks', async () => {
    expect.hasAssertions()

    const { before, after } = await migrate(
      fixture(`export default [
  { rules: { 'no-debugger': 'error' } },
  { rules: { 'no-debugger': 'off' } }
]\n`)
    )

    await expectSame(before, after, ['src/index.js', 'future.js'], ['no-debugger'])
  })

  it('inherits global options when an override changes only the severity', async () => {
    expect.hasAssertions()

    const { before, after } = await migrate(
      fixture(`export default [
  { rules: { 'no-console': ['error', { allow: ['warn'] }] } },
  { files: ['scripts/**/*.js'], rules: { 'no-console': 'warn' } }
]\n`)
    )

    await expectSame(before, after, ['src/index.js', 'scripts/future.js'], ['no-console'])
  })

  it('preserves ESLint default options instead of adding catalog options to a scoped severity', async () => {
    expect.hasAssertions()

    const { before, after } = await migrate(
      fixture(`export default [
  { rules: { eqeqeq: 'error' } },
  { files: ['scripts/**/*.js'], rules: { eqeqeq: 'warn' } }
]\n`)
    )

    await expectSame(before, after, ['src/index.js', 'scripts/future.js'], ['eqeqeq'])
  })

  it('keeps options through a scoped rule turned off and back on with only a severity', async () => {
    expect.hasAssertions()

    const { before, after, migration } = await migrate(
      fixture(
        `export default [
  { files: ['scripts/**/*.js'], rules: { eqeqeq: ['error', 'smart'] } },
  { files: ['scripts/**/*.js'], rules: { eqeqeq: 'off' } },
  { files: ['scripts/**/*.js'], rules: { eqeqeq: 'error' } }
]\n`,
        { 'scripts/build.js': 'export const build = 1\n' }
      )
    )

    expect(await resolvedRule(before, 'scripts/future.js', 'eqeqeq')).toEqual([2, 'smart'])
    await expectSame(before, after, ['src/index.js', 'scripts/future.js'], ['eqeqeq'])
    expect(migration.leftOut.join('\n')).not.toContain('changed only their level')
  })

  it('skips the files an entry with local ignores skipped, for its raised and its lowered levels', async () => {
    const { before, after, migration } = await migrate(
      fixture(
        `export default [
  { rules: { 'no-debugger': 'error' } },
  { files: ['src/**/*.js'], ignores: ['src/generated/**'], rules: { 'no-console': 'warn', 'no-debugger': 'warn' } }
]\n`,
        { 'src/generated/out.js': 'export const out = 1\n' }
      )
    )

    expect(await resolvedRule(before, 'src/index.js', 'no-console')).toEqual(expect.arrayContaining([1]))
    expect(await resolvedRule(before, 'src/generated/out.js', 'no-debugger')).toEqual(expect.arrayContaining([2]))
    await expectSame(
      before,
      after,
      ['src/index.js', 'src/future.js', 'src/generated/out.js', 'src/generated/deep/future.js', 'lib/other.js'],
      ['no-console', 'no-debugger']
    )
    expect(migration.policy.overrides?.map(override => override.files)).toContainEqual([
      '/src/**/*.js',
      '!/src/generated/**'
    ])
    expect(migration.leftOut.join('\n')).not.toContain('skips')
  })

  it('reads a folder ignore with a trailing slash as ESLint does in an entry: it skips no file', async () => {
    expect.hasAssertions()

    const { before, after } = await migrate(
      fixture(
        `export default [
  { rules: { 'no-debugger': 'error' } },
  { files: ['**/*.js'], ignores: ['legacy/'], rules: { 'no-debugger': 'off' } }
]\n`,
        { 'legacy/old.js': 'export const old = 1\n' }
      )
    )

    await expectSame(before, after, ['src/index.js', 'legacy/old.js', 'legacy/deep/future.js'], ['no-debugger'])
  })

  it('still leaves out a lowered level where the ignores have no portable form, such as a re-inclusion', async () => {
    const { before, after, migration } = await migrate(
      fixture(
        `export default [
  { rules: { 'no-debugger': 'error' } },
  { files: ['src/**/*.js'], ignores: ['src/generated/**', '!src/generated/keep.js'], rules: { 'no-console': 'warn', 'no-debugger': 'warn' } }
]\n`,
        { 'src/generated/out.js': 'export const out = 1\n' }
      )
    )

    await expectSame(before, after, ['src/index.js', 'src/future.js', 'lib/other.js'], ['no-console'])
    // The ignored files get the raised level too; the lowered one is left out, so none is looser.
    expect(await resolvedRule(after, 'src/generated/out.js', 'no-console')).toEqual(expect.arrayContaining([1]))
    expect(await resolvedRule(after, 'src/index.js', 'no-debugger')).toEqual(expect.arrayContaining([2]))
    expect(migration.leftOut.join('\n')).toContain('looser ones (no-debugger)')
    expect(migration.leftOut.join('\n')).toContain('!src/generated/keep.js')
  })

  it('treats an ignored dot folder as real files, not code blocks inside other files', async () => {
    const { before, after, migration } = await migrate(
      fixture(
        `export default [
  { rules: { 'no-console': 'error' } },
  { files: ['**/*.js'], ignores: ['.config/**'], rules: { 'no-console': 'off' } }
]\n`,
        { '.config/tool.js': 'export const tool = 1\n' }
      )
    )

    expect(await resolvedRule(before, '.config/tool.js', 'no-console')).toEqual(expect.arrayContaining([2]))
    await expectSame(before, after, ['src/index.js', '.config/tool.js', '.config/future.js'], ['no-console'])
    expect(migration.policy.overrides?.map(override => override.files)).toContainEqual(['/**/*.js', '!/.config/**'])
    expect(migration.leftOut.join('\n')).not.toContain('code blocks inside other files')
  })

  it('keeps the old options on files an entry that changes them skipped', async () => {
    const { before, after, migration } = await migrate(
      fixture(
        `export default [
  { rules: { 'no-console': ['error', { allow: ['warn'] }] } },
  { files: ['apps/web/**/*.js'], ignores: ['apps/web/legacy/**'], rules: { 'no-console': ['error', { allow: ['log'] }] } }
]\n`,
        { 'apps/web/index.js': 'export const web = 1\n', 'apps/web/legacy/old.js': 'export const old = 1\n' }
      )
    )

    expect(await resolvedRule(before, 'apps/web/legacy/old.js', 'no-console')).toEqual([2, { allow: ['warn'] }])
    expect(await resolvedRule(before, 'apps/web/index.js', 'no-console')).toEqual([2, { allow: ['log'] }])
    await expectSame(
      before,
      after,
      ['src/index.js', 'apps/web/index.js', 'apps/web/future.js', 'apps/web/legacy/old.js', 'apps/web/legacy/new.js'],
      ['no-console']
    )
    expect(migration.leftOut.join('\n')).not.toContain('other options')
  })

  it('leaves out an options change it cannot keep from the skipped files, and says so', async () => {
    const { before, after, migration } = await migrate(
      fixture(
        `export default [
  { rules: { 'no-console': ['error', { allow: ['warn'] }], 'no-debugger': 'warn' } },
  { name: 'web', files: ['apps/web/**/*.js'], ignores: ['apps/web/legacy/**', '!apps/web/legacy/keep.js'], rules: { 'no-console': ['error', { allow: ['log'] }], 'no-debugger': 'error' } }
]\n`,
        { 'apps/web/index.js': 'export const web = 1\n', 'apps/web/legacy/old.js': 'export const old = 1\n' }
      )
    )
    const leftOut = migration.leftOut.join('\n')

    // The skipped files keep the options they had; the raised level still covers them.
    await expectSame(before, after, ['src/index.js', 'apps/web/legacy/old.js'], ['no-console'])
    expect(await resolvedRule(after, 'apps/web/legacy/old.js', 'no-debugger')).toEqual([2])
    expect(leftOut).toContain('"web" skips apps/web/legacy/**')
    expect(leftOut).toContain('gives no-console other options than those files had')
  })

  it('carries a severity change with local ignores, which keeps the options the files had', async () => {
    const { before, after, migration } = await migrate(
      fixture(
        `export default [
  { rules: { 'no-console': ['warn', { allow: ['warn'] }] } },
  { files: ['apps/web/**/*.js'], ignores: ['apps/web/legacy/**', '!apps/web/legacy/keep.js'], rules: { 'no-console': 'error' } }
]\n`,
        { 'apps/web/index.js': 'export const web = 1\n' }
      )
    )

    await expectSame(before, after, ['src/index.js', 'apps/web/index.js'], ['no-console'])
    expect(migration.leftOut.join('\n')).not.toContain('other options')
  })

  it('keeps global options through a scoped off and a scoped severity after it', async () => {
    expect.hasAssertions()

    const { before, after } = await migrate(
      fixture(`export default [
  { rules: { eqeqeq: ['error', 'smart'] } },
  { files: ['scripts/**/*.js'], rules: { eqeqeq: 'off' } },
  { files: ['scripts/**/*.js'], rules: { eqeqeq: 'warn' } }
]\n`)
    )

    expect(await resolvedRule(before, 'scripts/future.js', 'eqeqeq')).toEqual([1, 'smart'])
    await expectSame(before, after, ['src/index.js', 'scripts/future.js'], ['eqeqeq'])
  })

  it('still names options guessed before a scoped off once the rule is back on', async () => {
    const { migration } = await migrate(
      fixture(`export default [
  { rules: { eqeqeq: ['error', 'always'] } },
  { files: ['src/**/*.js'], rules: { eqeqeq: ['error', 'smart'] } },
  { files: ['**/*.js'], rules: { eqeqeq: 'off' } },
  { files: ['**/*.js'], rules: { eqeqeq: 'error' } }
]\n`)
    )

    expect(migration.leftOut.join('\n')).toContain('changed only their level')
  })

  it('inherits options when successive overrides use the same file scope', async () => {
    expect.hasAssertions()

    const { before, after } = await migrate(
      fixture(`export default [
  { rules: { 'no-console': ['error', { allow: ['warn'] }] } },
  { files: ['scripts/**/*.js'], rules: { 'no-console': ['error', { allow: ['log'] }] } },
  { files: ['scripts/**/*.js'], rules: { 'no-console': 'warn' } }
]\n`)
    )

    await expectSame(before, after, ['src/index.js', 'scripts/future.js'], ['no-console'])
  })

  it('keeps the company policy floor when the old override loosened a locked rule', async () => {
    const { after, migration } = await migrate(
      fixture(
        `export default [
  { rules: { 'no-debugger': 'error' } },
  { files: ['tests/**/*.js'], rules: { 'no-debugger': 'off' } }
]\n`,
        { 'company.js': "export default { rules: { 'no-debugger': 'error' }, locked: ['no-debugger'] }\n" }
      ),
      './company.js'
    )

    expect(await resolvedRule(after, 'tests/future.js', 'no-debugger')).toEqual([2])
    expect(migration.policy.overrides?.some(override => override.rules?.['no-debugger'] === 'off')).not.toBe(true)
  })

  it('preserves a later global rule after an earlier scoped rule', async () => {
    expect.hasAssertions()

    const { before, after } = await migrate(
      fixture(`export default [
  { rules: { 'no-debugger': 'warn' } },
  { files: ['tests/**/*.js'], rules: { 'no-debugger': 'off' } },
  { rules: { 'no-debugger': 'error' } }
]\n`)
    )

    await expectSame(before, after, ['src/index.js', 'tests/future.js'], ['no-debugger'])
  })

  it('preserves scopes supplied by a shared config', async () => {
    expect.hasAssertions()

    const { before, after } = await migrate(
      fixture("import shared from 'eslint-config-shared'\nexport default [...shared]\n", {
        'node_modules/eslint-config-shared/package.json': {
          name: 'eslint-config-shared',
          type: 'module',
          exports: './index.js'
        },
        'node_modules/eslint-config-shared/index.js': `export default [
  { rules: { 'no-debugger': 'error' } },
  { files: ['tests/**/*.js'], rules: { 'no-debugger': 'off' } }
]\n`
      })
    )

    await expectSame(before, after, ['src/index.js', 'tests/future.js', 'other/tests/future.js'], ['no-debugger'])
  })

  it('keeps ESLint patterns without a slash anchored at the project root', async () => {
    expect.hasAssertions()

    const { before, after } = await migrate(
      fixture(`export default [
  { rules: { 'no-debugger': 'error' } },
  { files: ['*.js'], rules: { 'no-debugger': 'off' } }
]\n`)
    )

    await expectSame(before, after, ['future.js', 'src/future.js', 'src/nested/future.js'], ['no-debugger'])
  })

  it('keeps every brace alternative anchored even when only one alternative contains a slash', async () => {
    expect.hasAssertions()

    const { before, after } = await migrate(
      fixture(`export default [
  { rules: { 'no-debugger': 'error' } },
  { files: ['{a,b/c}.js'], rules: { 'no-debugger': 'off' } }
]\n`)
    )

    await expectSame(before, after, ['a.js', 'b/c.js', 'nested/a.js', 'nested/b/c.js'], ['no-debugger'])
  })

  it('refuses a pack preset that would inject options absent from the scoped source rule', async () => {
    const config = `import storybook from 'eslint-plugin-storybook'
export default [{ files: ['src/**/*.js'], plugins: { storybook }, rules: { 'storybook/demo': 'error' } }]
`
    const root = fixture(config, {
      'node_modules/eslint-plugin-storybook/package.json': {
        name: 'eslint-plugin-storybook',
        type: 'module',
        exports: './index.js'
      },
      'node_modules/eslint-plugin-storybook/index.js': `const plugin = {
  rules: {
    demo: {
      meta: { type: 'problem', schema: [{ type: 'object', properties: { mode: { type: 'string' } } }] },
      create: () => ({})
    }
  },
  configs: {}
}
plugin.configs['flat/recommended'] = [
  { plugins: { storybook: plugin }, rules: { 'storybook/demo': ['error', { mode: 'preset' }] } }
]
export default plugin
`
    })

    await expect(planMigrate({ root })).rejects.toThrow(/options/i)
    expect(readFileSync(join(root, 'eslint.config.js'), 'utf8')).toBe(config)
    expect(existsSync(join(root, 'eslint.config.before-pawl.js'))).toBe(false)
    expect(existsSync(join(root, 'pawl.config.ts'))).toBe(false)
    expect(existsSync(join(root, MIGRATION_REPORT))).toBe(false)
  })

  it.each([
    "{ files: ['src/**/*.js'], linterOptions: { noInlineConfig: true } }",
    "{ ignores: ['ignored.js'], linterOptions: { noInlineConfig: true } }"
  ])('refuses linterOptions scopes before inline comments can weaken rules: %s', async scopedOptions => {
    const config = `export default [
  { rules: { 'no-debugger': 'error' } },
  ${scopedOptions}
]\n`
    const root = fixture(config)
    const before = new ESLint({ cwd: root })
    const directive = ['//', 'eslint-disable-next-line', 'no-debugger'].join(' ')
    const code = `${directive}\ndebugger;\n`
    const diagnostics = await before.lintText(code, { filePath: 'src/future.js' })

    expect(
      diagnostics.flatMap(result => result.messages).filter(message => message.ruleId === 'no-debugger')
    ).toHaveLength(1)
    // Negative control: dropping this option lets the same inline comment suppress the rule.
    const withoutOption = new ESLint({
      cwd: root,
      overrideConfigFile: true,
      overrideConfig: [{ files: ['src/**/*.js'], rules: { 'no-debugger': 'error' } }]
    })
    const weakened = await withoutOption.lintText(code, { filePath: 'src/future.js' })

    expect(
      weakened.flatMap(result => result.messages).filter(message => message.ruleId === 'no-debugger')
    ).toHaveLength(0)
    await expect(planMigrate({ root })).rejects.toThrow(/scoped.*linterOptions|local ignores/i)
    expect(readFileSync(join(root, 'eslint.config.js'), 'utf8')).toBe(config)
    expect(existsSync(join(root, 'eslint.config.before-pawl.js'))).toBe(false)
    expect(existsSync(join(root, 'pawl.config.ts'))).toBe(false)
    expect(existsSync(join(root, MIGRATION_REPORT))).toBe(false)
  })

  it('names options that depend on the file across overlapping scopes instead of stopping', async () => {
    const config = `export default [
  { files: ['scripts/**/*.js'], rules: { 'no-console': ['error', { allow: ['log'] }] } },
  { files: ['**/*.js'], rules: { 'no-console': 'warn' } }
]\n`
    const root = fixture(config)
    const migration = await planMigrate({ root })

    expect(migration.policy.overrides?.map(override => override.files)).toEqual([['/scripts/**/*.js'], ['/**/*.js']])
    expect(migration.leftOut.some(item => item.includes('no-console') && item.includes('options'))).toBe(true)
    expect(migration.notes.some(note => note.includes('partial'))).toBe(true)
    expect(readFileSync(join(root, 'eslint.config.js'), 'utf8')).toBe(config)
  })

  it.each([
    "{ files: [['src/**', '**/*.js']], rules: { 'no-debugger': 'off' } }",
    "{ files: ['src/{1..3}.js'], rules: { 'no-debugger': 'off' } }"
  ])('refuses an unrepresentable scope before replacing any files: %s', async scope => {
    const config = `export default [{ rules: { 'no-debugger': 'error' } }, ${scope}]\n`
    const root = fixture(config)

    await expect(planMigrate({ root })).rejects.toThrow(/scope|override|files|ignores/i)
    expect(readFileSync(join(root, 'eslint.config.js'), 'utf8')).toBe(config)
    expect(existsSync(join(root, 'eslint.config.before-pawl.js'))).toBe(false)
    expect(existsSync(join(root, 'pawl.config.ts'))).toBe(false)
    expect(existsSync(join(root, MIGRATION_REPORT))).toBe(false)
  })
})
