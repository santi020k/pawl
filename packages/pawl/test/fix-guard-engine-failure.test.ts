// A fix that writes files and then fails still gets the guard: the broken files go back, and the failure stays.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { check } from '../src/check/check.ts'
import { exitCode } from '../src/check/result.ts'
import { BIOME_VERSION } from '../src/engines/biome/config.ts'
import { FIX_ROLLED_BACK } from '../src/engines/biome/fix-guard.ts'
import { EngineError, runChunked } from '../src/engines/engine.ts'
import { runPrettier } from '../src/engines/prettier/run.ts'
import { planInit } from '../src/setup/init.ts'
import { applyPlan } from '../src/setup/plan.ts'
import { link, project, write } from './helpers.ts'

const BROKEN = 'export const = \n'

/**
 * A stand-in for Biome. With --write it writes unparsable code into src/a.js, then fails with exit
 * 2 on the write run numbered `failOn` (counted from 1), and reports nothing on the others. Without
 * --write it reports a parse error for each named file that holds the broken code.
 */
const fakeBiome = (failOn: number): string => `
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
const files = args.filter(arg => arg !== 'check' && !arg.startsWith('-'))
if (args.includes('--write')) {
  const counter = new URL('./write-runs', import.meta.url)
  const run = (existsSync(counter) ? Number(readFileSync(counter, 'utf8')) : 0) + 1
  writeFileSync(counter, String(run))
  if (files.includes('.') || files.includes('src/a.js')) writeFileSync('src/a.js', ${JSON.stringify(BROKEN)})
  if (run === ${failOn}) {
    process.stderr.write('Biome crashed after writing.')
    process.exitCode = 2
  } else {
    process.stdout.write(JSON.stringify({ diagnostics: [] }))
  }
} else {
  const diagnostics = files
    .filter(file => file !== '.' && existsSync(file) && readFileSync(file, 'utf8') === ${JSON.stringify(BROKEN)})
    .map(file => ({ severity: 'error', message: 'Expected an identifier.', category: 'parse', location: { path: file, start: { line: 1, column: 14 } } }))
  process.stdout.write(JSON.stringify({ diagnostics }))
  process.exitCode = diagnostics.length > 0 ? 1 : 0
}
`

const fixture = async (failOn: number, files: Record<string, string> = {}): Promise<string> => {
  const root = project({
    'package.json': { name: 'fixture', private: true, type: 'module' },
    'src/a.js': 'export const a = 1\n',
    ...files
  })

  link(root)
  applyPlan(await planInit({ root, install: false, editor: false }))
  // After init, so the stand-in is the Biome the project resolves.
  write(root, {
    'node_modules/@biomejs/biome/package.json': {
      name: '@biomejs/biome',
      version: BIOME_VERSION,
      type: 'module',
      bin: { biome: './cli.js' }
    },
    'node_modules/@biomejs/biome/cli.js': fakeBiome(failOn)
  })

  return root
}

describe('a Biome fix that fails after writing', { timeout: 60_000 }, () => {
  it('still has the broken file put back, and keeps the failure', async () => {
    const root = await fixture(1)
    const result = await check({ root, fix: true })

    expect(readFileSync(join(root, 'src/a.js'), 'utf8')).toBe('export const a = 1\n')
    expect(result.findings.filter(finding => finding.rule === FIX_ROLLED_BACK).map(finding => finding.file)).toEqual([
      'src/a.js'
    ])
    expect(result.setup.find(issue => issue.code === 'engine-failed')?.message).toContain(
      'Biome crashed after writing.'
    )
    expect(exitCode(result)).toBe(2)
  })

  it('in a later chunk, keeps the record of the chunks that ran and puts back what they broke', async () => {
    // More names than one command line takes, so Biome runs twice; the first run writes src/a.js.
    const padding = Object.fromEntries(
      Array.from({ length: 400 }, (_, index) => [
        `src/padding-${'x'.repeat(60)}-${index}.js`,
        `export const p${index} = ${index}\n`
      ])
    )
    const root = await fixture(2, padding)
    const result = await check({ root, fix: true, files: ['src/a.js', ...Object.keys(padding)] })

    expect(readFileSync(join(root, 'src/a.js'), 'utf8')).toBe('export const a = 1\n')
    expect(result.findings.filter(finding => finding.rule === FIX_ROLLED_BACK).map(finding => finding.file)).toEqual([
      'src/a.js'
    ])
    expect(result.commands.some(command => command.startsWith('biome check --write src/a.js '))).toBe(true)
    expect(result.setup.find(issue => issue.code === 'engine-failed')?.message).toContain(
      'Biome crashed after writing.'
    )
  })
})

describe('a run in chunks', () => {
  const chunks = Array.from({ length: 400 }, (_, index) => `src/${'y'.repeat(70)}-${index}.js`)

  it('names the chunks that ended before a later one failed', async () => {
    let call = 0
    const failing = runChunked(chunks, 'tool --write', async () => {
      call++

      if (call === 2) throw new EngineError('broke', { command: 'tool --write ...' })

      return []
    })

    await expect(failing).rejects.toThrow('broke')

    const error = await failing.catch((caught: unknown) => caught)

    expect(
      error instanceof EngineError && error.ran.length === 1 && error.ran[0]?.startsWith('tool --write src/')
    ).toBe(true)
  })

  it('names none when the first chunk fails', async () => {
    const error = await runChunked(chunks, 'tool', async () => {
      throw new EngineError('broke', { command: 'tool' })
    }).catch((caught: unknown) => caught)

    expect(error instanceof EngineError && error.ran).toEqual([])
  })
})

describe('a Prettier fix whose run of the files a "!" takes back fails', () => {
  it('names the main run, which wrote its files, in the failure', async () => {
    // A stand-in for Prettier: the main run, which gets the exclusions, ends; the run by name fails.
    const root = project({
      'package.json': { name: 'fixture', private: true, type: 'module' },
      'src/a.js': 'export const a = 1\n',
      'generated/keep.js': 'export const k = 1\n',
      'node_modules/prettier/package.json': {
        name: 'prettier',
        version: '3.0.0',
        type: 'module',
        bin: { prettier: './cli.js' }
      },
      'node_modules/prettier/cli.js':
        "if (process.argv.includes('generated/keep.js')) { process.stderr.write('[error] crashed'); process.exitCode = 2 }\n"
    })
    const error = await runPrettier({ root, write: true, ignore: ['generated', '!generated/keep.js'] }).catch(
      (caught: unknown) => caught
    )

    expect(error instanceof EngineError && error.message).toContain('crashed')
    expect(error instanceof EngineError && error.ran).toEqual([expect.stringMatching(/^prettier --write \.$/)])
  })
})
