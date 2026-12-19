import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkBiomeConfig } from '../src/engines/biome/state.ts'
import { loadPolicy } from '../src/policy/load.ts'
import { applyPlan } from '../src/setup/plan.ts'
import { planSync } from '../src/setup/sync.ts'
import { link, project, write } from './helpers.ts'

const suspicious = (root: string): unknown => {
  const config = JSON.parse(readFileSync(join(root, 'biome.json'), 'utf8')) as {
    linter?: { rules?: { suspicious?: unknown } }
  }

  return config.linter?.rules?.suspicious
}

describe('a rule the policy stops setting', () => {
  it('leaves biome.json when the next sync runs, and the check calls the file stale until then', async () => {
    const root = project({
      'package.json': { name: 'dropped-rules' },
      'pawl.config.json': { engine: 'biome', rules: { 'no-console': 'off', eqeqeq: 'off' } },
      'index.js': 'export const answer = 42\n'
    })

    link(root)
    applyPlan(await planSync(root))
    expect(suspicious(root)).toEqual({ noConsole: 'off', noDoubleEquals: 'off' })

    write(root, { 'pawl.config.json': { engine: 'biome', rules: { 'no-console': 'error' } } })
    expect(checkBiomeConfig(root, await loadPolicy(root)).status).toBe('stale')
    applyPlan(await planSync(root))
    expect(suspicious(root)).toEqual({ noConsole: 'error' })

    write(root, { 'pawl.config.json': { engine: 'biome' } })
    const plan = await planSync(root)

    expect(plan.actions.map(action => action.path)).toContain('biome.json')
    applyPlan(plan)
    expect(suspicious(root)).toBeUndefined()
    expect((await planSync(root)).actions).toEqual([])
  })

  it('keeps a rule the project added to biome.json itself', async () => {
    const root = project({
      'package.json': { name: 'own-rules' },
      'pawl.config.json': { engine: 'biome', rules: { 'no-console': 'off' } },
      'index.js': 'export const answer = 42\n'
    })

    link(root)
    applyPlan(await planSync(root))

    const config = JSON.parse(readFileSync(join(root, 'biome.json'), 'utf8')) as Record<string, unknown>
    write(root, {
      'biome.json': { ...config, linter: { rules: { suspicious: { noConsole: 'off', noDebugger: 'warn' } } } },
      'pawl.config.json': { engine: 'biome' }
    })
    applyPlan(await planSync(root))

    expect(suspicious(root)).toEqual({ noDebugger: 'warn' })
  })
})
