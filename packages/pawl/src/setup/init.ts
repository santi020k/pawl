import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getPack, onlyWhenNamed, PACKS, suggestedPacks } from '../catalog/packs.ts'
import { BASELINE_FILE } from '../check/baseline.ts'
import { check } from '../check/check.ts'
import { BLOCKING } from '../check/result.ts'
import { runBiome } from '../engines/biome/run.ts'
import { TYPE_AWARE_PACKAGE } from '../engines/oxlint/config.ts'
import { loadProject } from '../policy/project.ts'
import { ESLINT_CONFIG_FILES, hasAny } from '../project/config-files.ts'
import { type Detection, describe, filePacks, needsEslint } from '../project/detect.ts'
import { LANGUAGE_INFO, type Language, languagesOf } from '../project/languages.ts'
import { TOOLKIT_BRINGS, TOOLKIT_PACKAGE, toolkitPackages } from '../project/toolkit.ts'
import { idlePacksIssue } from '../project/toolset.ts'
import type { EngineName, Finding, FormatterName, Policy, PolicyInput } from '../types.ts'
import { writeText } from '../utils/fs.ts'
import { plural } from '../utils/text.ts'
import { PACKAGE_NAME } from '../version.ts'
import { planEngineConfigs } from './engine-configs.ts'
import {
  installCommand,
  listed,
  migratedPackVersions,
  missingPlugins,
  outdatedPackLines,
  packPackages
} from './install.ts'
import { planAgents, planEditor, planHook, planScripts, planTurboTasks, planWorkflow } from './integrations.ts'
import { sharedConfigRoots } from './migrate/read.ts'
import {
  assertPacks,
  describeActions,
  legacyNote,
  planBackupsIgnore,
  planPolicyFile,
  type SetupAction,
  type SetupPlan
} from './plan.ts'
import { ESLINT_CONFIG } from './templates.ts'

/**
 * How `pawl init` treats the tools a repo already has.
 * - `auto`: add Biome for lint and format, and leave an existing ESLint setup in place.
 * - `keep`: stay on the engine the repo uses today.
 * - `biome`: Biome only.
 */
export type InitMode = 'auto' | 'keep' | 'biome'

export interface InitOptions {
  root: string
  mode?: InitMode
  /** Record existing findings after setup. On by default; false leaves every finding for check. */
  baseline?: boolean
  /** Write editor settings. On by default. */
  editor?: boolean
  /** Add a GitHub Actions workflow. */
  workflow?: boolean
  /** Add a hook so coding agents get findings after each edit, and instructions in AGENTS.md. */
  agents?: boolean
  /** Add a pre-commit hook that checks the changed files. */
  hooks?: boolean
  /** The linter to use, whatever the mode would pick. */
  engine?: EngineName
  /** The formatter to use, whatever the mode would pick. */
  formatter?: FormatterName
  /** Optional packs to switch on. Their ESLint plugins are added to the install. */
  packs?: readonly string[]
  /** More packages the policy needs, such as the policy package it extends. Added to the install. */
  packages?: readonly string[]
  /**
   * The caller will run the install command. On by default.
   * When off, pawl is written into devDependencies for the next install to pick up.
   */
  install?: boolean
  /** `pawl migrate` has just carried the old ESLint config into the policy. */
  migrated?: boolean
  /** The content of the policy file that migration wrote. What the plan pins is added to it. */
  written?: PolicyInput
}

export interface InitPlan extends SetupPlan {
  mode: InitMode
  /** Whether setup should record existing findings. Existing baseline files are always preserved. */
  baseline: boolean
  /** The linters that will run, the main one first. */
  engines: EngineName[]
  formatter: FormatterName
}

interface Choice {
  linter: EngineName
  formatter: FormatterName
  /** ESLint runs: as the linter, for the packs, or for what Biome cannot lint yet. */
  eslint: boolean
  /** Oxlint needs oxlint-tsgolint for the rules of the standard that read types. */
  typeAware: boolean
}

/**
 * The tools for a project: what the options name, else what the policy names, as after an earlier
 * `init`, else what the mode keeps or brings in.
 */
const chooseTools = (options: InitOptions, detection: Detection, policy: Policy): Choice => {
  const { root, mode = 'auto' } = options
  const { tools } = detection
  const keep = mode === 'keep' && !tools.biome
  const kept: EngineName | undefined = (tools.oxlint && 'oxlint') || (tools.eslint && 'eslint') || undefined
  const named = {
    linter: policy.engine === 'auto' ? undefined : policy.engine,
    formatter: policy.formatter === 'auto' ? undefined : policy.formatter
  }
  const linter: EngineName = options.engine ?? named.linter ?? (keep && kept ? kept : 'biome')
  const formatter: FormatterName =
    options.formatter ?? named.formatter ?? (keep && tools.prettier ? 'prettier' : 'biome')
  const eslint =
    linter === 'eslint' ||
    (options.packs?.length ?? 0) > 0 ||
    (mode !== 'biome' && (hasAny(root, ESLINT_CONFIG_FILES) || needsEslint(detection)))
  const typeAware = linter === 'oxlint' && detection.typescript && existsSync(join(root, 'package.json'))

  return { linter, formatter, eslint, typeAware }
}

/** What the policy file must say for the choice to stick: only what pawl would not work out by itself. */
const pinnedChoice = (
  root: string,
  choice: Choice,
  detection: Detection,
  policy: Policy,
  packs: readonly string[]
): PolicyInput => {
  const pinned: PolicyInput = {}

  if (choice.linter !== 'biome') pinned.engine = choice.linter
  else if (hasAny(root, ESLINT_CONFIG_FILES) && !choice.eslint) pinned.engine = 'biome'

  if (choice.formatter === 'prettier') pinned.formatter = 'prettier'
  else if (choice.linter !== 'biome' && detection.tools.prettier) pinned.formatter = 'biome'

  // The policy says so already, itself or through the one it extends.
  if (pinned.engine === policy.engine) delete pinned.engine
  if (pinned.formatter === policy.formatter) delete pinned.formatter

  if (packs.length > 0) pinned.packs = [...packs]

  return pinned
}

/** An ESLint config built from the policy, or a note on the config the project already has. */
const planEslintConfig = (
  root: string,
  choice: Choice,
  detection: Detection,
  notes: string[],
  migrated: boolean
): SetupAction | undefined => {
  const file = detection.tools.eslint
  const flat = hasAny(root, ESLINT_CONFIG_FILES)
  // An .eslintrc file. ESLint reads flat config only, so pawl cannot run this one as it is.
  const legacy = file !== undefined && !flat ? file : undefined

  if (!choice.eslint) {
    if (legacy) notes.push(legacyNote(legacy, false, migrated))
    else if (file) notes.push(`Pawl no longer runs ESLint here. You can remove ESLint and ${file} when you are ready.`)

    return undefined
  }

  if (!flat) {
    if (legacy) notes.push(legacyNote(legacy, true, migrated))

    return {
      path: 'eslint.config.js',
      kind: 'create',
      summary: choice.linter === 'eslint' ? 'the pawl standard for ESLint' : 'ESLint for what Biome does not cover',
      apply: () => writeText(join(root, 'eslint.config.js'), ESLINT_CONFIG)
    }
  }

  // Anything else is an ESLint config already built from the policy.
  if (file && !readFileSync(join(root, file), 'utf8').includes(PACKAGE_NAME)) {
    notes.push(
      `Your ${file} is unchanged. To put ESLint under the pawl standard and its packs, export eslint() from ${PACKAGE_NAME} in it.`
    )
  }

  return undefined
}

/** What has to be installed: pawl, the chosen tools, the plugin of every requested pack and `more`, less what is listed. */
const missingPackages = (
  root: string,
  choice: Choice,
  detection: Detection,
  packs: readonly string[],
  present: ReadonlySet<string>,
  more: readonly string[] = []
): string[] => {
  if (!existsSync(join(root, 'package.json'))) return []

  const { linter, formatter } = choice
  const wanted = [
    PACKAGE_NAME,
    ...(linter === 'biome' || formatter === 'biome' ? ['@biomejs/biome'] : []),
    ...(linter === 'oxlint' ? ['oxlint', ...(choice.typeAware ? [TYPE_AWARE_PACKAGE] : [])] : []),
    ...(choice.eslint ? ['eslint'] : []),
    ...(linter === 'eslint' ? ['@eslint/js'] : []),
    // ESLint lints the scripts too, also next to Biome, and reads TypeScript only with typescript-eslint.
    ...(choice.eslint && detection.typescript ? ['typescript-eslint'] : []),
    ...(formatter === 'prettier' ? ['prettier'] : []),
    ...packPackages(packs),
    ...more
  ]

  return [...new Set(wanted)].filter(name => !present.has(name))
}

/** What the project keeps as its own dependencies: editors and scripts look for ESLint there. */
const ESLINT_ITSELF = new Set(['eslint', '@eslint/js', 'typescript-eslint'])

/**
 * The packages to install, with the ESLint toolkit in place of the ESLint plugins it brings when
 * there are any: one package instead of one per pack. ESLint, @eslint/js and typescript-eslint stay
 * the project's own. A migration keeps the plugins it compared, at their versions.
 */
const withToolkit = (packages: readonly string[], migrated: boolean): string[] => {
  const plugins = packages.filter(name => TOOLKIT_BRINGS.includes(name) && !ESLINT_ITSELF.has(name))

  if (migrated || plugins.length === 0) return [...packages]

  return [...packages.filter(name => !plugins.includes(name)), TOOLKIT_PACKAGE]
}

/** The optional packs that fit what the project depends on and the files it has, and that it does not use yet. */
const packSuggestions = (
  detection: Detection,
  policy: Policy,
  requested: readonly string[],
  present: ReadonlySet<string>
): string | undefined => {
  const fit = [
    ...suggestedPacks(new Set(detection.dependencies)),
    ...filePacks(detection).flatMap(name => getPack(name) ?? [])
  ].filter(
    (pack, index, all) =>
      all.indexOf(pack) === index &&
      !requested.includes(pack.name) &&
      !policy.packs.includes(pack.name) &&
      !present.has(pack.plugin)
  )

  if (fit.length === 0) return undefined

  const names = fit.map(pack => pack.name).join(' ')

  return `Optional packs that fit this project: ${names}. Each needs an ESLint plugin, which ${TOOLKIT_PACKAGE} brings for most of them. Add them with "pawl add ${names}".`
}

/** What init says about code in other languages, which is left alone until the policy names the language. */
const languagesNote = (detection: Detection, policy: Policy): string | undefined => {
  const unchecked = languagesOf(detection.languages).filter(language => policy.languages[language] === undefined)

  if (unchecked.length === 0) return undefined

  const where = (language: Language): string =>
    detection.languages
      .filter(project => project.language === language)
      .map(project => project.dir || 'the root')
      .join(', ')
  const parts = unchecked.map(language => `${LANGUAGE_INFO[language].title} in ${where(language)}`)
  const found = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts.join('')
  const named = unchecked.map(language => `'${language}'`).join(', ')
  const [them, their] = unchecked.length === 1 ? ['it', 'its'] : ['them', 'their']

  return `Found ${found}. Pawl leaves ${them} to ${their} own tools. To check ${them} with pawl and the baseline, add languages: [${named}] to the policy.`
}

/** Work out everything `init` would do, without touching the disk. */
export const planInit = async (options: InitOptions, migratedPolicy?: Policy): Promise<InitPlan> => {
  const {
    root,
    mode = 'auto',
    baseline = true,
    editor = true,
    workflow = false,
    agents = false,
    hooks = false,
    install = true
  } = options
  const requested = [...(options.packs ?? [])]

  assertPacks(requested)

  const { policy: loaded, detection } = await loadProject(root, migratedPolicy)
  const { tools } = detection
  const choice = chooseTools(options, detection, loaded)
  const { linter, formatter } = choice
  const named = requested.filter(name => onlyWhenNamed(name) && !loaded.packs.includes(name))
  const pinned = pinnedChoice(root, choice, detection, loaded, named.length > 0 ? [...loaded.packs, ...named] : [])
  const policy: Policy = {
    ...loaded,
    ...(pinned.engine ? { engine: pinned.engine } : {}),
    ...(pinned.formatter ? { formatter: pinned.formatter } : {}),
    packs: [...new Set([...loaded.packs, ...named])]
  }
  const notes: string[] = []

  if (existsSync(join(root, BASELINE_FILE)))
    notes.push(`Existing ${BASELINE_FILE} is unchanged and still applies to checks.`)
  else if (baseline) notes.push(`After setup, record existing findings in ${BASELINE_FILE}.`)
  else notes.push('No baseline will be recorded. Existing findings remain visible to "pawl check".')

  const actions: (SetupAction | undefined)[] = [
    planPolicyFile(root, pinned, notes, options.written),
    ...planEngineConfigs(root, policy, detection, choice, notes, {
      updatePrettier: false,
      adding: choice.typeAware ? [TYPE_AWARE_PACKAGE] : []
    }),
    planBackupsIgnore(root, detection.git, notes)
  ]

  if (formatter !== 'prettier' && tools.prettier)
    notes.push(`Biome now formats the code. You can remove Prettier and ${tools.prettier} when you are ready.`)

  actions.push(planEslintConfig(root, choice, detection, notes, options.migrated === true))

  if (tools.oxlint && linter !== 'oxlint') {
    notes.push(
      `Found ${tools.oxlint}. Pawl leaves it alone. Choose Oxlint as the linter (--engine oxlint) to have pawl manage it.`
    )
  }

  // What the project's ESLint toolkit brings, as through its policy, counts as installed.
  const present = new Set([...listed(root), ...toolkitPackages(root)])
  const needed = missingPackages(root, choice, detection, requested, present, options.packages)
  // The plugins ESLint needs besides: with ESLint as the linter, the standard's own rules take some, as unicorn's.
  const plugins = (
    choice.eslint && existsSync(join(root, 'package.json')) ? await missingPlugins(root, policy, options.migrated) : []
  ).filter(name => !needed.includes(name) && !present.has(name))
  const packages = withToolkit([...needed, ...plugins], options.migrated === true)
  const pluginRoots = options.migrated ? [root, ...sharedConfigRoots(root)] : []
  const versions = migratedPackVersions(packages, pluginRoots)
  const lines = outdatedPackLines(packages, pluginRoots)
  const installSpec = (name: string): string => {
    const version = versions[name] ?? lines[name]

    return version ? `${name}@${version}` : name
  }
  // The plugins, or the toolkit in their place, go last: under npm a plugin's peer range can refuse
  // the install. A migration brings more of them, those of its packs, that the project never listed.
  const goesLast = (name: string): boolean =>
    !needed.includes(name) || (options.migrated === true && PACKS.some(pack => pack.plugin === name))
  const suggestion = packSuggestions(detection, policy, requested, present)
  // A policy pinned to Biome only runs no ESLint, whatever config init writes for it.
  const idle = policy.engine === 'biome' ? idlePacksIssue(policy, { eslint: false }) : undefined

  if (idle) notes.push(`${idle.message} ${idle.fix ?? ''}`.trim())

  if (suggestion) notes.push(suggestion)

  const languages = languagesNote(detection, policy)

  if (languages) notes.push(languages)

  actions.push(planScripts(root, notes, install ? [] : packages, versions), planTurboTasks(root, notes))

  if (editor) actions.push(...planEditor(root, formatter, notes))

  if (workflow) actions.push(planWorkflow(root, detection))

  if (agents) actions.push(...planAgents(root, notes))

  if (hooks) actions.push(planHook(root, detection, notes))

  const count = detection.workspace.packages.length

  if (count > 0) notes.push(`Monorepo: pawl runs once from the root and covers all ${plural(count, 'package')}.`)

  return {
    detection,
    mode,
    baseline,
    engines: [...(linter === 'eslint' ? [] : [linter]), ...(choice.eslint ? (['eslint'] as const) : [])],
    formatter,
    actions: actions.filter((action): action is SetupAction => action !== undefined),
    notes,
    install:
      install && packages.length > 0
        ? installCommand(
            detection,
            packages.filter(name => !goesLast(name)).map(installSpec),
            packages.filter(goesLast).map(installSpec)
          )
        : undefined,
    packages,
    policy
  }
}

/**
 * Format the files a plan wrote, so pawl's own output passes its own check.
 * Best effort: it needs the engine, which may not be installed yet.
 */
export const formatWritten = async (root: string, paths: readonly string[]): Promise<void> => {
  const files = paths.filter(path => /\.(?:jsonc?|[cm]?[jt]s)$/.test(path) && existsSync(join(root, path)))

  if (files.length === 0) return

  try {
    await runBiome({ root, files, write: true })
  } catch {
    // The files are valid either way; they will be formatted by the first "pawl fix".
  }
}

/**
 * Record the baseline so existing findings do not fail the first check.
 * Needs pawl installed in the project, because the engine configs point at it.
 * Returns the number recorded, or undefined when disabled or a baseline already exists.
 */
export const recordBaseline = async (root: string, plan: InitPlan): Promise<number | undefined> =>
  (await recordInitBaseline(root, plan))?.baselined

/**
 * Record the baseline as `recordBaseline` does, and say what it left out: the parse errors of the
 * files that did not parse, which keep failing the check until each file parses.
 */
export const recordInitBaseline = async (
  root: string,
  plan: InitPlan
): Promise<{ baselined: number; unparsed: Finding[] } | undefined> => {
  if (plan.baseline === false || existsSync(join(root, BASELINE_FILE))) return undefined

  const result = await check({ root, updateBaseline: true, policy: plan.policy })
  const failure = result.setup.find(issue => BLOCKING.includes(issue.code))

  if (failure) throw new Error(failure.message)

  return { baselined: result.baselined, unparsed: result.findings }
}

/** Describe a plan for people. The header is left out when a menu has already shown it. */
export const describePlan = (plan: InitPlan, { header = true }: { header?: boolean } = {}): string[] => {
  const names: Record<EngineName, string> = { biome: 'Biome', oxlint: 'Oxlint', eslint: 'ESLint' }
  const tools = Object.entries(plan.detection.tools).map(([tool, file]) => `${tool} (${file})`)
  const lines: string[] = []

  if (header) {
    lines.push(`Detected: ${describe(plan.detection)}`)

    if (tools.length > 0) lines.push(`Found:    ${tools.join(', ')}`)
  }

  const linters = plan.engines.map(engine => names[engine]).join(' + ') || 'none'

  lines.push(`Lint:     ${linters}`, `Format:   ${plan.formatter === 'biome' ? 'Biome' : 'Prettier'}`, '')

  lines.push(...describeActions(plan.actions))

  if (plan.actions.length === 0) lines.push('Nothing to change. This repo is already set up.')

  return lines
}
