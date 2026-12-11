/**
 * Writes the JSON schema of pawl.config.json from the policy schema in src/policy/schema.ts.
 * Run with: pnpm run schema
 */
import { writeFileSync } from 'node:fs'
import type { Baseline } from '../src/check/baseline.ts'
import type { TestCounts } from '../src/check/tests.ts'
import { type JsonSchema, POLICY_SCHEMA } from '../src/policy/schema.ts'

const count: JsonSchema = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER }
const counts: JsonSchema = { type: 'object', additionalProperties: count }
const testCounts: JsonSchema = {
  type: 'object',
  required: ['assertions', 'skipped'],
  properties: { assertions: count, skipped: count, masks: count } satisfies Record<keyof TestCounts, JsonSchema>
}

const baseline: JsonSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: 'Pawl baseline',
  type: 'object',
  required: ['version'],
  properties: {
    version: { enum: [1] },
    findings: { type: 'object', additionalProperties: counts },
    suppressions: counts,
    tests: { type: 'object', additionalProperties: testCounts }
  } satisfies Record<keyof Baseline, JsonSchema>
}

for (const [file, schema] of Object.entries({
  'pawl.config.schema.json': POLICY_SCHEMA,
  'baseline.schema.json': baseline
})) {
  writeFileSync(new URL(`../${file}`, import.meta.url), `${JSON.stringify(schema, null, 2)}\n`)
  process.stdout.write(`Wrote ${file}\n`)
}
