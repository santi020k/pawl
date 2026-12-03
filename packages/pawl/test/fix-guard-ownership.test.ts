// A file something else writes while the guard works is left as it is: the guard never overwrites that change.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FIX_ROLLED_BACK, guardFix, snapshotFiles } from '../src/engines/biome/fix-guard.ts'
import { EngineError } from '../src/engines/engine.ts'
import type { Finding } from '../src/types.ts'
import { project, write } from './helpers.ts'

/** What each Biome run does, in order: it may change files, then reports parse errors in some files or fails. */
const runs = vi.hoisted(() => ({ steps: [] as Array<(files: readonly string[]) => readonly string[]> }))

vi.mock('../src/engines/biome/run.ts', async importOriginal => {
  const real = await importOriginal<typeof import('../src/engines/biome/run.ts')>()

  return {
    ...real,
    runBiome: async (options: Parameters<typeof real.runBiome>[0]) => {
      const step = runs.steps.shift()

      if (!step) throw new Error('Biome ran more often than the test expected.')

      return {
        command: 'biome check',
        findings: step(options.files ?? []).map(
          (file): Finding => ({
            file,
            line: 1,
            column: 1,
            engine: 'biome',
            engineRule: 'parse',
            rule: 'biome:parse',
            severity: 'error',
            message: 'Unexpected token.',
            fixable: false
          })
        )
      }
    }
  }
})

const A = 'export const a = 1\n'
const B = 'export const b = 2\n'
const BROKEN_A = 'export const a = \n'
const BROKEN_B = 'export const b = \n'
const EDITED = 'export const edited = true\n'

/** Two files a fix broke, with a snapshot of them from before the fix. */
const brokenByFix = () => {
  const root = project({ 'src/a.js': A, 'src/b.js': B })
  const snapshot = snapshotFiles(root, ['src/a.js', 'src/b.js'])

  write(root, { 'src/a.js': BROKEN_A, 'src/b.js': BROKEN_B })

  return { root, snapshot }
}

const read = (root: string, file: string): string => readFileSync(join(root, file), 'utf8')

describe('the fix guard, when a file changes while it works', () => {
  beforeEach(() => {
    runs.steps = []
  })

  it('does not put back a file edited after the fix, and puts back the others', async () => {
    const { root, snapshot } = brokenByFix()

    runs.steps = [
      files => {
        // An editor saves src/a.js while Biome looks at the fixed files.
        write(root, { 'src/a.js': EDITED })

        return files
      },
      () => []
    ]

    const guard = await guardFix(root, snapshot)

    expect(read(root, 'src/a.js')).toBe(EDITED)
    expect(read(root, 'src/b.js')).toBe(B)
    expect(guard.rolledBack).toEqual(['src/b.js'])
    expect(guard.findings).toMatchObject([
      {
        file: 'src/a.js',
        rule: FIX_ROLLED_BACK,
        message: expect.stringContaining('the file changed again while pawl guarded the fix, so pawl left it as it is')
      },
      { file: 'src/b.js', rule: FIX_ROLLED_BACK, message: expect.stringContaining('so pawl put it back') }
    ])
  })

  it('does not give back the fix to a file edited after pawl put it back', async () => {
    const { root, snapshot } = brokenByFix()

    runs.steps = [
      files => files,
      () => {
        // Both still fail after being put back, so both get the fix back, but src/b.js was edited meanwhile.
        write(root, { 'src/b.js': EDITED })

        return ['src/a.js', 'src/b.js']
      }
    ]

    const guard = await guardFix(root, snapshot)

    expect(read(root, 'src/a.js')).toBe(BROKEN_A)
    expect(read(root, 'src/b.js')).toBe(EDITED)
    expect(guard.rolledBack).toEqual([])
    expect(guard.findings).toMatchObject([
      {
        file: 'src/b.js',
        message: expect.stringContaining('so pawl left it as it is rather than overwrite that change')
      }
    ])
  })

  it('names a file edited meanwhile when the recheck fails, and leaves it as it is', async () => {
    const { root, snapshot } = brokenByFix()

    runs.steps = [
      files => files,
      () => {
        write(root, { 'src/a.js': EDITED })

        throw new EngineError('Biome crashed.', { command: 'biome check' })
      }
    ]

    await expect(guardFix(root, snapshot)).rejects.toThrow(
      /^Biome could not recheck src\/a\.js, src\/b\.js, which Biome flagged after the fix, so they keep what the fix wrote: Biome crashed\. src\/a\.js changed while pawl worked, so pawl left it as it is; review with git diff\.$/
    )
    expect(read(root, 'src/a.js')).toBe(EDITED)
    expect(read(root, 'src/b.js')).toBe(BROKEN_B)
  })

  it('changes nothing when every broken file was edited before pawl could put it back', async () => {
    const { root, snapshot } = brokenByFix()

    runs.steps = [
      files => {
        write(root, { 'src/a.js': EDITED, 'src/b.js': EDITED })

        return files
      }
    ]

    const guard = await guardFix(root, snapshot)

    expect(guard.rolledBack).toEqual([])
    expect(guard.findings.map(finding => finding.file)).toEqual(['src/a.js', 'src/b.js'])
    expect(read(root, 'src/a.js')).toBe(EDITED)
    expect(read(root, 'src/b.js')).toBe(EDITED)
    // No recheck: nothing was put back.
    expect(runs.steps).toEqual([])
  })
})
