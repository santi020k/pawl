import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EngineError } from '../src/engines/engine.ts'
import {
  availableMemory,
  crashHint,
  defaultHeap,
  eslintNodeOptions,
  excerpt,
  heapLimit,
  heapSize,
  meaningful,
  outOfMemory,
  outOfMemoryMessage
} from '../src/engines/eslint/failure.ts'
import { runEslint } from '../src/engines/eslint/run.ts'
import { project } from './helpers.ts'

const GIB = 1024 ** 3

/** A project whose "ESLint" is a script, so a test can make it crash the way the real one does. */
const fakeEslint = (script: string): string =>
  project({
    'package.json': { name: 'fake-eslint', type: 'module' },
    'node_modules/eslint/package.json': { name: 'eslint', version: '10.0.0', bin: { eslint: 'cli.cjs' } },
    'node_modules/eslint/cli.cjs': script
  })

const failure = async (root: string): Promise<EngineError> => {
  try {
    await runEslint({ root })
  } catch (error) {
    if (error instanceof EngineError) return error

    throw error
  }

  throw new Error('ESLint was expected to fail.')
}

const OOM = [
  '<--- Last few GCs --->',
  '[1234:0x1]    52000 ms: Mark-Compact 4040.1 (4130.2) -> 4030.0 (4131.0) MB',
  'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory',
  ' 1: 0x100 node::Abort() [node]'
].join('\n')

const stack = (frames: number): string =>
  [
    'Oops! Something went wrong! :(',
    '',
    'ESLint: 10.0.0',
    '',
    'TypeError: Cannot read properties of undefined',
    ...Array.from(
      { length: frames },
      (_, index) => `    at frame${index} (/repo/node_modules/plugin/index.js:${index}:1)`
    )
  ].join('\n')

describe('the heap ESLint runs with', () => {
  // The defaults read the user's NODE_OPTIONS, so a heap set where the tests run must not reach them.
  beforeEach(() => {
    vi.stubEnv('NODE_OPTIONS', undefined)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('is half the memory, within 2 and 16 GiB, and never more than three quarters of it', () => {
    expect(heapSize(16 * GIB)).toBe(8192)
    expect(heapSize(4 * GIB)).toBe(2048)
    expect(heapSize(64 * GIB)).toBe(16_384)
    // The 2 GiB floor only where the memory allows it.
    expect(heapSize(2 * GIB)).toBe(1536)
    expect(heapSize(1 * GIB)).toBe(768)
  })

  it('comes from a container limit below the machine memory', () => {
    const reader = (total: number, constrained: number) => ({ total: () => total, constrained: () => constrained })

    expect(availableMemory(reader(64 * GIB, 4 * GIB))).toBe(4 * GIB)
    expect(heapSize(availableMemory(reader(64 * GIB, 4 * GIB)))).toBe(2048)
    expect(heapSize(availableMemory(reader(64 * GIB, 2 * GIB)))).toBe(1536)
    // No limit, or one above the machine memory as Node reports on some systems.
    expect(availableMemory(reader(16 * GIB, 0))).toBe(16 * GIB)
    expect(availableMemory(reader(16 * GIB, 2 ** 62))).toBe(16 * GIB)
    expect(availableMemory()).toBeGreaterThan(0)
  })

  it('is added to the NODE_OPTIONS the user already has', () => {
    expect(eslintNodeOptions(undefined, 16 * GIB, 4096)).toBe('--max-old-space-size=8192')
    expect(eslintNodeOptions('', 16 * GIB, 4096)).toBe('--max-old-space-size=8192')
    expect(eslintNodeOptions('--conditions=dev ', 16 * GIB, 4096)).toBe('--conditions=dev --max-old-space-size=8192')
  })

  it("is not set when it would be no larger than Node's own default", () => {
    // A 2 GiB container allows 1536 MiB, less than a 2096 MiB default.
    expect(eslintNodeOptions(undefined, 2 * GIB, 2096)).toBeUndefined()
    expect(eslintNodeOptions('--conditions=dev', 8 * GIB, 4096)).toBeUndefined()
    expect(eslintNodeOptions(undefined, 8 * GIB, 2048)).toBe('--max-old-space-size=4096')
    expect(defaultHeap()).toBeGreaterThan(0)
  })

  it.each(['--max-old-space-size=12288', '--conditions=dev --max_old_space_size=4096', '--max-old-space-size 4096'])(
    'is left to the user when NODE_OPTIONS sets it: %s',
    options => {
      expect(eslintNodeOptions(options, 16 * GIB, 4096)).toBeUndefined()
    }
  )

  it('reads the NODE_OPTIONS of the process when it is given none', () => {
    expect(eslintNodeOptions(undefined, 16 * GIB, 4096)).toBe('--max-old-space-size=8192')

    vi.stubEnv('NODE_OPTIONS', '--conditions=dev')

    expect(eslintNodeOptions(undefined, 16 * GIB, 4096)).toBe('--conditions=dev --max-old-space-size=8192')

    vi.stubEnv('NODE_OPTIONS', '--max-old-space-size=4096')

    expect(eslintNodeOptions(undefined, 16 * GIB, 4096)).toBeUndefined()
  })

  it('reads the size back from NODE_OPTIONS', () => {
    expect(heapLimit('--conditions=dev --max-old-space-size=12288')).toBe(12_288)
    expect(heapLimit('--max_old_space_size 4096')).toBe(4096)
    expect(heapLimit('--conditions=dev')).toBeUndefined()
    expect(heapLimit(undefined)).toBeUndefined()
  })

  it('reaches the ESLint process', async () => {
    const root = fakeEslint(
      "require('node:fs').writeFileSync('node-options.txt', process.env.NODE_OPTIONS ?? '')\nprocess.stdout.write('[]')\n"
    )

    await runEslint({ root })

    const options = readFileSync(join(root, 'node-options.txt'), 'utf8')

    // What pawl would add, or nothing when it adds nothing: the tests run with no NODE_OPTIONS.
    expect(options).toBe(eslintNodeOptions() ?? '')
  })

  it("leaves the user's own heap setting as it reaches the ESLint process", async () => {
    vi.stubEnv('NODE_OPTIONS', '--max-old-space-size=3072')

    const root = fakeEslint(
      "require('node:fs').writeFileSync('node-options.txt', process.env.NODE_OPTIONS ?? '')\nprocess.stdout.write('[]')\n"
    )

    await runEslint({ root })

    expect(readFileSync(join(root, 'node-options.txt'), 'utf8')).toBe('--max-old-space-size=3072')
  })
})

describe('an ESLint that runs out of memory', () => {
  const saved = process.env.NODE_OPTIONS

  afterEach(() => {
    if (saved === undefined) delete process.env.NODE_OPTIONS
    else process.env.NODE_OPTIONS = saved
  })

  it('is recognised from what Node prints', () => {
    expect(outOfMemory(OOM)).toBe(true)
    expect(outOfMemory('The process was terminated by SIGABRT.')).toBe(false)
    expect(outOfMemory(undefined)).toBe(false)
  })

  it('is reported as out of memory, with the heap it had and what to do', async () => {
    process.env.NODE_OPTIONS = '--max-old-space-size=3072'

    const root = fakeEslint(`process.stderr.write(${JSON.stringify(OOM)})\nprocess.abort()\n`)
    const error = await failure(root)

    expect(error.message).toBe(outOfMemoryMessage(3072))
    expect(error.message).toContain('ESLint ran out of memory with a 3072 MiB heap.')
    expect(error.message).toContain('NODE_OPTIONS=--max-old-space-size=')
    expect(error.message).not.toContain('SIGABRT')
  })

  it('that the system stops without a word may have run out of memory', async () => {
    const root = fakeEslint('process.abort()\n')
    const error = await failure(root)

    expect(error.message).toMatch(/^The process was terminated by SIGABRT\. ESLint may have run out of memory/)
  })

  it('that aborts for another reason says what it printed', async () => {
    const root = fakeEslint("process.stderr.write('native module crashed\\n')\nprocess.abort()\n")
    const error = await failure(root)

    expect(error.message.startsWith('The process was terminated by SIGABRT.\nnative module crashed')).toBe(true)
    expect(error.message).not.toContain('may have run out of memory')
  })
})

describe('what ESLint says when it cannot lint', () => {
  it('keeps a short message as it is', () => {
    expect(excerpt('Could not find config file.\n')).toBe('Could not find config file.')
  })

  it('keeps the first lines and three frames of a stack trace, and counts the rest', () => {
    const text = excerpt(stack(40))
    const lines = text.split('\n')

    expect(lines.slice(0, 3)).toEqual([
      'Oops! Something went wrong! :(',
      'ESLint: 10.0.0',
      'TypeError: Cannot read properties of undefined'
    ])
    expect(lines.filter(line => line.trim().startsWith('at '))).toHaveLength(3)
    expect(lines.at(-1)).toBe('(37 more lines cut)')
  })

  it('cuts at eight lines when there is no stack trace', () => {
    const text = excerpt(Array.from({ length: 20 }, (_, index) => `line ${index}`).join('\n'))

    expect(text.split('\n')).toHaveLength(9)
    expect(text.split('\n').at(-1)).toBe('(12 more lines cut)')
  })

  it('shortens a very long line', () => {
    const text = excerpt('x'.repeat(5000))

    expect(text).toHaveLength(403)
    expect(text.endsWith('...')).toBe(true)
  })

  it('reaches the setup problem cut short', async () => {
    const root = fakeEslint(`process.stderr.write(${JSON.stringify(stack(200))})\nprocess.exitCode = 2\n`)
    const error = await failure(root)

    expect(error.message.split('\n').length).toBeLessThanOrEqual(9)
    expect(error.message).toContain('TypeError: Cannot read properties of undefined')
    expect(error.message).toMatch(/\(197 more lines cut\)$/)
  })

  it('names the rule that overflowed the stack', async () => {
    const crash = [
      'Oops! Something went wrong! :(',
      'RangeError: Maximum call stack size exceeded',
      'Occurred while linting /repo/src/a.ts:3',
      'Rule: "@typescript-eslint/no-unsafe-class-instance-assignment"',
      ...Array.from({ length: 30 }, () => '    at isTypeAssignable (/repo/rule.js:1:1)')
    ].join('\n')
    const root = fakeEslint(`process.stderr.write(${JSON.stringify(crash)})\nprocess.exitCode = 2\n`)
    const error = await failure(root)

    expect(error.message).toContain('RangeError: Maximum call stack size exceeded')
    expect(error.message).toContain(
      'The rule @typescript-eslint/no-unsafe-class-instance-assignment overflowed the stack.'
    )
  })

  it('counts the native stack trace Node prints when it aborts as stack frames', () => {
    const native = [
      'native module crashed',
      '----- Native stack trace -----',
      ...Array.from({ length: 10 }, (_, index) => ` ${index + 1}: 0x1044c1f3c node::Abort() [/usr/bin/node]`)
    ].join('\n')

    expect(meaningful(native)).toBe('native module crashed')
    expect(meaningful('----- Native stack trace -----\n 1: 0x1 node::Abort() [node]')).toBe('')
    expect(excerpt(native).split('\n')).toHaveLength(5)
    expect(excerpt(native).endsWith('(7 more lines cut)')).toBe(true)
  })

  it('has no hint for other crashes', () => {
    expect(crashHint('TypeError: x is not a function')).toBeUndefined()
    expect(crashHint('RangeError: Maximum call stack size exceeded')).toMatch(/^A rule overflowed the stack/)
  })
})
