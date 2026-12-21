/** A project's Biome config files on disk, against what the policy calls for. */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ruleFiles } from '../../catalog/guards.ts'
import { extraGlobals, RUNTIMES } from '../../catalog/runtimes.ts'
import { BIOME_CONFIG_FILES, firstExisting } from '../../project/config-files.ts'
import { type Detection, packageTechnologies, technologies as repoTechnologies } from '../../project/detect.ts'
import { listFiles } from '../../project/files.ts'
import { ALWAYS_IGNORED } from '../../project/ignores.ts'
import type { Policy, SetupIssue } from '../../types.ts'
import { ancestors } from '../../utils/fs.ts'
import { isRecord, type Json, type JsonObject, type JsonRecord, readJsonc, sameJson } from '../../utils/json.ts'
import { toList } from '../../utils/list.ts'
import { PACKAGE_NAME } from '../../version.ts'
import { engineInputs, matchesPreviousGeneration } from '../generation.ts'
import { BIOME_PRESET, type BiomeContext, biomeProjectConfig, isRuleValue } from './config.ts'
import {
  biomeOwnershipRecord,
  biomeRecordCurrent,
  droppedBiomeRules,
  ownsBiomeOverrides,
  recordedBiomeGlobals
} from './ownership.ts'

/** Biome reads the .gitignore when the policy wants it and there is a .gitignore or a git repo to read. */
export const biomeVcs = (root: string, policy: Pick<Policy, 'gitignore'>): boolean =>
  policy.gitignore && (existsSync(join(root, '.gitignore')) || existsSync(join(root, '.git')))

/** The Biome context for a project as it stands on disk. */
export const biomeContextFor = (
  root: string,
  policy: Policy,
  detection: Detection,
  tools: { linter: string; formatter: string }
): BiomeContext => {
  const packages = packageTechnologies(detection)

  return {
    technologies: repoTechnologies(detection),
    packages: Object.fromEntries(detection.workspace.packages.map(dir => [dir, packages[dir] ?? []])),
    dependencies: detection.dependencies,
    lint: tools.linter === 'biome',
    format: tools.formatter === 'biome',
    vcs: biomeVcs(root, policy),
    runtimes: detection.runtimes,
    ignores: detection.ignores
  }
}

export interface RuleFileState {
  /** Relative to the project root. */
  file: string
  content: string
  status: 'ok' | 'missing' | 'stale'
}

/**
 * The files of pawl's own Biome rules, and whether each is in place.
 * A package with a Biome config of its own needs a copy: Biome looks for an inherited plugin
 * next to the config that inherits it, not next to the one that names it.
 */
export const checkRuleFiles = (
  root: string,
  policy: Policy,
  context: BiomeContext = {},
  packageDirs: readonly string[] = [],
  forSync = false
): RuleFileState[] => {
  const files = context.lint === false ? [] : ruleFiles(policy, context.dependencies)

  const record = forSync || files.length === 0 ? undefined : biomeOwnershipRecord(root)
  return ['', ...packageDirs].flatMap(dir => {
    const contents: Record<string, string> = {}
    const states = files.map(({ file, content }): RuleFileState => {
      const relative = dir ? `${dir}/${file}` : file
      const path = join(root, relative)
      const current = existsSync(path) ? readFileSync(path, 'utf8').replaceAll('\r\n', '\n') : undefined
      if (current === undefined) return { file: relative, content, status: 'missing' }
      contents[file] = current
      return { file: relative, content, status: current === content ? 'ok' : 'stale' }
    })
    if (
      dir === '' &&
      states.some(state => state.status === 'stale') &&
      states.every(state => state.status !== 'missing') &&
      matchesPreviousGeneration(record?.rulesGeneration, engineInputs(policy, context), contents)
    )
      return states.map(state => ({ ...state, status: 'ok' as const }))

    return states
  })
}

/** True when everything in `expected` is present in `actual` with the same value. */
const contains = (actual: Json | undefined, expected: Json): boolean => {
  if (isRecord(expected) && !isRuleValue(expected)) {
    return isRecord(actual) && Object.entries(expected).every(([key, entry]) => contains(actual[key], entry))
  }

  return sameJson(actual, expected)
}

/**
 * The parts of Biome that biome.json switches off while the policy has Biome run them: its linter,
 * its formatter. Pawl writes `enabled: false` itself when another tool lints or formats, and the
 * policy only adds what differs from the standard, so after the policy hands the work back to
 * Biome the old file would still match it, and Biome would check nothing.
 */
export const switchedOff = (value: JsonRecord, context: BiomeContext): ('linter' | 'formatter')[] =>
  (['linter', 'formatter'] as const).filter(section => {
    const settings = value[section]
    const wanted = section === 'linter' ? context.lint !== false : context.format !== false

    return wanted && isRecord(settings) && settings.enabled === false
  })

/** Inline arrays do not identify which entries Pawl owns; do not guess their precedence. */
export const inlineOverridesConflict = (actual: JsonRecord, expected: JsonRecord): boolean =>
  Array.isArray(actual.overrides) &&
  actual.overrides.length > 0 &&
  expected.overrides !== undefined &&
  !sameJson(actual.overrides, expected.overrides)

/** The global names pawl writes for a runtime. */
const PAWL_GLOBALS = new Set(extraGlobals(RUNTIMES))

/**
 * The names in `javascript.globals` that pawl owns: those of every runtime, the policy's own, and
 * the policy's own when pawl last wrote the file. Any other name is the project's, and stays.
 */
export const biomeOwnedGlobals = (
  root: string,
  file: string,
  config: JsonRecord,
  policy: Pick<Policy, 'globals'>
): ReadonlySet<string> =>
  new Set([...PAWL_GLOBALS, ...Object.keys(policy.globals), ...recordedBiomeGlobals(root, file, config)])

const globalsOf = (config: JsonRecord): string[] => {
  const list = isRecord(config.javascript) ? config.javascript.globals : undefined

  return Array.isArray(list) ? list.filter((name): name is string => typeof name === 'string') : []
}

/**
 * The context with the root globals the project added to this biome.json itself, which sync keeps,
 * so the overrides pawl writes repeat them. They come from the file as it is, so the check and the
 * sync expect the same overrides, and a second sync changes nothing.
 */
export const withProjectGlobals = (
  context: BiomeContext,
  config: JsonRecord,
  owned: ReadonlySet<string>
): BiomeContext => {
  const projectGlobals = globalsOf(config).filter(name => !owned.has(name))

  return projectGlobals.length > 0 ? { ...context, projectGlobals } : context
}

/** The globals pawl owns in a config, sorted: the order of the list does not matter to Biome. */
const ownedGlobals = (config: JsonRecord, owned: ReadonlySet<string>): string[] =>
  globalsOf(config)
    .filter(name => owned.has(name))
    .sort()

const withoutGlobals = (config: JsonObject): JsonObject => {
  if (!isRecord(config.javascript)) return config

  const { globals: _globals, ...javascript } = config.javascript

  return { ...config, javascript }
}

/**
 * Put the globals of `expected` into a biome.json, keeping the names the project added itself. A
 * runtime the project no longer uses, or a name the policy dropped, goes: `owned` names them.
 * `previous` is the file before anything was merged into it.
 */
export const syncBiomeGlobals = (
  config: JsonRecord,
  expected: JsonRecord,
  owned: ReadonlySet<string> = PAWL_GLOBALS,
  previous: JsonRecord = config
): JsonRecord => {
  // The project's names come from the file as it was: merging in `expected` replaced the list.
  const globals = [...globalsOf(previous).filter(name => !owned.has(name)), ...globalsOf(expected)]
  const javascript = isRecord(config.javascript) ? config.javascript : {}
  const { globals: _globals, ...rest } = javascript
  const next = globals.length > 0 ? { ...rest, globals } : rest

  if (Object.keys(next).length > 0) return { ...config, javascript: next }

  const { javascript: _javascript, ...withoutJavascript } = config

  return withoutJavascript
}

/** Matches the published preset and, inside pawl's own repo, the preset file itself. */
const PRESET_REFERENCE = /(?:^|\/)pawl\/biome$|(?:^|\/)pawl\.biome\.json$/

export type BiomeConfigStatus = 'ok' | 'missing' | 'stale' | 'foreign'

export interface BiomeConfigCheck {
  status: BiomeConfigStatus
  file: string | undefined
  /** How the file refers to the standard, when it does. */
  preset?: string
  issue?: SetupIssue
}

const extendsList = (config: JsonObject): Json[] => toList<Json>(config.extends)

const findPreset = (config: JsonObject): string | undefined =>
  extendsList(config).find((entry): entry is string => typeof entry === 'string' && PRESET_REFERENCE.test(entry))

/**
 * True when the project can load pawl by name, as a biome.json that extends `@santi020k/pawl/biome`
 * needs. It cannot when pawl only ran through npx, or before the first install after a clone.
 */
export const presetInstalled = (root: string): boolean =>
  // Biome looks in the node_modules folders above the config and nowhere else, so the same is done here.
  ancestors(root).some(dir => existsSync(join(dir, 'node_modules', PACKAGE_NAME, 'package.json')))

/** A biome.json that names the standard by package, not by file as pawl's own repo does. */
export const extendsPackage = (preset: string | undefined): boolean => preset?.startsWith(PACKAGE_NAME) === true

/** Compare the project's biome.json with what the policy calls for. */
export const checkBiomeConfig = (
  root: string,
  policy: Policy,
  context: BiomeContext = {},
  forSync = false
): BiomeConfigCheck => {
  const file = firstExisting(root, BIOME_CONFIG_FILES)

  if (!file) {
    return {
      status: 'missing',
      file,
      issue: { code: 'biome-config-missing', message: 'No biome.json found.', fix: 'Run "pawl init" or "pawl sync".' }
    }
  }

  const { value } = readJsonc<JsonObject>(join(root, file))
  const preset = value ? findPreset(value) : undefined

  if (!value || !preset) {
    return {
      status: 'foreign',
      file,
      issue: {
        code: 'biome-config-foreign',
        message: `${file} does not extend the pawl standard, so Biome is running with its own settings.`,
        fix: `Add "${BIOME_PRESET}" to "extends" in ${file}, or run "pawl sync".`
      }
    }
  }

  const owned = biomeOwnedGlobals(root, file, value, policy)
  const { extends: expectedExtends, ...expected } = biomeProjectConfig(
    policy,
    withProjectGlobals(context, value, owned),
    preset
  )
  const ownedOverrides = ownsBiomeOverrides(root, file, value)

  if (inlineOverridesConflict(value, expected) && !ownedOverrides) {
    return {
      status: 'stale',
      file,
      preset,
      issue: {
        code: 'biome-overrides-conflict',
        message: `${file} has inline overrides whose ownership cannot be established.`,
        fix: 'Preserve a backup and reconcile inline overrides with the root policy before syncing; Pawl leaves the file unchanged.'
      }
    }
  }

  const present = extendsList(value)
  const extendsOk = (expectedExtends as Json[]).every(entry => present.includes(entry))
  const globalsOk = sameJson(ownedGlobals(value, owned), ownedGlobals(expected, owned))

  const overridesOk = !ownedOverrides || sameJson(value.overrides ?? [], expected.overrides ?? [])
  // Sync records ownership wherever it owns the overrides or there are none. There, the record must
  // name exactly the policy's globals, even when the file itself is current.
  const policyGlobals = Object.keys(policy.globals)
  const recordOk = ownedOverrides
    ? biomeRecordCurrent(root, file, value, policyGlobals, forSync)
    : policyGlobals.length === 0 || (Array.isArray(value.overrides) && value.overrides.length > 0)

  // A rule pawl wrote for the policy, which the policy no longer sets, still overrides the standard.
  const rulesOk = droppedBiomeRules(root, file, value, { ...expected, extends: expectedExtends }).length === 0

  if (
    !extendsOk ||
    !globalsOk ||
    !overridesOk ||
    !recordOk ||
    !rulesOk ||
    switchedOff(value, context).length > 0 ||
    !contains(withoutGlobals(value), withoutGlobals(expected))
  ) {
    if (
      !forSync &&
      ownedOverrides &&
      recordOk &&
      matchesPreviousGeneration(biomeOwnershipRecord(root)?.generation, engineInputs(policy, context), value)
    )
      return { status: 'ok', file, preset }

    return {
      status: 'stale',
      file,
      preset,
      issue: { code: 'biome-config-stale', message: `${file} is out of date with the policy.`, fix: 'Run "pawl sync".' }
    }
  }

  return { status: 'ok', file, preset }
}

/** Config files govern source paths even when Git ignores the config itself. */
export const nestedBiomeConfigs = (root: string, useGitFiles = true): string[] => {
  const directories = new Set<string>()
  const addParents = (file: string): void => {
    let dir = dirname(file)

    while (dir !== '.') {
      directories.add(dir)
      dir = dirname(dir)
    }
  }
  const walk = (dir: string): void => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (!entry.isDirectory() || ALWAYS_IGNORED.includes(entry.name)) continue

      const child = dir ? `${dir}/${entry.name}` : entry.name

      directories.add(child)
      walk(child)
    }
  }

  if (useGitFiles) listFiles(root).forEach(addParents)
  else walk('')

  return [...directories]
    .flatMap(dir => BIOME_CONFIG_FILES.filter(name => existsSync(join(root, dir, name))).map(name => `${dir}/${name}`))
    .sort()
}
