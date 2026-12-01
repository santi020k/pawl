import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { check } from '../src/check/check.ts'
import { formatJson } from '../src/check/output.ts'
import { readCheckReport } from '../src/check/report-contract.ts'
import { exitCode, isBlocked } from '../src/check/result.ts'
import { biome } from '../src/engines/biome/engine.ts'
import { GENERATED_FILE, generatedHash, generatedRecord, readGenerated } from '../src/engines/generated.ts'
import { oxlint } from '../src/engines/oxlint/engine.ts'
import { prettier } from '../src/engines/prettier/engine.ts'
import { loadProject } from '../src/policy/project.ts'
import { OXLINT_CONFIG_FILE } from '../src/project/config-files.ts'
import { applyPlan } from '../src/setup/plan.ts'
import { planSync, recordGenerated } from '../src/setup/sync.ts'
import { isRecord } from '../src/utils/json.ts'
import { VERSION } from '../src/version.ts'
import { link, PACKAGE_ROOT, project, write } from './helpers.ts'

const OLDER = '0.0.1-older'

type JsonFile = Record<string, unknown>

const readJsonFile = (root: string, file: string): JsonFile =>
  JSON.parse(readFileSync(join(root, file), 'utf8')) as JsonFile

/** A project pawl synced and recorded, as `pawl sync` leaves it. */
const synced = async (files: Record<string, string | object>, extra: { prettier?: boolean } = {}): Promise<string> => {
  const root = project({ 'package.json': { name: 'fixture', private: true, type: 'module' }, ...files })

  link(root, extra)
  applyPlan(await planSync(root))
  await recordGenerated(root)

  return root
}

/** Stand in for an older pawl: the files as they are now, recorded as that pawl's writing. */
const writtenBy = (root: string, pawl: string, files: readonly string[]): void => {
  write(root, { [GENERATED_FILE]: { ...generatedRecord(root, files), pawl } })
}

/** .oxlintrc.json as an older pawl might have written it: one rule it did not set yet. */
const olderOxlintConfig = (root: string): void => {
  const config = readJsonFile(root, OXLINT_CONFIG_FILE)
  const rules = isRecord(config.rules) ? { ...config.rules } : {}

  delete rules[Object.keys(rules)[0] ?? '']
  write(root, { [OXLINT_CONFIG_FILE]: { ...config, rules } })
}

const codes = async (root: string, engine: typeof oxlint): Promise<string[]> =>
  engine.inspect(await loadProject(root)).issues.map(issue => issue.code)

describe('config files an older pawl wrote', () => {
  it('reports a file left as an older pawl wrote it as outdated, not edited', async () => {
    const root = await synced({ 'pawl.config.json': { engine: 'oxlint' } })

    olderOxlintConfig(root)
    writtenBy(root, OLDER, [OXLINT_CONFIG_FILE, 'biome.json'])

    const state = oxlint.inspect(await loadProject(root))

    expect(state.issues).toEqual([
      {
        code: 'config-outdated',
        message: `${OXLINT_CONFIG_FILE} is as pawl ${OLDER} wrote it, and pawl ${VERSION} writes it differently.`,
        fix: 'Run "pawl sync" and commit the result.'
      }
    ])
    // Oxlint keeps checking with the file on disk.
    expect(state.runnable).toBe(true)
  })

  it('reports a file someone edited after the older pawl wrote it as stale', async () => {
    const root = await synced({ 'pawl.config.json': { engine: 'oxlint' } })

    writtenBy(root, OLDER, [OXLINT_CONFIG_FILE])
    olderOxlintConfig(root)

    expect(await codes(root, oxlint)).toEqual(['oxlint-config-stale'])
  })

  it('reports a stale file as before when there is no record, as after a sync by an older pawl', async () => {
    const root = await synced({ 'pawl.config.json': { engine: 'oxlint' } })

    rmSync(join(root, GENERATED_FILE))
    olderOxlintConfig(root)

    expect(await codes(root, oxlint)).toEqual(['oxlint-config-stale'])
  })

  it('ignores a record that is not one pawl wrote', async () => {
    const root = await synced({ 'pawl.config.json': { engine: 'oxlint' } })

    olderOxlintConfig(root)

    for (const record of [
      'not json',
      { version: 2, pawl: OLDER, files: {} },
      { version: 1, pawl: OLDER, files: { [OXLINT_CONFIG_FILE]: 'not a hash' } },
      { version: 1, files: {} }
    ]) {
      write(root, { [GENERATED_FILE]: record })
      expect(readGenerated(root)).toBeUndefined()
      expect(await codes(root, oxlint)).toEqual(['oxlint-config-stale'])
    }
  })

  it('reports a stale file as before when this pawl wrote it, since then the policy changed', async () => {
    const root = await synced({ 'pawl.config.json': { engine: 'oxlint' } })

    olderOxlintConfig(root)
    writtenBy(root, VERSION, [OXLINT_CONFIG_FILE])

    expect(await codes(root, oxlint)).toEqual(['oxlint-config-stale'])
  })

  it('does not count formatting or key order as an edit', async () => {
    const root = await synced({ 'pawl.config.json': { engine: 'oxlint' } })

    olderOxlintConfig(root)
    writtenBy(root, OLDER, [OXLINT_CONFIG_FILE])

    const config = readJsonFile(root, OXLINT_CONFIG_FILE)
    const reversed = Object.fromEntries(Object.entries(config).reverse())

    write(root, { [OXLINT_CONFIG_FILE]: `${JSON.stringify(reversed)}\r\n` })

    expect(await codes(root, oxlint)).toEqual(['config-outdated'])
  })

  it("tells an update from an edit for biome.json and pawl's own Biome rules", async () => {
    const root = await synced({
      'package.json': { name: 'fixture', private: true, type: 'module', dependencies: { openai: '^6.0.0' } }
    })
    const rule = '.pawl/rules/ai-keys.grit'

    expect(existsSync(join(root, rule))).toBe(true)

    // An older pawl had no rule for the key, so biome.json named no plugin and the file was not there.
    const { plugins: _plugins, ...older } = readJsonFile(root, 'biome.json')

    write(root, { 'biome.json': older })
    rmSync(join(root, rule))
    writtenBy(root, OLDER, ['biome.json'])

    const issues = biome.inspect(await loadProject(root)).issues

    expect(issues.map(issue => issue.code)).toEqual(['config-outdated', 'config-outdated'])
    expect(issues[1]?.message).toBe(
      `${rule} is missing: pawl ${VERSION} writes it, and pawl ${OLDER}, which wrote the config files, did not.`
    )

    // A rule file the older pawl wrote and someone then deleted, or edited, is not the update's doing.
    write(root, { [rule]: '// the rule\n' })
    writtenBy(root, OLDER, ['biome.json', rule])
    rmSync(join(root, rule))
    expect((await codes(root, biome)).slice(1)).toEqual(['biome-config-stale'])

    write(root, { [rule]: '// edited\n' })
    expect((await codes(root, biome)).slice(1)).toEqual(['biome-config-stale'])

    write(root, { 'biome.json': { ...older, vcs: { enabled: false } } })
    expect((await codes(root, biome))[0]).toBe('biome-config-stale')
  })

  it('tells an update from an edit for the Prettier config', async () => {
    const root = await synced({ 'pawl.config.json': { formatter: 'prettier' } }, { prettier: true })
    const file = '.prettierrc.json'
    const config = readJsonFile(root, file)

    write(root, { [file]: { ...config, semi: !config.semi } })
    writtenBy(root, OLDER, [file])
    expect(await codes(root, prettier)).toEqual(['config-outdated'])

    write(root, { [file]: { ...config, semi: !config.semi, printWidth: 1 } })
    expect(await codes(root, prettier)).toEqual(['prettier-config-stale'])
  })
})

describe('the check with an outdated config file', () => {
  it('keeps checking, passes a plain check and fails one in CI', async () => {
    const root = await synced({ 'pawl.config.json': { engine: 'oxlint' }, 'src/a.js': 'export const a = 1\n' })

    olderOxlintConfig(root)
    writtenBy(root, OLDER, [OXLINT_CONFIG_FILE, 'biome.json'])

    const result = await check({ root })

    expect(result.findings).toEqual([])
    expect(result.setup.map(issue => issue.code)).toEqual(['config-outdated'])
    expect(result.engines).toContain('oxlint')
    expect(isBlocked(result.setup)).toBe(false)
    expect(exitCode(result)).toBe(0)
    expect(exitCode(result, true)).toBe(2)
    expect(readCheckReport(formatJson(result), 0)).toMatchObject({ status: 'ok' })
    expect(readCheckReport(formatJson(result), 2, { ci: true })).toMatchObject({ status: 'setup' })
  })
})

describe('recording what sync wrote', () => {
  it('records each file in line with the policy, by this pawl, and leaves an unchanged record alone', async () => {
    const root = await synced({
      'package.json': { name: 'fixture', private: true, type: 'module', dependencies: { openai: '^6.0.0' } }
    })
    const text = readFileSync(join(root, GENERATED_FILE), 'utf8')

    expect(readGenerated(root)).toEqual({
      version: 1,
      pawl: VERSION,
      files: {
        '.pawl/rules/ai-keys.grit': generatedHash(root, '.pawl/rules/ai-keys.grit'),
        'biome.json': generatedHash(root, 'biome.json')
      }
    })
    expect(await recordGenerated(root)).toBeUndefined()
    expect(readFileSync(join(root, GENERATED_FILE), 'utf8')).toBe(text)
  })

  it('leaves out a file that is not in line with the policy', async () => {
    const root = await synced({ 'pawl.config.json': { engine: 'oxlint' } })

    olderOxlintConfig(root)
    expect(await recordGenerated(root)).toBe('update')
    expect(Object.keys(readGenerated(root)?.files ?? {})).toEqual(['biome.json'])
  })

  it('writes no record for a project with no config file to sync', async () => {
    const root = project({
      'package.json': { name: 'fixture', private: true },
      'pawl.config.json': { engine: 'eslint', formatter: 'prettier' },
      '.prettierrc.js': 'export default {}\n'
    })

    link(root)
    expect(await recordGenerated(root)).toBeUndefined()
    expect(existsSync(join(root, GENERATED_FILE))).toBe(false)
  })

  it('pawl sync brings an outdated file in line and refreshes the record', async () => {
    const root = await synced({ 'pawl.config.json': { engine: 'oxlint' } })

    olderOxlintConfig(root)
    writtenBy(root, OLDER, [OXLINT_CONFIG_FILE, 'biome.json'])
    expect(await codes(root, oxlint)).toEqual(['config-outdated'])

    const sync = spawnSync(process.execPath, [join(PACKAGE_ROOT, 'src/cli.ts'), 'sync'], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, CI: '', GITHUB_ACTIONS: '', NO_COLOR: '1', PAWL_AGENT: '0' }
    })

    expect(sync.status, sync.stderr).toBe(0)
    expect(sync.stdout).toContain(`Updated ${OXLINT_CONFIG_FILE}`)
    expect(sync.stdout).toContain(`Updated ${GENERATED_FILE}`)
    expect(readGenerated(root)).toEqual({
      version: 1,
      pawl: VERSION,
      files: {
        [OXLINT_CONFIG_FILE]: generatedHash(root, OXLINT_CONFIG_FILE),
        'biome.json': generatedHash(root, 'biome.json')
      }
    })
    expect(await codes(root, oxlint)).toEqual([])
  })
})
