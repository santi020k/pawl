import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { eslintPlan } from '../src/engines/eslint/plan.ts'
import { mergeLayers } from '../src/index.ts'
import type { PolicyInput } from '../src/types.ts'
import { pluginRoot } from './fixtures/eslint/plugins.ts'
import { project } from './helpers.ts'

/** More folders than the processor scope check walks. */
const MANY = 10_050

const planFor = (root: string, input: PolicyInput = {}) =>
  eslintPlan({
    root,
    policy: mergeLayers([{ source: 'repo', input }]),
    biomeActive: false,
    typescript: true,
    pluginRoots: [pluginRoot]
  })

/** A project with a few real folders and `count` folders under `parent`. */
const crowded = (parent: string, count: number, files: Record<string, string> = {}): string => {
  const root = project({
    'package.json': { name: 'crowded', type: 'module' },
    'tsconfig.json': { compilerOptions: { strict: true, noEmit: true }, include: ['src'] },
    'src/index.ts': 'export const one = 1\n',
    'src/lib/util.ts': 'export const two = 2\n',
    ...files
  })

  for (let index = 0; index < count; index++) mkdirSync(join(root, parent, `dir${index}`), { recursive: true })

  return root
}

describe('the folders the processor scope check walks', () => {
  it.each([
    ['the root .gitignore', '.claude/worktrees', { '.gitignore': '.claude/\n' }, {}],
    ['a pattern that ignores the files in a folder', 'out', { '.gitignore': 'out/**\n' }, {}],
    ['a default ignore', 'coverage/html', {}, {}],
    ['a .gitignore with ! lines for files', '.claude/worktrees', { '.gitignore': '.claude/\n!.env.example\n' }, {}],
    ['the policy', 'generated/tree', {}, { ignore: ['generated'] }]
  ])(
    'leave out folders that %s skips, past the walk limit',
    async (_, parent, files: Record<string, string>, policy: PolicyInput) => {
      const root = crowded(parent, MANY, files)

      await expect(planFor(root, policy)).resolves.toHaveProperty('config')
    },
    60_000
  )

  it('still refuse a tree with more folders than the limit that pawl does not skip', async () => {
    const root = crowded('src/many', MANY)

    await expect(planFor(root)).rejects.toThrow('Cannot verify processor output scopes within the directory scan limit')
  }, 60_000)

  it('go into ignored folders that a ! pattern can bring files back from', async () => {
    for (const reopen of ['!out/**/keep.ts', '!out/*/keep.ts', '!*/*/keep.ts']) {
      const root = crowded('out', MANY, { '.gitignore': `out/**\n${reopen}\n` })

      await expect(planFor(root), reopen).rejects.toThrow('within the directory scan limit')
    }
  }, 120_000)

  it('leave out the ignored folders a ! pattern cannot reach', async () => {
    const root = crowded('out', MANY, { '.gitignore': 'out/**\n!out/keep.ts\n' })

    await expect(planFor(root)).resolves.toHaveProperty('config')
  }, 60_000)

  it('still reject an ignored folder named like a processor host', async () => {
    const root = crowded('.claude', 1, { '.gitignore': '.claude/\nsrc/components.vue/\n' })

    mkdirSync(join(root, 'src/components.vue'), { recursive: true })

    await expect(
      eslintPlan({
        root,
        policy: mergeLayers([{ source: 'repo', input: {} }]),
        biomeActive: false,
        typescript: true,
        pluginRoots: [pluginRoot],
        untypedFiles: ['**/*.vue/**']
      })
    ).rejects.toThrow('collides with physical directory')
  }, 60_000)
})
