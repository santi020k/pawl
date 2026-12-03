import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { check } from '../src/check/check.ts'
import { formatGithub, formatSarif } from '../src/check/ci-output.ts'
import { formatJson } from '../src/check/output.ts'
import { readCheckReport } from '../src/check/report-contract.ts'
import { type CheckResult, exitCode, isBlocked } from '../src/check/result.ts'
import { biome } from '../src/engines/biome/engine.ts'
import type { Engine } from '../src/engines/engine.ts'
import {
  GENERATED_FILE,
  generatedHash,
  generatedInputs,
  generatedRecord,
  readGenerated
} from '../src/engines/generated.ts'
import { OXLINT_OWNERSHIP_FILE } from '../src/engines/oxlint/config.ts'
import { oxlint } from '../src/engines/oxlint/engine.ts'
import { prettier } from '../src/engines/prettier/engine.ts'
import { loadProject } from '../src/policy/project.ts'
import { OXLINT_CONFIG_FILE } from '../src/project/config-files.ts'
import { doctor } from '../src/report/doctor.ts'
import { recordGenerated } from '../src/setup/generated.ts'
import { formatWritten, planInit } from '../src/setup/init.ts'
import { applyPlan } from '../src/setup/plan.ts'
import { planSync } from '../src/setup/sync.ts'
import type { SetupIssue } from '../src/types.ts'
import { isRecord, type JsonRecord } from '../src/utils/json.ts'
import { VERSION } from '../src/version.ts'
import { link, PACKAGE_ROOT, project, write } from './helpers.ts'

const OLDER = '0.0.1-older'

const MANIFEST = { name: 'fixture', private: true, type: 'module' }

const readJsonFile = (root: string, file: string): JsonRecord => {
  const value: unknown = JSON.parse(readFileSync(join(root, file), 'utf8'))

  return isRecord(value) ? value : {}
}

/** A project pawl synced and recorded, as `pawl sync` leaves it. */
const synced = async (files: Record<string, string | object>, extra: { prettier?: boolean } = {}): Promise<string> => {
  const root = project({ 'package.json': MANIFEST, ...files })

  link(root, extra)
  applyPlan(await planSync(root))
  await recordGenerated(root)

  return root
}

/** Stand in for an older pawl: the files and their inputs as they are now, recorded as that pawl's writing. */
const writtenBy = async (root: string, pawl: string, files: readonly string[]): Promise<void> => {
  write(root, { [GENERATED_FILE]: { ...generatedRecord(await loadProject(root), files), pawl } })
}

/** .oxlintrc.json as an older pawl might have written it: one rule it did not set yet. */
const olderOxlintConfig = (root: string): void => {
  const config = readJsonFile(root, OXLINT_CONFIG_FILE)
  const rules = isRecord(config.rules) ? { ...config.rules } : {}

  delete rules[Object.keys(rules)[0] ?? '']
  write(root, { [OXLINT_CONFIG_FILE]: { ...config, rules } })
}

/** An Oxlint project whose .oxlintrc.json is as an older pawl wrote it, from the policy and project as they are. */
const outdatedOxlint = async (files: Record<string, string | object> = {}): Promise<string> => {
  const root = await synced({ 'pawl.config.json': { engine: 'oxlint' }, ...files })

  olderOxlintConfig(root)
  await writtenBy(root, OLDER, [OXLINT_CONFIG_FILE, 'biome.json'])

  return root
}

const codes = async (root: string, engine: Engine): Promise<string[]> =>
  engine.inspect(await loadProject(root)).issues.map(issue => issue.code)

const cli = (root: string, ...args: string[]): ReturnType<typeof spawnSync<string>> =>
  spawnSync(process.execPath, [join(PACKAGE_ROOT, 'src/cli.ts'), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CI: '', GITHUB_ACTIONS: '', NO_COLOR: '1', PAWL_AGENT: '0' }
  })

/** The lines of a plan that write a file, in order. */
const writeLines = (stdout: string): string[] => stdout.split('\n').filter(line => /^(?:Write|Update) /.test(line))

describe('config files an older pawl wrote', () => {
  it('reports a file left as an older pawl wrote it as outdated, not edited', async () => {
    const root = await outdatedOxlint()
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

    await writtenBy(root, OLDER, [OXLINT_CONFIG_FILE])
    olderOxlintConfig(root)

    expect(await codes(root, oxlint)).toEqual(['oxlint-config-stale'])
  })

  it('reports a stale file as before when there is no record, as after a sync by an older pawl', async () => {
    const root = await outdatedOxlint()

    rmSync(join(root, GENERATED_FILE))

    expect(await codes(root, oxlint)).toEqual(['oxlint-config-stale'])
  })

  it('ignores a record that is not one pawl wrote', async () => {
    const root = await outdatedOxlint()
    const good = readJsonFile(root, GENERATED_FILE)
    const inputs = readGenerated(root)?.inputs ?? {}

    expect(await codes(root, oxlint)).toEqual(['config-outdated'])

    for (const record of [
      'not json',
      '',
      [],
      { ...good, version: 2 },
      { ...good, pawl: undefined },
      { ...good, pawl: '' },
      { ...good, files: { [OXLINT_CONFIG_FILE]: 'not a hash' } },
      { ...good, files: [] },
      // A record from before the inputs were recorded, or with inputs pawl did not write.
      { ...good, inputs: undefined },
      { ...good, inputs: {} },
      { ...good, inputs: { ...inputs, policy: 'not a hash' } }
    ]) {
      write(root, { [GENERATED_FILE]: record })
      expect(readGenerated(root), JSON.stringify(record)).toBeUndefined()
      expect(await codes(root, oxlint)).toEqual(['oxlint-config-stale'])
    }

    // Well formed, but with an input this pawl does not compute, as a newer pawl might write.
    write(root, { [GENERATED_FILE]: { ...good, inputs: { ...inputs, engines: 'a'.repeat(64) } } })
    expect(readGenerated(root)).toBeDefined()
    expect(await codes(root, oxlint)).toEqual(['oxlint-config-stale'])
  })

  it('ignores a record that is not a plain file in a plain .pawl folder', async () => {
    const root = await outdatedOxlint()
    const text = readFileSync(join(root, GENERATED_FILE), 'utf8')
    const elsewhere = project({ 'generated.json': text, '.pawl/generated.json': text })

    rmSync(join(root, GENERATED_FILE))
    symlinkSync(join(elsewhere, 'generated.json'), join(root, GENERATED_FILE))
    expect(readGenerated(root)).toBeUndefined()
    expect(await codes(root, oxlint)).toEqual(['oxlint-config-stale'])

    rmSync(join(root, GENERATED_FILE))
    mkdirSync(join(root, GENERATED_FILE))
    expect(readGenerated(root)).toBeUndefined()
    expect(await codes(root, oxlint)).toEqual(['oxlint-config-stale'])

    // The whole folder linked from outside the project, record and all.
    renameSync(join(root, '.pawl'), join(root, 'moved'))
    symlinkSync(join(elsewhere, '.pawl'), join(root, '.pawl'))
    expect(readGenerated(root)).toBeUndefined()
    expect(await codes(root, oxlint)).toEqual(['oxlint-config-stale'])
  })

  it('reports a stale file as before when this pawl wrote it, since then the policy changed', async () => {
    const root = await synced({ 'pawl.config.json': { engine: 'oxlint' } })

    olderOxlintConfig(root)
    await writtenBy(root, VERSION, [OXLINT_CONFIG_FILE])

    expect(await codes(root, oxlint)).toEqual(['oxlint-config-stale'])
  })

  it('does not count formatting or key order as an edit', async () => {
    const root = await outdatedOxlint()
    const config = readJsonFile(root, OXLINT_CONFIG_FILE)
    const reversed = Object.fromEntries(Object.entries(config).reverse())

    write(root, { [OXLINT_CONFIG_FILE]: `${JSON.stringify(reversed)}\r\n` })

    expect(await codes(root, oxlint)).toEqual(['config-outdated'])
  })

  it("tells an update from an edit for biome.json and pawl's own Biome rules", async () => {
    const root = await synced({
      'package.json': { ...MANIFEST, dependencies: { openai: '^6.0.0' } }
    })
    const rule = '.pawl/rules/ai-keys.grit'

    expect(existsSync(join(root, rule))).toBe(true)

    // As when a release adds code patterns to a guard the project already has: the older pawl wrote
    // no rule file for them, so biome.json named no plugin and the file was not there.
    const { plugins: _plugins, ...older } = readJsonFile(root, 'biome.json')

    write(root, { 'biome.json': older })
    rmSync(join(root, rule))
    await writtenBy(root, OLDER, ['biome.json'])

    const issues = biome.inspect(await loadProject(root)).issues

    expect(issues.map(issue => issue.code)).toEqual(['config-outdated', 'config-outdated'])
    expect(issues[1]?.message).toBe(
      `${rule} is missing: pawl ${VERSION} writes it, and pawl ${OLDER}, which wrote the config files, did not.`
    )

    // A rule file the older pawl wrote and someone then deleted, or edited, is not the update's doing.
    write(root, { [rule]: '// the rule\n' })
    await writtenBy(root, OLDER, ['biome.json', rule])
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
    await writtenBy(root, OLDER, [file])
    expect(await codes(root, prettier)).toEqual(['config-outdated'])

    write(root, { [file]: { ...config, semi: !config.semi, printWidth: 1 } })
    expect(await codes(root, prettier)).toEqual(['prettier-config-stale'])
  })
})

describe('what an outdated config file is written from', () => {
  it('reports a file as stale when the policy changed and was not synced', async () => {
    for (const policy of [
      { engine: 'oxlint', rules: { 'no-console': 'error' } },
      { engine: 'oxlint', ignore: ['generated/**'] },
      { engine: 'oxlint', globals: ['figma'] },
      { engine: 'oxlint', style: { lineWidth: 100 } },
      { engine: 'oxlint', runtime: ['node', 'worker'] }
    ]) {
      const root = await outdatedOxlint()

      expect(await codes(root, oxlint)).toEqual(['config-outdated'])
      write(root, { 'pawl.config.json': policy })
      expect(await codes(root, oxlint), JSON.stringify(policy)).toEqual(['oxlint-config-stale'])
    }
  })

  it('reports a file as stale when a policy the project extends changed', async () => {
    const root = await outdatedOxlint({
      'pawl.config.json': { engine: 'oxlint', extends: './company.json' },
      'company.json': { rules: { 'no-console': 'warn' } }
    })

    expect(await codes(root, oxlint)).toEqual(['config-outdated'])
    write(root, { 'company.json': { rules: { 'no-console': 'error' } } })
    expect(await codes(root, oxlint)).toEqual(['oxlint-config-stale'])
  })

  it('does not count what the policy says that no config file is written from', async () => {
    const root = await outdatedOxlint()

    // The warning limit, and a value the policy gives that pawl's defaults give too.
    write(root, { 'pawl.config.json': { engine: 'oxlint', maxWarnings: 3, style: { lineWidth: 120 } } })
    expect(await codes(root, oxlint)).toEqual(['config-outdated'])
  })

  it('reports a file as stale when the project changed in a way its config is written from', async () => {
    for (const change of [
      // A dependency a guard watches.
      { 'package.json': { ...MANIFEST, dependencies: { openai: '^6.0.0' } } },
      // A technology.
      { 'package.json': { ...MANIFEST, dependencies: { react: '^19.0.0' } } },
      // A runtime.
      { 'wrangler.toml': 'name = "fixture"\n' }
    ]) {
      const root = await outdatedOxlint()

      write(root, change)
      expect(await codes(root, oxlint), JSON.stringify(change)).toEqual(['oxlint-config-stale'])
    }
  })

  it('does not count a dependency no config file is written from', async () => {
    const root = await outdatedOxlint()

    write(root, { 'package.json': { ...MANIFEST, dependencies: { 'left-pad': '^1.3.0' } } })
    expect(await codes(root, oxlint)).toEqual(['config-outdated'])
  })

  it("reports a file as stale when pawl's record of the globals it wrote changed", async () => {
    const root = await outdatedOxlint()

    write(root, { [OXLINT_OWNERSHIP_FILE]: { version: 1, globals: ['figma'] } })
    expect(await codes(root, oxlint)).toEqual(['oxlint-config-stale'])
  })

  it('gives the same inputs for the same project, and others when it changes', async () => {
    const root = await synced({ 'pawl.config.json': { engine: 'oxlint' } })
    const before = generatedInputs(await loadProject(root))

    expect(Object.keys(before)).toEqual(['policy', 'project', 'records'])
    expect(generatedInputs(await loadProject(root))).toEqual(before)

    write(root, { 'pawl.config.json': { engine: 'oxlint', rules: { 'no-console': 'error' } } })

    const after = generatedInputs(await loadProject(root))

    expect(after.policy).not.toBe(before.policy)
    expect(after.project).toBe(before.project)
    expect(after.records).toBe(before.records)
  })
})

describe('the check with an outdated config file', () => {
  it('keeps checking and passes, in CI too, with a warning', async () => {
    const root = await outdatedOxlint({ 'src/a.js': 'export const a = 1\n' })

    // As sync leaves them: formatted, which does not change what the record holds.
    await formatWritten(root, [OXLINT_CONFIG_FILE, 'biome.json'])

    const result = await check({ root })
    const json = formatJson(result)

    expect(result.findings).toEqual([])
    expect(result.setup.map(issue => issue.code)).toEqual(['config-outdated'])
    expect(result.engines).toContain('oxlint')
    expect(isBlocked(result.setup)).toBe(false)
    expect(exitCode(result)).toBe(0)
    expect(exitCode(result, true)).toBe(0)
    expect(readCheckReport(json, 0)).toMatchObject({ status: 'ok' })
    expect(readCheckReport(json, 0, { ci: true })).toMatchObject({ status: 'ok' })
    expect(readCheckReport(json, 2, { ci: true })).toMatchObject({ status: 'invalid' })

    // A warning on the run, not an error, in CI too.
    // A workflow command escapes the colon of a property as %3A.
    const title = `pawl/setup${'%3A'}config-outdated`

    expect(formatGithub(result, { ci: true }).startsWith(`::warning title=${title}::`)).toBe(true)

    const sarif: unknown = JSON.parse(formatSarif(result, { ci: true }))

    expect(sarif).toMatchObject({
      runs: [{ invocations: [{ executionSuccessful: true, toolExecutionNotifications: [{ level: 'warning' }] }] }]
    })

    // The doctor lists it without failing.
    const report = await doctor(root)
    const outdated = result.setup[0]?.message ?? 'none'

    expect(report.problems.join('\n')).not.toContain(outdated)
    expect(report.limitations.join('\n')).toContain(outdated)
  })

  it('fails in CI as before when the record is missing or unusable', async () => {
    const root = await outdatedOxlint({ 'src/a.js': 'export const a = 1\n' })

    await formatWritten(root, [OXLINT_CONFIG_FILE, 'biome.json'])

    for (const record of [undefined, 'not json', { version: 1, pawl: OLDER, files: {} }]) {
      if (record === undefined) rmSync(join(root, GENERATED_FILE))
      else write(root, { [GENERATED_FILE]: record })

      const result = await check({ root })

      expect(result.setup.map(issue => issue.code)).toEqual(['oxlint-config-stale'])
      expect(exitCode(result)).toBe(0)
      expect(exitCode(result, true)).toBe(2)
      expect(readCheckReport(formatJson(result), 2, { ci: true })).toMatchObject({ status: 'setup' })
    }
  })

  it('fails in CI when any other setup problem is next to an outdated file', () => {
    const outdated: SetupIssue = { code: 'config-outdated', message: 'outdated' }
    const result = (setup: SetupIssue[]): CheckResult => ({
      findings: [],
      baselined: 0,
      setup,
      engines: ['biome'],
      commands: [],
      hasBaseline: false,
      canShrinkBaseline: false,
      nothingToCheck: false
    })

    expect(exitCode(result([outdated]), true)).toBe(0)
    expect(exitCode(result([outdated, { code: 'biome-config-stale', message: 'stale' }]), true)).toBe(2)
    expect(exitCode(result([outdated, { code: 'packs-inactive', message: 'idle' }]), true)).toBe(2)
    expect(exitCode(result([outdated, { code: 'engine-failed', message: 'failed' }]))).toBe(2)
  })
})

describe('recording what sync wrote', () => {
  it('records each file in line with the policy and what it was written from, and leaves an unchanged record alone', async () => {
    const root = await synced({
      'package.json': { ...MANIFEST, dependencies: { openai: '^6.0.0' } }
    })
    const text = readFileSync(join(root, GENERATED_FILE), 'utf8')

    expect(readGenerated(root)).toEqual({
      version: 1,
      pawl: VERSION,
      inputs: generatedInputs(await loadProject(root)),
      files: {
        '.pawl/rules/ai-keys.grit': generatedHash(root, '.pawl/rules/ai-keys.grit'),
        'biome.json': generatedHash(root, 'biome.json')
      }
    })
    expect(Object.keys(readJsonFile(root, GENERATED_FILE))).toEqual(['version', 'pawl', 'inputs', 'files'])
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
    expect((await planSync(root)).record).toBeUndefined()
  })

  it('pawl sync brings an outdated file in line and refreshes the record', async () => {
    const root = await outdatedOxlint()

    expect(await codes(root, oxlint)).toEqual(['config-outdated'])

    const sync = cli(root, 'sync')

    expect(sync.status, sync.stderr).toBe(0)
    expect(sync.stdout).toContain(`Updated ${OXLINT_CONFIG_FILE}`)
    expect(sync.stdout).toContain(`Updated ${GENERATED_FILE}`)
    expect(readGenerated(root)).toEqual({
      version: 1,
      pawl: VERSION,
      inputs: generatedInputs(await loadProject(root)),
      files: {
        [OXLINT_CONFIG_FILE]: generatedHash(root, OXLINT_CONFIG_FILE),
        'biome.json': generatedHash(root, 'biome.json')
      }
    })
    expect(await codes(root, oxlint)).toEqual([])
  })

  it('lists the record among the writes of a dry run, and writes nothing', async () => {
    const root = project({ 'package.json': MANIFEST })

    link(root)

    const init = cli(root, 'init', '--yes', '--no-install', '--no-editor', '--no-baseline', '--dry-run')

    expect(init.status, init.stderr).toBe(0)
    expect(writeLines(init.stdout).at(-1)).toMatch(
      /^Write {2}\.pawl\/generated\.json {2}\(which pawl wrote the config files, and from what/
    )
    expect((await planInit({ root, install: false, editor: false, baseline: false })).record?.kind).toBe('create')
    expect(existsSync(join(root, '.pawl'))).toBe(false)

    // Set up as an older pawl left it: the config files, and no record.
    applyPlan(await planSync(root))

    const missing = cli(root, 'sync', '--dry-run')

    expect(missing.status, missing.stderr).toBe(0)
    expect(writeLines(missing.stdout)).toEqual([expect.stringMatching(/^Write {2}\.pawl\/generated\.json {2}\(/)])
    expect(missing.stdout).not.toContain('Config files are up to date.')
    expect(existsSync(join(root, GENERATED_FILE))).toBe(false)

    await recordGenerated(root)
    expect(cli(root, 'sync', '--dry-run').stdout).toBe(
      'Config files are up to date.\n\nDry run. Nothing was changed.\n'
    )

    const text = readFileSync(join(root, GENERATED_FILE), 'utf8')

    write(root, { 'pawl.config.json': { rules: { 'no-console': 'error' } } })

    const changed = writeLines(cli(root, 'sync', '--dry-run').stdout)

    expect(changed).toContainEqual(expect.stringMatching(/^Update biome\.json {2}\(/))
    expect(changed.at(-1)).toMatch(/^Update \.pawl\/generated\.json {2}\(/)
    expect(readFileSync(join(root, GENERATED_FILE), 'utf8')).toBe(text)
  })

  it('refuses a .pawl folder that leads outside the project, with a setup error', async () => {
    const root = await synced({})
    const outside = project({ 'user.txt': 'untouched\n' })

    rmSync(join(root, GENERATED_FILE))
    renameSync(join(root, '.pawl'), join(root, 'moved'))
    symlinkSync(outside, join(root, '.pawl'))

    await expect(recordGenerated(root)).rejects.toThrow('.pawl is not a plain folder inside the project')
    await expect(planSync(root)).rejects.toThrow('.pawl is not a plain folder inside the project')

    const sync = cli(root, 'sync')

    expect(sync.status, sync.stdout).toBe(2)
    expect(sync.stderr).toContain(
      `.pawl is not a plain folder inside the project. Pawl left ${GENERATED_FILE} unwritten.`
    )
    expect(readdirSync(outside)).toEqual(['user.txt'])
  })

  it('refuses a record that is a link, and leaves what it points to alone', async () => {
    const root = await synced({})
    const outside = project({ 'generated.json': 'theirs\n' })

    rmSync(join(root, GENERATED_FILE))
    symlinkSync(join(outside, 'generated.json'), join(root, GENERATED_FILE))

    await expect(recordGenerated(root)).rejects.toThrow(`${GENERATED_FILE} is not a plain file`)

    const sync = cli(root, 'sync')

    expect(sync.status, sync.stdout).toBe(2)
    expect(sync.stderr).toContain(`${GENERATED_FILE} is not a plain file. Pawl left it unchanged.`)
    expect(readFileSync(join(outside, 'generated.json'), 'utf8')).toBe('theirs\n')
  })
})
