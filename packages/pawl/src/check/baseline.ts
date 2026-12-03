import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { JsonSchema } from '../policy/schema.ts'
import { listFiles } from '../project/files.ts'
import type { Finding, SetupIssue } from '../types.ts'
import { isFile } from '../utils/fs.ts'
import { isRecord, readJson, sortKeys, writeJson } from '../utils/json.ts'
import type { TestCounts } from './tests.ts'

export const BASELINE_FILE = '.pawl/baseline.json'

/**
 * Findings the project already had when it adopted the standard.
 *
 * Counts are kept per file and rule, not per line, so the file survives edits and merges.
 */
export interface Baseline {
  version: 1
  findings: Record<string, Record<string, number>>
  /** Comments that switch a check off, counted per file. */
  suppressions: Record<string, number>
  /**
   * Assertions and skipped tests, counted per test file. Absent in a baseline an earlier version
   * of pawl wrote: then the tests have no floor until "pawl baseline" runs again.
   */
  tests?: Record<string, TestCounts>
}

const COUNT: JsonSchema = { type: 'integer', minimum: 0 }

/** Where the baseline's JSON schema is published. The baseline names it, so an editor checks the file. */
const SCHEMA_URL = 'https://unpkg.com/@santi020k/pawl/pawl.baseline.schema.json'

/**
 * The JSON schema of `.pawl/baseline.json`. The format is frozen: a later pawl reads every
 * baseline an earlier one wrote, and `test/baseline-formats.test.ts` holds one from each release.
 */
export const BASELINE_SCHEMA: JsonSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: SCHEMA_URL,
  title: 'pawl baseline',
  description:
    'Findings, disable comments and test counts a project already had, written by "pawl baseline": https://pawl.santi020k.com/guide/ratchet/',
  type: 'object',
  required: ['version', 'findings', 'suppressions'],
  additionalProperties: false,
  properties: {
    $schema: { type: 'string', description: 'The JSON schema of this file, for editors. Pawl ignores it.' },
    version: { description: 'The format of the file. Always 1.', enum: [1] },
    findings: {
      type: 'object',
      description: 'Findings allowed per file, then per rule: how many of that rule the file may have.',
      additionalProperties: { type: 'object', additionalProperties: COUNT }
    },
    suppressions: {
      type: 'object',
      description: 'Comments that switch a check off, counted per file.',
      additionalProperties: COUNT
    },
    tests: {
      type: 'object',
      description: 'Assertions, skipped tests and lines that can hide a flaky test, counted per test file.',
      additionalProperties: {
        type: 'object',
        required: ['assertions', 'skipped'],
        additionalProperties: false,
        properties: {
          assertions: { ...COUNT, description: 'Assertions that pin a value. The file may not have fewer.' },
          skipped: { ...COUNT, description: 'Tests that are skipped or left to do. The file may not have more.' },
          masks: {
            ...COUNT,
            description: 'Retries, raised timeouts and fixed sleeps. The file may not have more.'
          }
        }
      }
    }
  }
}

export interface Suppression {
  file: string
  line: number
  text: string
}

/** The words that switch a check off, in a comment of Biome, ESLint, Oxlint or TypeScript. */
const DIRECTIVE =
  'biome-ignore(?:-all|-start)?|eslint-disable(?:-next-line|-line)?|oxlint-disable(?:-next-line|-line)?|@ts-ignore|@ts-expect-error|@ts-nocheck'

const SLASH_COMMENT = new RegExp(`(?:\\/\\/|\\/\\*|\\*|<!--)\\s*(${DIRECTIVE})\\b`)

/**
 * The files a linter reads, by how each writes a comment. Markdown is left out on purpose:
 * its code blocks show such comments far more often than they mean them.
 */
const COMMENTS: readonly [RegExp, RegExp][] = [
  // Scripts and components, then the stylesheets and JSON files Biome lints.
  [/\.(?:[cm]?[jt]sx?|vue|svelte|astro|css|jsonc?)$/, SLASH_COMMENT],
  // GraphQL, which Biome lints, and the YAML and TOML files an ESLint pack lints.
  [/\.(?:graphql|gql|ya?ml|toml)$/, new RegExp(`#\\s*(${DIRECTIVE})\\b`)]
]

/** The pattern that finds a disable comment in a file, or undefined for a file no linter reads. */
const suppressionPattern = (file: string): RegExp | undefined => COMMENTS.find(([files]) => files.test(file))?.[1]

const JSON_FILE = /\.jsonc?$/

/**
 * JSON text with the inside of every string blanked, lines kept, so a value that shows a disable
 * comment, such as a snippet in a settings file, is not read as one. Comments are left as they are.
 */
export const blankJsonStrings = (text: string): string => {
  let out = ''
  let index = 0

  while (index < text.length) {
    const char = text[index] as string
    const next = text[index + 1]

    if (char === '"') {
      out += char
      index++

      while (index < text.length && text[index] !== '"' && text[index] !== '\n') {
        // An escape takes the character after it, so \" does not end the string.
        const width = text[index] === '\\' && text[index + 1] !== '\n' ? 2 : 1

        out += ' '.repeat(width)
        index += width
      }

      if (text[index] === '"') {
        out += '"'
        index++
      }

      continue
    }

    if (char === '/' && (next === '/' || next === '*')) {
      const end = next === '/' ? text.indexOf('\n', index) : text.indexOf('*/', index + 2) + 2
      // A line comment ends before its newline, a block comment after its */, and either at the end.
      const stop = end === -1 || end === 1 ? text.length : end

      out += text.slice(index, stop)
      index = stop

      continue
    }

    out += char
    index++
  }

  return out
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

const isCountMap = (value: unknown): value is Record<string, number> =>
  isRecord(value) && Object.values(value).every(isCount)

const isFindingsMap = (value: unknown): value is Record<string, Record<string, number>> =>
  isRecord(value) && Object.values(value).every(isCountMap)

const isTestCounts = (value: unknown): value is TestCounts =>
  isRecord(value) &&
  isCount(value.assertions) &&
  isCount(value.skipped) &&
  (value.masks === undefined || isCount(value.masks))

const isTestsMap = (value: unknown): value is Record<string, TestCounts> =>
  isRecord(value) && Object.values(value).every(isTestCounts)

/**
 * A baseline from its JSON, or undefined when it is not one this version of pawl knows. Keys it
 * does not know, such as `$schema` or one a later pawl adds, are left out.
 */
export const parseBaseline = (baseline: unknown): Baseline | undefined => {
  if (
    !isRecord(baseline) ||
    baseline.version !== 1 ||
    (baseline.findings !== undefined && !isFindingsMap(baseline.findings)) ||
    (baseline.suppressions !== undefined && !isCountMap(baseline.suppressions)) ||
    (baseline.tests !== undefined && !isTestsMap(baseline.tests))
  )
    return undefined

  return {
    version: 1,
    findings: baseline.findings ?? {},
    suppressions: baseline.suppressions ?? {},
    ...(baseline.tests === undefined ? {} : { tests: baseline.tests })
  }
}

export const readBaseline = (root: string): Baseline | undefined =>
  parseBaseline(readJson<unknown>(join(root, BASELINE_FILE)))

/**
 * True when there is a baseline file that cannot be used: it is not valid JSON, as after a merge
 * conflict, or it is not a baseline this version of pawl knows.
 */
export const baselineUnreadable = (root: string): boolean =>
  existsSync(join(root, BASELINE_FILE)) && readBaseline(root) === undefined

/** The setup problem a baseline that is there but cannot be read is, or undefined when it is fine or absent. */
export const unreadableBaseline = (root: string): SetupIssue | undefined =>
  baselineUnreadable(root)
    ? {
        code: 'baseline-unreadable',
        message: `${BASELINE_FILE} cannot be read: it is not valid JSON, or not a baseline this version of pawl knows.`,
        fix: 'Resolve the merge conflict in it, or run "pawl baseline" to record the findings again.'
      }
    : undefined

/**
 * Write the baseline, with `$schema` first. Every release since 0.1.0 reads past a key it does not
 * know, so an earlier pawl still reads the file.
 */
export const writeBaseline = (root: string, baseline: Baseline): void =>
  writeJson(join(root, BASELINE_FILE), { $schema: SCHEMA_URL, ...baseline })

/** Find every comment that switches a check off. */
export const scanSuppressions = (
  root: string,
  ignored: (file: string) => boolean,
  files?: readonly string[]
): Suppression[] => {
  const found: Suppression[] = []

  for (const file of files ?? listFiles(root)) {
    const pattern = suppressionPattern(file)

    if (!pattern || ignored(file) || !isFile(join(root, file))) continue

    const text = readFileSync(join(root, file), 'utf8')
    const lines = (JSON_FILE.test(file) ? blankJsonStrings(text) : text).split('\n')

    lines.forEach((text, index) => {
      const match = pattern.exec(text)

      if (match?.[1]) found.push({ file, line: index + 1, text: match[1] })
    })
  }

  return found
}

const countBy = (suppressions: readonly Suppression[]): Record<string, number> => {
  const counts = new Map<string, number>()

  for (const { file } of suppressions) counts.set(file, (counts.get(file) ?? 0) + 1)

  return Object.fromEntries(counts)
}

/** Baseline keys are user-controlled names, never inherited object properties. */
const ownValue = <T>(record: Readonly<Record<string, T>>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined

/**
 * A finding that says an engine could not parse a file, such as `eslint:parse`: the engine checked
 * nothing else in it. The baseline never accepts one, or the file would go unchecked for good.
 */
export const isParseError = (finding: Finding): boolean => finding.engine !== 'pawl' && finding.engineRule === 'parse'

/** Count findings per file and rule. A parse error is left out: it keeps failing until the file parses. */
export const createBaseline = (
  findings: readonly Finding[],
  suppressions: readonly Suppression[],
  tests?: Record<string, TestCounts>
): Baseline => {
  const byFile = new Map<string, Map<string, number>>()

  for (const { file, rule } of findings.filter(finding => !isParseError(finding))) {
    const rules = byFile.get(file) ?? new Map<string, number>()

    rules.set(rule, (rules.get(rule) ?? 0) + 1)
    byFile.set(file, rules)
  }

  return {
    version: 1,
    findings: sortKeys(
      Object.fromEntries([...byFile].map(([file, rules]) => [file, sortKeys(Object.fromEntries(rules))]))
    ),
    suppressions: sortKeys(countBy(suppressions)),
    ...(tests ? { tests: sortKeys(tests) } : {})
  }
}

export interface BaselineResult {
  /** Findings the baseline does not cover. These fail the check. */
  fresh: Finding[]
  /** How many findings the baseline covered. */
  baselined: number
  /** The code now has fewer findings than the baseline allows, so the baseline can be tightened. */
  canShrink: boolean
}

/**
 * Split findings into those the baseline covers and those it does not.
 *
 * When a file has more of a rule than the baseline allows, every one of them is reported,
 * because counts cannot tell which one is new. A parse error is always new, even where a baseline
 * an earlier pawl wrote counts it.
 */
export const applyBaseline = (findings: readonly Finding[], baseline: Baseline | undefined): BaselineResult => {
  if (!baseline) return { fresh: [...findings], baselined: 0, canShrink: false }

  const groups = new Map<string, Finding[]>()

  for (const finding of findings) {
    const key = `${finding.file}\n${finding.rule}`

    groups.set(key, [...(groups.get(key) ?? []), finding])
  }

  const fresh: Finding[] = []
  let baselined = 0
  let canShrink = false

  for (const group of groups.values()) {
    const first = group[0]

    if (!first) continue

    const rules = ownValue(baseline.findings, first.file)
    const allowed = isParseError(first) ? 0 : ((rules ? ownValue(rules, first.rule) : undefined) ?? 0)

    if (group.length <= allowed) {
      baselined += group.length
      canShrink ||= group.length < allowed
    } else if (allowed === 0) {
      fresh.push(...group)
    } else {
      fresh.push(...group.map(finding => ({ ...finding, overBaseline: { allowed, found: group.length } })))
    }
  }

  for (const [file, rules] of Object.entries(baseline.findings)) {
    for (const rule of Object.keys(rules)) canShrink ||= !groups.has(`${file}\n${rule}`)
  }

  return { fresh, baselined, canShrink }
}

/** The ratchet on disable comments: a file may not gain more than the baseline recorded. */
export const newSuppressions = (suppressions: readonly Suppression[], baseline: Baseline | undefined): Finding[] => {
  if (!baseline) return []

  const counts = countBy(suppressions)
  const findings: Finding[] = []

  for (const suppression of suppressions) {
    const allowed = ownValue(baseline.suppressions, suppression.file) ?? 0
    const found = ownValue(counts, suppression.file) ?? 0

    if (found <= allowed) continue

    findings.push({
      file: suppression.file,
      line: suppression.line,
      column: 1,
      engine: 'pawl',
      engineRule: 'no-new-disable',
      rule: 'pawl/no-new-disable',
      severity: 'error',
      message: `New "${suppression.text}" comment. Fix the finding instead of switching the check off.`,
      fixable: false,
      ...(allowed > 0 ? { overBaseline: { allowed, found } } : {})
    })
  }

  return findings
}
