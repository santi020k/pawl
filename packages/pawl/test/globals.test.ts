import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { check } from '../src/check/check.ts'
import { biomeConfig, biomeProjectConfig } from '../src/engines/biome/config.ts'
import { mayOverlap } from '../src/engines/biome/scopes.ts'
import { eslintPlan } from '../src/engines/eslint/plan.ts'
import { oxlintConfig } from '../src/engines/oxlint/config.ts'
import { loadPolicy } from '../src/policy/load.ts'
import { mergeLayers } from '../src/policy/merge.ts'
import { planInit } from '../src/setup/init.ts'
import { applyPlan } from '../src/setup/plan.ts'
import { planSync } from '../src/setup/sync.ts'
import type { PolicyInput } from '../src/types.ts'
import { link, PACKAGE_ROOT, project, write } from './helpers.ts'

const policyWith = (...inputs: PolicyInput[]) =>
  mergeLayers(inputs.map((input, index) => ({ source: `layer ${index + 1}`, input })))

const FIGMA = { files: ['plugin/**'], globals: ['figma', '__html__'] }

describe('globals in the policy', () => {
  it('take a list of read-only names or a map, and add up across layers', () => {
    const policy = policyWith(
      { globals: ['figma'] },
      { globals: { __html__: 'readonly', counter: 'writable' }, overrides: [FIGMA] }
    )

    expect(policy.globals).toEqual({ figma: 'readonly', __html__: 'readonly', counter: 'writable' })
    expect(policy.overrides[0]?.globals).toEqual({ figma: 'readonly', __html__: 'readonly' })
  })

  it('refuse a name that is not an identifier, and an access other than readonly or writable', () => {
    expect(() => policyWith({ globals: ['my global'] })).toThrow(/names the global "my global", which is not/)
    expect(() => policyWith({ overrides: [{ files: ['a/**'], globals: ['1st'] }] })).toThrow(
      /layer 1 \(overrides\) names the global "1st"/
    )
    expect(() => policyWith({ globals: { figma: 'off' as never } })).toThrow(/Use "readonly" or "writable"/)
  })

  it("refuse the names of an object's own machinery, which would reach its prototype", () => {
    for (const name of ['__proto__', 'constructor', 'prototype']) {
      expect(() => policyWith({ globals: [name] })).toThrow(`names the global "${name}", which pawl cannot take`)
    }

    // As JSON gives it: an own key named __proto__.
    const parsed = JSON.parse('{ "globals": { "__proto__": "writable" } }') as PolicyInput

    expect(() => policyWith(parsed)).toThrow(/"__proto__", which pawl cannot take/)
    expect(Object.getPrototypeOf(policyWith({}).globals)).toBe(Object.prototype)
  })

  it('are checked by the schema when a policy file is loaded', async () => {
    await expect(loadPolicy(project({ 'pawl.config.json': { globals: 'figma' } }))).rejects.toThrow(/"globals"/)
    expect((await loadPolicy(project({ 'pawl.config.json': { globals: ['figma'] } }))).globals).toEqual({
      figma: 'readonly'
    })
  })

  it('go to Biome, where an override repeats the globals every file has', () => {
    const policy = policyWith({ globals: ['figma'], overrides: [{ files: ['ui/**'], globals: ['__html__'] }] })

    expect(biomeConfig(policy, { runtimes: ['node', 'deno'] }).javascript).toMatchObject({
      globals: ['Deno', 'figma']
    })
    expect(biomeProjectConfig(policy, { runtimes: ['node', 'deno'] }).overrides).toEqual([
      // Biome replaces the list for the files of an override, so the root's names come along.
      { includes: ['ui/**'], javascript: { globals: ['Deno', 'figma', '__html__'] } }
    ])
  })

  it('add up under Biome where overrides may share files, as ESLint and Oxlint add them up', () => {
    const policy = policyWith({
      overrides: [
        { files: ['plugin/**'], globals: ['figma'] },
        { files: ['web/**'], globals: ['document2'] },
        { files: ['plugin/ui/**'], globals: ['__html__'] },
        { files: ['*.worker.js'], globals: ['task'] }
      ]
    })

    expect(biomeProjectConfig(policy).overrides).toEqual([
      { includes: ['plugin/**'], javascript: { globals: ['figma'] } },
      { includes: ['web/**'], javascript: { globals: ['document2'] } },
      // plugin/ui/main.js matches both: Biome takes this list, so it carries figma too. web/** shares no file.
      { includes: ['plugin/ui/**'], javascript: { globals: ['figma', '__html__'] } },
      // A pattern without a slash matches at any depth, so it may share a file with each earlier one.
      { includes: ['**/*.worker.js'], javascript: { globals: ['figma', 'document2', '__html__', 'task'] } }
    ])
  })

  it('tell overrides that may share files from those that cannot', () => {
    expect(mayOverlap(['plugin/**'], ['plugin/ui/**'])).toBe(true)
    expect(mayOverlap(['plugin/ui/**'], ['plugin/**'])).toBe(true)
    expect(mayOverlap(['src/*.ts'], ['src/a.ts'])).toBe(true)
    expect(mayOverlap(['**/*.test.ts'], ['web/**'])).toBe(true)
    expect(mayOverlap(['plugin/**'], ['web/**'])).toBe(false)
    expect(mayOverlap(['app/\\[slug\\]/**'], ['app/\\[id\\]/**'])).toBe(false)
    // An exclusion adds no file.
    expect(mayOverlap(['!plugin/**', 'web/**'], ['plugin/ui/**'])).toBe(false)
    expect(mayOverlap([], ['**'])).toBe(false)
  })

  it('go to Oxlint, with their access', () => {
    const config = oxlintConfig(policyWith({ globals: { counter: 'writable' }, overrides: [FIGMA] }))

    expect(config.globals).toEqual({ counter: 'writable' })
    expect(config.overrides).toContainEqual({
      files: ['plugin/**'],
      globals: { __html__: 'readonly', figma: 'readonly' }
    })
  })

  it('go to ESLint, at the root and for the files of an override', async () => {
    const policy = policyWith({ globals: { counter: 'writable' }, overrides: [FIGMA] })
    const plan = await eslintPlan({ root: PACKAGE_ROOT, policy, biomeActive: false, typescript: false })
    const base = plan.config.find(block => block.name === 'pawl/base') as {
      languageOptions: { globals: Record<string, string> }
    }

    expect(base.languageOptions.globals).toMatchObject({ counter: 'writable', console: expect.anything() })
    expect(plan.config).toContainEqual({
      name: 'pawl/override/0/globals',
      files: ['plugin/**'],
      languageOptions: { globals: { figma: 'readonly', __html__: 'readonly' } }
    })
  })
})

describe('globals, with the real Biome', { timeout: 60_000 }, () => {
  it('keep no-undef quiet for the names the policy gives, and only in the files it gives them', async () => {
    const code = 'export const node = figma.currentPage\n'
    const root = project({
      'package.json': { name: 'fixture', private: true, type: 'module' },
      'plugin/main.js': code,
      'web/main.js': code,
      'pawl.config.json': { overrides: [{ files: ['plugin/**'], globals: ['figma'] }] }
    })

    link(root)
    applyPlan(await planInit({ root, install: false, editor: false }))

    const result = await check({ root })

    expect(result.setup).toEqual([])
    expect(result.findings.filter(finding => finding.rule === 'no-undef').map(finding => finding.file)).toEqual([
      'web/main.js'
    ])
  })

  it('give a file the globals of every override that covers it, and no others', async () => {
    const root = project({
      'package.json': { name: 'fixture', private: true, type: 'module' },
      'plugin/main.js': 'export const page = figma.currentPage\n',
      'plugin/ui/main.js': 'export const ui = [figma.currentPage, __html__]\n',
      'plugin/other.js': 'export const html = __html__\n',
      'pawl.config.json': {
        overrides: [
          { files: ['plugin/**'], globals: ['figma'] },
          { files: ['plugin/ui/**'], globals: ['__html__'] }
        ]
      }
    })

    link(root)
    applyPlan(await planInit({ root, install: false, editor: false }))

    const result = await check({ root })

    expect(result.setup).toEqual([])
    expect(
      result.findings.filter(finding => finding.rule === 'no-undef').map(finding => [finding.file, finding.message])
    ).toEqual([['plugin/other.js', expect.stringContaining('__html__')]])
  })
})

describe('globals in biome.json, after a policy change', { timeout: 60_000 }, () => {
  const ready = async (globals: string[]): Promise<string> => {
    const root = project({
      'package.json': { name: 'fixture', private: true, type: 'module' },
      'pawl.config.json': { globals }
    })

    link(root)
    applyPlan(await planInit({ root, install: false, editor: false }))

    return root
  }
  const written = (root: string): unknown =>
    (JSON.parse(readFileSync(join(root, 'biome.json'), 'utf8')) as { javascript?: { globals?: unknown } }).javascript
      ?.globals
  const stale = async (root: string): Promise<string[]> =>
    (await check({ root })).setup.map(issue => issue.code).filter(code => code === 'biome-config-stale')

  it('go stale when the policy adds a name, and sync writes it', async () => {
    const root = await ready(['figma'])

    write(root, { 'pawl.config.json': { globals: ['figma', '__html__'] } })

    expect(await stale(root)).toEqual(['biome-config-stale'])

    applyPlan(await planSync(root))

    expect(written(root)).toEqual(['figma', '__html__'])
    expect(await stale(root)).toEqual([])
  })

  it('go stale when the policy drops a name pawl wrote, and sync takes it out', async () => {
    const root = await ready(['figma', '__html__'])

    write(root, { 'pawl.config.json': { globals: ['figma'] } })

    expect(await stale(root)).toEqual(['biome-config-stale'])

    applyPlan(await planSync(root))

    expect(written(root)).toEqual(['figma'])
    expect(await stale(root)).toEqual([])
  })

  it('stay in line when only the order changes, and keep a name the project added itself', async () => {
    const root = await ready(['figma', '__html__'])
    const config = JSON.parse(readFileSync(join(root, 'biome.json'), 'utf8')) as Record<string, unknown>

    write(root, { 'biome.json': { ...config, javascript: { globals: ['myOwn', '__html__', 'figma'] } } })

    expect(await stale(root)).toEqual([])

    write(root, { 'pawl.config.json': { globals: ['figma', '__html__', 'counter'] } })
    applyPlan(await planSync(root))

    expect(written(root)).toEqual(['myOwn', 'figma', '__html__', 'counter'])
  })
})

describe('globals in .oxlintrc.json, after a policy change', { timeout: 60_000 }, () => {
  const ready = async (policy: PolicyInput): Promise<string> => {
    const root = project({
      'package.json': { name: 'fixture', private: true, type: 'module' },
      'pawl.config.json': { engine: 'oxlint', ...policy }
    })

    link(root)
    applyPlan(await planInit({ root, engine: 'oxlint', install: false, editor: false }))

    return root
  }
  const config = (root: string): { globals?: Record<string, string>; overrides?: { globals?: unknown }[] } =>
    JSON.parse(readFileSync(join(root, '.oxlintrc.json'), 'utf8')) as {
      globals?: Record<string, string>
      overrides?: { globals?: unknown }[]
    }
  const stale = async (root: string): Promise<string[]> =>
    (await check({ root })).setup.map(issue => issue.code).filter(code => code === 'oxlint-config-stale')

  it('go stale when the policy drops a name pawl wrote, and sync takes it out', async () => {
    const root = await ready({ globals: ['figma', '__html__'] })

    expect(config(root).globals).toEqual({ figma: 'readonly', __html__: 'readonly' })

    write(root, { 'pawl.config.json': { engine: 'oxlint', globals: ['figma'] } })

    expect(await stale(root)).toEqual(['oxlint-config-stale'])

    applyPlan(await planSync(root))

    expect(config(root).globals).toEqual({ figma: 'readonly' })
    expect(await stale(root)).toEqual([])
  })

  it('move a name from the root into an override', async () => {
    const root = await ready({ globals: ['figma'] })

    write(root, {
      'pawl.config.json': { engine: 'oxlint', overrides: [{ files: ['plugin/**'], globals: ['figma'] }] }
    })

    expect(await stale(root)).toEqual(['oxlint-config-stale'])

    applyPlan(await planSync(root))

    expect(config(root).globals).toBeUndefined()
    expect(config(root).overrides).toContainEqual(
      expect.objectContaining({ files: ['plugin/**'], globals: { figma: 'readonly' } })
    )
    expect(await stale(root)).toEqual([])
  })

  it('keep a name the project added itself, and do not mind the order', async () => {
    const root = await ready({ globals: ['figma', '__html__'] })
    const current = config(root)

    write(root, {
      '.oxlintrc.json': { ...current, globals: { myOwn: 'writable', __html__: 'readonly', figma: 'readonly' } }
    })

    expect(await stale(root)).toEqual([])

    write(root, { 'pawl.config.json': { engine: 'oxlint', globals: ['__html__'] } })
    applyPlan(await planSync(root))

    expect(config(root).globals).toEqual({ myOwn: 'writable', __html__: 'readonly' })
  })
})

describe('globals the project added to biome.json, with an override', { timeout: 60_000 }, () => {
  it('reach the files of the override too, and a second sync changes nothing', async () => {
    const root = project({
      'package.json': { name: 'fixture', private: true, type: 'module' },
      'plugin/main.js': 'export const both = [projectGlobal, figma]\n',
      'web/main.js': 'export const own = projectGlobal\n',
      'pawl.config.json': { overrides: [{ files: ['plugin/**'], globals: ['figma'] }] }
    })

    link(root)
    applyPlan(await planInit({ root, install: false, editor: false }))

    const config = JSON.parse(readFileSync(join(root, 'biome.json'), 'utf8')) as Record<string, unknown>

    write(root, { 'biome.json': { ...config, javascript: { globals: ['projectGlobal'] } } })
    applyPlan(await planSync(root))

    const synced = JSON.parse(readFileSync(join(root, 'biome.json'), 'utf8')) as {
      javascript?: { globals?: unknown }
      overrides?: unknown[]
    }

    expect(synced.javascript?.globals).toEqual(['projectGlobal'])
    expect(synced.overrides).toContainEqual({
      includes: ['plugin/**'],
      javascript: { globals: ['projectGlobal', 'figma'] }
    })
    expect((await planSync(root)).actions.map(action => action.path)).not.toContain('biome.json')

    const result = await check({ root })

    expect(result.setup).toEqual([])
    expect(result.findings.filter(finding => finding.rule === 'no-undef')).toEqual([])
  })
})
