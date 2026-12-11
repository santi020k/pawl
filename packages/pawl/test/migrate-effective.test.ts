import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'
import { eslintPlan } from '../src/engines/eslint/plan.ts'
import { resolvePolicy } from '../src/policy/load.ts'
import { allTechnologies, detect, packageTechnologies, technologies } from '../src/project/detect.ts'
import { compareEffective, pickGroupSamples, SAMPLE_TRIES } from '../src/setup/migrate/effective.ts'
import { MIGRATION_REPORT } from '../src/setup/migrate/migration.ts'
import { planMigrate } from '../src/setup/migrate/plan.ts'
import { reportFile } from '../src/setup/migrate/report.ts'
import { applyPlan } from '../src/setup/plan.ts'
import type { PolicyInput } from '../src/types.ts'
import { isRecord } from '../src/utils/json.ts'
import { link, linkTypescript, project } from './helpers.ts'

/**
 * A flat config shaped like `defineConfig({ projects })` from @santi020k/eslint-config-basic: the
 * same layer of entries for the root and again for each project, with the project's files written
 * from the root, scoped language options, a scoped formatting rule, local ignores for code blocks,
 * and the few settings each project changes. The real package is not a dependency of this repo, so
 * the layer is written out here the way that package flattens it.
 */
const CONFIG = `const layer = (dir, own = {}) => {
  const at = pattern => (dir === '' ? pattern : dir + '/' + pattern)
  const scripts = ['**/*.js', '**/*.mjs', '**/*.cjs'].map(at)

  return [
    { name: 'eslint-config-basic/default-ignores', ignores: [at('**/coverage/**')] },
    { name: 'eslint-config-basic/commonjs', files: [at('**/*.cjs')], languageOptions: { sourceType: 'commonjs' } },
    { name: '@eslint/js/recommended', files: scripts, rules: { 'no-debugger': 'error', 'no-unused-vars': 'error', 'no-empty': 'error' } },
    { name: '@eslint/js/recommended/slots', files: ['**/*.vue', '**/*.svelte'].map(at), rules: { 'no-debugger': 'error' } },
    { name: 'eslint-config/plugins-rules', files: scripts, languageOptions: { globals: { window: 'readonly' } }, rules: { eqeqeq: 'error', 'no-var': 'error', 'prefer-const': 'error', 'no-alert': 'warn' } },
    { name: 'stylistic/recommended', files: scripts, rules: { semi: ['error', 'never'], quotes: ['error', 'single'] } },
    { name: 'eslint-config-typescript/type-checked-rules', files: scripts, ignores: ['**/*.md/*.js'], rules: { 'no-console': 'warn' } },
    { name: 'eslint-config/best-practices', files: scripts, rules: { 'no-eval': 'error', 'no-with': 'error' } },
    { name: 'eslint-config-basic/test-file-overrides', files: ['**/*.test.js'].map(at), rules: { 'no-console': 'off', 'no-empty': 'off' } },
    { name: 'eslint-config-basic/scripts-overrides', files: ['**/scripts/**/*.js'].map(at), rules: { 'no-console': 'off' } },
    { name: 'eslint-config/eslint-config-file-overrides', files: ['**/eslint.config.js'].map(at), rules: { 'no-unused-vars': 'off' } },
    ...(Object.keys(own).length > 0 ? [{ name: 'project/own', files: scripts, rules: own }] : [])
  ]
}

export default [
  ...layer(''),
  ...layer('apps/web', { 'no-alert': 'error' }),
  ...layer('apps/api'),
  ...layer('packages/ui', { 'no-console': 'off' }),
  ...layer('packages/core')
]
`

const PROJECTS = ['apps/web', 'apps/api', 'packages/ui', 'packages/core']

const fixture = (): string => {
  const files: Record<string, string | object> = {
    'package.json': { name: 'effective-workspace', private: true, type: 'module' },
    'pnpm-workspace.yaml': 'packages:\n  - apps/*\n  - packages/*\n',
    'eslint.config.js': CONFIG,
    'scripts/build.js': 'export const build = 1\n'
  }

  for (const dir of PROJECTS) {
    files[`${dir}/package.json`] = { name: dir.replace('/', '-'), type: 'module' }
    files[`${dir}/src/index.js`] = 'export const value = 1\n'
    files[`${dir}/src/index.test.js`] = 'export const test = 1\n'
  }

  const root = project(files)

  link(root, { eslint: true })

  return root
}

const RANK = { off: 0, warn: 1, error: 2 } as const

/** A rule's level as ESLint resolves it for a file. */
const level = async (engine: ESLint, file: string, rule: string): Promise<keyof typeof RANK> => {
  const config: unknown = await engine.calculateConfigForFile(file)
  const value = isRecord(config) && isRecord(config.rules) ? config.rules[rule] : undefined
  const severity: unknown = Array.isArray(value) ? value[0] : value

  if (severity === 2 || severity === 'error') return 'error'

  return severity === 1 || severity === 'warn' ? 'warn' : 'off'
}

/** Pawl's ESLint for a migrated policy, as migrate compares: every rule in ESLint, each package's own technologies. */
const pawlEngine = async (root: string, input: PolicyInput): Promise<ESLint> => {
  const policy = await resolvePolicy(input, join(root, 'pawl.config.ts'))
  const detection = detect(root)
  const { config } = await eslintPlan({
    root,
    policy,
    biomeActive: false,
    typescript: detection.typescript,
    technologies: allTechnologies(detection),
    sharedTechnologies: technologies(detection),
    packages: Object.fromEntries(
      detection.workspace.packages.map(dir => [
        dir,
        {
          technologies: packageTechnologies(detection)[dir] ?? [],
          dependencies: detection.workspace.dependencies[dir] ?? []
        }
      ])
    ),
    dependencies: detection.dependencies
  })

  return new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: config })
}

const RULES = [
  'no-debugger',
  'no-unused-vars',
  'no-empty',
  'eqeqeq',
  'no-var',
  'prefer-const',
  'no-alert',
  'no-console',
  'no-eval',
  'no-with'
]

describe('migrating a config too scoped to replay', { timeout: 120_000 }, () => {
  it('compares by effect and writes a short policy that is never looser on any sample', async () => {
    const root = fixture()
    const before = new ESLint({ cwd: root })
    const migration = await planMigrate({ root })
    const after = await pawlEngine(root, migration.policy)

    // 5 copies of a 12-entry layer would replay as dozens of overrides.
    expect(migration.effective?.entries).toBeGreaterThan(24)
    expect(migration.policy.overrides?.length ?? 0).toBeLessThanOrEqual(15)
    expect(migration.effective?.samples).toBe(migration.samples.length)

    const files = [...PROJECTS.flatMap(dir => [`${dir}/src/index.js`, `${dir}/src/index.test.js`]), 'scripts/build.js']

    for (const file of files) {
      for (const rule of RULES) {
        const old = await level(before, file, rule)

        expect(RANK[await level(after, file, rule)], `${file}: ${rule}`).toBeGreaterThanOrEqual(RANK[old])
      }
    }

    // What each project changes is kept for that project only.
    expect(await level(after, 'apps/web/src/index.js', 'no-alert')).toBe('error')
    expect(await level(after, 'apps/api/src/index.js', 'no-alert')).toBe(
      await level(before, 'apps/api/src/index.js', 'no-alert')
    )
    expect(await level(after, 'packages/ui/src/index.js', 'no-console')).toBe('off')
    expect(await level(after, 'packages/core/src/index.js', 'no-console')).toBe('warn')
    expect(await level(after, 'apps/api/src/index.test.js', 'no-console')).toBe('off')
  })

  it('tries a package override after a broader override has no effect', async () => {
    const samples = ['apps/web', 'apps/api'].map(dir => ({ dir, file: `${dir}/src/index.ts`, kind: 0 }))
    const result = await compareEffective({
      samples,
      core: undefined,
      old: { calculateConfigForFile: async () => ({ rules: { 'no-alert': 'error' } }) },
      engineFor: async ({ overrides }) => ({
        calculateConfigForFile: async file => {
          const dir = samples.find(sample => sample.file === file)?.dir
          const scoped = overrides?.find(override => override.files.includes(`${dir}/**/*.ts`))

          return { rules: { 'no-alert': scoped?.rules?.['no-alert'] ?? 'off' } }
        }
      })
    })

    expect(result.differences).toEqual([])
    expect(result.overrides).toHaveLength(2)
  })

  it('retains both resolved settings for every unresolved sample', async () => {
    const samples = Array.from({ length: 6 }, (_, i) => ({
      dir: `apps/app${i}`,
      file: `apps/app${i}/index.ts`,
      kind: 0
    }))
    const result = await compareEffective({
      samples,
      core: undefined,
      old: { calculateConfigForFile: async () => ({ rules: { 'no-alert': 'error' } }) },
      engineFor: async () => ({ calculateConfigForFile: async () => ({ rules: { 'no-alert': 'warn' } }) })
    })
    expect(result.differences).toEqual(
      samples.map(({ file }) => ({
        file,
        rule: 'no-alert',
        wanted: { level: 'error', options: [] },
        actual: { level: 'warn', options: [] }
      }))
    )

    const migration = await planMigrate({ root: fixture() })
    if (!migration.effective) throw new Error('Expected a scoped comparison')
    const report = reportFile(
      { ...migration, effective: { ...migration.effective, differences: result.differences } },
      undefined
    )
    for (const { file } of samples)
      expect(report).toContain(`\`${file}\` · \`no-alert\` · target \`["error"]\` · resolved \`["warn"]\``)
  })

  it('preserves empty-function options independently of empty-block options', async () => {
    const root = fixture()
    const file = 'packages/core/src/index.ts'

    linkTypescript(root)
    writeFileSync(join(root, file), 'export function example() {}\n')
    writeFileSync(join(root, 'tsconfig.json'), '{}')
    writeFileSync(
      join(root, 'eslint.config.js'),
      "import ts from 'typescript-eslint'\n" +
        CONFIG.replace(
          "...layer('apps/api'),",
          `...layer('apps/api'),
        { files: ['**/*.ts'], languageOptions: { parser: ts.parser }, plugins: { '@typescript-eslint': ts.plugin },
          rules: { 'no-empty': ['warn', { allowEmptyCatch: true }], '@typescript-eslint/no-empty-function': ['error', { allow: ['arrowFunctions'] }] } },`
        )
    )

    const before = new ESLint({ cwd: root })
    const migration = await planMigrate({ root, existingFilesOnly: true })
    const after = await pawlEngine(root, migration.policy)
    const rules = ['no-empty', '@typescript-eslint/no-empty-function']
    const configBefore = await before.calculateConfigForFile(file)
    const configAfter = await after.calculateConfigForFile(file)

    for (const rule of rules) {
      const original = configBefore?.rules?.[rule]

      expect(original, rule).toBeDefined()
      expect(configAfter?.rules?.[rule], rule).toEqual(original)
    }
  })

  it('preserves a rule that applies only to TypeScript declarations', async () => {
    const root = fixture()
    const source = 'packages/core/src/module.ts'
    const declarations = ['ts', 'mts', 'cts'].map(extension => `packages/core/src/module.d.${extension}`)

    for (const file of [source, ...declarations]) writeFileSync(join(root, file), 'export {}\n')
    writeFileSync(
      join(root, 'eslint.config.js'),
      CONFIG.replace(
        "...layer('apps/api'),",
        `...layer('apps/api'),
        { files: ['**/*.{ts,mts,cts}'], rules: { 'no-alert': 'off' } },
        { files: ['**/*.d.{ts,mts,cts}'], rules: { 'no-alert': 'error' } },`
      )
    )

    const migration = await planMigrate({ root })
    const after = await pawlEngine(root, migration.policy)

    expect(migration.samples.some(file => declarations.includes(file))).toBe(true)
    for (const file of declarations) expect(await level(after, file, 'no-alert'), file).toBe('error')
    expect(await level(after, source, 'no-alert')).toBe('off')
  })

  it('compares existing files without creating samples for empty scopes when requested', async () => {
    const root = fixture()
    const migration = await planMigrate({ root, existingFilesOnly: true })
    const after = await pawlEngine(root, migration.policy)

    expect(migration.samples).toContain('apps/web/src/index.js')
    expect(migration.samples.every(file => existsSync(join(root, file)))).toBe(true)
    expect(migration.notes.join(' ')).toContain('Compared existing files only')
    expect(await level(after, 'apps/web/src/index.js', 'no-alert')).toBe('error')
    expect(await level(after, 'apps/api/src/index.test.js', 'no-console')).toBe('off')
  })

  it('reports what it compared, grouped and counted, and what it left out', async () => {
    const root = fixture()
    const migration = await planMigrate({ root })
    const leftOut = migration.leftOut.join('\n')

    expect(leftOut).toContain('set languageOptions')
    expect(leftOut).toContain('formatting or import ordering')
    // Replaying entry by entry needs these notes; comparing by effect does not.
    expect(leftOut).not.toContain('looser ones')
    expect(migration.notes.some(note => note.startsWith('Compared the old config with pawl on'))).toBe(true)

    applyPlan(migration)

    const report = readFileSync(join(root, MIGRATION_REPORT), 'utf8')

    expect(report).toContain('## Compared by effect')
    expect(report).toContain('Rules that already match pawl for every sample')
    expect(report).toContain('## Left out')
    expect(report.match(/^- /gm)?.length ?? 0).toBeLessThan(80)
  })

  it('with adoptStandard keeps only what pawl would not enforce, and lists what it adopted', async () => {
    const root = fixture()
    const before = new ESLint({ cwd: root })
    const plain = await planMigrate({ root })
    const adopting = await planMigrate({ root, adoptStandard: true })
    const size = (policy: PolicyInput): number =>
      Object.keys(policy.rules ?? {}).length +
      (policy.overrides ?? []).reduce((count, override) => count + Object.keys(override.rules ?? {}).length, 0)

    expect(adopting.effective?.adopted.length).toBeGreaterThan(0)
    expect(size(adopting.policy)).toBeLessThan(size(plain.policy))

    const after = await pawlEngine(root, adopting.policy)
    const files = [...PROJECTS.flatMap(dir => [`${dir}/src/index.js`, `${dir}/src/index.test.js`]), 'scripts/build.js']

    // A rule the old config ran still runs. Only its level may follow the standard.
    for (const file of files) {
      for (const rule of RULES) {
        if ((await level(before, file, rule)) !== 'off')
          expect(await level(after, file, rule), `${file}: ${rule}`).not.toBe('off')
      }
    }

    for (const { rule, old, standard } of adopting.effective?.adopted ?? []) {
      expect(standard, rule).not.toBe('off')
      expect(old, rule).not.toBe(standard)
    }

    applyPlan(adopting)

    const report = readFileSync(join(root, MIGRATION_REPORT), 'utf8')

    expect(report).toContain('## Adopted from the standard')
    expect(report).toContain(`| \`${adopting.effective?.adopted[0]?.rule}\` |`)
  })

  it('samples special folders apart, so their exceptions are not lost to the folder around them', async () => {
    // More scoped entries than migrate replays, so it compares by effect.
    const filler = Array.from({ length: 24 }, () => "{ files: ['**/*.js'], rules: { 'no-debugger': 'error' } }")
    const root = project({
      'package.json': { name: 'effective-scripts', private: true, type: 'module' },
      'eslint.config.js': `export default [
  { files: ['**/*.js'], rules: { 'no-console': 'off' } },
  { files: ['scripts/**/*.js'], rules: { 'no-console': 'error' } },
  ${filler.join(',\n  ')}
]\n`,
      'src/index.js': 'export const value = 1\n',
      'scripts/build.js': 'export const build = 1\n'
    })

    link(root, { eslint: true })

    const before = new ESLint({ cwd: root })
    const migration = await planMigrate({ root })
    const after = await pawlEngine(root, migration.policy)

    expect(migration.effective?.entries).toBeGreaterThan(24)
    expect(migration.samples).toContain('scripts/build.js')
    expect(migration.leftOut.join('\n')).not.toContain('still had a lower level or different options')

    for (const file of ['src/index.js', 'scripts/build.js', 'scripts/future.js'])
      expect(await level(after, file, 'no-console'), file).toBe(await level(before, file, 'no-console'))
  })

  it('samples special folders of the same name at different paths apart', async () => {
    const filler = Array.from({ length: 24 }, () => "{ files: ['**/*.js'], rules: { 'no-debugger': 'error' } }")
    const root = project({
      'package.json': { name: 'effective-nested-scripts', private: true, type: 'module' },
      'eslint.config.js': `export default [
  { files: ['**/*.js'], rules: { 'no-console': 'off' } },
  { files: ['tools/scripts/**/*.js'], rules: { 'no-console': 'error' } },
  ${filler.join(',\n  ')}
]\n`,
      'src/index.js': 'export const value = 1\n',
      'scripts/b.js': 'export const b = 1\n',
      'tools/scripts/a.js': 'export const a = 1\n'
    })

    link(root, { eslint: true })

    const before = new ESLint({ cwd: root })
    const migration = await planMigrate({ root })
    const after = await pawlEngine(root, migration.policy)

    expect(migration.effective?.entries).toBeGreaterThan(24)
    expect(migration.samples).toEqual(expect.arrayContaining(['scripts/b.js', 'tools/scripts/a.js']))
    expect(migration.leftOut.join('\n')).not.toContain('still had a lower level or different options')

    for (const file of [
      'src/index.js',
      'scripts/b.js',
      'scripts/future.js',
      'tools/scripts/a.js',
      'tools/scripts/future.js'
    ])
      expect(await level(after, file, 'no-console'), file).toBe(await level(before, file, 'no-console'))
  })

  it('samples a file the old config reads, not one it ignores', async () => {
    const filler = Array.from({ length: 24 }, () => "{ files: ['**/*.js'], rules: { 'no-debugger': 'error' } }")
    const root = project({
      'package.json': { name: 'effective-ignored', private: true, type: 'module' },
      'eslint.config.js': `export default [
  { ignores: ['src/a-generated.js'] },
  { files: ['**/*.js'], rules: { 'no-console': 'error' } },
  ${filler.join(',\n  ')}
]\n`,
      'src/a-generated.js': 'export const generated = 1\n',
      'src/main.js': 'export const main = 1\n'
    })

    link(root, { eslint: true })

    const before = new ESLint({ cwd: root })
    const migration = await planMigrate({ root })
    const after = await pawlEngine(root, migration.policy)

    expect(migration.effective?.entries).toBeGreaterThan(24)
    expect(await before.isPathIgnored(join(root, 'src/a-generated.js'))).toBe(true)
    expect(migration.samples).toContain('src/main.js')
    expect(migration.samples).not.toContain('src/a-generated.js')

    for (const file of ['src/main.js', 'src/future.js'])
      expect(await level(after, file, 'no-console'), file).toBe(await level(before, file, 'no-console'))
  })

  it('keeps an exception for a special folder outside any project away from its neighbours', async () => {
    const filler = Array.from({ length: 24 }, () => "{ files: ['**/*.js'], rules: { 'no-debugger': 'error' } }")
    const root = project({
      'package.json': { name: 'effective-tools', private: true, type: 'module' },
      'eslint.config.js': `export default [
  { files: ['**/*.js'], rules: { 'no-console': 'error' } },
  { files: ['tools/scripts/**/*.js'], rules: { 'no-console': 'off' } },
  ${filler.join(',\n  ')}
]\n`,
      'src/index.js': 'export const value = 1\n',
      'tools/scripts/build.js': 'export const build = 1\n',
      'tools/src/main.js': 'export const main = 1\n'
    })

    link(root, { eslint: true })

    const before = new ESLint({ cwd: root })
    const migration = await planMigrate({ root })
    const after = await pawlEngine(root, migration.policy)

    expect(migration.effective?.entries).toBeGreaterThan(24)
    expect(migration.samples).toEqual(expect.arrayContaining(['tools/scripts/build.js', 'tools/src/main.js']))
    expect(await level(before, 'tools/src/main.js', 'no-console')).toBe('error')

    for (const file of [
      'src/index.js',
      'tools/scripts/build.js',
      'tools/scripts/future.js',
      'tools/src/main.js',
      'tools/future.js'
    ])
      expect(await level(after, file, 'no-console'), file).toBe(await level(before, file, 'no-console'))
  })

  it('gives up on a group after trying a bounded number of ignored files, and says so', async () => {
    const filler = Array.from({ length: 24 }, () => "{ files: ['**/*.js'], rules: { 'no-debugger': 'error' } }")
    const files: Record<string, string | object> = {
      'package.json': { name: 'effective-ignored-folder', private: true, type: 'module' },
      'eslint.config.js': `export default [
  { ignores: ['scripts/**'] },
  { files: ['**/*.js'], rules: { 'no-console': 'error' } },
  ${filler.join(',\n  ')}
]\n`,
      'src/main.js': 'export const main = 1\n'
    }

    for (let index = 0; index <= SAMPLE_TRIES; index++) files[`scripts/gen-${index}.js`] = 'export const value = 1\n'

    const root = project(files)

    link(root, { eslint: true })

    const tried: string[] = []
    const groups = await pickGroupSamples(root, [], async file => {
      tried.push(file)

      return !file.startsWith('scripts/')
    })

    expect(groups.samples.map(sample => sample.file)).toContain('src/main.js')
    expect(groups.samples.filter(sample => sample.file.startsWith('scripts/'))).toEqual([])
    expect(tried.filter(file => file.startsWith('scripts/'))).toHaveLength(SAMPLE_TRIES)
    expect(groups.unsampled).toEqual(['scripts/**/*.js, scripts/**/*.mjs, scripts/**/*.cjs'])

    const migration = await planMigrate({ root })

    expect(migration.effective?.entries).toBeGreaterThan(24)
    expect(migration.leftOut).toContain(
      `Not sampled: 1 folder and kind group had ${SAMPLE_TRIES} files in a row that the old config ignores (scripts/**/*.js, scripts/**/*.mjs, scripts/**/*.cjs). Check them by hand.`
    )
  })

  it('keeps options a rule had before it was turned off and back on with only a severity', async () => {
    const filler = Array.from({ length: 24 }, () => "{ files: ['**/*.js'], rules: { 'no-debugger': 'error' } }")
    const root = project({
      'package.json': { name: 'effective-reenabled', private: true, type: 'module' },
      'eslint.config.js': `export default [
  { files: ['scripts/**/*.js'], rules: { eqeqeq: ['error', 'smart'] } },
  { files: ['scripts/**/*.js'], rules: { eqeqeq: 'off' } },
  { files: ['scripts/**/*.js'], rules: { eqeqeq: 'error' } },
  ${filler.join(',\n  ')}
]\n`,
      'src/index.js': 'export const value = 1\n',
      'scripts/build.js': 'export const build = 1\n'
    })

    link(root, { eslint: true })

    const before = new ESLint({ cwd: root })
    const migration = await planMigrate({ root })
    const after = await pawlEngine(root, migration.policy)
    const resolved = async (engine: ESLint, file: string): Promise<unknown> => {
      const config: unknown = await engine.calculateConfigForFile(file)

      return isRecord(config) && isRecord(config.rules) ? config.rules.eqeqeq : undefined
    }

    expect(migration.effective?.entries).toBeGreaterThan(24)
    expect(await resolved(before, 'scripts/build.js')).toEqual([2, 'smart'])

    for (const file of ['scripts/build.js', 'scripts/future.js'])
      expect(await resolved(after, file), file).toEqual(await resolved(before, file))
  })

  it('keeps a rule one folder turns on away from files the old config says nothing about it for', async () => {
    const filler = Array.from({ length: 24 }, () => "{ files: ['**/*.js'], rules: { 'no-debugger': 'error' } }")
    const root = project({
      'package.json': { name: 'effective-unnamed', private: true, type: 'module' },
      'eslint.config.js': `export default [
  { files: ['src/**/*.js'], rules: { 'no-shadow': 'error' } },
  ${filler.join(',\n  ')}
]\n`,
      'src/a.js': 'export const a = 1\n',
      'scripts/b.js': 'export const b = 1\n'
    })

    link(root, { eslint: true })

    const before = new ESLint({ cwd: root })
    const migration = await planMigrate({ root })
    const after = await pawlEngine(root, migration.policy)

    expect(migration.effective?.entries).toBeGreaterThan(24)
    expect(migration.samples).toEqual(expect.arrayContaining(['src/a.js', 'scripts/b.js']))
    // Pawl leaves no-shadow off, and the old config names it only for src.
    expect(await level(before, 'scripts/b.js', 'no-shadow')).toBe('off')
    expect(migration.policy.rules?.['no-shadow']).toBeUndefined()
    expect(migration.effective?.stricter).not.toContain('no-shadow')

    for (const file of ['src/a.js', 'src/future.js', 'scripts/b.js', 'scripts/future.js'])
      expect(await level(after, file, 'no-shadow'), file).toBe(await level(before, file, 'no-shadow'))
  })

  it('still writes a root level where every file the old config names the rule for wants it', async () => {
    const filler = Array.from({ length: 24 }, () => "{ files: ['**/*.js'], rules: { 'no-debugger': 'error' } }")
    const root = project({
      'package.json': { name: 'effective-named-everywhere', private: true, type: 'module' },
      'eslint.config.js': `export default [
  { files: ['**/*.js'], rules: { 'no-shadow': 'error' } },
  ${filler.join(',\n  ')}
]\n`,
      'src/a.js': 'export const a = 1\n',
      'scripts/b.js': 'export const b = 1\n'
    })

    link(root, { eslint: true })

    const migration = await planMigrate({ root })
    const after = await pawlEngine(root, migration.policy)

    expect(migration.policy.rules?.['no-shadow']).toBe('error')

    for (const file of ['src/a.js', 'scripts/b.js', 'lib/future.js'])
      expect(await level(after, file, 'no-shadow'), file).toBe('error')
  })

  it('keeps a scope for files that do not exist yet, compared on a made-up file', async () => {
    const filler = Array.from({ length: 24 }, () => "{ files: ['**/*.js'], rules: { 'no-debugger': 'error' } }")
    const root = project({
      'package.json': { name: 'effective-future', private: true, type: 'module' },
      'eslint.config.js': `export default [
  { files: ['**/*.js'], rules: { 'no-alert': 'error' } },
  { files: ['future/**/*.js'], rules: { 'no-alert': 'off' } },
  ${filler.join(',\n  ')}
]\n`,
      'src/index.js': 'export const value = 1\n'
    })

    link(root, { eslint: true })

    const before = new ESLint({ cwd: root })
    const migration = await planMigrate({ root })
    const after = await pawlEngine(root, migration.policy)

    expect(migration.effective?.entries).toBeGreaterThan(24)
    expect(migration.samples).toContain('future/x.js')
    expect(migration.notes.join('\n')).toContain('a made-up file stood for each (future/x.js)')

    for (const file of ['src/index.js', 'future/a.js', 'future/deep/b.js'])
      expect(await level(after, file, 'no-alert'), file).toBe(await level(before, file, 'no-alert'))
  })

  it('samples a scope apart from the neighbours of its folder and kind, so it does not reach them', async () => {
    const filler = Array.from({ length: 24 }, () => "{ files: ['**/*.js'], rules: { 'no-debugger': 'error' } }")
    const root = project({
      'package.json': { name: 'effective-scope-neighbours', private: true, type: 'module' },
      'eslint.config.js': `export default [
  { rules: { 'no-console': 'error' } },
  { files: ['src/generated/**/*.js'], rules: { 'no-console': 'off' } },
  ${filler.join(',\n  ')}
]\n`,
      // Listed first, so it would take the only sample of src's JavaScript files.
      'src/generated/a.js': 'export const a = 1\n',
      'src/index.js': 'export const value = 1\n'
    })

    link(root, { eslint: true })

    const before = new ESLint({ cwd: root })
    const migration = await planMigrate({ root })
    const after = await pawlEngine(root, migration.policy)

    expect(migration.effective?.entries).toBeGreaterThan(24)
    expect(migration.samples).toEqual(expect.arrayContaining(['src/generated/a.js', 'src/index.js']))
    expect(await level(before, 'src/index.js', 'no-console')).toBe('error')

    for (const file of [
      'src/index.js',
      'src/future.js',
      'src/generated/a.js',
      'src/generated/deep/b.js',
      'lib/other.js'
    ])
      expect(await level(after, file, 'no-console'), file).toBe(await level(before, file, 'no-console'))
  })

  it("samples the files a scope's exclusions skip apart from the files it covers", async () => {
    const filler = Array.from({ length: 24 }, () => "{ files: ['**/*.js'], rules: { 'no-debugger': 'error' } }")
    const root = project({
      'package.json': { name: 'effective-scope-exclusions', private: true, type: 'module' },
      'eslint.config.js': `export default [
  { rules: { 'no-console': 'off' } },
  { files: ['src/**/*.js'], ignores: ['src/generated/**'], rules: { 'no-console': 'error' } },
  ${filler.join(',\n  ')}
]\n`,
      // Listed first, so it would take the only sample of src's JavaScript files.
      'src/generated/a.js': 'export const a = 1\n',
      'src/index.js': 'export const value = 1\n'
    })

    link(root, { eslint: true })

    const before = new ESLint({ cwd: root })
    const migration = await planMigrate({ root })
    const after = await pawlEngine(root, migration.policy)

    expect(migration.effective?.entries).toBeGreaterThan(24)
    expect(migration.samples).toEqual(expect.arrayContaining(['src/generated/a.js', 'src/index.js']))
    expect(await level(before, 'src/index.js', 'no-console')).toBe('error')
    expect(await level(before, 'src/generated/a.js', 'no-console')).toBe('off')

    for (const file of ['src/index.js', 'src/future.js', 'src/generated/a.js', 'src/generated/deep/b.js'])
      expect(await level(after, file, 'no-console'), file).toBe(await level(before, file, 'no-console'))
  })

  it('reads a scope of several patterns with exclusions as one, and samples its skipped files apart', async () => {
    const filler = Array.from({ length: 24 }, () => "{ files: ['**/*.js'], rules: { 'no-debugger': 'error' } }")
    const root = project({
      'package.json': { name: 'effective-scope-several', private: true, type: 'module' },
      'eslint.config.js': `export default [
  { ignores: ['vendor/**'] },
  { rules: { 'no-console': 'off' } },
  { files: ['src/**/*.js', 'lib/**/*.js'], ignores: ['src/generated/**', 'lib/legacy/**'], rules: { 'no-console': 'error' } },
  ${filler.join(',\n  ')}
]\n`,
      'lib/legacy/old.js': 'export const old = 1\n',
      'lib/index.js': 'export const lib = 1\n',
      'src/generated/a.js': 'export const a = 1\n',
      'src/index.js': 'export const value = 1\n',
      'vendor/dep.js': 'export const dep = 1\n'
    })

    link(root, { eslint: true })

    const before = new ESLint({ cwd: root })
    const migration = await planMigrate({ root })
    const after = await pawlEngine(root, migration.policy)

    // A file the old config ignores everywhere is never a sample.
    expect(migration.samples).not.toContain('vendor/dep.js')

    for (const file of ['src/index.js', 'src/generated/a.js', 'lib/index.js', 'lib/legacy/old.js', 'lib/legacy/new.js'])
      expect(await level(after, file, 'no-console'), file).toBe(await level(before, file, 'no-console'))
  })

  it('keeps the exclusions of a scope no sampled file is in on its made-up file', async () => {
    const filler = Array.from({ length: 24 }, () => "{ files: ['**/*.js'], rules: { 'no-debugger': 'error' } }")
    const root = project({
      'package.json': { name: 'effective-stand-in-exclusions', private: true, type: 'module' },
      'eslint.config.js': `export default [
  { rules: { 'no-console': 'error' } },
  { files: ['future/**/*.js'], ignores: ['future/generated/**'], rules: { 'no-console': 'off' } },
  ${filler.join(',\n  ')}
]\n`,
      'src/index.js': 'export const value = 1\n'
    })

    link(root, { eslint: true })

    const before = new ESLint({ cwd: root })
    const migration = await planMigrate({ root })
    const after = await pawlEngine(root, migration.policy)

    expect(migration.samples).toContain('future/x.js')

    for (const file of ['src/index.js', 'future/a.js', 'future/generated/a.js', 'future/generated/deep/b.js'])
      expect(await level(after, file, 'no-console'), file).toBe(await level(before, file, 'no-console'))
  })

  it('names a scope for every folder from the folder of the sample it was found in', async () => {
    const filler = Array.from({ length: 24 }, () => "{ files: ['**/*.js'], rules: { 'no-debugger': 'error' } }")
    const root = project({
      'package.json': { name: 'effective-scope-everywhere', private: true, type: 'module' },
      'eslint.config.js': `export default [
  { rules: { 'no-console': 'error' } },
  { files: ['**/generated/**/*.js'], rules: { 'no-console': 'off' } },
  { files: ['lib/**/*.js'], rules: { 'no-console': 'warn' } },
  ${filler.join(',\n  ')}
]\n`,
      'src/generated/a.js': 'export const a = 1\n',
      'src/index.js': 'export const value = 1\n',
      'lib/generated/b.js': 'export const b = 1\n',
      'lib/index.js': 'export const lib = 1\n'
    })

    link(root, { eslint: true })

    const before = new ESLint({ cwd: root })
    const migration = await planMigrate({ root })
    const after = await pawlEngine(root, migration.policy)

    // The generated scope of src does not reach lib, which sets its own level first.
    expect(JSON.stringify(migration.policy.overrides)).not.toContain('"**/generated/**/*.js"')

    for (const file of [
      'src/index.js',
      'src/generated/a.js',
      'src/generated/c.js',
      'lib/index.js',
      'lib/generated/b.js'
    ])
      expect(await level(after, file, 'no-console'), file).toBe(await level(before, file, 'no-console'))
  })

  it('makes up a file for each alternative of a brace pattern no sample is in', async () => {
    const filler = Array.from({ length: 24 }, () => "{ files: ['**/*.js'], rules: { 'no-debugger': 'error' } }")
    const root = project({
      'package.json': { name: 'effective-braces', private: true, type: 'module' },
      'eslint.config.js': `export default [
  { rules: { 'no-alert': 'error' } },
  { files: ['{future,legacy,src}/**/*.js'], rules: { 'no-alert': 'off' } },
  ${filler.join(',\n  ')}
]\n`,
      'src/index.js': 'export const value = 1\n',
      'lib/index.js': 'export const lib = 1\n'
    })

    link(root, { eslint: true })

    const before = new ESLint({ cwd: root })
    const migration = await planMigrate({ root })
    const after = await pawlEngine(root, migration.policy)

    expect(migration.effective?.entries).toBeGreaterThan(24)
    // src has a real sample; the other two alternatives get one each.
    expect(migration.samples).toEqual(expect.arrayContaining(['future/x.js', 'legacy/x.js']))
    expect(migration.leftOut.join('\n')).not.toContain('matched no sampled file')
    expect(await level(before, 'legacy/a.js', 'no-alert')).toBe('off')

    for (const file of ['src/index.js', 'lib/index.js', 'future/a.js', 'legacy/a.js', 'legacy/deep/b.js'])
      expect(await level(after, file, 'no-alert'), file).toBe(await level(before, file, 'no-alert'))
  })

  it('makes up no file for a scope the old config ignores, and lists one no file can stand for', async () => {
    const filler = Array.from({ length: 24 }, () => "{ files: ['**/*.js'], rules: { 'no-debugger': 'error' } }")
    const root = project({
      'package.json': { name: 'effective-no-stand-in', private: true, type: 'module' },
      'eslint.config.js': `export default [
  { ignores: ['vendor/**'] },
  { files: ['vendor/**/*.js'], rules: { 'no-alert': 'off' } },
  { files: ['**/*.weird'], rules: { 'no-alert': 'off' } },
  ${filler.join(',\n  ')}
]\n`,
      'src/index.js': 'export const value = 1\n'
    })

    link(root, { eslint: true })

    const migration = await planMigrate({ root })

    expect(migration.samples).not.toContain('vendor/x.js')
    expect(migration.notes.join('\n')).not.toContain('made-up file')
    expect(migration.leftOut.join('\n')).toContain('1 file pattern of the old config matched no sampled file')
    expect(migration.leftOut.join('\n')).toContain('/**/*.weird')
  })

  it("keeps a level stricter than pawl's by default, and lowers it only with adoptStandard, saying so", async () => {
    const filler = Array.from({ length: 24 }, () => "{ files: ['**/*.js'], rules: { 'no-debugger': 'error' } }")
    const root = project({
      'package.json': { name: 'effective-stricter', private: true, type: 'module' },
      'eslint.config.js': `export default [
  { files: ['**/*.js'], rules: { 'no-nested-ternary': 'error', 'no-alert': 'warn' } },
  ${filler.join(',\n  ')}
]\n`,
      'src/index.js': 'export const value = 1\n',
      'scripts/build.js': 'export const build = 1\n'
    })

    link(root, { eslint: true })

    const plain = await planMigrate({ root })
    const kept = await pawlEngine(root, plain.policy)

    // Pawl runs no-nested-ternary at warn; the old config's error stays.
    expect(plain.policy.rules?.['no-nested-ternary']).toBe('error')
    expect(plain.effective?.adopted).toEqual([])

    for (const file of ['src/index.js', 'scripts/build.js', 'lib/future.js'])
      expect(await level(kept, file, 'no-nested-ternary'), file).toBe('error')

    const adopting = await planMigrate({ root, adoptStandard: true })
    const lowered = await pawlEngine(root, adopting.policy)

    expect(adopting.effective?.adopted).toEqual(
      expect.arrayContaining([
        { rule: 'no-nested-ternary', old: 'error', standard: 'warn', off: false },
        { rule: 'no-alert', old: 'warn', standard: 'error', off: false }
      ])
    )
    expect(await level(lowered, 'src/index.js', 'no-nested-ternary')).toBe('warn')
    expect(await level(lowered, 'src/index.js', 'no-alert')).toBe('error')

    applyPlan(adopting)

    const report = readFileSync(join(root, MIGRATION_REPORT), 'utf8')

    expect(report).toContain(
      "1 rule the old config ran at a stricter level now takes pawl's lower one: `no-nested-ternary` (error to warn)."
    )
    expect(report).not.toContain('`no-alert` (warn to error)')
  })

  it.each([
    ['off in src and error in scripts', 'off', 'error'],
    ['error in src and off in scripts', 'error', 'off']
  ])('with adoptStandard names a rule lowered on one sample and off on another, %s', async (_, inSrc, inScripts) => {
    const filler = Array.from({ length: 24 }, () => "{ files: ['**/*.js'], rules: { 'no-debugger': 'error' } }")
    const root = project({
      'package.json': { name: 'effective-adopt-order', private: true, type: 'module' },
      'eslint.config.js': `export default [
  { files: ['src/**/*.js'], rules: { 'no-nested-ternary': '${inSrc}' } },
  { files: ['scripts/**/*.js'], rules: { 'no-nested-ternary': '${inScripts}' } },
  ${filler.join(',\n  ')}
]\n`,
      'src/index.js': 'export const value = 1\n',
      'scripts/build.js': 'export const build = 1\n'
    })

    link(root, { eslint: true })

    const migration = await planMigrate({ root, adoptStandard: true })
    const after = await pawlEngine(root, migration.policy)

    // src is sampled before scripts either way, so the two cases see the levels in both orders.
    expect(migration.samples.indexOf('src/index.js')).toBeLessThan(migration.samples.indexOf('scripts/build.js'))
    expect(migration.effective?.adopted).toEqual([
      { rule: 'no-nested-ternary', old: 'error', standard: 'warn', off: true }
    ])

    for (const file of ['src/index.js', 'scripts/build.js'])
      expect(await level(after, file, 'no-nested-ternary'), file).toBe('warn')

    applyPlan(migration)

    const report = readFileSync(join(root, MIGRATION_REPORT), 'utf8')

    expect(report).toContain(
      '1 rule the old config had off will now report findings, which go into the baseline: `no-nested-ternary`.'
    )
    expect(report).toContain(
      "1 rule the old config ran at a stricter level now takes pawl's lower one: `no-nested-ternary` (error to warn)."
    )
    expect(report).toContain('| `no-nested-ternary` | error, off for some files | warn |')
    expect(report).toContain('Review the sampled rule differences, unavailable rules and rejected options')
  })

  it('refuses adoptStandard together with a policy to extend', async () => {
    await expect(planMigrate({ root: fixture(), extends: './company.js', adoptStandard: true })).rejects.toThrow(
      /--adopt-standard/
    )
  })
})
