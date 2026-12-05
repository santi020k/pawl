import { describe, expect, it } from 'vitest'
import { check } from '../src/check/check.ts'
import { exitCode } from '../src/check/result.ts'
import { defaultPolicy } from '../src/policy/merge.ts'
import { idlePacks, idlePacksIssue } from '../src/project/toolset.ts'
import { doctor, doctorRows } from '../src/report/doctor.ts'
import { planInit } from '../src/setup/init.ts'
import { planSync } from '../src/setup/sync.ts'
import { ESLINT_CONFIG } from '../src/setup/templates.ts'
import { link, project } from './helpers.ts'

const CLEAN = 'export const answer = 42\n'

/** A project whose policy names packs, with the tools it would run. */
const withPacks = (policy: object, extra: Record<string, string | object> = {}): string => {
  const root = project({
    'package.json': { name: 'fixture', private: true, type: 'module' },
    'pawl.config.json': policy,
    'biome.json': { extends: ['@santi020k/pawl/biome'] },
    'src/a.ts': CLEAN,
    ...extra
  })

  link(root)

  return root
}

describe('packs that do nothing', () => {
  it('are the packs the policy names when ESLint does not run', () => {
    const policy = { ...defaultPolicy(), packs: ['react-hooks', 'unicorn/recommended', 'de-morgan'] }

    // An opt-in guard runs in any linter, so it is not one of them.
    expect(idlePacks(policy, { eslint: false })).toEqual(['react-hooks', 'unicorn/recommended'])
    expect(idlePacks(policy, { eslint: true })).toEqual([])
    expect(idlePacks(defaultPolicy(), { eslint: false })).toEqual([])
  })

  it('say why: Biome only, or no ESLint config', () => {
    const named = { ...defaultPolicy(), packs: ['react-hooks'] }

    expect(idlePacksIssue({ ...named, engine: 'biome' }, { eslint: false })).toMatchObject({
      code: 'packs-inactive',
      message: expect.stringContaining('"biome", which means Biome only'),
      fix: expect.stringContaining('Remove "engine"')
    })
    expect(idlePacksIssue({ ...named, engine: 'oxlint' }, { eslint: false })).toMatchObject({
      code: 'packs-inactive',
      message: expect.stringContaining('no ESLint config'),
      fix: expect.stringContaining('pawl add react-hooks')
    })
    expect(idlePacksIssue({ ...named, engine: 'auto' }, { eslint: true })).toBeUndefined()
  })
})

describe('a check with packs and Biome only, with the real Biome', { timeout: 60_000 }, () => {
  it('warns, and fails only with --ci', async () => {
    const root = withPacks({ engine: 'biome', packs: ['react-hooks', 'vitest'] })
    const result = await check({ root, files: ['src/a.ts'] })

    expect(result.engines).toEqual(['biome'])
    expect(result.setup).toEqual([
      expect.objectContaining({ code: 'packs-inactive', message: expect.stringContaining('(react-hooks, vitest)') })
    ])
    expect(result.findings).toEqual([])
    expect(exitCode(result)).toBe(0)
    expect(exitCode(result, true)).toBe(2)
  })

  it('says nothing for an opt-in guard, which Biome runs', async () => {
    const result = await check({ root: withPacks({ engine: 'biome', packs: ['de-morgan'] }) })

    expect(result.setup.map(issue => issue.code)).not.toContain('packs-inactive')
  })

  it('warns on auto with no ESLint config', async () => {
    const result = await check({ root: withPacks({ packs: ['react-hooks'] }) })

    expect(result.setup.find(issue => issue.code === 'packs-inactive')?.fix).toContain('pawl add react-hooks')
  })
})

describe('the setup commands and the doctor', () => {
  it('doctor lists the packs that do not run, as a warning and a row', async () => {
    const report = await doctor(withPacks({ engine: 'biome', packs: ['react-hooks'] }))

    expect(report.inactivePacks).toEqual(['react-hooks'])
    // A warning on a Coverage line: the doctor does not fail for it.
    expect(report.limitations.some(line => line.includes('Biome only'))).toBe(true)
    expect(report.problems.some(line => line.includes('Biome only'))).toBe(false)
    expect(doctorRows(report)).toContainEqual(
      expect.objectContaining({ label: 'Packs', state: 'warn', value: expect.stringContaining('react-hooks not run') })
    )
  })

  it('doctor says nothing when the packs run', async () => {
    const report = await doctor(withPacks({ packs: ['react-hooks'] }, { 'eslint.config.js': ESLINT_CONFIG }))

    expect(report.inactivePacks).toEqual([])
    expect(report.problems.some(line => line.includes('packs do nothing'))).toBe(false)
    expect(report.limitations.some(line => line.includes('Biome only'))).toBe(false)
  })

  it('sync notes it', async () => {
    const plan = await planSync(withPacks({ engine: 'biome', packs: ['react-hooks'] }))

    expect(plan.notes.some(note => note.includes('packs do nothing'))).toBe(true)
  })

  it('init notes it when the policy pins Biome only', async () => {
    const plan = await planInit({
      root: withPacks({ engine: 'biome', packs: ['react-hooks'] }),
      install: false,
      editor: false,
      baseline: false
    })

    expect(plan.notes.some(note => note.includes('Biome only'))).toBe(true)
  })
})
