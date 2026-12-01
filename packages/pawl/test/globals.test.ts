import { describe, expect, it } from 'vitest'
import { check } from '../src/check/check.ts'
import { biomeConfig, biomeProjectConfig } from '../src/engines/biome/config.ts'
import { eslintPlan } from '../src/engines/eslint/plan.ts'
import { oxlintConfig } from '../src/engines/oxlint/config.ts'
import { loadPolicy } from '../src/policy/load.ts'
import { mergeLayers } from '../src/policy/merge.ts'
import { planInit } from '../src/setup/init.ts'
import { applyPlan } from '../src/setup/plan.ts'
import type { PolicyInput } from '../src/types.ts'
import { link, PACKAGE_ROOT, project } from './helpers.ts'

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
})
