import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  applyBaseline,
  BASELINE_FILE,
  BASELINE_SCHEMA,
  createBaseline,
  newSuppressions,
  parseBaseline,
  readBaseline,
  type Suppression
} from '../src/check/baseline.ts'
import { schemaProblems } from '../src/policy/schema.ts'
import type { Finding } from '../src/types.ts'
import { PACKAGE_ROOT, project } from './helpers.ts'

/** One baseline in the shape each release wrote it, from `git show v<version>:.pawl/baseline.json`. */
const FIXTURES = join(PACKAGE_ROOT, 'test/fixtures/baselines')
const RELEASES = ['v0.1.0', 'v0.2.0', 'v0.3.0', 'v0.4.0', 'v0.5.0', 'v0.6.0']

const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')) as {
  files: string[]
  exports: Record<string, string>
}

const fixture = (release: string): unknown => JSON.parse(readFileSync(join(FIXTURES, `${release}.json`), 'utf8'))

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

const consoles = (count: number): Finding[] =>
  Array.from({ length: count }, (_, index) => finding('src/server.ts', 'no-console', index + 1))

const suppressions = (count: number): Suppression[] =>
  Array.from({ length: count }, (_, index) => ({ file: 'src/legacy.ts', line: index + 1, text: 'eslint-disable-line' }))

describe('the baseline schema', () => {
  it('is in step with src/check/baseline.ts (run "pnpm run schema" if this fails)', () => {
    expect(JSON.parse(readFileSync(join(PACKAGE_ROOT, 'pawl.baseline.schema.json'), 'utf8'))).toEqual(BASELINE_SCHEMA)
  })

  it('ships in the package and is exported', () => {
    expect(manifest.files).toContain('pawl.baseline.schema.json')
    expect(manifest.exports['./baseline.schema.json']).toBe('./pawl.baseline.schema.json')
  })

  it('accepts the baseline this version writes', () => {
    const written = createBaseline([...consoles(2), finding('src/a.ts', 'eqeqeq', 4)], suppressions(1), {
      'src/a.test.ts': { assertions: 3, skipped: 0, masks: 1 }
    })

    expect(schemaProblems(BASELINE_SCHEMA, written, 'baseline')).toEqual([])
  })

  it.each([
    ['another version', { version: 2, findings: {}, suppressions: {} }],
    ['a negative count', { version: 1, findings: { 'a.ts': { eqeqeq: -1 } }, suppressions: {} }],
    ['a fractional count', { version: 1, findings: {}, suppressions: { 'a.ts': 1.5 } }],
    [
      'test counts without assertions',
      { version: 1, findings: {}, suppressions: {}, tests: { 'a.test.ts': { skipped: 0 } } }
    ],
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

describe('a baseline an earlier release wrote', () => {
  it('has a fixture for every release before the freeze, and nothing else', () => {
    expect(
      readdirSync(FIXTURES)
        .map(name => name.replace(/\.json$/, ''))
        .sort()
    ).toEqual(RELEASES)
  })

  describe.each(RELEASES)('from %s', release => {
    const json = fixture(release)

    it('matches the schema', () => {
      expect(schemaProblems(BASELINE_SCHEMA, json, 'baseline')).toEqual([])
    })

    it('is read from disk as written', () => {
      const root = project({ [BASELINE_FILE]: json })
      const baseline = readBaseline(root)

      expect(baseline).toEqual(json)
      expect(parseBaseline(json)).toEqual(json)
    })

    it('keeps allowing the findings and disable comments it recorded, and no more', () => {
      const baseline = parseBaseline(json)

      expect(applyBaseline(consoles(2), baseline)).toEqual({ fresh: [], baselined: 2, canShrink: true })
      expect(applyBaseline(consoles(3), baseline).fresh).toHaveLength(3)
      expect(applyBaseline([finding('src/other.ts', 'eqeqeq', 1)], baseline).fresh).toHaveLength(1)
      expect(newSuppressions(suppressions(3), baseline)).toEqual([])
      expect(newSuppressions(suppressions(4), baseline)).toHaveLength(4)
    })
  })

  it('keeps the test counts each release recorded', () => {
    expect(parseBaseline(fixture('v0.4.0'))?.tests).toBeUndefined()
    expect(parseBaseline(fixture('v0.5.0'))?.tests).toEqual({ 'src/server.test.ts': { assertions: 12, skipped: 1 } })
    expect(parseBaseline(fixture('v0.6.0'))?.tests).toEqual({
      'src/server.test.ts': { assertions: 12, skipped: 1, masks: 2 }
    })
  })
})
