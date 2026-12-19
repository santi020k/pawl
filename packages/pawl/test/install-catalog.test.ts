import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BIOME_VERSION } from '../src/engines/biome/config.ts'
import { planInit } from '../src/setup/init.ts'
import { pnpmCatalog } from '../src/setup/install.ts'
import { applyPlan } from '../src/setup/plan.ts'
import { project } from './helpers.ts'

const WORKSPACE = `packages:
  - "packages/*"

catalog:
  eslint: ^10.0.0
  "@santi020k/pawl": ^1.1.0
  '@biomejs/biome': 2.5.0
  typescript: ^5.9.0 # the compiler

catalogs:
  legacy:
    react: ^18.0.0

minimumReleaseAge: 1440
`

describe('a pnpm catalog', () => {
  it('reads the names of the default catalog, and no named catalog', () => {
    const root = project({ 'pnpm-workspace.yaml': WORKSPACE })

    expect([...pnpmCatalog(root)].toSorted()).toEqual(['@biomejs/biome', '@santi020k/pawl', 'eslint', 'typescript'])
    expect(pnpmCatalog(project()).size).toBe(0)
  })

  it('installs what the catalog names from the catalog, and keeps Biome pinned', async () => {
    const files = {
      'package.json': { name: 'fixture', private: true, packageManager: 'pnpm@11.0.0' },
      'pnpm-workspace.yaml': WORKSPACE,
      'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
      'eslint.config.js': 'export default []\n'
    }
    const plan = await planInit({ root: project(files), mode: 'keep', editor: false })

    expect(plan.install).toContain('@santi020k/pawl@catalog:')
    expect(plan.install).toContain('eslint@catalog:')
    expect(plan.install).toContain(`@biomejs/biome@${BIOME_VERSION}`)
    expect(plan.install).not.toContain('@biomejs/biome@catalog:')

    const root = project(files)

    applyPlan(await planInit({ root, mode: 'keep', editor: false, install: false }))
    expect(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).devDependencies).toMatchObject({
      '@santi020k/pawl': 'catalog:',
      eslint: 'catalog:',
      '@biomejs/biome': BIOME_VERSION
    })
  })
})
