import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as stable from '../src/index.ts'
import * as internal from '../src/internal.ts'
import { PACKAGE_ROOT } from './helpers.ts'

const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')) as {
  exports: Record<string, string | { types: string; import: string }>
}

describe('the entry points', () => {
  it('export no name from both, so it is clear which ones semantic versioning covers', () => {
    expect(Object.keys(internal).filter(name => name in stable)).toEqual([])
  })

  it('keep what config files and policy packages use in the stable entry', () => {
    for (const name of ['definePolicy', 'eslint', 'eslintPlan', 'eslintPlanFor', 'check', 'readCheckReport'])
      expect(typeof (stable as Record<string, unknown>)[name]).toBe('function')

    for (const name of ['defaultPolicy', 'resolvePolicy', 'mergeLayers', 'effectiveRules', 'getRule'])
      expect(typeof (stable as Record<string, unknown>)[name]).toBe('function')
  })

  it('leave the setup planners and engine configs to the internal entry', () => {
    for (const name of ['planInit', 'planSync', 'applyPlan', 'biomeConfig', 'oxlintConfig', 'doctor', 'satisfies']) {
      expect(name in stable).toBe(false)
      expect(typeof (internal as Record<string, unknown>)[name]).toBe('function')
    }
  })

  it('publish both entries with their types', () => {
    expect(manifest.exports['.']).toEqual({ types: './dist/index.d.ts', import: './dist/index.js' })
    expect(manifest.exports['./internal']).toEqual({ types: './dist/internal.d.ts', import: './dist/internal.js' })
  })
})
