import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { check } from '../src/check/check.ts'
import { biomeProjectConfig, TEMPLATE_FILES } from '../src/engines/biome/config.ts'
import { mergeLayers } from '../src/policy/merge.ts'
import { planInit } from '../src/setup/init.ts'
import { applyPlan } from '../src/setup/plan.ts'
import type { PolicyInput } from '../src/types.ts'
import { link, project } from './helpers.ts'

const IMPORT_TYPE = 'biome:style/useImportType'
const policyWith = (input: PolicyInput) => mergeLayers([{ source: 'repo', input }])

describe("the standard's off for component files", () => {
  it('is repeated before the policy overrides when root rules turn a template-blind rule back on', () => {
    const config = biomeProjectConfig(
      policyWith({
        rules: { [IMPORT_TYPE]: 'warn', 'no-unused-vars': 'warn' },
        // Options other than the standard's, so the project config restates the rule.
        biomeOptions: { [IMPORT_TYPE]: { style: 'separatedType' } },
        overrides: [{ files: ['legacy/**/*.astro'], rules: { [IMPORT_TYPE]: 'warn' } }]
      })
    )

    expect(config.overrides).toEqual([
      {
        includes: TEMPLATE_FILES,
        linter: { rules: { correctness: { noUnusedVariables: 'off' }, style: { useImportType: 'off' } } }
      },
      // An override that names component files explicitly still turns it back on, after the guard.
      {
        includes: ['legacy/**/*.astro'],
        linter: { rules: { style: { useImportType: { level: 'warn', options: { style: 'separatedType' } } } } }
      }
    ])
  })

  it('is not repeated when the root rules leave those rules alone or turn them off', () => {
    expect(biomeProjectConfig(policyWith({ rules: { 'no-console': 'warn' } })).overrides).toBeUndefined()
    expect(biomeProjectConfig(policyWith({ rules: { [IMPORT_TYPE]: 'off' } })).overrides).toBeUndefined()
  })
})

describe('root rules and Astro files, with the real Biome', { timeout: 60_000 }, () => {
  it('keep a value import the template uses as it is', async () => {
    const view =
      "---\nimport { Status } from './types'\n\nconst s: Status = Astro.props.s\n---\n<p>{Status.Active}{s}</p>\n"
    const root = project({
      'package.json': { name: 'fixture', private: true, type: 'module', dependencies: { astro: '*' } },
      'tsconfig.json': {},
      'pawl.config.json': {
        rules: { [IMPORT_TYPE]: 'warn' },
        biomeOptions: { [IMPORT_TYPE]: { style: 'separatedType' } }
      },
      'src/types.ts': "export enum Status { Active = 'active' }\n",
      'src/view.astro': view,
      'src/use.ts': "import { Status } from './types'\n\nexport const pick = (status: Status): Status => status\n"
    })

    link(root)
    applyPlan(await planInit({ root, install: false, editor: false }))

    const result = await check({ root, fix: true })

    expect(result.setup).toEqual([])
    expect(readFileSync(join(root, 'src/view.astro'), 'utf8')).toBe(view)
    // The rule still runs in the TypeScript the policy turned it on for.
    expect(readFileSync(join(root, 'src/use.ts'), 'utf8')).toContain('import type { Status }')
  })
})
