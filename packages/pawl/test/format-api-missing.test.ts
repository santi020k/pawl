// Pawl brings its own Biome, so a project without one still finds pawl's. This file takes that away.
import { describe, expect, it, vi } from 'vitest'
import { BIOME_VERSION } from '../src/engines/biome/config.ts'
import { formatFile } from '../src/engines/biome/format.ts'
import { project } from './helpers.ts'

vi.mock('../src/engines/engine.ts', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/engines/engine.ts')>()),
  resolveBin: () => undefined
}))

describe('formatFile without Biome', () => {
  it('rejects with what to install', async () => {
    const root = project({ 'package.json': { name: 'fixture', private: true } })

    await expect(formatFile('a.ts', 'const a = 1', { root })).rejects.toThrow(
      `Biome is not installed in ${root}, so pawl cannot format. Add @biomejs/biome@${BIOME_VERSION}`
    )
    // A file Biome does not format needs no Biome.
    expect(await formatFile('a.md', '#  a', { root })).toBe('#  a')
  })
})
