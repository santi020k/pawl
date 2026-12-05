import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, renameSync, symlinkSync } from 'node:fs'
import { join, sep } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { check } from '../src/check/check.ts'
import { BIOME_OWNERSHIP_FILE } from '../src/engines/biome/ownership.ts'
import { OXLINT_OWNERSHIP_FILE } from '../src/engines/oxlint/config.ts'
import { planInit } from '../src/setup/init.ts'
import { applyPlan } from '../src/setup/plan.ts'
import { planSync } from '../src/setup/sync.ts'
import type { PolicyInput } from '../src/types.ts'
import { link, PACKAGE_ROOT, project, write } from './helpers.ts'

/** Make a JSON write to a path ending in `path` fail once `skip` earlier writes to it went through. */
const interrupt = vi.hoisted(() => ({ path: '', skip: 0 }))

vi.mock('../src/utils/json.ts', async importOriginal => {
  const json = await importOriginal<typeof import('../src/utils/json.ts')>()

  return {
    ...json,
    writeJson: (file: string, value: unknown): void => {
      // Windows passes backslashes; the targets are written with forward slashes.
      if (interrupt.path && file.split(sep).join('/').endsWith(interrupt.path)) {
        if (interrupt.skip === 0) {
          interrupt.path = ''
          throw new Error('interrupted write')
        }

        interrupt.skip -= 1
      }

      json.writeJson(file, value)
    }
  }
})

const failWrite = (path: string, skip: number): void => {
  interrupt.path = path
  interrupt.skip = skip
}

const read = (root: string, file: string): string => readFileSync(join(root, file), 'utf8')
const json = (root: string, file: string): Record<string, unknown> =>
  JSON.parse(read(root, file)) as Record<string, unknown>
const recorded = (root: string, file: string): unknown => json(root, file).globals
const setupCodes = async (root: string): Promise<string[]> => (await check({ root })).setup.map(issue => issue.code)

describe('oxlint globals ownership after an interrupted sync', { timeout: 60_000 }, () => {
  // Prettier formats, so the Oxlint record is the only thing pawl writes into .pawl.
  const ready = async (globals: string[]): Promise<string> => {
    const root = project({
      'package.json': { name: 'fixture', private: true, type: 'module' },
      'pawl.config.json': { engine: 'oxlint', formatter: 'prettier', globals }
    })

    link(root)
    applyPlan(await planInit({ root, engine: 'oxlint', install: false, editor: false }))

    return root
  }
  const policy = (root: string, globals: string[]): void =>
    write(root, { 'pawl.config.json': { engine: 'oxlint', formatter: 'prettier', globals } satisfies PolicyInput })
  const rootGlobals = (root: string): unknown => json(root, '.oxlintrc.json').globals

  it('records a name before the config holds it, and a retry narrows the record', async () => {
    const root = await ready(['figma'])

    policy(root, ['__html__'])
    // The record write after the config write fails: the intent recorded before it stays.
    const plan = await planSync(root)

    failWrite(OXLINT_OWNERSHIP_FILE, 1)
    expect(() => applyPlan(plan)).toThrow('interrupted write')
    expect(rootGlobals(root)).toEqual({ __html__: 'readonly' })
    expect(recorded(root, OXLINT_OWNERSHIP_FILE)).toEqual(['__html__', 'figma'])

    // The config is current, but the record is not: the retry repairs it.
    expect(await setupCodes(root)).toContain('oxlint-config-stale')
    applyPlan(await planSync(root))
    expect(recorded(root, OXLINT_OWNERSHIP_FILE)).toEqual(['__html__'])
    expect(await setupCodes(root)).not.toContain('oxlint-config-stale')

    // A later policy that drops the name takes it out: it was never left unowned.
    policy(root, [])
    applyPlan(await planSync(root))
    expect(rootGlobals(root)).toBeUndefined()
    expect((await planSync(root)).actions).toEqual([])
  })

  it('leaves the config unchanged when the intent cannot be recorded', async () => {
    const root = await ready(['figma'])
    const before = read(root, '.oxlintrc.json')

    policy(root, ['__html__'])
    const plan = await planSync(root)

    failWrite(OXLINT_OWNERSHIP_FILE, 0)
    expect(() => applyPlan(plan)).toThrow('interrupted write')
    expect(read(root, '.oxlintrc.json')).toBe(before)
    expect(recorded(root, OXLINT_OWNERSHIP_FILE)).toEqual(['figma'])
  })

  it('repairs a record that misses a name the current config holds, then drops it', async () => {
    const root = await ready(['figma', '__html__'])
    const config = read(root, '.oxlintrc.json')

    // As an older write that stopped after the config left it.
    write(root, { [OXLINT_OWNERSHIP_FILE]: { version: 1, globals: ['figma'] } })
    expect(await setupCodes(root)).toContain('oxlint-config-stale')
    applyPlan(await planSync(root))
    expect(read(root, '.oxlintrc.json')).toBe(config)
    expect(recorded(root, OXLINT_OWNERSHIP_FILE)).toEqual(['figma', '__html__'])

    policy(root, ['figma'])
    applyPlan(await planSync(root))
    expect(rootGlobals(root)).toEqual({ figma: 'readonly' })
  })

  it('refuses a .pawl folder that leads outside the project, with a setup error', async () => {
    const external = project({ 'user.txt': 'untouched\n' })
    const root = project({
      'package.json': { name: 'fixture', private: true, type: 'module' },
      'pawl.config.json': { engine: 'oxlint', formatter: 'prettier', globals: ['figma'] }
    })

    link(root)
    symlinkSync(external, join(root, '.pawl'))

    await expect(planSync(root)).rejects.toThrow('.pawl is not a plain folder inside the project')

    const result = spawnSync(process.execPath, [join(PACKAGE_ROOT, 'src/cli.ts'), 'sync', '--yes'], {
      cwd: root,
      encoding: 'utf8'
    })

    expect(result.status, result.stdout).toBe(2)
    expect(result.stderr).toContain('.pawl is not a plain folder inside the project')
    expect(existsSync(join(root, '.oxlintrc.json'))).toBe(false)
    expect(readdirSync(external)).toEqual(['user.txt'])
    expect(read(external, 'user.txt')).toBe('untouched\n')
  })

  it('refuses a .pawl folder linked outside the project after planning', async () => {
    const external = project({ 'user.txt': 'untouched\n' })
    const root = await ready(['figma'])
    const before = read(root, '.oxlintrc.json')

    policy(root, ['__html__'])
    const plan = await planSync(root)

    // Replace the real folder with a link out of the project.
    renameSync(join(root, '.pawl'), join(root, 'moved'))
    symlinkSync(external, join(root, '.pawl'))
    expect(() => applyPlan(plan)).toThrow('.pawl is not a plain folder inside the project')
    expect(read(root, '.oxlintrc.json')).toBe(before)
    expect(readdirSync(external)).toEqual(['user.txt'])
  })
})

describe('Biome globals ownership after an interrupted sync', { timeout: 60_000 }, () => {
  const ready = async (globals: string[]): Promise<string> => {
    const root = project({
      'package.json': { name: 'fixture', private: true, type: 'module' },
      'pawl.config.json': { globals }
    })

    link(root)
    applyPlan(await planInit({ root, install: false, editor: false }))

    return root
  }
  const policy = (root: string, globals: string[]): void =>
    write(root, { 'pawl.config.json': { globals } satisfies PolicyInput })
  const rootGlobals = (root: string): unknown =>
    (json(root, 'biome.json').javascript as { globals?: unknown } | undefined)?.globals

  it('records a name before the config holds it, and a retry narrows the record', async () => {
    const root = await ready(['figma'])

    policy(root, ['__html__'])
    // The intent is the first record write, the exact record the second: that one fails.
    const plan = await planSync(root)

    failWrite(BIOME_OWNERSHIP_FILE, 1)
    expect(() => applyPlan(plan)).toThrow('interrupted write')
    expect(rootGlobals(root)).toEqual(['__html__'])
    expect(recorded(root, BIOME_OWNERSHIP_FILE)).toEqual(['__html__', 'figma'])

    expect(await setupCodes(root)).toContain('biome-config-stale')
    applyPlan(await planSync(root))
    expect(recorded(root, BIOME_OWNERSHIP_FILE)).toEqual(['__html__'])
    expect(json(root, BIOME_OWNERSHIP_FILE)).not.toHaveProperty('previousOverridesHash')
    expect(await setupCodes(root)).not.toContain('biome-config-stale')

    policy(root, [])
    applyPlan(await planSync(root))
    expect(rootGlobals(root)).toBeUndefined()
    expect((await planSync(root)).actions).toEqual([])
  })

  it('keeps the old file verified when the config write itself fails after the intent', async () => {
    const root = await ready(['figma'])
    const before = read(root, 'biome.json')

    policy(root, ['__html__'])
    const plan = await planSync(root)

    failWrite('/biome.json', 0)
    expect(() => applyPlan(plan)).toThrow('interrupted write')
    expect(read(root, 'biome.json')).toBe(before)
    // The intent keeps owning the old name next to the new one.
    expect(recorded(root, BIOME_OWNERSHIP_FILE)).toEqual(['__html__', 'figma'])

    expect(await setupCodes(root)).toContain('biome-config-stale')
    applyPlan(await planSync(root))
    expect(rootGlobals(root)).toEqual(['__html__'])
    expect(recorded(root, BIOME_OWNERSHIP_FILE)).toEqual(['__html__'])
    expect((await planSync(root)).actions).toEqual([])
  })

  it('catches a root-globals-only change the override hash cannot see', async () => {
    const root = await ready(['figma', '__html__'])
    const record = json(root, BIOME_OWNERSHIP_FILE)

    // The overrides did not change, so the hash still verifies; only the recorded names are short.
    write(root, { [BIOME_OWNERSHIP_FILE]: { ...record, globals: ['figma'] } })
    expect(await setupCodes(root)).toContain('biome-config-stale')
    applyPlan(await planSync(root))
    expect(recorded(root, BIOME_OWNERSHIP_FILE)).toEqual(['figma', '__html__'])

    policy(root, ['figma'])
    applyPlan(await planSync(root))
    expect(rootGlobals(root)).toEqual(['figma'])
    expect((await planSync(root)).actions).toEqual([])
  })

  it('creates the config after a stopped first write left only its record', async () => {
    const root = project({
      'package.json': { name: 'fixture', private: true, type: 'module' },
      'pawl.config.json': { globals: ['figma'] }
    })

    link(root)
    const plan = await planSync(root)

    failWrite('/biome.json', 0)
    expect(() => applyPlan(plan)).toThrow('interrupted write')
    expect(existsSync(join(root, 'biome.json'))).toBe(false)
    expect(recorded(root, BIOME_OWNERSHIP_FILE)).toEqual(['figma'])

    applyPlan(await planSync(root))
    expect(rootGlobals(root)).toEqual(['figma'])
    expect((await planSync(root)).actions).toEqual([])
  })
})
