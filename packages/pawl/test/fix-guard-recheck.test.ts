// The recheck after putting files back fails here: every file must keep what the fix wrote.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { guardFix, snapshotFiles } from '../src/engines/biome/fix-guard.ts'
import { EngineError } from '../src/engines/engine.ts'
import { project, write } from './helpers.ts'

const calls = vi.hoisted(() => ({ count: 0 }))

vi.mock('../src/engines/biome/run.ts', async importOriginal => {
  const real = await importOriginal<typeof import('../src/engines/biome/run.ts')>()

  return {
    ...real,
    runBiome: async (options: Parameters<typeof real.runBiome>[0]) => {
      calls.count++

      if (calls.count === 1) {
        return {
          command: 'biome check',
          findings: (options.files ?? []).map(file => ({
            file,
            line: 1,
            column: 1,
            engine: 'biome' as const,
            engineRule: 'parse',
            rule: 'biome:parse',
            severity: 'error' as const,
            message: 'Unexpected token.',
            fixable: false
          }))
        }
      }

      throw new EngineError('Biome crashed.', { command: 'biome check src/a.js' })
    }
  }
})

describe('guardFix when the recheck fails', () => {
  it('puts back what the fix wrote and names the files', async () => {
    const root = project({ 'src/a.js': 'export const a = 1\n' })
    const snapshot = snapshotFiles(root, ['src/a.js'])

    write(root, { 'src/a.js': 'export const a = \n' })

    await expect(guardFix(root, snapshot)).rejects.toThrow(
      /Biome could not recheck src\/a\.js, which Biome flagged after the fix, so they keep what the fix wrote: Biome crashed\./
    )
    expect(readFileSync(join(root, 'src/a.js'), 'utf8')).toBe('export const a = \n')
  })
})
