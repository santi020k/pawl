import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'
import { eslintPlan } from '../src/engines/eslint/plan.ts'
import { resolvePolicy } from '../src/policy/load.ts'
import { makeIgnore } from '../src/project/ignores.ts'
import { MIGRATION_REPORT } from '../src/setup/migrate/migration.ts'
import { planMigrate } from '../src/setup/migrate/plan.ts'
import { keptIgnores } from '../src/setup/migrate/read.ts'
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

  it('keeps a re-inclusion after the ignore it takes a file back from, written from the base path', async () => {
    const root = fixture(
      `export default [
  { rules: { 'no-debugger': 'error' } },
  { name: 'web/ignores', basePath: 'apps/web', ignores: ['generated/**/*', '!generated/keep.js'] }
]
`,
      {
        'apps/web/generated/out.js': 'export const out = 1\n',
        'apps/web/generated/keep.js': 'export const keep = 1\n'
      }
    )
    const { before, after, migration } = await migrate(root)
    const ignore = migration.policy.ignore ?? []

    expect(ignore).toEqual(['apps/web/generated/**/*', '!apps/web/generated/keep.js', 'eslint.config.before-pawl.js'])

    const skipped = makeIgnore(ignore)

    for (const file of ['apps/web/generated/out.js', 'apps/web/generated/keep.js', 'apps/web/index.js']) {
      const ignored = await before.isPathIgnored(join(root, file))

      expect(skipped(file), file).toBe(ignored)
      expect(await after.isPathIgnored(join(root, file)), file).toBe(ignored)
    }

    expect(await before.isPathIgnored(join(root, 'apps/web/generated/keep.js'))).toBe(false)
  })

  it('keeps an ignore list with re-inclusions in order, and only the last copy of a repeated pattern', () => {
    expect(keptIgnores(['generated/**/*', '!generated/keep.js', 'dist/**'])).toEqual([
      'generated/**/*',
      '!generated/keep.js',
      'dist/**'
    ])
    // The second `generated/**/*` skips keep.js again, so it stays after the re-inclusion.
    expect(keptIgnores(['generated/**/*', '!generated/keep.js', 'generated/**/*', '', '!'])).toEqual([
      '!generated/keep.js',
      'generated/**/*'
    ])
    // Without a re-inclusion the list is pruned as before.
    expect(keptIgnores(['generated/**', '**/dist'])).toEqual(['generated'])
  })

  it('takes a file back only where ESLint does, which looks inside no folder it skips', async () => {
    const root = fixture(
      `export default [
  { rules: { 'no-debugger': 'error' } },
  { ignores: ['vendor/**', '!vendor/own.js', 'lib/**/*', '!lib/own.js', '!lib/deep/own.js', 'out/', '!out/own.js'] }
]
`,
      {
        'vendor/lib.js': 'export const lib = 1\n',
        'vendor/own.js': 'export const own = 1\n',
        'lib/other.js': 'export const other = 1\n',
        'lib/own.js': 'export const own = 1\n',
        'lib/deep/own.js': 'export const own = 1\n',
        'out/own.js': 'export const own = 1\n'
      }
    )
    const { before, migration } = await migrate(root)
    const skipped = makeIgnore(migration.policy.ignore ?? [])

    // `vendor/**`, `out/` and `lib/**/*` skip those folders and `lib/deep` itself, so ESLint takes
    // back only `lib/own.js`, and the policy keeps only that re-inclusion.
    expect(migration.policy.ignore).toEqual([
      'vendor/**',
      'lib/**/*',
      '!lib/own.js',
      'out/**',
      'eslint.config.before-pawl.js'
    ])
    expect(migration.notes.join('\n')).not.toContain('re-inclusion')

    for (const file of [
      'vendor/lib.js',
      'vendor/own.js',
      'lib/other.js',
      'lib/own.js',
      'lib/deep/own.js',
      'out/own.js',
      'src/index.js'
    ])
      expect(skipped(file), file).toBe(await before.isPathIgnored(join(root, file)))
  })

  it('keeps a re-inclusion whose folders are a glob and says it may check more files', async () => {
    const root = fixture(`export default [
  { rules: { 'no-debugger': 'error' } },
  { ignores: ['generated/**/*', '!**/keep.js'] }
]
`)
    const migration = await planMigrate({ root })

    expect(migration.policy.ignore).toEqual(['generated/**/*', '!**/keep.js', 'eslint.config.before-pawl.js'])
    expect(migration.notes.join('\n')).toContain('1 ignore re-inclusion whose folders are a glob (!**/keep.js)')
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
  it('reads a config with a block per workspace package and hundreds of rules in seconds', async () => {
    // @santi020k/eslint-config-basic's own repo: 84 workspace packages, each repeating the root's rules.
    // Comparing every rule with every earlier block took minutes and looked like a hang.
    const rules = Object.fromEntries(Array.from({ length: 300 }, (_, index) => [`no-rule-${index}`, 'error']))
    const workspaces = Array.from({ length: 84 }, (_, index) => `packages/p${index}`)
    // Each block names several kinds of file, as the configs for TypeScript and frameworks do.
    const kinds = ['js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'mts', 'cts']
    const sources = (dir: string) => kinds.map(kind => `${dir}**/*.${kind}`)
    const tests = (dir: string) => kinds.map(kind => `${dir}**/*.test.${kind}`)
    const entries = [
      { files: sources(''), rules },
      { files: tests(''), rules: { 'no-rule-0': 'off' } },
      ...workspaces.flatMap(dir => [
        { files: sources(`${dir}/`), rules },
        { files: tests(`${dir}/`), rules: { 'no-rule-0': 'off' } }
      ])
    ]
    const plugin = `{ rules: Object.fromEntries(Array.from({ length: 300 }, (_, i) => ['no-rule-' + i, { meta: { type: 'problem' }, create: () => ({}) }])) }`
    const config = `const plugin = ${plugin}
export default ${JSON.stringify(entries)}.map(entry => ({ ...entry, plugins: { p: plugin }, rules: Object.fromEntries(Object.entries(entry.rules).map(([name, level]) => ['p/' + name, level])) }))
`
    const root = fixture(config)
    const started = performance.now()
    const { overrides } = await readMigrationScopes(join(root, 'eslint.config.js'), undefined, undefined)

    expect(performance.now() - started).toBeLessThan(5_000)
    // Each workspace repeats the root, so it keeps only the rule the root's test entry turned off before it.
    const kept = overrides.filter(override => override.files.some(file => file.startsWith('/packages/')))

    expect(kept.length).toBeGreaterThan(0)
    expect(new Set(kept.flatMap(override => Object.keys(override.rules ?? {})))).toEqual(new Set(['p/no-rule-0']))
  })
})
