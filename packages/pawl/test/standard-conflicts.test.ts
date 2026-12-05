import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'
import { getRule } from '../src/catalog/rules.ts'
import { biomeConfig } from '../src/engines/biome/config.ts'
import { eslintPlan } from '../src/engines/eslint/plan.ts'
import { defaultPolicy, mergeLayers } from '../src/policy/merge.ts'
import { PACKAGE_ROOT, project } from './helpers.ts'

type Groups = Record<string, Record<string, unknown>>

const preset = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'presets/pawl.biome.json'), 'utf8')) as {
  linter: { rules: Groups }
}

const rulesOf = (config: object): Groups => (config as { linter: { rules: Groups } }).linter.rules

describe('rules of the standard that would contradict each other', () => {
  it('keeps `void` as a statement available for fire-and-forget promises', async () => {
    // Biome's noVoid has no option to allow the statement form, so the standard does not use it.
    expect(preset.linter.rules.complexity).not.toHaveProperty('noVoid')
    expect(
      rulesOf(biomeConfig(mergeLayers([{ source: 'repo', input: { strict: true } }]))).complexity
    ).not.toHaveProperty('noVoid')

    const root = project({ 'package.json': { name: 'app', type: 'module' } })
    const plan = await eslintPlan({
      root,
      policy: defaultPolicy(),
      biomeActive: false,
      typescript: false
    })
    const eslint = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: plan.config })
    const voids = async (code: string): Promise<number> =>
      (await eslint.lintText(code, { filePath: 'src/a.js' }))
        .flatMap(report => report.messages)
        .filter(message => message.ruleId === 'no-void').length

    expect(await voids('const start = async () => {}\nvoid start()\n')).toBe(0)
    expect(await voids('export const nothing = void 0\n')).toBe(1)
  })

  it('lets `||` fall back from an empty string under prefer-nullish-coalescing', () => {
    const strict = rulesOf(biomeConfig(mergeLayers([{ source: 'repo', input: { strict: true } }])))

    expect(strict.nursery?.useNullishCoalescing).toEqual({
      level: 'warn',
      options: { ignorePrimitives: { string: true } }
    })
    // The policy's own options still replace the standard's.
    const own = mergeLayers([
      {
        source: 'repo',
        input: {
          strict: true,
          biomeOptions: { '@typescript-eslint/prefer-nullish-coalescing': { ignorePrimitives: true } }
        }
      }
    ])

    expect(rulesOf(biomeConfig(own)).nursery?.useNullishCoalescing).toEqual({
      level: 'warn',
      options: { ignorePrimitives: true }
    })
  })

  it('keeps `import type` for imports of types only', () => {
    expect(preset.linter.rules.style?.useImportType).toEqual({ level: 'warn', options: { style: 'auto' } })
    expect(rulesOf(biomeConfig(defaultPolicy())).style?.useImportType).toEqual({
      level: 'warn',
      options: { style: 'auto' }
    })
    // ESLint's fix writes a separate `import type`, never `import { type X }` alone.
    expect(getRule('@typescript-eslint/consistent-type-imports')?.options?.eslint).toEqual([
      { fixStyle: 'separate-type-imports' }
    ])
  })
})
