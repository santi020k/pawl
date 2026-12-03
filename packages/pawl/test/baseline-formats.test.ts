import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, test } from 'vitest'
import {
  applyBaseline,
  BASELINE_FILE,
  BASELINE_SCHEMA,
  type Baseline,
  createBaseline,
  newSuppressions,
  parseBaseline,
  readBaseline,
  type Suppression,
  writeBaseline
} from '../src/check/baseline.ts'
import { type TestFile, testCounts, WEAKER_TESTS, weakerTests } from '../src/check/tests.ts'
import { defaultPolicy } from '../src/policy/merge.ts'
import { schemaProblems } from '../src/policy/schema.ts'
import type { Finding } from '../src/types.ts'
import { PACKAGE_ROOT, project } from './helpers.ts'

/**
 * Two baselines from every release before the format was frozen, each kept byte for byte as that
 * release wrote it:
 *
 * - `repo/<release>.json` is pawl's own `.pawl/baseline.json` at the release's tag, as
 *   `git show <tag>:.pawl/baseline.json` prints it. 0.7.0 has no tag yet, so its file is the one on
 *   the `release/v0.7.0` branch (f41638e). Pawl's own code had no findings to record, so these
 *   hold disable comments and, from 0.5.0, test counts.
 * - `written/<release>.json` is the file that release's own `createBaseline` and `writeBaseline`,
 *   from `packages/pawl/src` at the same tag or branch, wrote for the sample below: its findings,
 *   its disable comments and, from 0.5.0, what that release's `testCounts` made of its test files.
 *   0.1.0 to 0.4.0 did not count tests, and 0.5.0 did not count retries, raised timeouts or fixed
 *   sleeps (`masks`).
 */
const FIXTURES = join(PACKAGE_ROOT, 'test/fixtures/baselines')
const SETS: readonly string[] = ['repo', 'written']
const RELEASES: readonly string[] = ['v0.1.0', 'v0.2.0', 'v0.3.0', 'v0.4.0', 'v0.5.0', 'v0.6.0', 'v0.7.0']
/** The releases that counted the tests, and of those, the ones that counted retries, timeouts and sleeps. */
const COUNTED_TESTS: readonly string[] = ['v0.5.0', 'v0.6.0', 'v0.7.0']
const COUNTED_MASKS: readonly string[] = ['v0.6.0', 'v0.7.0']

const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')) as {
  files: string[]
  exports: Record<string, string>
}

const text = (set: string, release: string): string => readFileSync(join(FIXTURES, set, `${release}.json`), 'utf8')

const fixture = (set: string, release: string): unknown => JSON.parse(text(set, release))

/** The baseline in a fixture, as this version of pawl reads it. */
const read = (set: string, release: string): Baseline => {
  const baseline = parseBaseline(fixture(set, release))

  if (!baseline) throw new Error(`pawl does not read test/fixtures/baselines/${set}/${release}.json`)

  return baseline
}

const times = <T>(count: number, make: (line: number) => T): T[] =>
  Array.from({ length: count }, (_, index) => make(index + 1))

const finding = (file: string, rule: string, line: number): Finding => ({
  file,
  line,
  column: 1,
  engine: 'biome',
  engineRule: rule,
  rule,
  severity: 'error',
  message: rule,
  fixable: false
})

const disable = (file: string, line: number): Suppression => ({ file, line, text: 'eslint-disable-line' })

const skip = (line: number): TestFile['skips'][number] => ({ line, text: 'it.skip' })

const retry = (line: number): TestFile['maskLines'][number] => ({ line, text: 'retry: 2', kind: 'retry' })

const testFile = (file: string, assertions: number, skipped: number, masks: number): TestFile => ({
  file,
  assertions,
  skipped,
  skips: times(skipped, skip),
  masks,
  maskLines: times(masks, retry)
})

/** What each release's writer was given for `written/`. Out of order on purpose: the writer sorts it. */
const SAMPLE_FINDINGS: readonly Finding[] = [
  finding('src/server.ts', 'no-console', 3),
  finding('src/api/users.ts', '@typescript-eslint/no-explicit-any', 8),
  finding('src/server.ts', 'eqeqeq', 5),
  finding('src/server.ts', 'no-console', 9),
  finding('src/api/users.ts', '@typescript-eslint/no-explicit-any', 14)
]

const SAMPLE_SUPPRESSIONS: readonly Suppression[] = [
  { file: 'src/server.ts', line: 2, text: 'eslint-disable-next-line' },
  { file: 'src/legacy.ts', line: 1, text: '@ts-expect-error' },
  { file: 'src/legacy.ts', line: 4, text: 'biome-ignore' },
  { file: 'src/legacy.ts', line: 7, text: 'eslint-disable-line' }
]

const SAMPLE_TESTS: readonly TestFile[] = [
  testFile('src/server.test.ts', 12, 1, 2),
  testFile('src/api/users.test.ts', 5, 0, 0),
  testFile('src/empty.test.ts', 0, 0, 0)
]

/** As many findings as the baseline allows, of every rule in every file. */
const allowedFindings = (baseline: Baseline): Finding[] =>
  Object.entries(baseline.findings).flatMap(([file, rules]) =>
    Object.entries(rules).flatMap(([rule, count]) => times(count, line => finding(file, rule, line)))
  )

/** As many disable comments as the baseline allows in every file. */
const allowedSuppressions = (baseline: Baseline): Suppression[] =>
  Object.entries(baseline.suppressions).flatMap(([file, count]) => times(count, line => disable(file, line)))

/** The test files with the counts the baseline recorded, and no retry, timeout or sleep where it counted none. */
const recordedTests = (baseline: Baseline): TestFile[] =>
  Object.entries(baseline.tests ?? {}).map(([file, counts]) =>
    testFile(file, counts.assertions, counts.skipped, counts.masks ?? 0)
  )

/** The test files, with the one for `file` replaced. */
const replaced = (tests: readonly TestFile[], file: string, test: TestFile): TestFile[] =>
  tests.map(other => (other.file === file ? test : other))

const ratchetOptions = { policy: defaultPolicy(), whole: true, ignored: () => false }

/** What the test ratchet finds, as `file:line rule`. */
const ratchet = (tests: readonly TestFile[], baseline: Baseline): string[] =>
  weakerTests(tests, baseline.tests, ratchetOptions).findings.map(found => `${found.file}:${found.line} ${found.rule}`)

describe('the baseline schema', () => {
  it('is in step with src/check/baseline.ts (run "pnpm run schema" if this fails)', () => {
    expect(JSON.parse(readFileSync(join(PACKAGE_ROOT, 'pawl.baseline.schema.json'), 'utf8'))).toEqual(BASELINE_SCHEMA)
  })

  it('ships in the package and is exported', () => {
    expect(manifest.files).toContain('pawl.baseline.schema.json')
    expect(manifest.exports['./baseline.schema.json']).toBe('./pawl.baseline.schema.json')
  })

  it('is named first in the baseline this version writes, which matches it', () => {
    const root = project()
    const baseline = createBaseline(SAMPLE_FINDINGS, SAMPLE_SUPPRESSIONS, testCounts(SAMPLE_TESTS))

    writeBaseline(root, baseline)

    const written = readFileSync(join(root, BASELINE_FILE), 'utf8')
    const json: unknown = JSON.parse(written)

    expect(BASELINE_SCHEMA.$id).toBe('https://unpkg.com/@santi020k/pawl/pawl.baseline.schema.json')
    expect(written).toBe(`${JSON.stringify({ $schema: BASELINE_SCHEMA.$id, ...baseline }, null, 2)}\n`)
    expect(schemaProblems(BASELINE_SCHEMA, json, 'baseline')).toEqual([])
    expect(readBaseline(root)).toEqual(baseline)
  })

  it.each([
    ['another version', { version: 2, findings: {}, suppressions: {} }],
    ['a negative count', { version: 1, findings: { 'a.ts': { eqeqeq: -1 } }, suppressions: {} }],
    ['a fractional count', { version: 1, findings: {}, suppressions: { 'a.ts': 1.5 } }],
    [
      'test counts without assertions',
      { version: 1, findings: {}, suppressions: {}, tests: { 'a.test.ts': { skipped: 0 } } }
    ],
    ['a $schema that is not a string', { $schema: 1, version: 1, findings: {}, suppressions: {} }],
    ['an unknown key', { version: 1, findings: {}, suppressions: {}, ignored: [] }]
  ])('refuses %s', (_, baseline) => {
    expect(schemaProblems(BASELINE_SCHEMA, baseline, 'baseline')).not.toEqual([])
  })

  it('refuses a baseline without findings or suppressions, which every release has written', () => {
    expect(schemaProblems(BASELINE_SCHEMA, { version: 1 }, 'baseline')).toEqual([
      '"baseline" has no "findings".',
      '"baseline" has no "suppressions".'
    ])
  })
})

describe('a baseline with keys this version does not know', () => {
  it('is read without them, so a key a later pawl adds does not stop an earlier one', () => {
    const json = fixture('written', 'v0.7.0')
    const later = { $schema: BASELINE_SCHEMA.$id, ...read('written', 'v0.7.0'), ratchets: { 'src/a.ts': 1 } }

    expect(parseBaseline(later)).toEqual(json)
    expect(readBaseline(project({ [BASELINE_FILE]: later }))).toEqual(json)
  })
})

describe('the fixtures', () => {
  it.each(SETS)('in %s hold one baseline for every release before the freeze, and nothing else', set => {
    expect(
      readdirSync(join(FIXTURES, set))
        .map(name => name.replace(/\.json$/, ''))
        .sort()
    ).toEqual(RELEASES)
  })

  it.each(RELEASES)('from %s hold what the release counted', release => {
    for (const set of SETS) {
      const { tests } = read(set, release)

      expect(tests !== undefined).toBe(COUNTED_TESTS.includes(release))
      expect(Object.values(tests ?? {}).some(counts => counts.masks !== undefined)).toBe(
        COUNTED_MASKS.includes(release)
      )
    }
  })

  it.each(RELEASES)('written by %s hold what this version writes for the same sample', release => {
    const now = createBaseline(SAMPLE_FINDINGS, SAMPLE_SUPPRESSIONS, testCounts(SAMPLE_TESTS))
    const then = read('written', release)

    expect(then.findings).toEqual(now.findings)
    expect(then.suppressions).toEqual(now.suppressions)
    // Every count the release wrote is written the same now. A later release counts more.
    expect(now.tests).toMatchObject(then.tests ?? {})
  })
})

describe.each(SETS)('a baseline in %s', set => {
  describe.each(RELEASES)('from %s', release => {
    test('matches the schema', () => {
      expect(schemaProblems(BASELINE_SCHEMA, fixture(set, release), 'baseline')).toEqual([])
    })

    test('is read from disk as the release wrote it', () => {
      const json = fixture(set, release)

      expect(readBaseline(project({ [BASELINE_FILE]: text(set, release) }))).toEqual(json)
      expect(parseBaseline(json)).toEqual(json)
    })

    test('keeps allowing every finding it recorded, and no more', () => {
      const baseline = read(set, release)
      const allowed = allowedFindings(baseline)

      expect(applyBaseline(allowed, baseline)).toEqual({ fresh: [], baselined: allowed.length, canShrink: false })

      for (const [file, rules] of Object.entries(baseline.findings)) {
        for (const [rule, count] of Object.entries(rules)) {
          const over = { allowed: count, found: count + 1 }

          expect(applyBaseline([...allowed, finding(file, rule, count + 1)], baseline).fresh).toEqual(
            times(count + 1, line => ({ ...finding(file, rule, line), overBaseline: over }))
          )
        }
      }

      const fresh = finding('src/new.ts', 'no-console', 1)

      expect(applyBaseline([...allowed, fresh], baseline)).toEqual({
        fresh: [fresh],
        baselined: allowed.length,
        canShrink: false
      })
    })

    test('keeps allowing every disable comment it recorded, and no more', () => {
      const baseline = read(set, release)
      const allowed = allowedSuppressions(baseline)

      expect(newSuppressions(allowed, baseline)).toEqual([])

      for (const [file, count] of Object.entries(baseline.suppressions)) {
        expect(
          newSuppressions([...allowed, disable(file, count + 1)], baseline).map(found => `${found.file}:${found.line}`)
        ).toEqual(times(count + 1, line => `${file}:${line}`))
      }

      expect(newSuppressions([...allowed, disable('src/new.ts', 1)], baseline)).toMatchObject([
        { file: 'src/new.ts', line: 1, rule: 'pawl/no-new-disable' }
      ])
    })
  })

  describe.each(COUNTED_TESTS)('from %s, which counted the tests', release => {
    test('passes the tests as it counted them', () => {
      const baseline = read(set, release)

      expect(weakerTests(recordedTests(baseline), baseline.tests, ratchetOptions)).toEqual({
        findings: [],
        canTighten: false
      })
    })

    test('fails a test file that lost an assertion or gained a skipped test', () => {
      const baseline = read(set, release)
      const tests = recordedTests(baseline)

      for (const { file, assertions, skipped, masks } of tests.filter(test => test.assertions > 0)) {
        expect(ratchet(replaced(tests, file, testFile(file, assertions - 1, skipped, masks)), baseline)).toEqual([
          `${file}:1 ${WEAKER_TESTS}`
        ])
      }

      for (const { file, assertions, skipped, masks } of tests) {
        expect(ratchet(replaced(tests, file, testFile(file, assertions, skipped + 1, masks)), baseline)).toEqual(
          times(skipped + 1, line => `${file}:${line} ${WEAKER_TESTS}`)
        )
      }
    })
  })

  describe.each(COUNTED_MASKS)('from %s, which counted retries, timeouts and sleeps', release => {
    test('fails a test file that gained one', () => {
      const baseline = read(set, release)
      const tests = recordedTests(baseline)

      for (const { file, assertions, skipped, masks } of tests) {
        expect(ratchet(replaced(tests, file, testFile(file, assertions, skipped, masks + 1)), baseline)).toEqual(
          times(masks + 1, line => `${file}:${line} ${WEAKER_TESTS}`)
        )
      }
    })
  })

  describe('from v0.5.0, which did not count retries, timeouts and sleeps', () => {
    it('gives them no floor until "pawl baseline" runs again', () => {
      const baseline = read(set, 'v0.5.0')
      const tests = recordedTests(baseline)

      for (const { file, assertions, skipped } of tests) {
        expect(ratchet(replaced(tests, file, testFile(file, assertions, skipped, 3)), baseline)).toEqual([])
      }
    })
  })
})
