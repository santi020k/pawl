/** Loading ESLint plugins the way the project would, and reading their presets. */

import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PACKS, type Pack } from '../../catalog/packs.ts'
import { resolveSpecifier } from '../../policy/load.ts'
import { isRecord } from '../../utils/json.ts'
import { toList } from '../../utils/list.ts'

/** ESLint splits scoped plugin IDs at the last slash and unscoped IDs at the first. */
export const rulePrefix = (name: string): string | undefined => {
  const slash = name.startsWith('@') ? name.lastIndexOf('/') : name.indexOf('/')

  return slash === -1 ? undefined : name.slice(0, slash)
}

export const TS_PREFIX = '@typescript-eslint'

/** Plugins whose package name does not follow the eslint-plugin-<prefix> convention. */
const PLUGIN_PACKAGES: Record<string, string> = {
  [TS_PREFIX]: 'typescript-eslint',
  nuxt: '@nuxt/eslint-plugin',
  vitest: '@vitest/eslint-plugin'
}

export const pluginPackage = (prefix: string): string => {
  const known = PLUGIN_PACKAGES[prefix] ?? PACKS.find(pack => pack.prefix === prefix)?.plugin

  if (known) return known

  return prefix.startsWith('@') ? `${prefix}/eslint-plugin` : `eslint-plugin-${prefix}`
}

export interface Loaded {
  module?: Record<string, unknown>
  /** Why the package could not be used, when it is installed but fails to load. */
  error?: string
  /** The package it came from, or the one to install, where a rule prefix has more than one. */
  packageName?: string
}

/** Import a package the way the project itself would, not the way pawl would. */
export const importFromProject = async (root: string, specifier: string): Promise<Loaded> => {
  let file: string

  try {
    file = resolveSpecifier(specifier, join(root, 'package.json'))
  } catch {
    return {}
  }

  try {
    const loaded = (await import(pathToFileURL(file).href)) as Record<string, unknown>

    const module = (loaded.default as Record<string, unknown> | undefined) ?? loaded
    // Version 6 of the NestJS plugin exports its ESLint implementation under "plugin".
    if (specifier === '@darraghor/eslint-plugin-nestjs-typed' && !module.rules && isRecord(module.plugin))
      return { module: module.plugin }

    return { module }
  } catch (error) {
    return { error: (error instanceof Error ? error.message : String(error)).split('\n')[0] ?? 'failed to load' }
  }
}

/**
 * Import a pack's plugin. ESLint itself depends on @eslint/js, so a project that does not list
 * that package still has it: it is looked up from where ESLint is installed.
 */
export const importPlugin = async (root: string, specifier: string): Promise<Loaded> => {
  const loaded = await importFromProject(root, specifier)

  if (loaded.module || loaded.error || specifier !== '@eslint/js') return loaded

  try {
    const eslintDir = dirname(resolveSpecifier('eslint/package.json', join(root, 'package.json')))

    return await importFromProject(eslintDir, specifier)
  } catch {
    return loaded
  }
}

/** Import a plugin from the project, or failing that from the first of the other folders that has it. */
export const importVia = async (root: string, others: readonly string[], specifier: string): Promise<Loaded> => {
  const loaded = await importPlugin(root, specifier)

  if (loaded.module || loaded.error) return loaded

  for (const other of others) {
    const found = await importFromProject(other, specifier)

    if (found.module || found.error) return found
  }

  return loaded
}

/**
 * The packages the rules of a prefix can come from, in the order a project's own wins. ESLint 10 is
 * outside eslint-plugin-import's peer range, so npm refuses to install it next to ESLint 10: a
 * project that has it keeps it, and one that has neither gets its fork eslint-plugin-import-x,
 * registered under `import`. The plan checks that the one in use implements each rule it names.
 */
const PLUGIN_CHOICES: Readonly<Record<string, readonly string[]>> = {
  import: ['eslint-plugin-import', 'eslint-plugin-import-x']
}

/** Import the plugin for a rule prefix: the first of its packages the project, then each other folder, has. */
export const importRulePlugin = async (root: string, others: readonly string[], prefix: string): Promise<Loaded> => {
  const choices = PLUGIN_CHOICES[prefix] ?? [pluginPackage(prefix)]

  for (const [index, dir] of [root, ...others].entries())
    for (const packageName of choices) {
      const loaded = index === 0 ? await importPlugin(dir, packageName) : await importFromProject(dir, packageName)

      if (loaded.module || loaded.error) return { ...loaded, packageName }
    }

  return { packageName: choices.at(-1) ?? pluginPackage(prefix) }
}

/** What a missing or broken plugin needs, in words a person can act on. */
export const needs = (packageName: string, loaded: Loaded): string =>
  loaded.error ? `${packageName}, which is installed but failed to load: ${loaded.error}` : packageName

export type RuleValue = unknown

export type Rules = Record<string, RuleValue>

/** Read the rules out of a plugin preset: a rules object, a flat config, or a list of flat configs. */
export const presetRules = (value: unknown): Rules => {
  if (Array.isArray(value)) return Object.assign({}, ...value.map(presetRules)) as Rules

  if (!isRecord(value)) return {}

  if (isRecord(value.rules)) return { ...value.rules }

  const looksLikeRules = Object.values(value).every(
    entry => ['string', 'number'].includes(typeof entry) || Array.isArray(entry)
  )

  return looksLikeRules ? { ...value } : {}
}

/** The rules a pack starts from: the part of the plugin's exports the pack points at. */
export const packPreset = (pack: Pack, plugin: Record<string, unknown>): Rules => presetRules(presetOf(pack, plugin))

/** Follow a path of keys into a plugin's exports. */
export const follow = (plugin: Record<string, unknown>, path: readonly string[]): unknown =>
  path.reduce<unknown>((value, key) => (isRecord(value) ? value[key] : undefined), plugin)

/** The pack's preset, and after it the other presets the pack lays over it. */
export const presetOf = (pack: Pack, plugin: Record<string, unknown>): unknown => {
  if (!pack.preset) return undefined

  const first = follow(plugin, pack.preset)

  // The MDX preset also claims plain Markdown. Keep those hosts with the Markdown
  // pack and let the project's processor expose fenced examples to the script rules.
  if (pack.name === 'mdx' && isRecord(first) && typeof plugin.createRemarkProcessor === 'function') {
    const processor = plugin.createRemarkProcessor as (options: { lintCodeBlocks: boolean }) => unknown
    return { ...first, files: pack.files, processor: processor({ lintCodeBlocks: true }) }
  }

  if (!pack.morePresets) return first

  return [first, ...pack.morePresets.map(path => follow(plugin, path))].flatMap(value => toList(value))
}

/** The rules of one of a plugin's own presets, by name. Only the plugin's own rules: a preset may also switch core rules off. */
export const pluginPreset = (plugin: Record<string, unknown>, name: string, prefix: string): Rules | undefined => {
  const configs = isRecord(plugin.configs) ? plugin.configs : {}
  const found = configs[name] ?? configs[`flat/${name}`]

  if (found === undefined) return undefined

  return Object.fromEntries(Object.entries(presetRules(found)).filter(([rule]) => rule.startsWith(`${prefix}/`)))
}
