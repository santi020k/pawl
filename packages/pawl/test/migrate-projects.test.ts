import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'
import { eslintPlan } from '../src/engines/eslint/plan.ts'
import { resolvePolicy } from '../src/policy/load.ts'
import { makeIgnore } from '../src/project/ignores.ts'
import { MIGRATION_REPORT } from '../src/setup/migrate/migration.ts'
import { planMigrate } from '../src/setup/migrate/plan.ts'
import { describeMigration } from '../src/setup/migrate/report.ts'
import { readMigrationScopes } from '../src/setup/migrate/scopes.ts'
import { applyPlan } from '../src/setup/plan.ts'
import { isRecord } from '../src/utils/json.ts'
import { link, project } from './helpers.ts'

/**
 * Flat configs shaped like the output of `defineConfig({ projects })` from
 * @santi020k/eslint-config-basic: the root entries, then each workspace's entries with their
 * `files` written from the root, its global ignores prefixed with its folder, and its .gitignore
 * brought in by `includeIgnoreFile`, which sets `basePath` to the workspace folder.
 */
const fixture = (config: string, files: Record<string, string | object> = {}): string => {
  const root = project({
    'package.json': { name: 'migration-projects', type: 'module' },
    'eslint.config.js': config,
    'src/index.js': 'export const value = 1\n',
    'apps/web/index.js': 'export const web = 1\n',
    'apps/api/index.js': 'export const api = 1\n',
    ...files
  })

  link(root, { eslint: true })

  return root
}

/** A rule as ESLint resolves it for a file: an explicit off and an absent rule are the same. */
const resolvedRule = async (engine: ESLint, file: string, rule: string): Promise<unknown> => {
  const config: unknown = await engine.calculateConfigForFile(file)

  if (!isRecord(config)) throw new Error(`No configuration resolved for ${file}`)

  const value = isRecord(config.rules) ? config.rules[rule] : undefined

  return value === undefined || (Array.isArray(value) && value[0] === 0) ? [0] : value
}

const migrate = async (root: string) => {
  const before = new ESLint({ cwd: root })
  const migration = await planMigrate({ root })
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

/** The projects shape every case below starts from. */
const PROJECTS = `export default [
  { name: 'eslint-config-basic/default-ignores', ignores: ['**/coverage/**'] },
  { name: 'eslint-config/gitignore', basePath: import.meta.dirname, ignores: ['**/tmp'] },
  { name: 'root/rules', files: ['**/*.js'], rules: { 'no-debugger': 'error', 'no-alert': 'warn' } },
  { name: 'root/tests', files: ['**/*.test.js'], rules: { 'no-debugger': 'off' } },
  { name: 'eslint-config/gitignore', basePath: import.meta.dirname + '/apps/web', ignores: ['generated.js', '**/cache'] },
  { name: 'root/rules', basePath: 'apps/web', files: ['**/*.js'], rules: { 'no-debugger': 'error', 'no-alert': 'error' } },
  { name: 'eslint-config-basic/default-ignores', ignores: ['apps/api/**/fixtures/**'] },
  { name: 'root/rules', files: ['apps/api/**/*.js'], rules: { 'no-debugger': 'error', 'no-alert': 'warn' } },
  { name: 'api/rules', files: ['apps/api/**/*.js'], rules: { 'no-alert': 'off' } }
]
`

describe('migration from workspace projects', { timeout: 60_000 }, () => {
  it('carries every workspace scope and its ignores when everything can be said', async () => {
    const root = fixture(PROJECTS, { '.gitignore': 'tmp\n' })
    const { before, after, migration } = await migrate(root)

    expect(migration.leftOut).toEqual([])
    await expectSame(
      before,
      after,
      [
        'src/index.js',
        'src/index.test.js',
        'apps/web/index.js',
        'apps/web/future.test.js',
        'apps/api/index.js',
        'apps/api/future.test.js',
        'apps/other/future.js'
      ],
      ['no-debugger', 'no-alert']
    )

    // The workspace .gitignore is written from the root; the root .gitignore is pawl's to read.
    const ignore = migration.policy.ignore ?? []

    expect(ignore).toEqual(
      expect.arrayContaining(['apps/web/generated.js', 'apps/web/**/cache', 'apps/api/**/fixtures'])
    )
    expect(ignore).not.toContain('**/tmp')

    const skipped = makeIgnore(ignore)

    for (const file of ['apps/web/generated.js', 'apps/web/src/cache/a.js', 'apps/api/fixtures/a.js']) {
      expect(await before.isPathIgnored(join(root, file)), file).toBe(true)
      expect(skipped(file), file).toBe(true)
    }

    expect(skipped('apps/api/generated.js')).toBe(false)
  })

  it('keeps only what a workspace changes when it repeats the root entries', async () => {
    const root = fixture(PROJECTS, { '.gitignore': 'tmp\n' })
    const { overrides } = await readMigrationScopes(join(root, 'eslint.config.js'), undefined, undefined)
    const forWeb = overrides.filter(override => override.files.some(file => file.startsWith('/apps/web/')))

    // Each workspace keeps no-debugger, which the root test entry turned off before it. apps/api drops
    // the no-alert it repeats, and its own entry for the same files joins the one before it.
    expect(forWeb).toHaveLength(1)
    expect(forWeb[0]?.rules).toEqual({ 'no-debugger': 'error', 'no-alert': 'error' })
    expect(
      overrides
        .filter(override => override.files.some(file => file.startsWith('/apps/api/')))
        .map(override => override.rules)
    ).toEqual([{ 'no-debugger': 'error', 'no-alert': 'off' }])
  })

  it('migrates what it can and lists what it left out with what to do', async () => {
    const root = fixture(
      `export default [
  { rules: { 'no-debugger': 'error' } },
  {
    name: 'web/legacy',
    files: ['apps/web/**/*.js'],
    ignores: ['apps/web/legacy/**', '**/*.md/*.js'],
    languageOptions: { globals: { custom: 'readonly' } },
    settings: { shared: true },
    rules: { 'no-debugger': 'off', 'no-alert': 'error', semi: ['error', 'always'] }
  },
  { name: 'elsewhere', basePath: '../elsewhere', files: ['**/*.js'], rules: { 'no-alert': 'off' } }
]
`,
      { 'apps/web/legacy/old.js': 'export const old = 1\n' }
    )
    const { after, migration } = await migrate(root)
    const leftOut = migration.leftOut.join('\n')

    // The skipped folder is an exclusion of the override, so nothing about it is left out.
    expect(leftOut).not.toContain('"web/legacy" skips')
    expect(leftOut).toContain('set languageOptions ("web/legacy")')
    expect(leftOut).toContain('set settings ("web/legacy")')
    expect(leftOut).toContain('semi')
    expect(leftOut).toContain('**/*.md/*.js')
    expect(leftOut).toContain('"elsewhere" has a basePath')
    expect(migration.notes.some(note => note.includes('partial') && note.includes(MIGRATION_REPORT))).toBe(true)
    expect(describeMigration(migration).join('\n')).toContain('parts left out')

    // The entry's levels reach its files and not the ones it skipped, as before.
    expect(migration.policy.overrides?.map(override => override.files)).toContainEqual([
      '/apps/web/**/*.js',
      '!/apps/web/legacy/**'
    ])
    expect(await resolvedRule(after, 'apps/web/index.js', 'no-alert')).toEqual([2])
    expect(await resolvedRule(after, 'apps/web/legacy/old.js', 'no-alert')).toEqual([0])
    expect(await resolvedRule(after, 'apps/web/index.js', 'no-debugger')).toEqual([0])
    expect(await resolvedRule(after, 'apps/web/legacy/old.js', 'no-debugger')).toEqual([2])
    expect(await resolvedRule(after, 'src/index.js', 'no-alert')).toEqual([0])

    applyPlan(migration)

    const report = readFileSync(join(root, MIGRATION_REPORT), 'utf8')

    expect(report).toContain('## Left out')
    expect(report).toContain('apps/web/legacy/**')
  })

  it('keeps the stricter of two names for one pawl rule in the same entry', async () => {
    const root =
      fixture(`const twin = { rules: { 'no-unused-vars': { meta: { type: 'problem', schema: [] }, create: () => ({}) } } }
export default [
  { files: ['apps/web/**/*.js'], plugins: { '@typescript-eslint': twin }, rules: { 'no-unused-vars': 'off', '@typescript-eslint/no-unused-vars': 'error' } }
]
`)
    const scopes = await readMigrationScopes(join(root, 'eslint.config.js'), undefined, undefined)

    expect(scopes.overrides).toEqual([
      { files: ['/apps/web/**/*.js'], rules: { 'no-unused-vars': 'error' }, options: { 'no-unused-vars': [] } }
    ])
    expect(scopes.replayLeftOut.join('\n')).toContain('no-unused-vars')
  })

  it('no longer stops at basePath or local ignores', async () => {
    const root = fixture(
      `export default [
  { name: 'eslint-config/gitignore', basePath: import.meta.dirname, ignores: ['**/tmp'] },
  { files: ['**/*.js'], ignores: ['**/*.vue/*.js'], rules: { 'no-debugger': 'error' } },
  { basePath: 'apps/web', files: ['**/*.js'], rules: { 'no-debugger': 'warn' } }
]
`,
      { '.gitignore': 'tmp\n' }
    )
    const { before, after, migration } = await migrate(root)

    await expectSame(before, after, ['src/index.js', 'apps/web/index.js', 'apps/web/deep/future.js'], ['no-debugger'])
    expect(migration.policy.overrides?.map(override => override.files)).toEqual([['/**/*.js'], ['/apps/web/**/*.js']])
  })
})
