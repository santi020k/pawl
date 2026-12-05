// Past the snapshot budget the guard keeps only a size and time, so it must not read the file after the fix.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FIX_ROLLED_BACK, guardFix, snapshotFiles } from '../src/engines/biome/fix-guard.ts'
import { project, write } from './helpers.ts'

vi.mock('node:fs', async importOriginal => {
  const real = await importOriginal<typeof import('node:fs')>()

  return { ...real, readFileSync: vi.fn(real.readFileSync) }
})

/** The paths read since the last clear. */
const readPaths = (): string[] => vi.mocked(readFileSync).mock.calls.map(([path]) => String(path))

// Biome finds a parse error in every file it is given, and none once a file is put back.
const runs = vi.hoisted(() => ({ count: 0 }))

vi.mock('../src/engines/biome/run.ts', async importOriginal => {
  const real = await importOriginal<typeof import('../src/engines/biome/run.ts')>()

  return {
    ...real,
    runBiome: async (options: Parameters<typeof real.runBiome>[0]) => {
      runs.count++

      return {
        command: 'biome check',
        findings:
          runs.count === 1
            ? (options.files ?? []).map(file => ({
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
            : []
      }
    }
  }
})

describe('the fix guard past its snapshot budget', () => {
  beforeEach(() => {
    runs.count = 0
  })

  it('reads only the files it kept bytes of, puts those back and reports the others', async () => {
    const root = project({ 'src/a.js': 'export const a = 1\n', 'src/b.js': 'export const b = 2\n' })
    const snapshot = snapshotFiles(root, ['src/a.js', 'src/b.js'], 20)

    write(root, { 'src/a.js': 'export const a = \n', 'src/b.js': 'export const b = \n' })
    vi.mocked(readFileSync).mockClear()

    const guard = await guardFix(root, snapshot)

    expect(readPaths()).toContain(join(root, 'src/a.js'))
    expect(readPaths()).not.toContain(join(root, 'src/b.js'))
    expect(guard.rolledBack).toEqual(['src/a.js'])
    expect(guard.findings).toMatchObject([
      { file: 'src/b.js', rule: FIX_ROLLED_BACK, message: expect.stringContaining('so it was not put back') },
      { file: 'src/a.js', rule: FIX_ROLLED_BACK, message: expect.stringContaining('so pawl put it back') }
    ])
    expect(readFileSync(join(root, 'src/a.js'), 'utf8')).toBe('export const a = 1\n')
    expect(readFileSync(join(root, 'src/b.js'), 'utf8')).toBe('export const b = \n')
  })

  it('reads nothing and asks Biome nothing when no file past the budget changed', async () => {
    const root = project({ 'src/a.js': 'export const a = 1\n' })
    const snapshot = snapshotFiles(root, ['src/a.js'], 0)

    vi.mocked(readFileSync).mockClear()

    expect(await guardFix(root, snapshot)).toEqual({ rolledBack: [], findings: [] })
    expect(readPaths()).toEqual([])
    expect(runs.count).toBe(0)
  })
})
