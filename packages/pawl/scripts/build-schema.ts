/**
 * Writes the JSON schemas of pawl.config.json, from the policy schema in src/policy/schema.ts, and
 * of .pawl/baseline.json, from the baseline schema in src/check/baseline.ts.
 * Run with: pnpm run schema
 */
import { writeFileSync } from 'node:fs'
import { BASELINE_SCHEMA } from '../src/check/baseline.ts'
import { POLICY_SCHEMA } from '../src/policy/schema.ts'

writeFileSync(new URL('../pawl.config.schema.json', import.meta.url), `${JSON.stringify(POLICY_SCHEMA, null, 2)}\n`)
writeFileSync(new URL('../pawl.baseline.schema.json', import.meta.url), `${JSON.stringify(BASELINE_SCHEMA, null, 2)}\n`)
process.stdout.write('Wrote pawl.config.schema.json and pawl.baseline.schema.json\n')
