import { RUNTIMES } from '../catalog/runtimes.ts'
import { TEST_RUNNERS } from '../catalog/test-runners.ts'
import { DETECTABLE } from '../project/detect.ts'
import { LANGUAGES } from '../project/languages.ts'
import type { PolicyInput } from '../types.ts'

/** The part of JSON Schema the policy schema uses. */
export interface JsonSchema {
  $schema?: string
  $id?: string
  title?: string
  description?: string
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean'
  enum?: readonly (string | number | boolean)[]
  properties?: Record<string, JsonSchema>
  required?: readonly string[]
  additionalProperties?: boolean | JsonSchema
  items?: JsonSchema
  uniqueItems?: boolean
  minItems?: number
  minLength?: number
  minimum?: number
  maximum?: number
  anyOf?: readonly JsonSchema[]
  $ref?: string
  definitions?: Record<string, JsonSchema>
}

const LEVEL: JsonSchema = { type: 'string', enum: ['off', 'warn', 'error'] }

const strings = (description?: string): JsonSchema => ({
  type: 'array',
  items: { type: 'string' },
  ...(description ? { description } : {})
})

const rules: JsonSchema = {
  type: 'object',
  description: "Rule levels by ESLint's rule names. `biome:group/name` reaches a rule only Biome has.",
  additionalProperties: LEVEL
}

const options: JsonSchema = {
  type: 'object',
  description: "Rule options in ESLint's shape, by the same names as `rules`. ESLint and Oxlint take them.",
  additionalProperties: { type: 'array' }
}

const biomeOptions: JsonSchema = {
  type: 'object',
  description: "Rule options in Biome's shape, by the same names as `rules`. Only Biome takes them.",
  additionalProperties: { type: 'object' }
}

const globals: JsonSchema = {
  description:
    'Global variables the code may use that no runtime defines: a list of names, which are read-only, or names mapped to "readonly" or "writable".',
  anyOf: [
    { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true },
    { type: 'object', additionalProperties: { type: 'string', enum: ['readonly', 'writable'] } }
  ]
}

const runtime: JsonSchema = { type: 'string', enum: RUNTIMES }

const languageTools: JsonSchema = {
  anyOf: [
    { type: 'boolean' },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        lint: { type: 'boolean', description: "Run the language's linter." },
        format: { type: 'boolean', description: "Check the formatting with the language's formatter." }
      }
    }
  ]
}

/**
 * Every option of a policy. Typed by `PolicyInput`'s keys, so the schema cannot leave one out
 * or list one the type does not have.
 */
const PROPERTIES: Record<keyof PolicyInput, JsonSchema> = {
  $schema: { type: 'string', description: 'The JSON schema of this file, for editors. Pawl ignores it.' },
  extends: {
    description: 'Policies to build on: a package name, a path relative to this file, or a list of them.',
    anyOf: [{ type: 'string' }, { $ref: '#' }, { type: 'array', items: { anyOf: [{ type: 'string' }, { $ref: '#' }] } }]
  },
  engine: {
    type: 'string',
    enum: ['auto', 'biome', 'oxlint', 'eslint'],
    description: 'The linter. `auto` is Biome, with ESLint next to it when the repo has a flat config.'
  },
  formatter: {
    type: 'string',
    enum: ['auto', 'biome', 'prettier'],
    description: 'The formatter. `auto` is Biome, unless the linter is not Biome and the repo has a Prettier config.'
  },
  packs: strings('Optional packs to switch on. `unicorn/recommended` starts a pack from the plugin preset.'),
  strict: { type: 'boolean', description: 'Use the stricter level of every rule that has one.' },
  maxWarnings: {
    type: 'integer',
    minimum: 0,
    description: 'Fail the check when there are more new warnings than this. A later layer can only lower it.'
  },
  style: {
    type: 'object',
    additionalProperties: false,
    properties: {
      indent: { enum: [2, 4, 'tab'] },
      // Biome refuses a config with a wider line, and pawl writes one for every project.
      lineWidth: { type: 'integer', minimum: 1, maximum: 320 },
      quotes: { type: 'string', enum: ['single', 'double'] },
      semicolons: { type: 'boolean' },
      trailingCommas: { type: 'string', enum: ['none', 'all'] },
      arrowParens: { type: 'string', enum: ['as-needed', 'always'] }
    }
  },
  rules,
  options,
  biomeOptions,
  globals,
  overrides: {
    type: 'array',
    description: 'Rule levels and options for some files only. Later entries win.',
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['files'],
      properties: {
        files: strings('Glob patterns of the files. A pattern without a slash matches at any depth.'),
        rules,
        options,
        biomeOptions,
        globals
      }
    }
  },
  testRunners: {
    type: 'object',
    description:
      'Explicit positive file globs per test runner. Unnamed runners keep existing enforcement; focused and skipped checks remain global.',
    additionalProperties: false,
    properties: Object.fromEntries(
      TEST_RUNNERS.map(runner => [runner, { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } }])
    )
  },
  locked: strings('Rules that later layers may tighten but never loosen.'),
  ignore: strings('Extra glob patterns to skip. A pattern without a slash matches at any depth.'),
  gitignore: { type: 'boolean', description: 'Skip what the root .gitignore lists. On by default.' },
  defaultIgnores: {
    type: 'boolean',
    description: 'Skip build output, caches, lockfiles, AI tool folders and generated code. On by default.'
  },
  runtime: {
    description: 'Where the code runs, instead of what pawl detects.',
    anyOf: [runtime, { type: 'array', items: runtime, uniqueItems: true }]
  },
  detect: {
    description: 'Work out the technologies from the dependencies and files. `false` turns it off.',
    anyOf: [
      { type: 'boolean' },
      {
        type: 'object',
        additionalProperties: false,
        properties: { exclude: { type: 'array', items: { type: 'string', enum: DETECTABLE }, uniqueItems: true } }
      }
    ]
  },
  languages: {
    description:
      'Other languages to check with their own tools: Rust (Clippy, rustfmt), Swift (SwiftLint, SwiftFormat or swift-format), Kotlin (ktlint). Off unless named.',
    anyOf: [
      { type: 'array', items: { type: 'string', enum: LANGUAGES }, uniqueItems: true },
      {
        type: 'object',
        additionalProperties: false,
        properties: Object.fromEntries(LANGUAGES.map(language => [language, languageTools]))
      }
    ]
  }
}

/** The keys a policy may have. */
export const POLICY_KEYS = Object.keys(PROPERTIES) as (keyof PolicyInput)[]

/** The JSON schema of `pawl.config.json` and of a policy package's default export. */
export const POLICY_SCHEMA: JsonSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'https://unpkg.com/@santi020k/pawl/pawl.config.schema.json',
  title: 'pawl policy',
  description: 'The policy of a repo: https://pawl.santi020k.com/reference/config/',
  type: 'object',
  additionalProperties: false,
  properties: PROPERTIES
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const fits = (type: NonNullable<JsonSchema['type']>, value: unknown): boolean => {
  if (type === 'array') return Array.isArray(value)

  if (type === 'object') return isRecord(value)

  if (type === 'integer' || type === 'number') return typeof value === 'number'

  return typeof value === type
}

/** True when a value is the kind of thing a schema describes, whatever its content. */
const sameKind = (schema: JsonSchema, value: unknown): boolean => {
  if (schema.$ref) return isRecord(value)

  if (schema.type) return fits(schema.type, value)

  return schema.enum !== undefined && !isRecord(value) && !Array.isArray(value)
}

const orList = (items: readonly string[]): string =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} or ${items.at(-1)}`

/** What a schema accepts, in words, to finish the sentence "It must be ...". */
const accepts = (schema: JsonSchema): string => {
  if (schema.$ref) return 'a policy'

  if (schema.anyOf) return orList(schema.anyOf.map(accepts))

  if (schema.enum) return orList(schema.enum.map(item => JSON.stringify(item)))

  switch (schema.type) {
    case 'boolean':
      return 'true or false'
    case 'integer':
      if (schema.minimum !== undefined && schema.maximum !== undefined) {
        return `a whole number from ${schema.minimum} to ${schema.maximum}`
      }

      return `a whole number${schema.minimum === undefined ? '' : `, ${schema.minimum} or more`}`
    case 'array':
      return schema.items?.type === 'string' && !schema.items.enum ? 'a list of strings' : 'a list'
    case 'object':
      return 'an object'
    default:
      return `a ${schema.type ?? 'value'}`
  }
}

const SHOWN = 40

const show = (value: unknown): string => {
  if (Array.isArray(value)) return 'a list'

  if (isRecord(value)) return 'an object'

  const text = JSON.stringify(value) ?? String(value)

  return text.length > SHOWN ? `${text.slice(0, SHOWN)}...` : text
}

/**
 * What is wrong with a value, by the schema: one sentence for each problem, each naming the place.
 * It reads the part of JSON Schema the policy schema uses, so the schema an editor checks a
 * policy with and the check pawl makes itself cannot drift apart.
 */
export const schemaProblems = (schema: JsonSchema, value: unknown, path: string): string[] => {
  const wrong = [`"${path}" is ${show(value)}. It must be ${accepts(schema)}.`]

  if (schema.$ref) return isRecord(value) ? [] : wrong

  if (schema.anyOf) {
    if (schema.anyOf.some(option => schemaProblems(option, value, path).length === 0)) return []

    // When one choice is the right kind of thing, what is wrong is inside it.
    const close = schema.anyOf.filter(option => sameKind(option, value))

    return close.length === 1 && !close[0]?.enum ? schemaProblems(close[0] as JsonSchema, value, path) : wrong
  }

  if (schema.enum) return schema.enum.includes(value as string) ? [] : wrong

  if (schema.type === undefined) return []

  if (!fits(schema.type, value)) return wrong

  if (schema.type === 'integer') {
    const number = value as number

    return Number.isInteger(number) &&
      (schema.minimum === undefined || number >= schema.minimum) &&
      (schema.maximum === undefined || number <= schema.maximum)
      ? []
      : wrong
  }

  if (typeof value === 'string' && schema.minLength !== undefined && value.length < schema.minLength)
    return [`"${path}" must contain at least ${schema.minLength} character(s).`]

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems)
      return [`"${path}" must contain at least ${schema.minItems} item(s).`]

    return value.flatMap((item, index) => (schema.items ? schemaProblems(schema.items, item, `${path}[${index}]`) : []))
  }

  if (!isRecord(value)) return []

  const known = schema.properties ?? {}
  const missing = (schema.required ?? []).filter(key => !(key in value)).map(key => `"${path}" has no "${key}".`)
  const inside = Object.entries(value).flatMap(([key, item]) => {
    const at = `${path}.${key}`

    if (known[key]) return schemaProblems(known[key], item, at)

    if (isRecord(schema.additionalProperties)) return schemaProblems(schema.additionalProperties, item, at)

    return schema.additionalProperties === false
      ? [`"${at}" is not an option. The options there are: ${Object.keys(known).join(', ')}.`]
      : []
  })

  return [...missing, ...inside]
}

/** What is wrong with the values of a policy, one sentence each. Unknown keys at the top are for the caller. */
export const policyProblems = (policy: Record<string, unknown>): string[] =>
  Object.entries(policy).flatMap(([key, value]) => {
    const schema = PROPERTIES[key as keyof PolicyInput]

    return schema ? schemaProblems(schema, value, key) : []
  })
